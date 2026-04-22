from __future__ import annotations

import json
import logging
import re
from collections.abc import Mapping
from typing import Any
from urllib.parse import urlparse

from workers import Response, WorkerEntrypoint, fetch

from .render import build_reply, extract_custom_emoji, split_reply


LOGGER = logging.getLogger("tfycmep")
DEFAULT_WEBHOOK_PATH = "/telegram"
START_TEXT = (
    "Send me a Telegram message that includes custom emoji and I will reply with the Telegram HTML version.\n\n"
    "Use /help for details.\n"
    "Questions: ask @manhjisme."
)
HELP_TEXT = (
    "How to use this bot:\n"
    "1. Send a message with formatting or custom emoji.\n"
    "2. The bot replies with the Telegram HTML output.\n\n"
    "Questions: ask @manhjisme."
)


class Default(WorkerEntrypoint):
    async def fetch(self, request):  # type: ignore[override]
        method = str(request.method).upper()
        path = urlparse(str(request.url)).path

        if method == "GET" and path == "/":
            return _text_response(
                f"tfycmep is running. Telegram should POST updates to {self._webhook_path()}.",
            )

        if path != self._webhook_path():
            return _text_response("Not found.", status=404)

        if method != "POST":
            return _text_response("Method not allowed.", status=405)

        secret_response = self._verify_secret(request)
        if secret_response is not None:
            return secret_response

        if not getattr(self.env, "BOT_TOKEN", None):
            return _text_response("BOT_TOKEN is not configured.", status=500)

        try:
            update = await request.json()
        except Exception:
            return _text_response("Invalid JSON payload.", status=400)

        try:
            await self._handle_update(update)
        except Exception:
            LOGGER.exception("Failed to process Telegram update")
            return _text_response("Failed to process update.", status=500)

        return _text_response("ok")

    async def _handle_update(self, update: Mapping[str, Any]) -> None:
        message = _extract_message(update)
        if not message:
            return

        text, entities = _message_text_and_entities(message)
        if not text:
            return

        if _matches_command(text, "start"):
            await self._send_text_reply(message, START_TEXT)
            return

        if _matches_command(text, "help"):
            await self._send_text_reply(message, HELP_TEXT)
            return

        if not extract_custom_emoji(text, entities):
            return

        for chunk in split_reply(build_reply(text, entities)):
            await self._send_text_reply(message, chunk)

    async def _send_text_reply(self, message: Mapping[str, Any], text: str) -> None:
        payload: dict[str, Any] = {
            "chat_id": message["chat"]["id"],
            "text": text,
            "disable_web_page_preview": True,
            "allow_sending_without_reply": True,
        }

        message_id = message.get("message_id")
        if message_id is not None:
            payload["reply_to_message_id"] = message_id

        message_thread_id = message.get("message_thread_id")
        if message_thread_id is not None:
            payload["message_thread_id"] = message_thread_id

        response = await fetch(
            self._telegram_api_url("sendMessage"),
            method="POST",
            headers={"content-type": "application/json; charset=utf-8"},
            body=json.dumps(payload),
        )
        if response.ok:
            return

        details = await response.text()
        raise RuntimeError(f"Telegram sendMessage failed with status={response.status}: {details}")

    def _telegram_api_url(self, method: str) -> str:
        return f"https://api.telegram.org/bot{self.env.BOT_TOKEN}/{method}"

    def _verify_secret(self, request) -> Response | None:
        expected = getattr(self.env, "TELEGRAM_WEBHOOK_SECRET", None)
        if not expected:
            return None

        received = request.headers.get("X-Telegram-Bot-Api-Secret-Token")
        if received == expected:
            return None

        return _text_response("Forbidden.", status=403)

    def _webhook_path(self) -> str:
        configured = str(getattr(self.env, "WEBHOOK_PATH", DEFAULT_WEBHOOK_PATH) or DEFAULT_WEBHOOK_PATH)
        if configured.startswith("/"):
            return configured
        return f"/{configured}"


def _extract_message(update: Mapping[str, Any]) -> Mapping[str, Any] | None:
    for key in ("message", "edited_message", "channel_post", "edited_channel_post"):
        candidate = update.get(key)
        if isinstance(candidate, Mapping):
            return candidate
    return None


def _message_text_and_entities(message: Mapping[str, Any]) -> tuple[str, list[Mapping[str, Any]]]:
    if "text" in message:
        text = str(message.get("text") or "")
        entities = message.get("entities") or []
        return text, [entity for entity in entities if isinstance(entity, Mapping)]

    if "caption" in message:
        text = str(message.get("caption") or "")
        entities = message.get("caption_entities") or []
        return text, [entity for entity in entities if isinstance(entity, Mapping)]

    return "", []


def _matches_command(text: str, command: str) -> bool:
    return re.match(rf"^/{command}(?:@\w+)?(?:\s|$)", text) is not None


def _text_response(body: str, status: int = 200) -> Response:
    return Response(
        body,
        status=status,
        headers={"content-type": "text/plain; charset=utf-8"},
    )
