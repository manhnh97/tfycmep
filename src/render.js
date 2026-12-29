const SELLER_TAG = {
  strong: "b",
  em: "i",
  ins: "u",
  strike: "s",
  del: "s",
};

// Official tags only: https://core.telegram.org/bots/api#html-style
// Kept dependency-free so the Worker stays a small, long-lived renderer.
const TELEGRAM_HTML_TAG =
  /<\/?(?:b|strong|i|em|u|ins|s|strike|del|span|tg-spoiler|a|tg-emoji|tg-time|code|pre|blockquote)\b/i;

/** True when the text already contains a tag the shop composer accepts. */
export function hasTelegramHtml(text) {
  return TELEGRAM_HTML_TAG.test(String(text || ""));
}

const SPOILER_SPAN =
  /<span\b([^>]*?)\bclass\s*=\s*(?:"tg-spoiler"|'tg-spoiler')[^>]*>([\s\S]*?)<\/span>/gi;

/** Map Telegram's long tags onto the short tags the seller dashboard inserts. */
export function sellerHtml(html) {
  return String(html || "")
    .replace(SPOILER_SPAN, "<tg-spoiler>$2</tg-spoiler>")
    .replace(/<\/?([a-z]+)(\s[^>]*)?>/gi, (tag, name, attrs = "") => {
      const lower = name.toLowerCase();
      const mapped = SELLER_TAG[lower] || lower;
      return tag.startsWith("</") ? `</${mapped}>` : `<${mapped}${attrs}>`;
    });
}

const ESCAPE_MAP = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&#39;",
};

export function entitiesToHtml(text, entities = []) {
  if (!text) {
    return "";
  }

  if (!entities.length) {
    return escapeHtml(text);
  }

  const insertAt = [];
  for (const [index, entity] of entities.entries()) {
    const delimiter = delimiterFor(entity, text);
    if (!delimiter) {
      continue;
    }

    const start = Number(entity.offset);
    const end = start + Number(entity.length);
    insertAt.push([start, index, delimiter[0]]);
    insertAt.push([end, -index, delimiter[1]]);
  }

  if (!insertAt.length) {
    return escapeHtml(text);
  }

  insertAt.sort((left, right) => left[0] - right[0] || left[1] - right[1]);
  const parts = [];
  let cursor = 0;
  for (const [offset, , token] of insertAt) {
    if (offset > cursor) {
      parts.push(escapeHtml(text.slice(cursor, offset)));
      cursor = offset;
    }
    parts.push(token);
  }

  if (cursor < text.length) {
    parts.push(escapeHtml(text.slice(cursor)));
  }

  return parts.join("");
}

const TG_EMOJI_HTML_RE = /<tg-emoji\b[^>]*\bemoji-id\s*=\s*(["']?)\d+\1[^>]*>/iu;

export function hasTgEmojiHtml(text) {
  return TG_EMOJI_HTML_RE.test(String(text || ""));
}

export function extractCustomEmoji(text, entities = []) {
  if (!text || !entities.length) {
    return [];
  }

  const results = [];
  for (const entity of entities) {
    if (entity?.type !== "custom_emoji") {
      continue;
    }

    const start = Number(entity.offset);
    const end = start + Number(entity.length);
    const emojiText = text.slice(start, end);
    const customEmojiId = String(entity.custom_emoji_id ?? "");
    results.push({
      customEmojiId,
      text: emojiText,
    });
  }

  return results;
}

export function buildReply(text, entities = []) {
  return entitiesToHtml(text, entities);
}

export function buildEmojiInfo(text, entities = []) {
  const items = dedupeEmojiItems(extractCustomEmoji(text, entities));
  return items.length ? items : null;
}

export function dedupeEmojiItems(customEmoji) {
  const seen = new Set();
  const items = [];
  for (const emoji of customEmoji) {
    const id = String(emoji.customEmojiId || "");
    const alt = String(emoji.text || "");
    const key = `${id}\0${alt}`;
    if (!id || seen.has(key)) {
      continue;
    }
    seen.add(key);
    items.push(emojiFormats(id, alt));
  }
  return items;
}

export function emojiFormats(customEmojiId, altText = "") {
  const id = String(customEmojiId || "");
  const alt = String(altText || "");
  const html = `<tg-emoji emoji-id="${escapeHtml(id)}">${escapeHtml(alt)}</tg-emoji>`;
  return {
    customEmojiId: id,
    text: alt,
    html,
    markdownV2: `![${escapeMarkdownV2(alt)}](tg://emoji?id=${escapeMarkdownV2(id)})`,
    setName: "",
    stickerUrl: "",
    info: {
      custom_emoji_id: id,
      alt,
      html,
    },
  };
}

function escapeMarkdownV2(value) {
  return String(value).replace(/[_*[\]()~`>#+\-=|{}.!\\]/g, "\\$&");
}

export function stickerLink(setName) {
  return `https://t.me/addemoji/${encodeURIComponent(String(setName || ""))}`;
}

export function buildEmojiDetailMessage(items) {
  return items.map((item) => item.text || item.customEmojiId).join("");
}

export function buildEmojiDetailEntities(items) {
  const entities = [];
  let cursor = 0;
  for (const item of items) {
    const emoji = item.text || item.customEmojiId;
    if (item.text) {
      entities.push({
        type: "custom_emoji",
        offset: cursor,
        length: utf16Length(emoji),
        custom_emoji_id: item.customEmojiId,
      });
    }
    cursor += utf16Length(emoji);
  }
  return entities;
}

function utf16Length(value) {
  let total = 0;
  for (const char of String(value)) {
    total += char.codePointAt(0) > 0xffff ? 2 : 1;
  }
  return total;
}

export function buildEmojiKeyboard(items, options = {}) {
  const rawJsonUrl = typeof options.rawJsonUrl === "function" ? options.rawJsonUrl : () => "";
  return {
    inline_keyboard: items.flatMap((item, index) => {
      const suffix = items.length > 1 ? ` ${index + 1}` : "";
      return [
        [
          { text: `Info${suffix}`, web_app: { url: rawJsonUrl(item) }, style: "primary" },
          ...(item.setName ? [{ text: `URL${suffix}`, url: item.stickerUrl }] : []),
        ],
        [{ text: `Copy ID${suffix}`, copy_text: { text: clipCopyText(item.customEmojiId) }, style: "success" }],
        [
          { text: `HTML${suffix}`, copy_text: { text: clipCopyText(item.html) }, style: "success" },
          { text: `MDv2${suffix}`, copy_text: { text: clipCopyText(item.markdownV2) }, style: "success" },
        ],
      ];
    }),
  };
}

function clipCopyText(value) {
  const text = String(value || "");
  return text.length <= 256 ? text : text.slice(0, 256);
}

export function splitReply(text, limit = 4096, options = {}) {
  if (text.length <= limit) {
    return [text];
  }

  const parts = [];
  const protectedRanges = options.preserveTags ? protectedHtmlRanges(text) : null;
  let start = 0;
  while (text.length - start > limit) {
    const boundary = findSplitBoundary(text, start, start + limit, protectedRanges);
    parts.push(text.slice(start, boundary));
    start = boundary;
  }

  if (start < text.length) {
    parts.push(text.slice(start));
  }

  return parts;
}

function findSplitBoundary(text, start, end, protectedRanges) {
  const candidate = text.slice(start, end);
  const limit = end - start;
  const lowerCandidate = protectedRanges ? candidate.toLowerCase() : "";

  for (const delimiter of ["\n\n", "\n", " "]) {
    const boundary = lastSafeDelimiter(candidate, delimiter, protectedRanges, start);
    if (boundary > 0) {
      return start + boundary;
    }
  }

  if (protectedRanges) {
    const lastClosedEmoji = lowerCandidate.lastIndexOf("</tg-emoji>");
    if (lastClosedEmoji >= 0 && !offsetInRanges(protectedRanges, start + lastClosedEmoji + "</tg-emoji>".length)) {
      return start + lastClosedEmoji + "</tg-emoji>".length;
    }

    const lastSafeTagEnd = lastTagEnd(candidate, protectedRanges, start);
    if (lastSafeTagEnd > 0) {
      return start + lastSafeTagEnd;
    }

    const lastOpenTag = candidate.lastIndexOf("<");
    if (lastOpenTag > 0 && !offsetInRanges(protectedRanges, start + lastOpenTag)) {
      return start + lastOpenTag;
    }
  }

  return end;
}

function lastTagEnd(candidate, protectedRanges, start) {
  let searchUntil = candidate.length;
  while (searchUntil > 0) {
    const index = candidate.lastIndexOf(">", searchUntil - 1);
    if (index < 0) {
      return -1;
    }
    const boundary = index + 1;
    if (!offsetInRanges(protectedRanges, start + boundary)) {
      return boundary;
    }
    searchUntil = index;
  }
  return -1;
}

function lastSafeDelimiter(candidate, delimiter, protectedRanges, start) {
  let searchUntil = candidate.length;
  while (searchUntil > 0) {
    const index = candidate.lastIndexOf(delimiter, searchUntil - 1);
    if (index <= 0) {
      return -1;
    }

    const boundary = index + delimiter.length;
    if (!protectedRanges || !offsetInRanges(protectedRanges, start + boundary)) {
      return boundary;
    }

    searchUntil = index;
  }

  return -1;
}

function protectedHtmlRanges(text) {
  const ranges = [];
  const lower = text.toLowerCase();
  let cursor = 0;
  while (cursor < lower.length) {
    const open = lower.indexOf("<tg-emoji", cursor);
    if (open < 0) {
      break;
    }
    const close = lower.indexOf("</tg-emoji>", open);
    const end = close < 0 ? text.length : close + "</tg-emoji>".length;
    let tagCursor = open;
    while (tagCursor < end) {
      const tagStart = text.indexOf("<", tagCursor);
      if (tagStart < 0 || tagStart >= end) {
        break;
      }
      const tagEnd = text.indexOf(">", tagStart + 1);
      if (tagEnd < 0 || tagEnd >= end) {
        ranges.push([tagStart, end]);
        break;
      }
      ranges.push([tagStart, tagEnd + 1]);
      tagCursor = tagEnd + 1;
    }
    ranges.push([open, end]);
    cursor = end;
  }

  ranges.sort((left, right) => left[0] - right[0] || right[1] - left[1]);
  return ranges;
}

function offsetInRanges(ranges, offset) {
  for (const [start, end] of ranges) {
    if (offset <= start) {
      return false;
    }
    if (offset < end) {
      return true;
    }
  }
  return false;
}

function delimiterFor(entity, text) {
  const entityType = entity?.type;

  if (entityType === "bold") {
    return ["<b>", "</b>"];
  }
  if (entityType === "italic") {
    return ["<i>", "</i>"];
  }
  if (entityType === "underline") {
    return ["<u>", "</u>"];
  }
  if (entityType === "strikethrough") {
    return ["<s>", "</s>"];
  }
  if (entityType === "spoiler") {
    return ["<tg-spoiler>", "</tg-spoiler>"];
  }
  if (entityType === "code") {
    return ["<code>", "</code>"];
  }
  if (entityType === "blockquote") {
    return ["<blockquote>", "</blockquote>"];
  }
  if (entityType === "expandable_blockquote") {
    return ["<blockquote expandable>", "</blockquote>"];
  }
  if (entityType === "pre") {
    if (entity.language) {
      return [`<pre><code class="language-${escapeHtml(String(entity.language))}">`, "</code></pre>"];
    }
    return ["<pre><code>", "</code></pre>"];
  }
  if (entityType === "email") {
    const entityValue = entityText(text, entity);
    return [`<a href="mailto:${escapeHtml(entityValue)}">`, "</a>"];
  }
  if (entityType === "phone_number") {
    const entityValue = entityText(text, entity);
    return [`<a href="tel:${escapeHtml(entityValue)}">`, "</a>"];
  }
  if (entityType === "url") {
    const entityValue = entityText(text, entity);
    return [`<a href="${escapeHtml(entityValue)}">`, "</a>"];
  }
  if (entityType === "text_link") {
    return [`<a href="${escapeHtml(String(entity.url ?? ""))}">`, "</a>"];
  }
  if (entityType === "text_mention") {
    const userId = entity.user?.id;
    if (userId !== undefined && userId !== null) {
      return [`<a href="tg://user?id=${userId}">`, "</a>"];
    }
  }
  if (entityType === "custom_emoji") {
    return [`<tg-emoji emoji-id="${escapeHtml(String(entity.custom_emoji_id ?? ""))}">`, "</tg-emoji>"];
  }
  if (entityType === "date_time") {
    const unix = Number(entity.unix_time);
    if (!Number.isInteger(unix)) {
      return null;
    }
    const format = dateTimeFormat(entity.date_time_format);
    const formatAttr = format ? ` format="${format}"` : "";
    return [`<tg-time unix="${unix}"${formatAttr}>`, "</tg-time>"];
  }

  return null;
}

const DATE_TIME_FORMAT = /^(?:r|w?[dD]?[tT]?)$/;

function dateTimeFormat(value) {
  const format = String(value ?? "");
  return DATE_TIME_FORMAT.test(format) ? format : "";
}

function entityText(text, entity) {
  const start = Number(entity.offset);
  const end = start + Number(entity.length);
  return text.slice(start, end);
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ESCAPE_MAP[character]);
}
