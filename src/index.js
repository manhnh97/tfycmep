import { DurableObject } from "cloudflare:workers";

import { buildEmojiInfo, buildEmojiKeyboard, buildEmojiMessageText, buildReply, extractCustomEmoji, hasTgEmojiHtml, splitReply, stickerLink } from "./render.js";

const DEFAULT_WEBHOOK_PATH = "/telegram";
const DEFAULT_PRIVATE_CHAT_ONLY = true;
const DEFAULT_DAILY_REQUEST_LIMIT = 0;
const DAILY_QUOTA_OBJECT_NAME = "daily-request-limit";
const VIETNAM_TIME_ZONE = "Asia/Ho_Chi_Minh";
const START_TEXT =
  "Send a custom emoji to get its id, HTML, and MarkdownV2.\n\n" +
  "If the message also has text, use /text to convert the whole message to Telegram HTML.\n\n" +
  "Use /help for details.\n" +
  "Questions: ask @manhjisme.";
const HELP_TEXT =
  "How to use this bot:\n" +
  "1. Send only custom/premium emoji. The bot replies with the emoji and buttons for Info, the sticker link, Copy ID, HTML, and MDv2.\n" +
  "2. Send /text with custom/premium emoji and other text. The bot replies with Telegram HTML such as <tg-emoji>.\n" +
  "3. Send HTML that contains <tg-emoji emoji-id=\"...\"> tags. The bot replies with a message that contains premium emoji.\n\n" +
  "Questions: ask @manhjisme.";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const method = request.method.toUpperCase();
    const webhookPath = getWebhookPath(env);

    if (method === "GET" && url.pathname === "/") {
      return textResponse(`tfycmep is running. Telegram should POST updates to ${webhookPath}.`);
    }

    if (method === "GET" && url.pathname === "/emoji") {
      return emojiMiniAppResponse();
    }

    if (method === "GET" && url.pathname === "/emoji.json") {
      return emojiJsonResponse(url, env);
    }

    if (url.pathname !== webhookPath) {
      return textResponse("Not found.", 404);
    }

    if (method !== "POST") {
      return textResponse("Method not allowed.", 405);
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

  if (matchesCommand(text, "start")) {
    if (!(await canUseReplyQuota(env))) {
      return null;
    }
    return buildReplyAction(message, START_TEXT, env);
  }

  if (matchesCommand(text, "help")) {
    if (!(await canUseReplyQuota(env))) {
      return null;
    }
    return buildReplyAction(message, HELP_TEXT, env);
  }

  if (matchesCommand(text, "text")) {
    const command = parseCommand(text, entities);
    if (!command.rest || extractCustomEmoji(command.rest, command.entities).length === 0) {
      if (!(await canUseReplyQuota(env))) {
        return null;
      }
      return buildReplyAction(message, "Send /text followed by custom emoji and text.", env);
    }
    if (!(await canUseReplyQuota(env))) {
      return null;
    }
    return buildReplyAction(message, buildReply(command.rest, command.entities), env);
  }

  const hasCustomEmoji = extractCustomEmoji(text, entities).length > 0;
  const hasEmojiMarkup = hasTgEmojiHtml(text);
  if (!hasCustomEmoji && !hasEmojiMarkup) {
    return null;
  }

  if (!(await canUseReplyQuota(env))) {
    return null;
  }

  if (hasCustomEmoji && !hasTextOutsideCustomEmoji(text, entities)) {
    const emojiItems = await attachEmojiSets(buildEmojiInfo(text, entities), env);
    return buildReplyAction(message, buildEmojiMessageText(emojiItems), env, {
      entities: buildEmojiDetailEntities(text, entities),
      replyMarkup: buildEmojiKeyboard(emojiItems, {
        rawJsonUrl: (item) => emojiRawJsonUrl(env, item.customEmojiId),
      }),
    });
  }

  if (hasCustomEmoji) {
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
  const ids = [...new Set(customEmojiIds.map((id) => String(id || "")).filter((id) => /^\d{1,128}$/.test(id)))];
  if (!ids.length || !env.BOT_TOKEN) {
    return new Map();
  }

  const response = await fetch(telegramApiUrl(env, "getCustomEmojiStickers"), {
    method: "POST",
    headers: {
      "content-type": "application/json; charset=utf-8",
    },
    body: JSON.stringify({ custom_emoji_ids: ids.slice(0, 200) }),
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
  const configured = String(env.WORKER_ORIGIN || "").trim();
  return configured || "https://tfycmep.khamphatestflight.workers.dev";
}

function emojiMiniAppResponse() {
  return new Response(EMOJI_MINI_APP_HTML, {
    status: 200,
    headers: {
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

async function emojiJsonResponse(url, env) {
  const customEmojiId = String(url.searchParams.get("id") || "");
  if (!/^\d{1,128}$/.test(customEmojiId)) {
    return jsonResponse({ ok: false, description: "Invalid custom emoji id." }, 400);
  }
  if (!env.BOT_TOKEN) {
    return jsonResponse({ ok: false, description: "BOT_TOKEN is not configured." }, 500);
  }

  const response = await fetch(telegramApiUrl(env, "getCustomEmojiStickers"), {
    method: "POST",
    headers: {
      "content-type": "application/json; charset=utf-8",
    },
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
      "content-type": "application/json; charset=utf-8",
      "cache-control": "no-store",
    },
  });
}

const EMOJI_MINI_APP_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Info</title>
  <script src="https://telegram.org/js/telegram-web-app.js"></script>
  <style>
    :root {
      color-scheme: dark;
      --bg: var(--tg-theme-secondary-bg-color, #17212b);
      --card: var(--tg-theme-bg-color, #0e1621);
      --text: var(--tg-theme-text-color, #f5f7fb);
      --muted: var(--tg-theme-hint-color, #8b9bb0);
      --button: var(--tg-theme-button-color, #2ea6ff);
      --button-text: var(--tg-theme-button-text-color, #ffffff);
      --key: #7dd3fc;
      --string: #86efac;
      --number: #fca5a5;
      --literal: #c4b5fd;
    }
    * { box-sizing: border-box; }
    body { margin: 0; background: var(--bg); color: var(--text); font: 15px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
    main { display: flex; flex-direction: column; gap: 12px; min-height: 100vh; padding: 16px; }
    header { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
    h1 { margin: 0; font-size: 18px; }
    p { margin: 2px 0 0; color: var(--muted); font-size: 13px; }
    button { border: 0; border-radius: 12px; background: var(--button); color: var(--button-text); font: 600 15px/1 inherit; padding: 12px 16px; }
    button:disabled { opacity: 0.55; }
    pre { flex: 1; overflow: auto; margin: 0; padding: 16px; border-radius: 16px; background: var(--card); color: var(--text); font: 13px/1.55 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; white-space: pre; }
    .key { color: var(--key); }
    .string { color: var(--string); }
    .number { color: var(--number); }
    .literal { color: var(--literal); }
  </style>
</head>
<body>
  <main>
    <header>
      <div>
        <h1>Emoji info</h1>
        <p id="status">Loading JSON...</p>
      </div>
      <button id="copy" type="button" disabled>Copy JSON</button>
    </header>
    <pre id="json"></pre>
  </main>
  <script>
    const output = document.querySelector("#json");
    const button = document.querySelector("#copy");
    const status = document.querySelector("#status");
    const telegram = window.Telegram?.WebApp;
    const id = new URLSearchParams(location.search).get("id") || "";
    let raw = "";

    telegram?.ready();
    telegram?.expand();

    button.addEventListener("click", async () => {
      if (!raw) return;
      let copied = false;
      if (navigator.clipboard?.writeText) {
        try {
          await navigator.clipboard.writeText(raw);
          copied = true;
        } catch {}
      }
      if (!copied) {
        const area = document.createElement("textarea");
        area.value = raw;
        area.setAttribute("readonly", "");
        area.style.position = "fixed";
        area.style.opacity = "0";
        document.body.append(area);
        area.select();
        copied = document.execCommand("copy");
        area.remove();
      }
      button.textContent = copied ? "Copied" : "Copy failed";
      status.textContent = copied ? "JSON copied" : "Could not copy JSON";
      if (copied) telegram?.HapticFeedback?.notificationOccurred("success");
    });

    function escapeHtml(value) {
      return String(value).replace(/[&<>]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[char]);
    }

    function highlight(value) {
      return escapeHtml(value).replace(/("(?:\\\\.|[^"\\\\])*")\\s*:|("(?:\\\\.|[^"\\\\])*")|\\b(true|false|null)\\b|-?\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?/g, (token, key, string, literal) => {
        if (key) return '<span class="key">' + key + "</span>:";
        if (string) return '<span class="string">' + string + "</span>";
        if (literal) return '<span class="literal">' + literal + "</span>";
        return '<span class="number">' + token + "</span>";
      });
    }

    fetch("/emoji.json?id=" + encodeURIComponent(id))
      .then(async (response) => {
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.description || "Failed to load JSON.");
        raw = JSON.stringify(payload, null, 2);
        output.innerHTML = highlight(raw);
        button.disabled = false;
        status.textContent = "Tap a value or copy the full JSON";
      })
      .catch((error) => {
        output.textContent = error.message;
        status.textContent = "Could not load JSON";
      });

    output.addEventListener("click", (event) => {
      const token = event.target.closest(".string, .number, .literal");
      if (!token || !navigator.clipboard?.writeText) return;
      const value = token.classList.contains("string") ? JSON.parse(token.textContent) : token.textContent;
      navigator.clipboard.writeText(String(value)).then(() => {
        status.textContent = "Copied value";
      }).catch(() => {});
    });
  </script>
</body>
</html>`;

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
    headers: {
      "content-type": "application/json; charset=utf-8",
    },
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
  const configured = String(env.WEBHOOK_PATH || DEFAULT_WEBHOOK_PATH);
  return configured.startsWith("/") ? configured : `/${configured}`;
}

function isPrivateChatOnly(env) {
  return parseBoolean(env.PRIVATE_CHAT_ONLY, DEFAULT_PRIVATE_CHAT_ONLY);
}

function extractMessage(update) {
  for (const key of ["message", "edited_message", "channel_post", "edited_channel_post"]) {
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

function matchesCommand(text, command) {
  return new RegExp(`^/${command}(?:@\\w+)?(?:\\s|$)`, "u").test(text);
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
  const customEmoji = entities
    .filter((entity) => entity?.type === "custom_emoji" && entity.custom_emoji_id)
    .map((entity) => ({
      offset: Number(entity.offset),
      length: Number(entity.length),
      customEmojiId: String(entity.custom_emoji_id),
    }))
    .sort((left, right) => left.offset - right.offset);

  const detailEntities = [];
  let sourceCursor = 0;
  let replyCursor = 0;
  for (const emoji of customEmoji) {
    if (emoji.offset < sourceCursor) {
      continue;
    }

    replyCursor += utf16Length(text.slice(utf16OffsetToIndex(text, sourceCursor), utf16OffsetToIndex(text, emoji.offset)));
    detailEntities.push({
      type: "custom_emoji",
      offset: replyCursor,
      length: emoji.length,
      custom_emoji_id: emoji.customEmojiId,
    });
    replyCursor += emoji.length;
    sourceCursor = emoji.offset + emoji.length;
  }

  return detailEntities;
}

function utf16OffsetToIndex(text, offset) {
  const units = utf16Units(text);
  return units.slice(0, offset).join("").length;
}

function hasTextOutsideCustomEmoji(text, entities) {
  const ranges = entities
    .filter((entity) => entity?.type === "custom_emoji")
    .map((entity) => [Number(entity.offset), Number(entity.offset) + Number(entity.length)])
    .sort((left, right) => left[0] - right[0]);
  const units = utf16Units(text);
  let cursor = 0;
  let outside = "";
  for (const [start, end] of ranges) {
    if (start > cursor) {
      outside += units.slice(cursor, start).join("");
    }
    cursor = Math.max(cursor, end);
  }
  outside += units.slice(cursor).join("");
  return outside.trim().length > 0;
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
  return [...String(value)].reduce((total, char) => total + (char.codePointAt(0) > 0xffff ? 2 : 1), 0);
}

function isTelegramTextLimitError(status, details) {
  if (status !== 400) {
    return false;
  }

  return /text is limited to 1-4096 characters after entities parsing|message is too long/iu.test(
    String(details),
  );
}

async function canUseReplyQuota(env) {
  const limit = parseNonNegativeInteger(env.DAILY_REQUEST_LIMIT, DEFAULT_DAILY_REQUEST_LIMIT);
  if (limit <= 0) {
    return true;
  }

  if (!env.DAILY_QUOTA_LIMITER) {
    console.warn("DAILY_REQUEST_LIMIT is set, but DAILY_QUOTA_LIMITER binding is missing.");
    return true;
  }

  const dayKey = formatDateKeyInTimeZone(new Date(), VIETNAM_TIME_ZONE);
  const stub = env.DAILY_QUOTA_LIMITER.getByName(DAILY_QUOTA_OBJECT_NAME);
  const result = await stub.claim(limit);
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
  if (["1", "true", "yes", "on"].includes(normalized)) {
    return true;
  }
  if (["0", "false", "no", "off"].includes(normalized)) {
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
  const formatter = new Intl.DateTimeFormat("en", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  });
  const parts = formatter.formatToParts(date);
  const year = parts.find((part) => part.type === "year")?.value;
  const month = parts.find((part) => part.type === "month")?.value;
  const day = parts.find((part) => part.type === "day")?.value;

  if (!year || !month || !day) {
    throw new Error(`Unable to format date key for time zone ${timeZone}`);
  }

  return `${year}-${month}-${day}`;
}

function telegramWebhookResponse(payload) {
  return new Response(JSON.stringify({ method: "sendMessage", ...payload }), {
    status: 200,
    headers: {
      "content-type": "application/json; charset=utf-8",
    },
  });
}

function textResponse(body, status = 200) {
  return new Response(body, {
    status,
    headers: {
      "content-type": "text/plain; charset=utf-8",
    },
  });
}

export class DailyQuotaLimiter extends DurableObject {
  constructor(ctx, env) {
    super(ctx, env);
    this.ctx = ctx;
  }

  async claim(limit) {
    const todayKey = formatDateKeyInTimeZone(new Date(), VIETNAM_TIME_ZONE);
    const storedDayKey = String((await this.ctx.storage.get("dayKey")) || "");
    let current = Number((await this.ctx.storage.get("count")) || 0);

    if (storedDayKey !== todayKey) {
      current = 0;
      await this.ctx.storage.put("dayKey", todayKey);
      await this.ctx.storage.put("count", current);
    }

    if (limit > 0 && current >= limit) {
      return {
        allowed: false,
        count: current,
        dayKey: todayKey,
        limit,
      };
    }

    const nextCount = current + 1;
    await this.ctx.storage.put("dayKey", todayKey);
    await this.ctx.storage.put("count", nextCount);
    return {
      allowed: true,
      count: nextCount,
      dayKey: todayKey,
      limit,
    };
  }
}
