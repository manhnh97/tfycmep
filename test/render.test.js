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
    sellerHtml("<strong>Hi</strong> <em>there</em> <del>old</del> <ins>new</ins>"),
    "<b>Hi</b> <i>there</i> <s>old</s> <u>new</u>",
  );
  assert.equal(
    sellerHtml('<tg-emoji emoji-id="123">😀</tg-emoji>'),
    '<tg-emoji emoji-id="123">😀</tg-emoji>',
  );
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
