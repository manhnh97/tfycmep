import { DurableObject } from "cloudflare:workers";

import { EMOJI_MINI_APP_HTML } from "./emoji-app.js";
import { buildEmojiDetailEntities, buildEmojiDetailMessage, buildEmojiKeyboard, buildReply, dedupeEmojiItems, emojiCopyMessages, extractCustomEmoji, hasTelegramHtml, hasTgEmojiHtml, sellerHtml, splitReply, stickerLink } from "./render.js";

const DEFAULT_WEBHOOK_PATH = "/telegram";
const DEFAULT_PRIVATE_CHAT_ONLY = true;
const DEFAULT_DAILY_REQUEST_LIMIT = 0;
const MAX_EMOJI_REPLIES = 20;
const TELEGRAM_CHAT_INTERVAL_MS = 1100;
const MAX_RETRY_AFTER_SECONDS = 30;
const MAX_FLOOD_RETRIES = 3;
const DAILY_QUOTA_OBJECT_NAME = "daily-request-limit";
const DEFAULT_QUOTA_TIME_ZONE = "UTC";
const TELEGRAM_USERNAME_RE = /^@[A-Za-z][A-Za-z0-9_]{4,31}$/;
const SUPPORT_URL_RE = /^https?:\/\/(?:t\.me|telegram\.me)\/[A-Za-z0-9_]{5,32}\/?$/i;
const START_TEXT =
  "Hi. I turn a Telegram message into HTML, and HTML back into a message.\n\n" +
  "/encode — send a formatted message, get <b>, <tg-emoji>, and the other Telegram HTML tags.\n" +
  "/decode — paste that HTML, including a message with no custom emoji, and see it rendered.\n\n" +
  "You can also send one or more custom emoji to get each emoji's id, HTML, and MarkdownV2.\n" +
  "Tap Encode or Decode below, or use the menu button.\n" +
  "Need help? Send /help.";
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
const dateKeyFormatters = new Map();

const HELP_TEXT =
  "Tap Encode or Decode below:\n\n" +
  "/encode\n" +
  "A formatted Telegram message becomes Telegram HTML: <b>, <i>, <u>, <s>, <code>, <tg-emoji>.\n" +
  "Example: /encode Hello, then add bold text or a custom emoji.\n\n" +
  "/decode\n" +
  "Telegram HTML is rendered as a message. A <tg-emoji> tag is optional.\n" +
  "Example: /decode <b>Welcome</b>\n\n" +
  "Custom emoji\n" +
  "Send one custom emoji, or a message that contains several. I reply to each emoji in order with its own buttons for Info, the sticker link, Copy ID, HTML, and MarkdownV2. I answer up to 20 emoji from one message.";

const BOT_COMMANDS = [
  { command: "start", description: "See what this bot can do" },
  { command: "encode", description: "Turn a message into Telegram HTML" },
  { command: "decode", description: "Render Telegram HTML as a message" },
  { command: "help", description: "Show simple usage examples" },
];
const COMMAND_KEYBOARD = {
  keyboard: [[{ text: "Encode" }, { text: "Decode" }]],
  resize_keyboard: true,
  is_persistent: true,
};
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
  const menuCommand = menuCommandName(text);
  if (
    commandName === "start" ||
    commandName === "help" ||
    commandName === "encode" ||
    commandName === "text" ||
    commandName === "decode" ||
    commandName === "decrypt" ||
    menuCommand
  ) {
    if (!(await canUseReplyQuota(env))) {
      return null;
    }
    if (commandName === "start" || commandName === "help") {
      return buildReplyAction(message, commandText(commandName, env), env, {
        replyMarkup: COMMAND_KEYBOARD,
      });
    }

    const command = menuCommand
      ? { rest: "", entities: [] }
      : parseCommand(text, entities);
    const selectedCommand = menuCommand || commandName;
    if (selectedCommand === "decode" || selectedCommand === "decrypt") {
      const html = sellerHtml(command.rest).trim();
      if (!hasTelegramHtml(html)) {
        return buildReplyAction(
          message,
          "Paste the Telegram HTML after /decode. Custom emoji is optional.\n\nExample:\n/decode <b>Welcome</b>\n/decode <tg-emoji emoji-id=\"123\">😀</tg-emoji>",
          env,
        );
      }
      return buildReplyAction(message, html, env, { parseMode: "HTML", preserveTags: true });
    }

    if (!command.rest.trim()) {
      return buildReplyAction(
        message,
        "Send /encode with the formatted message. Bold, italic, links, and custom emoji all become Telegram HTML.\n\nExample:\n/encode Hello, then add bold text or a custom emoji",
        env,
      );
    }
    return buildReplyAction(message, sellerHtml(buildReply(command.rest, command.entities)), env);
  }

  const customEmoji = extractCustomEmoji(text, entities);
  if (!customEmoji.length && !hasTgEmojiHtml(text)) {
    return null;
  }

  if (!(await canUseReplyQuota(env))) {
    return null;
  }

  if (customEmoji.length) {
    const emojiItems = await attachEmojiSets(dedupeEmojiItems(customEmoji), env);
    const limitedItems = emojiItems.slice(0, MAX_EMOJI_REPLIES);
    return buildEmojiSequenceAction(message, limitedItems, env, emojiItems.length - limitedItems.length);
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

function buildEmojiSequenceAction(message, items, env, skippedCount = 0) {
  const replies = items.flatMap((item) => [
    {
      text: buildEmojiDetailMessage([item]),
      options: {
        entities: buildEmojiDetailEntities([item]),
        replyMarkup: buildEmojiKeyboard([item], {
          rawJsonUrl: (emoji) => emojiRawJsonUrl(env, emoji.customEmojiId),
        }),
      },
    },
    ...emojiCopyMessages(item).map((text) => ({ text, options: {} })),
  ]);
  if (skippedCount > 0) {
    replies.push({
      text: `I stopped after ${MAX_EMOJI_REPLIES} emoji so Telegram is not flooded. Send the remaining emoji in another message.`,
      options: {},
    });
  }
  const [firstReply, ...remainingReplies] = replies;
  if (!remainingReplies.length) {
    return buildReplyAction(message, firstReply.text, env, firstReply.options);
  }

  return {
    ...buildReplyAction(message, firstReply.text, env, firstReply.options),
    backgroundTask: sendEmojiReplies(message, remainingReplies, env),
  };
}

async function sendEmojiReplies(message, replies, env) {
  for (const reply of replies) {
    await waitForTelegramSend(message.chat.id);
    await sendSingleTextReply(buildSendMessagePayload(message, reply.text, reply.options), env);
  }
}

function buildReplyAction(message, text, env, options = {}) {
  const chunks = splitReply(text, 4096, options);
  if (!chunks.length) {
    return null;
  }

  const [firstChunk, ...remainingChunks] = chunks;
  const replyPayload = buildSendMessagePayload(message, firstChunk, chunkOptions(firstChunk, options));

  if (!remainingChunks.length) {
    return { replyPayload };
  }

  const { replyMarkup: _replyMarkup, entities: _entities, ...remainingOptions } = options;
  return {
    replyPayload,
    backgroundTask: sendRemainingReplies(message, remainingChunks, env, remainingOptions),
  };
}

function chunkOptions(chunk, options) {
  if (chunk.length <= 4096 || !options.parseMode) {
    return options;
  }
  const { parseMode: _parseMode, preserveTags: _preserveTags, ...plain } = options;
  return plain;
}

async function sendRemainingReplies(message, chunks, env, options = {}) {
  for (const chunk of chunks) {
    await waitForTelegramSend(message.chat.id);
    await sendSingleTextReply(buildSendMessagePayload(message, chunk, chunkOptions(chunk, options)), env);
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

async function sendSingleTextReply(payload, env, attempt = 0) {
  const response = await fetch(telegramApiUrl(env, "sendMessage"), {
    method: "POST",
    headers: JSON_HEADERS,
    body: JSON.stringify(payload),
  });

  if (response.ok) {
    return;
  }

  const details = await response.text();
  const retryAfter = retryAfterSeconds(response, details);
  if (retryAfter > 0 && attempt < MAX_FLOOD_RETRIES) {
    await delay(retryAfter * 1000);
    return sendSingleTextReply(payload, env, attempt + 1);
  }

  if (isTelegramTextLimitError(response.status, details) && payload.text.length > 1) {
    const splitOptions = payload.parse_mode === "HTML" ? { preserveTags: true } : {};
    const chunks = splitReply(
      payload.text,
      Math.max(1, Math.floor(payload.text.length / 2)),
      splitOptions,
    );
    if (chunks.length === 1 && chunks[0] === payload.text) {
      throw new Error(`Telegram sendMessage failed with status=${response.status}: ${details}`);
    }
    for (const chunk of chunks) {
      await waitForTelegramSend(payload.chat_id);
      const chunkPayload = { ...payload, text: chunk };
      if (chunk.length > 4096) {
        delete chunkPayload.parse_mode;
      }
      await sendSingleTextReply(chunkPayload, env);
    }
    return;
  }

  throw new Error(`Telegram sendMessage failed with status=${response.status}: ${details}`);
}

const nextTelegramSendAt = new Map();

async function waitForTelegramSend(chatId) {
  const chatKey = String(chatId);
  const now = Date.now();
  const chatReadyAt = nextTelegramSendAt.get(chatKey) || 0;
  const globalReadyAt = nextTelegramSendAt.get("*") || 0;
  const readyAt = Math.max(chatReadyAt, globalReadyAt, now);
  nextTelegramSendAt.set(chatKey, readyAt + TELEGRAM_CHAT_INTERVAL_MS);
  nextTelegramSendAt.set("*", readyAt + Math.ceil(1000 / 25));
  pruneTelegramSendTimes(now);
  if (readyAt > now) {
    await delay(readyAt - now);
  }
}

function pruneTelegramSendTimes(now) {
  if (nextTelegramSendAt.size <= 1000) {
    return;
  }
  for (const [key, readyAt] of nextTelegramSendAt) {
    if (readyAt <= now) {
      nextTelegramSendAt.delete(key);
    }
  }
}

function retryAfterSeconds(response, details) {
  const header = Number(response.headers.get("retry-after"));
  let seconds = Number.isFinite(header) ? header : 0;
  if (!seconds) {
    try {
      seconds = Number(JSON.parse(details)?.parameters?.retry_after) || 0;
    } catch {
      seconds = 0;
    }
  }
  if (!Number.isFinite(seconds) || seconds <= 0) {
    return 0;
  }
  return Math.min(Math.ceil(seconds), MAX_RETRY_AFTER_SECONDS);
}

function delay(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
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

function menuCommandName(text) {
  const label = String(text || "").trim().toLowerCase();
  if (label === "encode") {
    return "encode";
  }
  if (label === "decode") {
    return "decode";
  }
  return "";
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

  const timeZone = quotaTimeZone(env);
  const result = await env.DAILY_QUOTA_LIMITER.getByName(DAILY_QUOTA_OBJECT_NAME).claim(limit, timeZone);
  if (!result.allowed) {
    console.warn(
      `Daily request limit reached for ${result.dayKey} (${timeZone}): ${result.count}/${result.limit}`,
    );
  }
  return result.allowed;
}

function commandText(commandName, env) {
  const base = commandName === "start" ? START_TEXT : HELP_TEXT;
  const contact = supportContact(env);
  if (!contact) {
    return base;
  }
  const line = commandName === "start" ? `Need help? Send /help or ask ${contact}.` : `Questions: ask ${contact}.`;
  if (commandName === "start") {
    return base.replace("Need help? Send /help.", line);
  }
  return `${base}\n\n${line}`;
}

function supportContact(env) {
  const value = String(env.SUPPORT_CONTACT ?? "").trim();
  if (TELEGRAM_USERNAME_RE.test(value) || SUPPORT_URL_RE.test(value)) {
    return value;
  }
  return "";
}

function quotaTimeZone(env) {
  const value = String(env.QUOTA_TIME_ZONE || "").trim();
  if (!value) {
    return DEFAULT_QUOTA_TIME_ZONE;
  }
  try {
    new Intl.DateTimeFormat("en", { timeZone: value });
    return value;
  } catch {
    return DEFAULT_QUOTA_TIME_ZONE;
  }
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
  let formatter = dateKeyFormatters.get(timeZone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat("en", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    });
    dateKeyFormatters.set(timeZone, formatter);
  }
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

  async claim(limit, timeZone = DEFAULT_QUOTA_TIME_ZONE) {
    const todayKey = formatDateKeyInTimeZone(new Date(), timeZone || DEFAULT_QUOTA_TIME_ZONE);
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
