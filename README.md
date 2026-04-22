# tfycmep

Small Telegram bot built with Telethon. It listens for incoming messages that contain custom emoji and replies with the equivalent Telegram HTML.

## Features

- Replies only when a message contains at least one custom emoji.
- Preserves supported Telegram formatting when converting to HTML.
- Exposes `/start` and `/help` bot commands.
- Defaults logging to `WARNING` to keep runtime noise low.

## Requirements

- Python 3.11 or newer
- A Telegram API ID and API hash
- A bot token from BotFather

## Installation

```bash
pip install -e .
```

## Configuration

The app reads configuration from environment variables and also loads values from a local `.env` file when present.

Required variables:

- `API_ID`
- `API_HASH`
- `BOT_TOKEN`

Optional variables:

- `SESSION_FILE` default: `tfycmep_bot.session`
- `LOG_LEVEL` default: `WARNING`

Example `.env`:

```env
API_ID=123456
API_HASH=your_api_hash
BOT_TOKEN=123456:telegram_bot_token
SESSION_FILE=tfycmep_bot.session
LOG_LEVEL=WARNING
```

## Run

```bash
python -m tfycmep
```

You can also override configuration on the command line:

```bash
python -m tfycmep --api-id 123456 --api-hash your_api_hash --bot-token 123456:telegram_bot_token
```

## Bot Commands

- `/start` shows a short introduction.
- `/help` shows usage instructions.
- Questions are directed to `@manhjisme`.

## Behavior

When a message contains custom emoji, the bot converts the original message into Telegram HTML and replies with the rendered HTML string. Messages without custom emoji are ignored.

The renderer currently supports common Telegram entities including bold, italic, underline, strikethrough, spoiler, inline code, code blocks, blockquotes, links, mentions, email links, and custom emoji tags.

## Development Notes

- Session files and local secrets are excluded via `.gitignore`.
- Runtime logs are expected to start at `WARNING` unless `LOG_LEVEL` is overridden.

## License

MIT. See `LICENSE`.
