import { buildReply, extractCustomEmoji, splitReply } from "./render.js";

const DEFAULT_WEBHOOK_PATH = "/telegram";
const START_TEXT =
  "Send me a Telegram message that includes custom emoji and I will reply with the Telegram HTML version.\n\n" +
  "Use /help for details.\n" +
  "Questions: ask @manhjisme.";
const HELP_TEXT =
  "How to use this bot:\n" +
  "1. Send a message with formatting or custom emoji.\n" +
  "2. The bot replies with the Telegram HTML output.\n\n" +
  "Questions: ask @manhjisme.";

export default {
  async fetch(request, env) {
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
      await handleUpdate(update, env);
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
    return;
  }

  const { text, entities } = messageTextAndEntities(message);
  if (!text) {
    return;
  }

  if (matchesCommand(text, "start")) {
    await sendTextReply(message, START_TEXT, env);
    return;
  }

  if (matchesCommand(text, "help")) {
    await sendTextReply(message, HELP_TEXT, env);
    return;
  }

  if (!extractCustomEmoji(text, entities).length) {
    return;
  }

  for (const chunk of splitReply(buildReply(text, entities))) {
    await sendTextReply(message, chunk, env);
  }
}

async function sendTextReply(message, text, env) {
  const payload = {
    chat_id: message.chat.id,
    text,
    disable_web_page_preview: true,
    allow_sending_without_reply: true,
  };

  if (message.message_id !== undefined) {
    payload.reply_to_message_id = message.message_id;
  }

  if (message.message_thread_id !== undefined) {
    payload.message_thread_id = message.message_thread_id;
  }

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

function matchesCommand(text, command) {
  return new RegExp(`^/${command}(?:@\\w+)?(?:\\s|$)`, "u").test(text);
}

function textResponse(body, status = 200) {
  return new Response(body, {
    status,
    headers: {
      "content-type": "text/plain; charset=utf-8",
    },
  });
}
