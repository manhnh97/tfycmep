# tfycmep

Telegram webhook bot for Cloudflare Workers. It listens for Telegram Bot API updates, detects messages that contain custom emoji, and replies with the raw Telegram HTML representation of the original message.

## What changed

This project no longer runs as a long-lived Telethon client. It now runs as a Cloudflare Python Worker that receives updates over HTTPS through Telegram webhooks.

## Features

- Runs on Cloudflare Workers using the Python Workers runtime.
- Replies only when a message contains at least one custom emoji.
- Supports `/start` and `/help`.
- Points support questions to `@manhjisme`.
- Preserves common Telegram formatting when converting entities to HTML.

## Runtime requirements

- Cloudflare account with Workers enabled
- Telegram bot token from BotFather
- Python 3.12 or newer for local tooling
- Node.js and `uv` for local Worker development and deploy tooling

## Project files

- `wrangler.toml` defines the Worker entrypoint and compatibility settings.
- `tfycmep/worker.py` handles webhook requests and Telegram replies.
- `tfycmep/render.py` converts Bot API entities into Telegram HTML.

## Local setup

Install project dependencies:

```bash
uv sync
```

For local secrets, copy `.dev.vars.example` to `.dev.vars` and fill in real values:

```env
BOT_TOKEN=123456:telegram_bot_token
TELEGRAM_WEBHOOK_SECRET=replace-with-a-random-secret
```

Run the Worker locally:

```bash
uv run pywrangler dev
```

The default webhook path is `/telegram`.

## Cloudflare configuration

`wrangler.toml` defines one non-secret variable:

- `WEBHOOK_PATH` default: `/telegram`

Set the required secrets in Cloudflare:

```bash
uv run pywrangler secret put BOT_TOKEN
uv run pywrangler secret put TELEGRAM_WEBHOOK_SECRET
```

Deploy the Worker:

```bash
uv run pywrangler deploy
```

## Workers Builds settings

If you use the Cloudflare Git import screen, use these values:

- Build command: `python -m pip install uv && uv sync`
- Deploy command: `uv run pywrangler deploy`

The Worker name in Cloudflare should match the `name` field in `wrangler.toml`.

## Telegram webhook setup

After the Worker is deployed, register the webhook with Telegram. Replace the placeholders with your real values:

```bash
curl -X POST "https://api.telegram.org/bot<BOT_TOKEN>/setWebhook" \
  -H "Content-Type: application/json" \
  -d "{\"url\":\"https://<your-worker-domain>/telegram\",\"secret_token\":\"<TELEGRAM_WEBHOOK_SECRET>\"}"
```

Register the bot commands so Telegram shows `/start` and `/help` in the command menu:

```bash
curl -X POST "https://api.telegram.org/bot<BOT_TOKEN>/setMyCommands" \
  -H "Content-Type: application/json" \
  -d "{\"commands\":[{\"command\":\"start\",\"description\":\"Show bot introduction\"},{\"command\":\"help\",\"description\":\"Show usage instructions\"}]}"
```

## Behavior

- `/start` shows a short introduction and points users to `@manhjisme`.
- `/help` shows usage instructions and points users to `@manhjisme`.
- Messages without custom emoji are ignored.
- Messages with custom emoji are converted to a Telegram HTML string and sent back as plain text.

Supported entity conversions currently include:

- `bold`
- `italic`
- `underline`
- `strikethrough`
- `spoiler`
- `code`
- `pre`
- `blockquote`
- `expandable_blockquote`
- `email`
- `phone_number`
- `url`
- `text_link`
- `text_mention`
- `custom_emoji`

## Tests

Run the renderer tests with:

```bash
python -m unittest discover -s tests
```

## License

MIT. See `LICENSE`.
