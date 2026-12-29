import test from "node:test";
import assert from "node:assert/strict";

import { buildEmojiDetailEntities, buildEmojiDetailMessage, buildEmojiInfo, buildEmojiKeyboard, buildReply, extractCustomEmoji, hasTelegramHtml, hasTgEmojiHtml, sellerHtml, splitReply } from "../src/render.js";

test("buildReply wraps custom emoji", () => {
  const text = "Hi 😀";
  const entities = [
    {
      type: "custom_emoji",
      offset: 3,
      length: 2,
      custom_emoji_id: "1234567890",
    },
  ];

  assert.equal(buildReply(text, entities), 'Hi <tg-emoji emoji-id="1234567890">😀</tg-emoji>');
});

test("buildReply handles nested entities", () => {
  const text = "abcd";
  const entities = [
    { type: "bold", offset: 0, length: 4 },
    { type: "italic", offset: 1, length: 2 },
  ];

  assert.equal(buildReply(text, entities), "<b>a<i>bc</i>d</b>");
});

test("hasTelegramHtml accepts shop tags and ignores plain text", () => {
  assert.equal(hasTelegramHtml("<b>Welcome</b>"), true);
  assert.equal(hasTelegramHtml('<a href="https://example.com">shop</a>'), true);
  assert.equal(hasTelegramHtml("hello"), false);
  assert.equal(hasTelegramHtml("2 < 3"), false);
});

test("sellerHtml maps long Telegram tags onto the shop tags", () => {
  assert.equal(
    sellerHtml("<strong>Hi</strong> <em>there</em> <del>old</del> <ins>new</ins> <strike>gone</strike>"),
    "<b>Hi</b> <i>there</i> <s>old</s> <u>new</u> <s>gone</s>",
  );
  assert.equal(
    sellerHtml('<span class="tg-spoiler">secret</span>'),
    "<tg-spoiler>secret</tg-spoiler>",
  );
  assert.equal(
    sellerHtml('<span class="other">keep</span>'),
    '<span class="other">keep</span>',
  );
  assert.equal(
    sellerHtml('<tg-emoji emoji-id="123">id</tg-emoji>'),
    '<tg-emoji emoji-id="123">id</tg-emoji>',
  );
  assert.equal(
    sellerHtml('<tg-time unix="1647531900" format="wDT">22:45</tg-time>'),
    '<tg-time unix="1647531900" format="wDT">22:45</tg-time>',
  );
});

test("buildReply covers every HTML formatting entity", () => {
  const cases = [
    [{ type: "bold", offset: 0, length: 4 }, "<b>text</b>"],
    [{ type: "italic", offset: 0, length: 4 }, "<i>text</i>"],
    [{ type: "underline", offset: 0, length: 4 }, "<u>text</u>"],
    [{ type: "strikethrough", offset: 0, length: 4 }, "<s>text</s>"],
    [{ type: "spoiler", offset: 0, length: 4 }, "<tg-spoiler>text</tg-spoiler>"],
    [{ type: "code", offset: 0, length: 4 }, "<code>text</code>"],
    [{ type: "pre", offset: 0, length: 4 }, "<pre><code>text</code></pre>"],
    [
      { type: "pre", offset: 0, length: 4, language: "python" },
      '<pre><code class="language-python">text</code></pre>',
    ],
    [{ type: "blockquote", offset: 0, length: 4 }, "<blockquote>text</blockquote>"],
    [{ type: "expandable_blockquote", offset: 0, length: 4 }, "<blockquote expandable>text</blockquote>"],
    [{ type: "email", offset: 0, length: 4 }, '<a href="mailto:text">text</a>'],
    [{ type: "phone_number", offset: 0, length: 4 }, '<a href="tel:text">text</a>'],
    [{ type: "url", offset: 0, length: 4 }, '<a href="text">text</a>'],
    [{ type: "text_link", offset: 0, length: 4, url: "https://example.com" }, '<a href="https://example.com">text</a>'],
    [
      { type: "text_mention", offset: 0, length: 4, user: { id: 42 } },
      '<a href="tg://user?id=42">text</a>',
    ],
    [
      { type: "custom_emoji", offset: 0, length: 4, custom_emoji_id: "5368324170671202286" },
      '<tg-emoji emoji-id="5368324170671202286">text</tg-emoji>',
    ],
    [
      { type: "date_time", offset: 0, length: 4, unix_time: 1647531900, date_time_format: "wDT" },
      '<tg-time unix="1647531900" format="wDT">text</tg-time>',
    ],
    [
      { type: "date_time", offset: 0, length: 4, unix_time: 1647531900 },
      '<tg-time unix="1647531900">text</tg-time>',
    ],
  ];

  for (const [entity, html] of cases) {
    assert.equal(buildReply("text", [entity]), html);
  }
});

test("buildReply leaves non-formatting entities as plain text", () => {
  for (const type of ["mention", "hashtag", "cashtag", "bot_command", "bank_card_number", "ton_address"]) {
    assert.equal(buildReply("@shop", [{ type, offset: 0, length: 5 }]), "@shop");
  }
  assert.equal(
    buildReply("later", [{ type: "date_time", offset: 0, length: 5, unix_time: "soon", date_time_format: "nope" }]),
    "later",
  );
});

test("hasTelegramHtml recognizes every documented formatting tag", () => {
  for (const sample of [
    "<b>x</b>",
    "<strong>x</strong>",
    "<i>x</i>",
    "<em>x</em>",
    "<u>x</u>",
    "<ins>x</ins>",
    "<s>x</s>",
    "<strike>x</strike>",
    "<del>x</del>",
    '<span class="tg-spoiler">x</span>',
    "<tg-spoiler>x</tg-spoiler>",
    '<a href="https://example.com">x</a>',
    '<tg-emoji emoji-id="1">x</tg-emoji>',
    '<tg-time unix="1">x</tg-time>',
    "<code>x</code>",
    "<pre>x</pre>",
    "<blockquote>x</blockquote>",
    "<blockquote expandable>x</blockquote>",
  ]) {
    assert.equal(hasTelegramHtml(sample), true, sample);
  }
});

test("hasTgEmojiHtml detects premium emoji markup", () => {
  assert.equal(hasTgEmojiHtml('Hi <tg-emoji emoji-id="1234567890">😀</tg-emoji>'), true);
  assert.equal(hasTgEmojiHtml("<tg-emoji emoji-id='1234567890'>😀</tg-emoji>"), true);
  assert.equal(hasTgEmojiHtml("<tg-emoji emoji-id=1234567890>😀</tg-emoji>"), true);
  assert.equal(hasTgEmojiHtml("Hi 😀"), false);
  assert.equal(hasTgEmojiHtml("&lt;tg-emoji emoji-id=\"1234567890\"&gt;😀&lt;/tg-emoji&gt;"), false);
});

test("extractCustomEmoji returns occurrences", () => {
  const text = "Hi 😀";
  const entities = [
    {
      type: "custom_emoji",
      offset: 3,
      length: 2,
      custom_emoji_id: "1234567890",
    },
  ];

  const customEmoji = extractCustomEmoji(text, entities);

  assert.equal(customEmoji.length, 1);
  assert.equal(customEmoji[0].customEmojiId, "1234567890");
  assert.equal(customEmoji[0].text, "😀");
});

test("buildEmojiDetailMessage and keyboard describe one custom emoji", () => {
  const text = "🏦";
  const entities = [
    {
      type: "custom_emoji",
      offset: 0,
      length: 2,
      custom_emoji_id: "5332455502917949981",
    },
  ];
  const items = buildEmojiInfo(text, entities);

  assert.equal(items.length, 1);
  assert.equal(buildEmojiDetailMessage(items), "🏦");
  assert.deepEqual(buildEmojiDetailEntities(items), [
    {
      type: "custom_emoji",
      offset: 0,
      length: 2,
      custom_emoji_id: "5332455502917949981",
    },
  ]);

  const keyboard = buildEmojiKeyboard([{ ...items[0], setName: "FinanceEmoji", stickerUrl: "https://t.me/addemoji/FinanceEmoji" }], {
    rawJsonUrl: (item) => `https://example.com/emoji?id=${item.customEmojiId}`,
  });
  assert.deepEqual(
    keyboard.inline_keyboard.map((row) => row.map((button) => button.text)),
    [["Info", "URL"], ["Copy ID"], ["HTML", "MDv2"]],
  );
  assert.deepEqual(
    keyboard.inline_keyboard.map((row) => row.map((button) => button.style)),
    [["primary", undefined], ["success"], ["success", "success"]],
  );
  assert.deepEqual(keyboard.inline_keyboard[0][0].web_app, {
    url: "https://example.com/emoji?id=5332455502917949981",
  });
  assert.equal(keyboard.inline_keyboard[0][1].url, "https://t.me/addemoji/FinanceEmoji");
  assert.equal(keyboard.inline_keyboard[1][0].copy_text.text, "5332455502917949981");
  assert.equal(
    keyboard.inline_keyboard[2][0].copy_text.text,
    '<tg-emoji emoji-id="5332455502917949981">🏦</tg-emoji>',
  );
  assert.equal(
    keyboard.inline_keyboard[2][1].copy_text.text,
    "![🏦](tg://emoji?id=5332455502917949981)",
  );
});

test("buildEmojiDetailMessage lists every custom emoji", () => {
  const items = buildEmojiInfo("😀😎", [
    { type: "custom_emoji", offset: 0, length: 2, custom_emoji_id: "111" },
    { type: "custom_emoji", offset: 2, length: 2, custom_emoji_id: "222" },
  ]);
  const message = buildEmojiDetailMessage(items);

  assert.equal(message, "😀😎");
  assert.deepEqual(
    buildEmojiDetailEntities(items).map((entity) => entity.custom_emoji_id),
    ["111", "222"],
  );
  assert.deepEqual(
    buildEmojiKeyboard(items).inline_keyboard.map((row) => row.map((button) => button.text)),
    [
      ["Info 1"],
      ["Copy ID 1"],
      ["HTML 1", "MDv2 1"],
      ["Info 2"],
      ["Copy ID 2"],
      ["HTML 2", "MDv2 2"],
    ],
  );
});

test("splitReply keeps short messages intact", () => {
  assert.deepEqual(splitReply("short"), ["short"]);
});

test("splitReply preserves content while respecting the limit", () => {
  const text = "alpha beta\n\ngamma delta\nepsilon zeta";
  const parts = splitReply(text, 12);

  assert.equal(parts.join(""), text);
  assert.ok(parts.every((part) => part.length <= 12));
});

test("splitReply hard-splits long unbroken text", () => {
  const text = "x".repeat(25);
  const parts = splitReply(text, 10);

  assert.deepEqual(parts, ["xxxxxxxxxx", "xxxxxxxxxx", "xxxxx"]);
});

test("splitReply can avoid cutting HTML tags", () => {
  const text =
    'left <tg-emoji emoji-id="1234567890">😀</tg-emoji>\nright <tg-emoji emoji-id="0987654321">😎</tg-emoji>';
  const parts = splitReply(text, 50, { preserveTags: true });

  assert.equal(parts.join(""), text);
  assert.ok(parts.length >= 2);
  assert.ok(
    parts.every(
      (part) => (part.match(/<tg-emoji/g) || []).length === (part.match(/<\/tg-emoji>/g) || []).length,
    ),
  );
});

test("splitReply does not cut inside a tg-emoji longer than the limit", () => {
  const emoji = `<tg-emoji emoji-id="${"9".repeat(40)}">${"e".repeat(80)}</tg-emoji>`;
  assert.ok(emoji.length > 80);
  const text = `${"a".repeat(30)} ${emoji} tail`;
  const parts = splitReply(text, 80, { preserveTags: true });

  assert.equal(parts.join(""), text);
  assert.ok(parts.some((part) => part === emoji));
  assert.ok(parts.filter((part) => part !== emoji).every((part) => part.length <= 80));
  assert.ok(parts.every((part) => !part.includes("<tg-emoji") || part === emoji));
});

test("splitReply does not cut a long anchor tag in half", () => {
  const href = `https://example.com/${"path/".repeat(12)}`;
  const link = `<a href="${href}">shop</a>`;
  assert.ok(link.length > 40);
  const text = `${"word ".repeat(8)}${link} more`;
  const parts = splitReply(text, 40, { preserveTags: true });

  assert.equal(parts.join(""), text);
  assert.ok(parts.every((part) => part.length <= 40 || part === link));
  assert.ok(parts.some((part) => part.includes(link)));
  assert.ok(
    parts.every((part) => {
      const open = (part.match(/<a\b/g) || []).length;
      const close = (part.match(/<\/a>/g) || []).length;
      return open === close && !/<a\b[^>]*$/.test(part) && !/^[^<]*>/.test(part.trim());
    }),
  );
});

test("splitReply sends one protected tag longer than 4096 as plain text", () => {
  const emoji = `<tg-emoji emoji-id="1">${"e".repeat(4100)}</tg-emoji>`;
  const parts = splitReply(`before ${emoji}`, 4096, { preserveTags: true });

  assert.ok(parts.includes(emoji));
  assert.ok(parts.every((part) => part.length <= 4096 || part === emoji));
  assert.equal(parts.join(""), `before ${emoji}`);
});

