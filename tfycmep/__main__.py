from __future__ import annotations

import asyncio
import logging

from telethon import TelegramClient, events
from telethon.tl.functions.bots import SetBotCommandsRequest
from telethon.tl.types import BotCommand, BotCommandScopeDefault

from .config import Settings
from .render import build_reply, extract_custom_emoji, split_reply


LOGGER = logging.getLogger("tfycmep")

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


async def async_main() -> None:
    settings = Settings.from_sources()
    logging.basicConfig(
        level=getattr(logging, settings.log_level, logging.WARNING),
        format="%(asctime)s %(levelname)s %(name)s: %(message)s",
    )

    client = TelegramClient(settings.session_file, settings.api_id, settings.api_hash)
    client.parse_mode = None
    await client.start(bot_token=settings.bot_token)

    me = await client.get_me()
    LOGGER.info("Bot is connected as @%s (%s)", me.username, me.id)
    await client(
        SetBotCommandsRequest(
            scope=BotCommandScopeDefault(),
            lang_code="en",
            commands=[
                BotCommand(command="start", description="Show bot introduction"),
                BotCommand(command="help", description="Show usage instructions"),
            ],
        )
    )

    @client.on(events.NewMessage(incoming=True, pattern=r"^/start(?:@\w+)?(?:\s|$)"))
    async def on_start(event: events.NewMessage.Event) -> None:
        await event.reply(START_TEXT, parse_mode=None)

    @client.on(events.NewMessage(incoming=True, pattern=r"^/help(?:@\w+)?(?:\s|$)"))
    async def on_help(event: events.NewMessage.Event) -> None:
        await event.reply(HELP_TEXT, parse_mode=None)

    @client.on(events.NewMessage(incoming=True))
    async def on_new_message(event: events.NewMessage.Event) -> None:
        message = event.message
        text = message.message or ""
        entities = message.entities or []
        custom_emoji = extract_custom_emoji(text, entities)
        if not custom_emoji:
            return

        LOGGER.info(
            "Custom emoji message from chat=%s message_id=%s ids=%s",
            event.chat_id,
            message.id,
            ",".join(str(item.custom_emoji_id) for item in custom_emoji),
        )

        reply_text = build_reply(text, entities)
        chunks = split_reply(reply_text)
        for index, chunk in enumerate(chunks):
            if index == 0:
                await event.reply(chunk, parse_mode=None)
            else:
                await client.send_message(event.chat_id, chunk, reply_to=message.id, parse_mode=None)

    await client.run_until_disconnected()


def main() -> None:
    try:
        asyncio.run(async_main())
    except KeyboardInterrupt:
        LOGGER.info("Stopped by keyboard interrupt")


if __name__ == "__main__":
    main()
