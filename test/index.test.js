import test from "node:test";
import assert from "node:assert/strict";

import worker, { DailyQuotaLimiter } from "../src/index.js";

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

  globalThis.fetch = async (url, options = {}) => {
    const payload = JSON.parse(String(options.body ?? "{}"));
    if (!String(url).includes("/sendMessage")) {
      return new Response(JSON.stringify({ ok: true, result: true }), {
        status: 200,
        headers: {
          "content-type": "application/json; charset=utf-8",
        },
      });
    }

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

test("/decode renders tg-emoji HTML as a premium emoji message", async () => {
  const html =
    '<tg-emoji emoji-id="5231287565440549014">👅</tg-emoji> <strong>Welcome đồng chí</strong>\n' +
    '<blockquote><strong><em>Quick order - Instant delivery</em></strong></blockquote>';
  const response = await worker.fetch(
    telegramRequest({
      text: `/decode ${html}`,
      entities: [
        {
          type: "bot_command",
          offset: 0,
          length: 7,
        },
      ],
    }),
    workerEnv,
  );

  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.method, "sendMessage");
  assert.equal(
    payload.text,
    '<tg-emoji emoji-id="5231287565440549014">👅</tg-emoji> <b>Welcome đồng chí</b>\n' +
      "<blockquote><b><i>Quick order - Instant delivery</i></b></blockquote>",
  );
  assert.equal(payload.parse_mode, "HTML");
  assert.equal(payload.reply_markup, undefined);
});

test("/decrypt is an alias for /decode", async () => {
  const html = '<tg-emoji emoji-id="5231287565440549014">👅</tg-emoji>';
  const response = await worker.fetch(
    telegramRequest({
      text: `/decrypt ${html}`,
    }),
    workerEnv,
  );

  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.text, html);
  assert.equal(payload.parse_mode, "HTML");
});

test("/decode renders shop HTML even without a custom emoji", async () => {
  const html = "<b>Welcome</b>\n<blockquote>Quick order</blockquote>";
  const response = await worker.fetch(
    telegramRequest({
      text: `/decode ${html}`,
      entities: [{ type: "bot_command", offset: 0, length: 7 }],
    }),
    workerEnv,
  );

  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.text, html);
  assert.equal(payload.parse_mode, "HTML");
});

test("/decode maps long tags onto the tags the shop inserts", async () => {
  const response = await worker.fetch(
    telegramRequest({
      text: "/decode <strong>Welcome</strong> <em>now</em>",
      entities: [{ type: "bot_command", offset: 0, length: 7 }],
    }),
    workerEnv,
  );

  const payload = await response.json();
  assert.equal(payload.text, "<b>Welcome</b> <i>now</i>");
  assert.equal(payload.parse_mode, "HTML");
});

test("/decode without HTML asks for markup", async () => {
  const response = await worker.fetch(
    telegramRequest({
      text: "/decode hello",
    }),
    workerEnv,
  );

  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.text, "Paste the Telegram HTML after /decode. Custom emoji is optional.\n\nExample:\n/decode <b>Welcome</b>\n/decode <tg-emoji emoji-id=\"123\">😀</tg-emoji>");
  assert.equal(payload.parse_mode, undefined);
});

test("the first update registers encode and decode in the command menu", async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  const pending = [];

  globalThis.fetch = async (url, options = {}) => {
    calls.push({
      url: String(url),
      body: JSON.parse(String(options.body ?? "{}")),
    });
    return new Response(JSON.stringify({ ok: true, result: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    const response = await worker.fetch(
      telegramRequest({
        text: "/start",
      }),
      {
        ...workerEnv,
        BOT_TOKEN: "menu-token",
      },
      {
        waitUntil(promise) {
          pending.push(promise);
        },
      },
    );

    await Promise.all(pending);

    assert.equal(response.status, 200);
    const payload = await response.json();
    assert.match(payload.text, /\/encode/);
    assert.match(payload.text, /\/decode/);
    assert.match(payload.text, /Encode or Decode/i);

    const menuCall = calls.find((call) => call.url.endsWith("/setMyCommands"));
    assert.ok(menuCall);
    assert.deepEqual(
      menuCall.body.commands.map((command) => command.command),
      ["start", "encode", "decode", "help"],
    );
    assert.equal(
      menuCall.body.commands.find((command) => command.command === "encode").description,
      "Turn a message into Telegram HTML",
    );
    assert.equal(
      menuCall.body.commands.find((command) => command.command === "decode").description,
      "Render Telegram HTML as a message",
    );
    assert.deepEqual(payload.reply_markup, {
      keyboard: [[{ text: "Encode" }, { text: "Decode" }]],
      resize_keyboard: true,
      is_persistent: true,
    });
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("/start and /help explain encode and decode in plain language", async () => {
  const startResponse = await worker.fetch(telegramRequest({ text: "/start" }), workerEnv);
  const startPayload = await startResponse.json();
  assert.match(startPayload.text, /\/encode/);
  assert.match(startPayload.text, /\/decode/);
  assert.match(startPayload.text, /Encode or Decode/i);
  assert.deepEqual(startPayload.reply_markup.keyboard, [[{ text: "Encode" }, { text: "Decode" }]]);

  const helpResponse = await worker.fetch(telegramRequest({ text: "/help" }), workerEnv);
  const helpPayload = await helpResponse.json();
  assert.match(helpPayload.text, /Tap Encode or Decode below/);
  assert.match(helpPayload.text, /\/encode/);
  assert.match(helpPayload.text, /\/decode/);
  assert.match(helpPayload.text, /Example: \/decode/);
  assert.deepEqual(helpPayload.reply_markup.keyboard, [[{ text: "Encode" }, { text: "Decode" }]]);
});

test("Encode and Decode keyboard buttons show the command prompts", async () => {
  const encodeResponse = await worker.fetch(telegramRequest({ text: "Encode" }), workerEnv);
  const encodePayload = await encodeResponse.json();
  assert.match(encodePayload.text, /Send \/encode with the formatted message/);

  const decodeResponse = await worker.fetch(telegramRequest({ text: "Decode" }), workerEnv);
  const decodePayload = await decodeResponse.json();
  assert.match(decodePayload.text, /Paste the Telegram HTML after \/decode/);
});

test("/start omits a personal contact when SUPPORT_CONTACT is unset", async () => {
  const response = await worker.fetch(telegramRequest({ text: "/start" }), workerEnv);
  const payload = await response.json();
  assert.equal(response.status, 200);
  assert.doesNotMatch(payload.text, /@\w+/);
  assert.match(payload.text, /Need help\? Send \/help\./);
  assert.doesNotMatch(payload.text, / or ask /);
});

test("/start names a valid SUPPORT_CONTACT", async () => {
  const response = await worker.fetch(telegramRequest({ text: "/start" }), {
    ...workerEnv,
    SUPPORT_CONTACT: "@manhjisme",
  });
  const payload = await response.json();
  assert.equal(response.status, 200);
  assert.match(payload.text, /Need help\? Send \/help or ask @manhjisme\./);
  assert.equal(payload.parse_mode, undefined);

  const helpResponse = await worker.fetch(telegramRequest({ text: "/help" }), {
    ...workerEnv,
    SUPPORT_CONTACT: "https://t.me/manhjisme",
  });
  const helpPayload = await helpResponse.json();
  assert.match(helpPayload.text, /Questions: ask https:\/\/t\.me\/manhjisme\./);
});

test("an invalid SUPPORT_CONTACT is ignored", async () => {
  const response = await worker.fetch(telegramRequest({ text: "/start" }), {
    ...workerEnv,
    SUPPORT_CONTACT: "<b>@not a contact</b>",
  });
  const payload = await response.json();
  assert.equal(response.status, 200);
  assert.doesNotMatch(payload.text, /not a contact/);
  assert.doesNotMatch(payload.text, / or ask /);
  assert.match(payload.text, /Need help\? Send \/help\./);
});

test("an invalid QUOTA_TIME_ZONE still lets the bot reply", async () => {
  const stored = new Map();
  const limiter = new DailyQuotaLimiter(
    {
      storage: {
        async get(keys) {
          const result = new Map();
          for (const key of keys) {
            if (stored.has(key)) {
              result.set(key, stored.get(key));
            }
          }
          return result;
        },
        async put(entries) {
          for (const [key, value] of Object.entries(entries)) {
            stored.set(key, value);
          }
        },
      },
    },
    {},
  );
  const env = {
    ...workerEnv,
    DAILY_REQUEST_LIMIT: "10000",
    QUOTA_TIME_ZONE: "Not/A_Zone",
    DAILY_QUOTA_LIMITER: {
      getByName() {
        return limiter;
      },
    },
  };

  const response = await worker.fetch(telegramRequest({ text: "/start" }), env);
  const payload = await response.json();
  assert.equal(response.status, 200);
  assert.match(payload.text, /\/encode/);
  assert.match(stored.get("dayKey"), /^\d{4}-\d{2}-\d{2}$/);
});

test("/encode converts formatted text with no custom emoji", async () => {
  const response = await worker.fetch(
    telegramRequest({
      text: "/encode Welcome",
      entities: [
        { type: "bot_command", offset: 0, length: 7 },
        { type: "bold", offset: 8, length: 7 },
      ],
    }),
    workerEnv,
  );

  const payload = await response.json();
  assert.equal(payload.text, "<b>Welcome</b>");
  assert.equal(payload.parse_mode, undefined);
});

test("/encode converts custom emoji and surrounding text to Telegram HTML", async () => {
  const response = await worker.fetch(
    telegramRequest({
      text: "/encode Hi 😀",
      entities: [
        {
          type: "bot_command",
          offset: 0,
          length: 7,
        },
        {
          type: "custom_emoji",
          offset: 11,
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

test("/text is an alias for /encode", async () => {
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

test("a message with several custom emoji returns one reply per emoji", async () => {
  const originalFetch = globalThis.fetch;
  const requestedIds = [];
  const sentMessages = [];
  const pending = [];
  globalThis.fetch = async (url, options = {}) => {
    const payload = JSON.parse(String(options.body ?? "{}"));
    if (String(url).includes("/getCustomEmojiStickers")) {
      requestedIds.push(...payload.custom_emoji_ids);
      return new Response(
        JSON.stringify({
          ok: true,
          result: [
            { custom_emoji_id: "111", set_name: "SetA" },
            { custom_emoji_id: "222", set_name: "SetB" },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }

    if (String(url).includes("/setMyCommands")) {
      return new Response(JSON.stringify({ ok: true, result: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    sentMessages.push(payload);
    return new Response(JSON.stringify({ ok: true, result: { message_id: sentMessages.length } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    const response = await worker.fetch(
      telegramRequest({
        text: "Hi 😀 and 😎",
        entities: [
          { type: "custom_emoji", offset: 3, length: 2, custom_emoji_id: "111" },
          { type: "custom_emoji", offset: 10, length: 2, custom_emoji_id: "222" },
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
    const firstPayload = await response.json();
    const replies = [firstPayload, ...sentMessages];
    assert.deepEqual(
      replies.map((payload) => payload.text),
      ["😀", "😎"],
    );
    assert.deepEqual(
      replies.map((payload) => payload.entities.map((entity) => entity.custom_emoji_id)),
      [["111"], ["222"]],
    );
    assert.deepEqual(
      replies.map((payload) => payload.reply_markup.inline_keyboard.map((row) => row.map((button) => button.text))),
      [
        [["Info", "URL"], ["Copy ID"], ["HTML", "MDv2"]],
        [["Info", "URL"], ["Copy ID"], ["HTML", "MDv2"]],
      ],
    );
    assert.equal(replies[0].reply_markup.inline_keyboard[0][1].url, "https://t.me/addemoji/SetA");
    assert.equal(replies[1].reply_markup.inline_keyboard[0][1].url, "https://t.me/addemoji/SetB");
    assert.deepEqual(requestedIds, ["111", "222"]);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("flooded emoji replies wait for Telegram and then retry", async () => {
  const originalFetch = globalThis.fetch;
  const originalSetTimeout = globalThis.setTimeout;
  const delays = [];
  let sendAttempts = 0;
  globalThis.setTimeout = (callback, milliseconds, ...args) => {
    delays.push(milliseconds);
    return originalSetTimeout(callback, 0, ...args);
  };
  globalThis.fetch = async (url) => {
    if (!String(url).includes("/sendMessage")) {
      return new Response(JSON.stringify({ ok: true, result: true }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }

    sendAttempts += 1;
    if (sendAttempts === 1) {
      return new Response(
        JSON.stringify({
          ok: false,
          error_code: 429,
          description: "Too Many Requests: retry after 2",
          parameters: { retry_after: 2 },
        }),
        {
          status: 429,
          headers: { "content-type": "application/json", "retry-after": "2" },
        },
      );
    }

    return new Response(JSON.stringify({ ok: true, result: { message_id: 2 } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    const pending = [];
    const response = await worker.fetch(
      telegramRequest({
        text: "😀😎",
        entities: [
          { type: "custom_emoji", offset: 0, length: 2, custom_emoji_id: "111" },
          { type: "custom_emoji", offset: 2, length: 2, custom_emoji_id: "222" },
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
    assert.equal(sendAttempts, 2);
    assert.ok(delays.includes(2000));
    assert.ok(delays.some((milliseconds) => milliseconds >= 1000 && milliseconds < 2000));
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.setTimeout = originalSetTimeout;
  }
});

test("repeated custom emoji are listed once", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ ok: true, result: [] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });

  try {
    const response = await worker.fetch(
      telegramRequest({
        text: "😀😀",
        entities: [
          { type: "custom_emoji", offset: 0, length: 2, custom_emoji_id: "111" },
          { type: "custom_emoji", offset: 2, length: 2, custom_emoji_id: "111" },
        ],
      }),
      workerEnv,
    );

    const payload = await response.json();
    assert.equal(payload.text, "😀");
    assert.deepEqual(
      payload.reply_markup.inline_keyboard.map((row) => row[0].text),
      ["Info", "Copy ID", "HTML"],
    );
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test("a message with more than 20 custom emoji is capped", async () => {
  const originalFetch = globalThis.fetch;
  const originalSetTimeout = globalThis.setTimeout;
  const sentTexts = [];
  const pending = [];
  globalThis.setTimeout = (callback, milliseconds, ...args) => originalSetTimeout(callback, 0, ...args);
  globalThis.fetch = async (url, options = {}) => {
    const payload = JSON.parse(String(options.body ?? "{}"));
    if (String(url).includes("/sendMessage")) {
      sentTexts.push(payload.text);
    }
    return new Response(JSON.stringify({ ok: true, result: payload.custom_emoji_ids ? [] : true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    const entities = Array.from({ length: 21 }, (_, index) => ({
      type: "custom_emoji",
      offset: index * 2,
      length: 2,
      custom_emoji_id: String(1000 + index),
    }));
    const response = await worker.fetch(
      telegramRequest({
        text: "😀".repeat(21),
        entities,
      }),
      workerEnv,
      {
        waitUntil(promise) {
          pending.push(promise);
        },
      },
    );

    await Promise.all(pending);
    const firstPayload = await response.json();
    const replies = [firstPayload.text, ...sentTexts];
    assert.equal(replies.filter((text) => text === "😀").length, 20);
    assert.match(replies.at(-1), /stopped after 20 emoji/);
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.setTimeout = originalSetTimeout;
  }
});

test("a custom emoji whose HTML is longer than 256 characters is sent in full as plain text", async () => {
  const originalFetch = globalThis.fetch;
  const originalSetTimeout = globalThis.setTimeout;
  const sentMessages = [];
  const pending = [];
  const longId = "9".repeat(240);
  globalThis.setTimeout = (callback, milliseconds, ...args) => originalSetTimeout(callback, 0, ...args);
  globalThis.fetch = async (url, options = {}) => {
    const payload = JSON.parse(String(options.body ?? "{}"));
    if (String(url).includes("/sendMessage")) {
      sentMessages.push(payload);
    }
    return new Response(JSON.stringify({ ok: true, result: payload.custom_emoji_ids ? [] : { message_id: 1 } }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  try {
    const response = await worker.fetch(
      telegramRequest({
        text: "��",
        entities: [{ type: "custom_emoji", offset: 0, length: 2, custom_emoji_id: longId }],
      }),
      workerEnv,
      {
        waitUntil(promise) {
          pending.push(promise);
        },
      },
    );

    await Promise.all(pending);
    const first = await response.json();
    const html = `<tg-emoji emoji-id="${longId}">��</tg-emoji>`;
    const markdown = `![��](tg://emoji?id=${longId})`;
    assert.ok(html.length > 256);
    assert.ok(markdown.length > 256);
    const buttons = first.reply_markup.inline_keyboard.flat();
    assert.deepEqual(
      buttons.map((button) => button.text),
      ["Info", "Copy ID"],
    );
    assert.equal(buttons.find((button) => button.text === "Copy ID").copy_text.text, longId);
    assert.ok(buttons.every((button) => !button.copy_text || button.copy_text.text.length <= 256));
    assert.ok(!JSON.stringify(first.reply_markup).includes(html.slice(0, 80)));
    const copies = sentMessages.filter((payload) => payload.parse_mode === undefined && payload.reply_markup === undefined);
    assert.deepEqual(
      copies.map((payload) => payload.text),
      [html, markdown],
    );
  } finally {
    globalThis.fetch = originalFetch;
    globalThis.setTimeout = originalSetTimeout;
  }
});

test("custom emoji mixed with pasted tg-emoji HTML still lists the custom emoji", async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () =>
    new Response(JSON.stringify({ ok: true, result: [] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });

  try {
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

    const payload = await response.json();
    assert.equal(payload.text, "😀");
    assert.equal(payload.parse_mode, undefined);
  } finally {
    globalThis.fetch = originalFetch;
  }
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
