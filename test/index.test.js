import test from "node:test";
import assert from "node:assert/strict";

import worker from "../src/index.js";

function telegramRequest(message) {
  return new Request("https://example.com/telegram", {
    method: "POST",
    headers: {
      "content-type": "application/json; charset=utf-8",
    },
    body: JSON.stringify({
      message: {
        message_id: 1,
        chat: { id: 123, type: "private" },
        ...message,
      },
    }),
  });
}

const workerEnv = {
  BOT_TOKEN: "test-token",
  WEBHOOK_PATH: "/telegram",
};

test("worker retries long Telegram replies with smaller chunks", async () => {
  const originalFetch = globalThis.fetch;
  const sentTexts = [];

  globalThis.fetch = async (_url, options = {}) => {
    const payload = JSON.parse(String(options.body ?? "{}"));
    sentTexts.push(payload.text);

    if (payload.text.length > 1000) {
      return new Response(
        JSON.stringify({
          ok: false,
          error_code: 400,
          description: "Bad Request: text is limited to 1-4096 characters after entities parsing",
        }),
        {
          status: 400,
          headers: {
            "content-type": "application/json; charset=utf-8",
          },
        },
      );
    }

    return new Response(JSON.stringify({ ok: true, result: { message_id: sentTexts.length } }), {
      status: 200,
      headers: {
        "content-type": "application/json; charset=utf-8",
      },
    });
  };

  try {
    const text = `<tg-emoji emoji-id="1234567890">😀</tg-emoji>${"a".repeat(6000)}`;
    const pending = [];
    const response = await worker.fetch(
      telegramRequest({
        text,
      }),
      workerEnv,
      {
        waitUntil(promise) {
          pending.push(promise);
        },
      },
    );

    await Promise.all(pending);

    assert.equal(response.status, 200);
    assert.ok(sentTexts.some((chunk) => chunk.length > 1000));
    assert.ok(sentTexts.filter((chunk) => chunk.length <= 1000).length >= 2);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("case 1 sends emoji details when the message is only custom emoji", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(
      JSON.stringify({
        ok: true,
        result: [{ custom_emoji_id: "1234567890", set_name: "FinanceEmoji" }],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );

  try {
    const response = await worker.fetch(
      telegramRequest({
        text: "😀",
        entities: [
          {
            type: "custom_emoji",
            offset: 0,
            length: 2,
            custom_emoji_id: "1234567890",
          },
        ],
      }),
      workerEnv,
    );

    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.equal(payload.method, "sendMessage");
    assert.equal(payload.text, "😀");
    assert.equal(payload.parse_mode, undefined);
    assert.deepEqual(
      payload.reply_markup.inline_keyboard.map((row) => row.map((button) => button.text)),
      [["Info", "URL"], ["Copy ID"], ["HTML", "MDv2"]],
    );
    assert.deepEqual(
      payload.reply_markup.inline_keyboard.map((row) => row.map((button) => button.style)),
      [["primary", undefined], ["success"], ["success", "success"]],
    );
    assert.deepEqual(payload.reply_markup.inline_keyboard[0][0].web_app, {
      url: "https://tfycmep.khamphatestflight.workers.dev/emoji?id=1234567890",
    });
    assert.equal(payload.reply_markup.inline_keyboard[0][1].url, "https://t.me/addemoji/FinanceEmoji");
    assert.equal(payload.reply_markup.inline_keyboard[1][0].copy_text.text, "1234567890");
    assert.deepEqual(payload.entities, [
      {
        type: "custom_emoji",
        offset: 0,
        length: 2,
        custom_emoji_id: "1234567890",
      },
    ]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("case 2 converts tg-emoji HTML into a premium emoji message", async () => {
  const html = 'Hi <tg-emoji emoji-id="1234567890">😀</tg-emoji>';
  const response = await worker.fetch(
    telegramRequest({
      text: html,
    }),
    workerEnv,
  );

  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.method, "sendMessage");
  assert.equal(payload.text, html);
  assert.equal(payload.parse_mode, "HTML");
});

test("/text converts custom emoji and surrounding text to Telegram HTML", async () => {
  const response = await worker.fetch(
    telegramRequest({
      text: "/text Hi 😀",
      entities: [
        {
          type: "bot_command",
          offset: 0,
          length: 5,
        },
        {
          type: "custom_emoji",
          offset: 9,
          length: 2,
          custom_emoji_id: "1234567890",
        },
      ],
    }),
    workerEnv,
  );

  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.method, "sendMessage");
  assert.equal(payload.text, 'Hi <tg-emoji emoji-id="1234567890">😀</tg-emoji>');
  assert.equal(payload.parse_mode, undefined);
  assert.equal(payload.reply_markup, undefined);
});

test("emoji mini app returns sticker JSON and a copy button", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (url) => {
    assert.equal(String(url), "https://api.telegram.org/bottest-token/getCustomEmojiStickers");
    return new Response(
      JSON.stringify({
        ok: true,
        result: [
          {
            file_id: "file",
            file_unique_id: "unique",
            type: "custom_emoji",
            width: 512,
            height: 512,
            is_animated: true,
            is_video: false,
            emoji: "🏦",
            set_name: "FinanceEmoji",
            custom_emoji_id: "5332455502917949981",
            file_size: 7539,
            thumbnail: {
              file_id: "thumb",
              file_unique_id: "thumb-unique",
              width: 128,
              height: 128,
              file_size: 2278,
            },
          },
        ],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  };

  try {
    const page = await worker.fetch(new Request("https://example.com/emoji?id=5332455502917949981"), workerEnv);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Copy JSON/);

    const response = await worker.fetch(
      new Request("https://example.com/emoji.json?id=5332455502917949981"),
      workerEnv,
    );
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), {
      file_id: "file",
      file_unique_id: "unique",
      type: "custom_emoji",
      width: 512,
      height: 512,
      is_animated: true,
      is_video: false,
      thumbnail: {
        file_id: "thumb",
        file_unique_id: "thumb-unique",
        width: 128,
        height: 128,
        file_size: 2278,
      },
      emoji: "🏦",
      set_name: "FinanceEmoji",
      premium_animation: null,
      mask_position: null,
      custom_emoji_id: "5332455502917949981",
      needs_repainting: null,
      file_size: 7539,
      thumb: {
        file_id: "thumb",
        file_unique_id: "thumb-unique",
        file_size: 2278,
        width: 128,
        height: 128,
      },
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("custom emoji mixed with text is ignored unless /text is used", async () => {
  const response = await worker.fetch(
    telegramRequest({
      text: "Hi 😀",
      entities: [
        {
          type: "custom_emoji",
          offset: 3,
          length: 2,
          custom_emoji_id: "1234567890",
        },
      ],
    }),
    workerEnv,
  );

  assert.equal(response.status, 200);
  assert.equal(await response.text(), "ok");
});

test("custom emoji mixed with pasted tg-emoji HTML is ignored unless /text is used", async () => {
  const response = await worker.fetch(
    telegramRequest({
      text: 'Hi 😀 <tg-emoji emoji-id="111">😎</tg-emoji>',
      entities: [
        {
          type: "custom_emoji",
          offset: 3,
          length: 2,
          custom_emoji_id: "1234567890",
        },
      ],
    }),
    workerEnv,
  );

  assert.equal(response.status, 200);
  assert.equal(await response.text(), "ok");
});

test("messages without custom emoji or tg-emoji HTML are ignored", async () => {
  const response = await worker.fetch(
    telegramRequest({
      text: "Hi 😀",
    }),
    workerEnv,
  );

  assert.equal(response.status, 200);
  assert.equal(await response.text(), "ok");
});
