import { DurableObject } from "cloudflare:workers";

import { EMOJI_MINI_APP_HTML } from "./emoji-app.js";
import { buildEmojiKeyboard, buildEmojiMessageText, buildReply, dedupeEmojiItems, extractCustomEmoji, hasTgEmojiHtml, splitReply, stickerLink } from "./render.js";

const DEFAULT_WEBHOOK_PATH = "/telegram";
const DEFAULT_PRIVATE_CHAT_ONLY = true;
const DEFAULT_DAILY_REQUEST_LIMIT = 0;
const DAILY_QUOTA_OBJECT_NAME = "daily-request-limit";
const VIETNAM_TIME_ZONE = "Asia/Ho_Chi_Minh";
const START_TEXT =
  "Hi. I turn custom emoji into copyable code, and code back into emoji.\n\n" +
  "/encode — send emoji with text, get Telegram HTML.\n" +
  "/decode — send <tg-emoji> HTML, get the emoji message.\n\n" +
  "You can also send only a custom emoji to copy its id, HTML, and MarkdownV2.\n" +
  "Tap the menu button to pick a command.\n" +
  "Need help? Send /help or ask @manhjisme.";
const JSON_HEADERS = { "content-type": "application/json; charset=utf-8" };
const TEXT_HEADERS = { "content-type": "text/plain; charset=utf-8" };
const HTML_HEADERS = {
  "content-type": "text/html; charset=utf-8",
  "cache-control": "public, max-age=86400",
};
const CUSTOM_EMOJI_ID_RE = /^\d{1,128}$/;
const COMMAND_RE = /^\/(\w+)(?:@\w+)?(?:\s|$)/u;
const MESSAGE_KEYS = ["message", "edited_message", "channel_post", "edited_channel_post"];
const TRUE_VALUES = new Set(["1", "true", "yes", "on"]);
const FALSE_VALUES = new Set(["0", "false", "no", "off"]);
const TELEGRAM_LIMIT_RE =
  /text is limited to 1-4096 characters after entities parsing|message is too long/iu;
const dateKeyFormatter = new Intl.DateTimeFormat("en", {
  timeZone: VIETNAM_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

const HELP_TEXT =
  "Pick a command from the menu button:\n\n" +
  "/encode\n" +
  "Emoji and text become Telegram HTML.\n" +
  "Example: /encode Hello, then add your custom emoji.\n\n" +
  "/decode\n" +
  "HTML with <tg-emoji> becomes a premium emoji message.\n" +
  "Example: /decode <tg-emoji emoji-id=\"123\">😀</tg-emoji>\n\n" +
  "Custom emoji only\n" +
  "Send just the emoji. I reply with the same emoji and buttons for Info, the sticker link, Copy ID, HTML, and MarkdownV2.\n\n" +
  "Questions: ask @manhjisme.";

const BOT_COMMANDS = [
  { command: "start", description: "See what this bot can do" },
  { command: "encode", description: "Turn emoji and text into HTML" },
  { command: "decode", description: "Turn HTML back into emoji" },
  { command: "help", description: "Show simple usage examples" },
];
const BOT_COMMANDS_KEY = JSON.stringify({ commands: BOT_COMMANDS });

let cachedWebhookReady = false;
let cachedWebhookPath = "";
let cachedWebhookValue;
let cachedCommandsReady = false;
let cachedCommandsToken = "";
let cachedOriginReady = false;
let cachedWorkerOrigin = "";
let cachedWorkerOriginValue;

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const { pathname } = url;
    const method = request.method;

    if (method === "GET") {
      if (pathname === "/") {
        return textResponse(`tfycmep is running. Telegram should POST updates to ${getWebhookPath(env)}.`);
      }
      if (pathname === "/emoji") {
        return emojiMiniAppResponse();
      }
      if (pathname === "/emoji.json") {
        return emojiJsonResponse(url, env);
      }
      return textResponse("Not found.", 404);
    }

    if (method !== "POST" || pathname !== getWebhookPath(env)) {
      return textResponse(method === "POST" ? "Not found." : "Method not allowed.", method === "POST" ? 404 : 405);
    }

    const secretResponse = verifySecret(request, env);
    if (secretResponse) {
      return secretResponse;
    }

    if (!env.BOT_TOKEN) {
      return textResponse("BOT_TOKEN is not configured.", 500);
    }

    let update;
    try {
      update = await request.json();
    } catch {
      return textResponse("Invalid JSON payload.", 400);
    }

    try {
      const action = await handleUpdate(update, env);
      if (action?.backgroundTask) {
        ctx.waitUntil(
          action.backgroundTask.catch((error) => {
            console.error("Failed to send background Telegram replies", error);
          }),
        );
      }
      ctx?.waitUntil?.(ensureBotCommands(env));
      if (action?.replyPayload) {
        return telegramWebhookResponse(action.replyPayload);
      }
    } catch (error) {
      console.error("Failed to process Telegram update", error);
      return textResponse("Failed to process update.", 500);
    }

    return textResponse("ok");
  },
};

async function handleUpdate(update, env) {
  const message = extractMessage(update);
  if (!message) {
    return null;
  }

  if (isPrivateChatOnly(env) && !isPrivateChat(message)) {
    return null;
  }

  const { text, entities } = messageTextAndEntities(message);
  if (!text) {
    return null;
  }

  const commandName = commandNameOf(text);
  if (
    commandName === "start" ||
    commandName === "help" ||
    commandName === "encode" ||
    commandName === "text" ||
    commandName === "decode" ||
    commandName === "decrypt"
  ) {
    if (!(await canUseReplyQuota(env))) {
      return null;
    }
    if (commandName === "start") {
      return buildReplyAction(message, START_TEXT, env);
    }
    if (commandName === "help") {
      return buildReplyAction(message, HELP_TEXT, env);
    }

    const command = parseCommand(text, entities);
    if (commandName === "decode" || commandName === "decrypt") {
      if (!hasTgEmojiHtml(command.rest)) {
        return buildReplyAction(
          message,
          "Send /decode, then paste HTML that contains <tg-emoji> tags.\n\nExample:\n/decode <tg-emoji emoji-id=\"123\">😀</tg-emoji>",
          env,
        );
      }
      return buildReplyAction(message, command.rest, env, { parseMode: "HTML", preserveTags: true });
    }

    if (!command.rest || extractCustomEmoji(command.rest, command.entities).length === 0) {
      return buildReplyAction(
        message,
        "Send /encode, then add your custom emoji and the text around it.\n\nExample:\n/encode Hello, then add a custom emoji",
        env,
      );
    }
    return buildReplyAction(message, buildReply(command.rest, command.entities), env);
  }

  const customEmoji = extractCustomEmoji(text, entities);
  if (!customEmoji.length && !hasTgEmojiHtml(text)) {
    return null;
  }

  if (!(await canUseReplyQuota(env))) {
    return null;
  }

  if (customEmoji.length && !hasTextOutsideCustomEmoji(text, entities)) {
    const emojiItems = await attachEmojiSets(dedupeEmojiItems(customEmoji), env);
    return buildReplyAction(message, buildEmojiMessageText(emojiItems), env, {
      entities: buildEmojiDetailEntities(text, entities),
      replyMarkup: buildEmojiKeyboard(emojiItems, {
        rawJsonUrl: (item) => emojiRawJsonUrl(env, item.customEmojiId),
      }),
    });
  }

  if (customEmoji.length) {
    return null;
  }

  return buildReplyAction(message, text, env, { parseMode: "HTML", preserveTags: true });
}

async function attachEmojiSets(items, env) {
  const stickers = await fetchCustomEmojiStickers(
    items.map((item) => item.customEmojiId),
    env,
  );
  return items.map((item) => {
    const sticker = stickers.get(item.customEmojiId);
    const setName = String(sticker?.set_name || "");
    return {
      ...item,
      setName,
      stickerUrl: setName ? stickerLink(setName) : "",
    };
  });
}

async function fetchCustomEmojiStickers(customEmojiIds, env) {
  const ids = uniqueEmojiIds(customEmojiIds, 200);
  if (!ids.length || !env.BOT_TOKEN) {
    return new Map();
  }

  const response = await fetch(telegramApiUrl(env, "getCustomEmojiStickers"), {
    method: "POST",
    headers: JSON_HEADERS,
    body: JSON.stringify({ custom_emoji_ids: ids }),
  });
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload?.ok || !Array.isArray(payload.result)) {
    return new Map();
  }

  return new Map(
    payload.result
      .filter((sticker) => sticker?.custom_emoji_id)
      .map((sticker) => [String(sticker.custom_emoji_id), sticker]),
  );
}

function emojiRawJsonUrl(env, customEmojiId) {
  return new URL(`/emoji?id=${encodeURIComponent(customEmojiId)}`, workerOrigin(env)).toString();
}

function workerOrigin(env) {
  const configured = env.WORKER_ORIGIN;
  if (cachedOriginReady && configured === cachedWorkerOriginValue) {
    return cachedWorkerOrigin;
  }
  cachedOriginReady = true;
  cachedWorkerOriginValue = configured;
  cachedWorkerOrigin = String(configured || "").trim() || "https://tfycmep.khamphatestflight.workers.dev";
  return cachedWorkerOrigin;
}

function emojiMiniAppResponse() {
  return new Response(EMOJI_MINI_APP_HTML, {
    status: 200,
    headers: HTML_HEADERS,
  });
}

async function emojiJsonResponse(url, env) {
  const customEmojiId = String(url.searchParams.get("id") || "");
  if (!CUSTOM_EMOJI_ID_RE.test(customEmojiId)) {
    return jsonResponse({ ok: false, description: "Invalid custom emoji id." }, 400);
  }
  if (!env.BOT_TOKEN) {
    return jsonResponse({ ok: false, description: "BOT_TOKEN is not configured." }, 500);
  }

  const response = await fetch(telegramApiUrl(env, "getCustomEmojiStickers"), {
    method: "POST",
    headers: JSON_HEADERS,
    body: JSON.stringify({ custom_emoji_ids: [customEmojiId] }),
  });
  const payload = await response.json().catch(() => null);
  const sticker = payload?.ok ? payload.result?.[0] : null;
  if (!response.ok || !sticker) {
    return jsonResponse({ ok: false, description: "Custom emoji was not found." }, 404);
  }

  return jsonResponse(normalizeSticker(sticker));
}

function normalizeSticker(sticker) {
  const thumbnail = sticker.thumbnail || sticker.thumb || null;
  return {
    file_id: sticker.file_id ?? null,
    file_unique_id: sticker.file_unique_id ?? null,
    type: sticker.type ?? null,
    width: sticker.width ?? null,
    height: sticker.height ?? null,
    is_animated: sticker.is_animated ?? null,
    is_video: sticker.is_video ?? null,
    thumbnail: thumbnail
      ? {
          file_id: thumbnail.file_id ?? null,
          file_unique_id: thumbnail.file_unique_id ?? null,
          width: thumbnail.width ?? null,
          height: thumbnail.height ?? null,
          file_size: thumbnail.file_size ?? null,
        }
      : null,
    emoji: sticker.emoji ?? null,
    set_name: sticker.set_name ?? null,
    premium_animation: sticker.premium_animation ?? null,
    mask_position: sticker.mask_position ?? null,
    custom_emoji_id: sticker.custom_emoji_id ?? null,
    needs_repainting: sticker.needs_repainting ?? null,
    file_size: sticker.file_size ?? null,
    thumb: thumbnail
      ? {
          file_id: thumbnail.file_id ?? null,
          file_unique_id: thumbnail.file_unique_id ?? null,
          file_size: thumbnail.file_size ?? null,
          width: thumbnail.width ?? null,
          height: thumbnail.height ?? null,
        }
      : null,
  };
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: {
      ...JSON_HEADERS,
      "cache-control": "no-store",
    },
  });
}

function buildReplyAction(message, text, env, options = {}) {
  const chunks = splitReply(text, 4096, options);
  if (!chunks.length) {
    return null;
  }

  const [firstChunk, ...remainingChunks] = chunks;
  const replyPayload = buildSendMessagePayload(message, firstChunk, options);

  if (!remainingChunks.length) {
    return { replyPayload };
  }

  const { replyMarkup: _replyMarkup, entities: _entities, ...remainingOptions } = options;
  return {
    replyPayload,
    backgroundTask: sendRemainingReplies(message, remainingChunks, env, remainingOptions),
  };
}

async function sendRemainingReplies(message, chunks, env, options = {}) {
  for (const chunk of chunks) {
    await sendSingleTextReply(buildSendMessagePayload(message, chunk, options), env);
  }
}

function buildSendMessagePayload(message, text, options = {}) {
  const payload = {
    chat_id: message.chat.id,
    text,
    disable_web_page_preview: true,
  };

  if (options.parseMode) {
    payload.parse_mode = options.parseMode;
  }

  if (options.entities) {
    payload.entities = options.entities;
  }

  if (options.replyMarkup) {
    payload.reply_markup = options.replyMarkup;
  }

  if (message.message_thread_id !== undefined) {
    payload.message_thread_id = message.message_thread_id;
  }

  return payload;
}

async function sendSingleTextReply(payload, env) {
  const response = await fetch(telegramApiUrl(env, "sendMessage"), {
    method: "POST",
    headers: JSON_HEADERS,
    body: JSON.stringify(payload),
  });

  if (response.ok) {
    return;
  }

  const details = await response.text();
  if (isTelegramTextLimitError(response.status, details) && payload.text.length > 1) {
    const splitOptions = payload.parse_mode === "HTML" ? { preserveTags: true } : {};
    for (const chunk of splitReply(
      payload.text,
      Math.max(1, Math.floor(payload.text.length / 2)),
      splitOptions,
    )) {
      await sendSingleTextReply({ ...payload, text: chunk }, env);
    }
    return;
  }

  throw new Error(`Telegram sendMessage failed with status=${response.status}: ${details}`);
}

function telegramApiUrl(env, method) {
  return `https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`;
}

async function ensureBotCommands(env) {
  if (!env.BOT_TOKEN || (cachedCommandsReady && cachedCommandsToken === env.BOT_TOKEN)) {
    return;
  }

  cachedCommandsToken = env.BOT_TOKEN;
  cachedCommandsReady = true;
  try {
    const response = await fetch(telegramApiUrl(env, "setMyCommands"), {
      method: "POST",
      headers: JSON_HEADERS,
      body: BOT_COMMANDS_KEY,
    });
    if (!response.ok) {
      cachedCommandsReady = false;
      console.warn(`Unable to update the command menu: ${response.status} ${await response.text()}`);
    }
  } catch (error) {
    cachedCommandsReady = false;
    console.warn("Unable to update the command menu.", error);
  }
}

function verifySecret(request, env) {
  if (!env.TELEGRAM_WEBHOOK_SECRET) {
    return null;
  }

  const received = request.headers.get("X-Telegram-Bot-Api-Secret-Token");
  if (received === env.TELEGRAM_WEBHOOK_SECRET) {
    return null;
  }

  return textResponse("Forbidden.", 403);
}

function getWebhookPath(env) {
  const configured = env.WEBHOOK_PATH;
  if (cachedWebhookReady && configured === cachedWebhookValue) {
    return cachedWebhookPath;
  }
  cachedWebhookReady = true;
  cachedWebhookValue = configured;
  const path = String(configured || DEFAULT_WEBHOOK_PATH);
  cachedWebhookPath = path.startsWith("/") ? path : `/${path}`;
  return cachedWebhookPath;
}

function isPrivateChatOnly(env) {
  return parseBoolean(env.PRIVATE_CHAT_ONLY, DEFAULT_PRIVATE_CHAT_ONLY);
}

function extractMessage(update) {
  for (const key of MESSAGE_KEYS) {
    const candidate = update?.[key];
    if (candidate && typeof candidate === "object") {
      return candidate;
    }
  }

  return null;
}

function messageTextAndEntities(message) {
  if ("text" in message) {
    return {
      text: String(message.text || ""),
      entities: Array.isArray(message.entities) ? message.entities : [],
    };
  }

  if ("caption" in message) {
    return {
      text: String(message.caption || ""),
      entities: Array.isArray(message.caption_entities) ? message.caption_entities : [],
    };
  }

  return {
    text: "",
    entities: [],
  };
}

function isPrivateChat(message) {
  return message?.chat?.type === "private";
}

function commandNameOf(text) {
  return COMMAND_RE.exec(text)?.[1] ?? "";
}

function uniqueEmojiIds(customEmojiIds, limit) {
  const ids = [];
  const seen = new Set();
  for (const rawId of customEmojiIds) {
    const id = String(rawId || "");
    if (seen.has(id) || !CUSTOM_EMOJI_ID_RE.test(id)) {
      continue;
    }
    seen.add(id);
    ids.push(id);
    if (ids.length === limit) {
      break;
    }
  }
  return ids;
}

function parseCommand(text, entities) {
  const match = /^\/\w+(?:@\w+)?(?:\s+|$)/u.exec(text);
  const prefix = match ? match[0] : "";
  const prefixLength = utf16Length(prefix);
  const rest = text.slice(prefix.length);
  const shifted = [];
  for (const entity of entities) {
    const start = Number(entity.offset);
    const end = start + Number(entity.length);
    if (end <= prefixLength) {
      continue;
    }
    const nextStart = Math.max(0, start - prefixLength);
    shifted.push({
      ...entity,
      offset: nextStart,
      length: end - prefixLength - nextStart,
    });
  }
  return { rest, entities: shifted };
}

function buildEmojiDetailEntities(text, entities) {
  const customEmoji = [];
  for (const entity of entities) {
    if (entity?.type === "custom_emoji" && entity.custom_emoji_id) {
      customEmoji.push({
        offset: Number(entity.offset),
        length: Number(entity.length),
        customEmojiId: String(entity.custom_emoji_id),
      });
    }
  }
  customEmoji.sort((left, right) => left.offset - right.offset);

  const units = utf16Units(text);
  const detailEntities = [];
  let unitCursor = 0;
  let replyCursor = 0;
  for (const emoji of customEmoji) {
    if (emoji.offset < unitCursor) {
      continue;
    }

    replyCursor += utf16SliceLength(units, unitCursor, emoji.offset);
    detailEntities.push({
      type: "custom_emoji",
      offset: replyCursor,
      length: emoji.length,
      custom_emoji_id: emoji.customEmojiId,
    });
    replyCursor += emoji.length;
    unitCursor = emoji.offset + emoji.length;
  }

  return detailEntities;
}

function utf16SliceLength(units, start, end) {
  let total = 0;
  const last = Math.min(end, units.length);
  for (let index = Math.max(0, start); index < last; index += 1) {
    total += units[index].length;
  }
  return total;
}

function hasTextOutsideCustomEmoji(text, entities) {
  const ranges = [];
  for (const entity of entities) {
    if (entity?.type !== "custom_emoji") {
      continue;
    }
    ranges.push([Number(entity.offset), Number(entity.offset) + Number(entity.length)]);
  }
  ranges.sort((left, right) => left[0] - right[0]);

  const units = utf16Units(text);
  let cursor = 0;
  for (const [start, end] of ranges) {
    if (start > cursor && units.slice(cursor, start).join("").trim()) {
      return true;
    }
    cursor = Math.max(cursor, end);
  }
  return units.slice(cursor).join("").trim().length > 0;
}

function utf16Units(value) {
  const units = [];
  for (const char of String(value)) {
    const code = char.codePointAt(0);
    if (code > 0xffff) {
      units.push(String.fromCharCode(0xd800 + ((code - 0x10000) >> 10)), String.fromCharCode(0xdc00 + (code & 0x3ff)));
    } else {
      units.push(char);
    }
  }
  return units;
}

function utf16Length(value) {
  let total = 0;
  for (const char of String(value)) {
    total += char.codePointAt(0) > 0xffff ? 2 : 1;
  }
  return total;
}

function isTelegramTextLimitError(status, details) {
  return status === 400 && TELEGRAM_LIMIT_RE.test(String(details));
}

async function canUseReplyQuota(env) {
  const limit = parseNonNegativeInteger(env.DAILY_REQUEST_LIMIT, DEFAULT_DAILY_REQUEST_LIMIT);
  if (limit <= 0 || !env.DAILY_QUOTA_LIMITER) {
    if (limit > 0) {
      console.warn("DAILY_REQUEST_LIMIT is set, but DAILY_QUOTA_LIMITER binding is missing.");
    }
    return true;
  }

  const result = await env.DAILY_QUOTA_LIMITER.getByName(DAILY_QUOTA_OBJECT_NAME).claim(limit);
  if (!result.allowed) {
    console.warn(
      `Daily request limit reached for ${result.dayKey} (${VIETNAM_TIME_ZONE}): ${result.count}/${result.limit}`,
    );
  }
  return result.allowed;
}

function parseBoolean(value, fallback) {
  if (value === undefined || value === null || value === "") {
    return fallback;
  }

  const normalized = String(value).trim().toLowerCase();
  if (TRUE_VALUES.has(normalized)) {
    return true;
  }
  if (FALSE_VALUES.has(normalized)) {
    return false;
  }
  return fallback;
}

function parseNonNegativeInteger(value, fallback) {
  if (value === undefined || value === null || value === "") {
    return fallback;
  }

  const parsed = Number.parseInt(String(value), 10);
  if (!Number.isFinite(parsed) || parsed < 0) {
    return fallback;
  }

  return parsed;
}

function formatDateKeyInTimeZone(date, timeZone) {
  const formatter = timeZone === VIETNAM_TIME_ZONE
    ? dateKeyFormatter
    : new Intl.DateTimeFormat("en", {
        timeZone,
        year: "numeric",
        month: "2-digit",
        day: "2-digit",
      });
  const parts = formatter.formatToParts(date);
  let year = "";
  let month = "";
  let day = "";
  for (const part of parts) {
    if (part.type === "year") {
      year = part.value;
    } else if (part.type === "month") {
      month = part.value;
    } else if (part.type === "day") {
      day = part.value;
    }
  }

  if (!year || !month || !day) {
    throw new Error(`Unable to format date key for time zone ${timeZone}`);
  }

  return `${year}-${month}-${day}`;
}

function telegramWebhookResponse(payload) {
  return new Response(JSON.stringify({ method: "sendMessage", ...payload }), {
    status: 200,
    headers: JSON_HEADERS,
  });
}

function textResponse(body, status = 200) {
  return new Response(body, {
    status,
    headers: TEXT_HEADERS,
  });
}

export class DailyQuotaLimiter extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx;
  }

  async claim(limit) {
    const todayKey = formatDateKeyInTimeZone(new Date(), VIETNAM_TIME_ZONE);
    const stored = await this.ctx.storage.get(["dayKey", "count"]);
    const storedDayKey = String(stored.get("dayKey") || "");
    const current = storedDayKey === todayKey ? Number(stored.get("count") || 0) : 0;

    if (limit > 0 && current >= limit) {
      return {
        allowed: false,
        count: current,
        dayKey: todayKey,
        limit,
      };
    }

    const nextCount = current + 1;
    await this.ctx.storage.put({
      dayKey: todayKey,
      count: nextCount,
    });
    return {
      allowed: true,
      count: nextCount,
      dayKey: todayKey,
      limit,
    };
  }
}
