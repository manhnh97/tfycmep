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
    assert.equal(payload.text, 'Emoji\n😀\nID: 1234567890\nHTML: <tg-emoji emoji-id="1234567890">😀</tg-emoji>\nMDv2: ![😀](tg://emoji?id=1234567890)');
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
        offset: 6,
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
  assert.equal(payload.text, html);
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

test("/decode without tg-emoji HTML asks for markup", async () => {
  const response = await worker.fetch(
    telegramRequest({
      text: "/decode hello",
    }),
    workerEnv,
  );

  assert.equal(response.status, 200);
  const payload = await response.json();
  assert.equal(payload.text, "Send /decode, then paste HTML that contains <tg-emoji> tags.\n\nExample:\n/decode <tg-emoji emoji-id=\"123\">😀</tg-emoji>");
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
      "Turn emoji and text into HTML",
    );
    assert.equal(
      menuCall.body.commands.find((command) => command.command === "decode").description,
      "Turn HTML back into emoji",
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
  assert.match(encodePayload.text, /Send \/encode/);

  const decodeResponse = await worker.fetch(telegramRequest({ text: "Decode" }), workerEnv);
  const decodePayload = await decodeResponse.json();
  assert.match(decodePayload.text, /Send \/decode/);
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
      [
        'Emoji\n😀\nID: 111\nHTML: <tg-emoji emoji-id="111">😀</tg-emoji>\nMDv2: ![😀](tg://emoji?id=111)',
        'Emoji\n😎\nID: 222\nHTML: <tg-emoji emoji-id="222">😎</tg-emoji>\nMDv2: ![😎](tg://emoji?id=222)',
      ],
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
    assert.equal((payload.text.match(/^Emoji$/gm) || []).length, 1);
    assert.deepEqual(
      payload.reply_markup.inline_keyboard.map((row) => row[0].text),
      ["Info", "Copy ID", "HTML"],
    );
  } finally {
    globalThis.fetch = originalFetch;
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
    assert.match(payload.text, /ID: 1234567890/);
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
