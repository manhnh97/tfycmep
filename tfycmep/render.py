from __future__ import annotations

from dataclasses import dataclass
from html import escape
from typing import Iterable, Sequence

from telethon.helpers import add_surrogate, del_surrogate, within_surrogate
from telethon.tl import TLObject
from telethon.tl.types import (
    MessageEntityBlockquote,
    MessageEntityBold,
    MessageEntityCode,
    MessageEntityCustomEmoji,
    MessageEntityEmail,
    MessageEntityItalic,
    MessageEntityMentionName,
    MessageEntityPre,
    MessageEntitySpoiler,
    MessageEntityStrike,
    MessageEntityTextUrl,
    MessageEntityUnderline,
    MessageEntityUrl,
    TypeMessageEntity,
)


Formatter = tuple[str, str]


@dataclass(frozen=True)
class CustomEmojiOccurrence:
    custom_emoji_id: int
    text: str
    html_tag: str


def entities_to_html(text: str, entities: Iterable[TypeMessageEntity] | None) -> str:
    if not text:
        return ""
    if not entities:
        return escape(text)

    if isinstance(entities, TLObject):
        entities = (entities,)

    surrogate_text = add_surrogate(text)
    insert_at: list[tuple[int, int, str]] = []

    for index, entity in enumerate(entities):
        delimiter = _delimiter_for(entity, surrogate_text)
        if not delimiter:
            continue

        start = entity.offset
        end = entity.offset + entity.length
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
    entities: Iterable[TypeMessageEntity] | None,
) -> list[CustomEmojiOccurrence]:
    if not text or not entities:
        return []

    if isinstance(entities, TLObject):
        entities = (entities,)

    surrogate_text = add_surrogate(text)
    results: list[CustomEmojiOccurrence] = []
    for entity in entities:
        if not isinstance(entity, MessageEntityCustomEmoji):
            continue

        start = entity.offset
        end = entity.offset + entity.length
        emoji_text = del_surrogate(surrogate_text[start:end])
        results.append(
            CustomEmojiOccurrence(
                custom_emoji_id=entity.document_id,
                text=emoji_text,
                html_tag=f'<tg-emoji emoji-id="{entity.document_id}">{escape(emoji_text)}</tg-emoji>',
            )
        )

    return results


def build_reply(text: str, entities: Iterable[TypeMessageEntity] | None) -> str:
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


def _delimiter_for(entity: TypeMessageEntity, surrogate_text: str) -> Formatter | None:
    if isinstance(entity, MessageEntityBold):
        return ("<strong>", "</strong>")
    if isinstance(entity, MessageEntityItalic):
        return ("<em>", "</em>")
    if isinstance(entity, MessageEntityUnderline):
        return ("<u>", "</u>")
    if isinstance(entity, MessageEntityStrike):
        return ("<del>", "</del>")
    if isinstance(entity, MessageEntitySpoiler):
        return ("<tg-spoiler>", "</tg-spoiler>")
    if isinstance(entity, MessageEntityCode):
        return ("<code>", "</code>")
    if isinstance(entity, MessageEntityBlockquote):
        opening = "<blockquote expandable>" if entity.collapsed else "<blockquote>"
        return (opening, "</blockquote>")
    if isinstance(entity, MessageEntityPre):
        if entity.language:
            return (
                f"<pre><code class=\"language-{escape(entity.language)}\">",
                "</code></pre>",
            )
        return ("<pre><code>", "</code></pre>")
    if isinstance(entity, MessageEntityEmail):
        text = _entity_text(surrogate_text, entity)
        return (f"<a href=\"mailto:{escape(text)}\">", "</a>")
    if isinstance(entity, MessageEntityUrl):
        text = _entity_text(surrogate_text, entity)
        return (f"<a href=\"{escape(text)}\">", "</a>")
    if isinstance(entity, MessageEntityTextUrl):
        return (f"<a href=\"{escape(entity.url)}\">", "</a>")
    if isinstance(entity, MessageEntityMentionName):
        return (f"<a href=\"tg://user?id={entity.user_id}\">", "</a>")
    if isinstance(entity, MessageEntityCustomEmoji):
        return (f"<tg-emoji emoji-id=\"{entity.document_id}\">", "</tg-emoji>")

    return None


def _entity_text(surrogate_text: str, entity: TypeMessageEntity) -> str:
    return del_surrogate(surrogate_text[entity.offset : entity.offset + entity.length])
