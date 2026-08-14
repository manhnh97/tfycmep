import { DurableObject } from "cloudflare:workers";

import { buildReply, extractCustomEmoji, hasTgEmojiHtml, splitReply } from "./render.js";

const DEFAULT_WEBHOOK_PATH = "/telegram";
const DEFAULT_PRIVATE_CHAT_ONLY = true;
const DEFAULT_DAILY_REQUEST_LIMIT = 0;
const DAILY_QUOTA_OBJECT_NAME = "daily-request-limit";
const VIETNAM_TIME_ZONE = "Asia/Ho_Chi_Minh";
const START_TEXT =
  "Send custom emoji to get Telegram HTML, or send <tg-emoji> HTML to get a message with premium emoji.\n\n" +
  "Use /help for details.\n" +
  "Questions: ask @manhjisme.";
const HELP_TEXT =
  "How to use this bot:\n" +
  "1. Send a message with custom/premium emoji. The bot replies with Telegram HTML such as <tg-emoji>.\n" +
  "2. Send HTML that contains <tg-emoji emoji-id=\"...\"> tags. The bot replies with a message that contains premium emoji.\n\n" +
  "Questions: ask @manhjisme.";

export default {
  async fetch(request, env, ctx) {
    const url = new URL(request.url);
    const method = request.method.toUpperCase();
    const webhookPath = getWebhookPath(env);

    if (method === "GET" && url.pathname === "/") {
      return textResponse(`tfycmep is running. Telegram should POST updates to ${webhookPath}.`);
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

  const hasCustomEmoji = extractCustomEmoji(text, entities).length > 0;
  const hasEmojiMarkup = hasTgEmojiHtml(text);
  if (!hasCustomEmoji && !hasEmojiMarkup) {
    return null;
  }

  if (!(await canUseReplyQuota(env))) {
    return null;
  }

  if (hasCustomEmoji) {
    return buildReplyAction(message, buildReply(text, entities), env);
  }

  return buildReplyAction(message, text, env, { parseMode: "HTML", preserveTags: true });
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

  return {
    replyPayload,
    backgroundTask: sendRemainingReplies(message, remainingChunks, env, options),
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
    allow_sending_without_reply: true,
  };

  if (options.parseMode) {
    payload.parse_mode = options.parseMode;
  }

  if (message.message_id !== undefined) {
    payload.reply_to_message_id = message.message_id;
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
