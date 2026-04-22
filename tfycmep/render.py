from __future__ import annotations

from dataclasses import dataclass
from html import escape
from typing import Any, Iterable, Mapping, Sequence


BotApiEntity = Mapping[str, Any]
Formatter = tuple[str, str]


@dataclass(frozen=True)
class CustomEmojiOccurrence:
    custom_emoji_id: str
    text: str
    html_tag: str


def entities_to_html(text: str, entities: Iterable[BotApiEntity] | None) -> str:
    if not text:
        return ""

    entity_list = list(entities or [])
    if not entity_list:
        return escape(text)

    surrogate_text = add_surrogate(text)
    insert_at: list[tuple[int, int, str]] = []

    for index, entity in enumerate(entity_list):
        delimiter = _delimiter_for(entity, surrogate_text)
        if not delimiter:
            continue

        start = int(entity["offset"])
        end = start + int(entity["length"])
        insert_at.append((start, index, delimiter[0]))
        insert_at.append((end, -index, delimiter[1]))

    if not insert_at:
        return escape(text)

    insert_at.sort(key=lambda item: (item[0], item[1]))
    next_escape_bound = len(surrogate_text)

    while insert_at:
        offset, _, token = insert_at.pop()
        while within_surrogate(surrogate_text, offset):
            offset += 1

        surrogate_text = (
            surrogate_text[:offset]
            + token
            + escape(surrogate_text[offset:next_escape_bound])
            + surrogate_text[next_escape_bound:]
        )
        next_escape_bound = offset

    surrogate_text = escape(surrogate_text[:next_escape_bound]) + surrogate_text[next_escape_bound:]
    return del_surrogate(surrogate_text)


def extract_custom_emoji(
    text: str,
    entities: Iterable[BotApiEntity] | None,
) -> list[CustomEmojiOccurrence]:
    entity_list = list(entities or [])
    if not text or not entity_list:
        return []

    surrogate_text = add_surrogate(text)
    results: list[CustomEmojiOccurrence] = []
    for entity in entity_list:
        if entity.get("type") != "custom_emoji":
            continue

        start = int(entity["offset"])
        end = start + int(entity["length"])
        emoji_text = del_surrogate(surrogate_text[start:end])
        custom_emoji_id = str(entity.get("custom_emoji_id", ""))
        results.append(
            CustomEmojiOccurrence(
                custom_emoji_id=custom_emoji_id,
                text=emoji_text,
                html_tag=(
                    f'<tg-emoji emoji-id="{escape(custom_emoji_id, quote=True)}">'
                    f"{escape(emoji_text)}</tg-emoji>"
                ),
            )
        )

    return results


def build_reply(text: str, entities: Iterable[BotApiEntity] | None) -> str:
    return entities_to_html(text, entities)


def split_reply(text: str, limit: int = 4000) -> Sequence[str]:
    if len(text) <= limit:
        return [text]

    parts: list[str] = []
    current = ""
    for section in text.split("\n\n"):
        candidate = section if not current else f"{current}\n\n{section}"
        if len(candidate) <= limit:
            current = candidate
            continue

        if current:
            parts.append(current)
            current = ""

        while len(section) > limit:
            parts.append(section[:limit])
            section = section[limit:]

        current = section

    if current:
        parts.append(current)

    return parts


def add_surrogate(text: str) -> str:
    pieces: list[str] = []
    for character in text:
        code_point = ord(character)
        if code_point < 0x10000:
            pieces.append(character)
            continue

        code_point -= 0x10000
        pieces.append(chr(0xD800 + (code_point >> 10)))
        pieces.append(chr(0xDC00 + (code_point & 0x3FF)))

    return "".join(pieces)


def del_surrogate(text: str) -> str:
    return text.encode("utf-16-le", "surrogatepass").decode("utf-16-le")


def within_surrogate(text: str, index: int) -> bool:
    if index <= 0 or index >= len(text):
        return False

    return _is_high_surrogate(text[index - 1]) and _is_low_surrogate(text[index])


def _delimiter_for(entity: BotApiEntity, surrogate_text: str) -> Formatter | None:
    entity_type = entity.get("type")

    if entity_type == "bold":
        return ("<strong>", "</strong>")
    if entity_type == "italic":
        return ("<em>", "</em>")
    if entity_type == "underline":
        return ("<u>", "</u>")
    if entity_type == "strikethrough":
        return ("<del>", "</del>")
    if entity_type == "spoiler":
        return ("<tg-spoiler>", "</tg-spoiler>")
    if entity_type == "code":
        return ("<code>", "</code>")
    if entity_type == "blockquote":
        return ("<blockquote>", "</blockquote>")
    if entity_type == "expandable_blockquote":
        return ("<blockquote expandable>", "</blockquote>")
    if entity_type == "pre":
        language = entity.get("language")
        if language:
            return (
                f'<pre><code class="language-{escape(str(language), quote=True)}">',
                "</code></pre>",
            )
        return ("<pre><code>", "</code></pre>")
    if entity_type == "email":
        text = _entity_text(surrogate_text, entity)
        return (f'<a href="mailto:{escape(text, quote=True)}">', "</a>")
    if entity_type == "phone_number":
        text = _entity_text(surrogate_text, entity)
        return (f'<a href="tel:{escape(text, quote=True)}">', "</a>")
    if entity_type == "url":
        text = _entity_text(surrogate_text, entity)
        return (f'<a href="{escape(text, quote=True)}">', "</a>")
    if entity_type == "text_link":
        return (f'<a href="{escape(str(entity.get("url", "")), quote=True)}">', "</a>")
    if entity_type == "text_mention":
        user = entity.get("user") or {}
        user_id = user.get("id")
        if user_id is not None:
            return (f'<a href="tg://user?id={user_id}">', "</a>")
    if entity_type == "custom_emoji":
        custom_emoji_id = escape(str(entity.get("custom_emoji_id", "")), quote=True)
        return (f'<tg-emoji emoji-id="{custom_emoji_id}">', "</tg-emoji>")

    return None


def _entity_text(surrogate_text: str, entity: BotApiEntity) -> str:
    start = int(entity["offset"])
    end = start + int(entity["length"])
    return del_surrogate(surrogate_text[start:end])


def _is_high_surrogate(character: str) -> bool:
    code_point = ord(character)
    return 0xD800 <= code_point <= 0xDBFF


def _is_low_surrogate(character: str) -> bool:
    code_point = ord(character)
    return 0xDC00 <= code_point <= 0xDFFF
