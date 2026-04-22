import test from "node:test";
import assert from "node:assert/strict";

import { buildReply, extractCustomEmoji, splitReply } from "../src/render.js";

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
