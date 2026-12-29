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

const COPY_TEXT_LIMIT = 256;

export function buildEmojiKeyboard(items, options = {}) {
  const rawJsonUrl = typeof options.rawJsonUrl === "function" ? options.rawJsonUrl : () => "";
  return {
    inline_keyboard: items.flatMap((item, index) => {
      const suffix = items.length > 1 ? ` ${index + 1}` : "";
      const copies = [
        copyButton(`HTML${suffix}`, item.html),
        copyButton(`MDv2${suffix}`, item.markdownV2),
      ].filter(Boolean);
      return [
        [
          { text: `Info${suffix}`, web_app: { url: rawJsonUrl(item) }, style: "primary" },
          ...(item.setName ? [{ text: `URL${suffix}`, url: item.stickerUrl }] : []),
        ],
        [{ text: `Copy ID${suffix}`, copy_text: { text: clipCopyText(item.customEmojiId) }, style: "success" }],
        ...(copies.length ? [copies] : []),
      ];
    }),
  };
}

function copyButton(text, value) {
  const copy = clipCopyText(value);
  return copy ? { text, copy_text: { text: copy }, style: "success" } : null;
}

export function emojiCopyMessages(item) {
  return [item?.html, item?.markdownV2]
    .map((value) => String(value || ""))
    .filter((value) => value.length > COPY_TEXT_LIMIT);
}

function clipCopyText(value) {
  const text = String(value || "");
  return text.length <= COPY_TEXT_LIMIT ? text : "";
}

const PROTECTED_TAG = /<(\/?)(b|strong|i|em|u|ins|s|strike|del|span|tg-spoiler|a|tg-emoji|tg-time|code|pre|blockquote)\b[^>]*>/gi;

export function splitReply(text, limit = 4096, options = {}) {
  if (!options.preserveTags || text.length <= limit) {
    return splitPlain(text, limit);
  }

  const units = htmlUnits(text);
  const parts = [];
  let current = "";
  for (const unit of units) {
    if (unit.length > limit) {
      if (current) {
        parts.push(current);
        current = "";
      }
      parts.push(unit);
      continue;
    }
    if (current && current.length + unit.length > limit) {
      parts.push(current);
      current = "";
    }
    current += unit;
  }
  if (current) {
    parts.push(current);
  }
  return parts.length ? parts : [text];
}

function splitPlain(text, limit) {
  if (text.length <= limit) {
    return [text];
  }

  const parts = [];
  let start = 0;
  while (text.length - start > limit) {
    const boundary = findSplitBoundary(text, start, start + limit, null);
    parts.push(text.slice(start, boundary));
    start = boundary;
  }
  if (start < text.length) {
    parts.push(text.slice(start));
  }
  return parts;
}

function htmlUnits(text) {
  const ranges = elementRanges(text);
  const units = [];
  let cursor = 0;
  for (const [start, end] of ranges) {
    if (start > cursor) {
      units.push(...textUnits(text.slice(cursor, start)));
    }
    units.push(text.slice(start, end));
    cursor = end;
  }
  if (cursor < text.length) {
    units.push(...textUnits(text.slice(cursor)));
  }
  return units;
}

function textUnits(value) {
  if (!value) {
    return [];
  }
  const units = [];
  const pattern = /(\n\n|\n| )/g;
  let cursor = 0;
  for (const match of value.matchAll(pattern)) {
    if (match.index > cursor) {
      units.push(value.slice(cursor, match.index));
    }
    units.push(match[1]);
    cursor = match.index + match[1].length;
  }
  if (cursor < value.length) {
    units.push(value.slice(cursor));
  }
  return units;
}

function elementRanges(text) {
  const ranges = [];
  const stack = [];
  PROTECTED_TAG.lastIndex = 0;
  for (const match of text.matchAll(PROTECTED_TAG)) {
    const open = match[1] !== "/";
    const name = match[2].toLowerCase();
    if (open) {
      stack.push({ name, index: match.index });
      continue;
    }
    for (let index = stack.length - 1; index >= 0; index -= 1) {
      if (stack[index].name !== name) {
        continue;
      }
      const start = stack[index].index;
      stack.splice(index);
      ranges.push([start, match.index + match[0].length]);
      break;
    }
  }
  for (const item of stack) {
    ranges.push([item.index, text.length]);
  }
  return mergeRanges(ranges);
}

function mergeRanges(ranges) {
  const sorted = ranges.slice().sort((left, right) => left[0] - right[0] || right[1] - left[1]);
  const merged = [];
  for (const range of sorted) {
    const last = merged.at(-1);
    if (last && range[0] < last[1]) {
      last[1] = Math.max(last[1], range[1]);
      continue;
    }
    if (last && range[0] === last[0]) {
      continue;
    }
    merged.push(range.slice());
  }
  return merged;
}

function findSplitBoundary(text, start, end) {
  const candidate = text.slice(start, end);
  let best = 0;
  for (const match of candidate.matchAll(/\n\n|\n| /g)) {
    const boundary = match.index + match[0].length;
    if (boundary > 0 && boundary < candidate.length && boundary > best) {
      best = boundary;
    }
  }
  return best > 0 ? start + best : end;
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
