import test from "node:test";
import assert from "node:assert/strict";

import { buildEmojiInfo, buildEmojiKeyboard, buildEmojiMessageText, buildReply, extractCustomEmoji, hasTgEmojiHtml, splitReply } from "../src/render.js";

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

  assert.equal(buildReply(text, entities), "<strong>a<em>bc</em>d</strong>");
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

test("buildEmojiDetailText and keyboard describe one custom emoji", () => {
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
  assert.equal(buildEmojiMessageText(items), "🏦");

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
