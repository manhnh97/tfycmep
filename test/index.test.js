import test from "node:test";
import assert from "node:assert/strict";

import worker from "../src/index.js";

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
    const text = `\u{1F600}${"a".repeat(2500)}`;
    const request = new Request("https://example.com/telegram", {
      method: "POST",
      headers: {
        "content-type": "application/json; charset=utf-8",
      },
      body: JSON.stringify({
        message: {
          message_id: 1,
          chat: { id: 123 },
          text,
          entities: [
            {
              type: "custom_emoji",
              offset: 0,
              length: 2,
              custom_emoji_id: "1234567890",
            },
          ],
        },
      }),
    });

    const response = await worker.fetch(request, {
      BOT_TOKEN: "test-token",
      WEBHOOK_PATH: "/telegram",
    });

    assert.equal(response.status, 200);
    assert.ok(sentTexts.length >= 3);
    assert.ok(sentTexts[0].length > 1000);
    assert.ok(sentTexts.slice(1).every((chunk) => chunk.length <= 1000));
  } finally {
    globalThis.fetch = originalFetch;
  }
});
