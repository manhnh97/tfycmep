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
  let nextEscapeBound = text.length;
  let rendered = text;

  while (insertAt.length) {
    const [offset, , token] = insertAt.pop();
    rendered =
      rendered.slice(0, offset) +
      token +
      escapeHtml(rendered.slice(offset, nextEscapeBound)) +
      rendered.slice(nextEscapeBound);
    nextEscapeBound = offset;
  }

  return escapeHtml(rendered.slice(0, nextEscapeBound)) + rendered.slice(nextEscapeBound);
}

const TG_EMOJI_HTML_RE = /<tg-emoji\b[^>]*\bemoji-id\s*=\s*(["']?)\d+\1[^>]*>/iu;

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
      htmlTag: `<tg-emoji emoji-id="${escapeHtml(customEmojiId)}">${escapeHtml(emojiText)}</tg-emoji>`,
    });
  }

  return results;
}

export function hasTgEmojiHtml(text) {
  return TG_EMOJI_HTML_RE.test(String(text || ""));
}

export function buildReply(text, entities = []) {
  return entitiesToHtml(text, entities);
}

export function splitReply(text, limit = 4096, options = {}) {
  if (text.length <= limit) {
    return [text];
  }

  const parts = [];
  let remaining = text;
  while (remaining.length > limit) {
    const boundary = findSplitBoundary(remaining, limit, options);
    parts.push(remaining.slice(0, boundary));
    remaining = remaining.slice(boundary);
  }

  if (remaining) {
    parts.push(remaining);
  }

  return parts;
}

function findSplitBoundary(text, limit, options = {}) {
  const candidate = text.slice(0, limit);
  const preserveTags = Boolean(options.preserveTags);

  for (const delimiter of ["\n\n", "\n", " "]) {
    const boundary = lastSafeDelimiter(text, candidate, delimiter, preserveTags);
    if (boundary > 0) {
      return boundary;
    }
  }

  if (preserveTags) {
    const lastClosedEmoji = candidate.toLowerCase().lastIndexOf("</tg-emoji>");
    if (lastClosedEmoji >= 0) {
      return lastClosedEmoji + "</tg-emoji>".length;
    }

    const lastSafeTagEnd = candidate.lastIndexOf(">") + 1;
    if (lastSafeTagEnd > 0 && lastSafeTagEnd <= limit && !isInsideProtectedHtml(text, lastSafeTagEnd)) {
      return lastSafeTagEnd;
    }

    const lastOpenTag = candidate.lastIndexOf("<");
    if (lastOpenTag > 0) {
      return lastOpenTag;
    }
  }

  return limit;
}

function lastSafeDelimiter(text, candidate, delimiter, preserveTags) {
  let searchUntil = candidate.length;
  while (searchUntil > 0) {
    const index = candidate.lastIndexOf(delimiter, searchUntil - 1);
    if (index <= 0) {
      return -1;
    }

    const boundary = index + delimiter.length;
    if (!preserveTags || !isInsideProtectedHtml(text, boundary)) {
      return boundary;
    }

    searchUntil = index;
  }

  return -1;
}

function isInsideHtmlTag(text, offset) {
  const lastOpen = text.lastIndexOf("<", offset - 1);
  if (lastOpen < 0) {
    return false;
  }

  const lastClose = text.lastIndexOf(">", offset - 1);
  return lastClose < lastOpen;
}

function isInsideProtectedHtml(text, offset) {
  if (isInsideHtmlTag(text, offset)) {
    return true;
  }

  const prefix = text.slice(0, offset).toLowerCase();
  const lastOpenEmoji = prefix.lastIndexOf("<tg-emoji");
  if (lastOpenEmoji < 0) {
    return false;
  }

  return prefix.lastIndexOf("</tg-emoji>") < lastOpenEmoji;
}

function delimiterFor(entity, text) {
  const entityType = entity?.type;

  if (entityType === "bold") {
    return ["<strong>", "</strong>"];
  }
  if (entityType === "italic") {
    return ["<em>", "</em>"];
  }
  if (entityType === "underline") {
    return ["<u>", "</u>"];
  }
  if (entityType === "strikethrough") {
    return ["<del>", "</del>"];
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

  return null;
}

function entityText(text, entity) {
  const start = Number(entity.offset);
  const end = start + Number(entity.length);
  return text.slice(start, end);
}

function escapeHtml(value) {
  return String(value).replace(/[&<>"']/g, (character) => ESCAPE_MAP[character]);
}
