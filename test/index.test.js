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
    const text = `\u{1F600}${"a".repeat(6000)}`;
    const pending = [];
    const response = await worker.fetch(
      telegramRequest({
        text,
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

test("case 1 converts custom emoji to tg-emoji HTML", async () => {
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
  const payload = await response.json();
  assert.equal(payload.method, "sendMessage");
  assert.equal(payload.text, 'Hi <tg-emoji emoji-id="1234567890">😀</tg-emoji>');
  assert.equal(payload.parse_mode, undefined);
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

test("custom emoji takes priority over pasted tg-emoji HTML", async () => {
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
  const payload = await response.json();
  assert.equal(payload.parse_mode, undefined);
  assert.match(payload.text, /<tg-emoji emoji-id="1234567890">/);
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
