# tfycmep

Telegram webhook bot for Cloudflare Workers. It listens for Telegram Bot API updates, detects messages that contain custom emoji, and replies with the raw Telegram HTML representation of the original message.

## What changed

This project no longer runs as a long-lived Telethon client and no longer depends on the Cloudflare Python Workers runtime. It now runs as a standard JavaScript Cloudflare Worker that receives updates over HTTPS through Telegram webhooks.

## Features

- Runs on standard Cloudflare Workers using JavaScript.
- Uses direct webhook replies for the first outgoing message to reduce extra Telegram API calls.
- Filters to private chats by default.
- Supports an optional daily reply cap.
- Replies only when a message contains at least one custom emoji.
- Supports `/start` and `/help`.
- Points support questions to `@manhjisme`.
- Preserves common Telegram formatting when converting entities to HTML.

## Runtime requirements

- Cloudflare account with Workers enabled
- Telegram bot token from BotFather
- Node.js 20 or newer for local tooling

## Project files

- `wrangler.toml` defines the Worker entrypoint and compatibility settings.
- `src/index.js` handles webhook requests and Telegram replies.
- `src/render.js` converts Bot API entities into Telegram HTML.
- `package.json` defines the Wrangler-based dev and deploy workflow.

## Local setup

Install project dependencies:

```bash
npm install
```

For local secrets, copy `.dev.vars.example` to `.dev.vars` and fill in real values:

```env
BOT_TOKEN=123456:telegram_bot_token
TELEGRAM_WEBHOOK_SECRET=replace-with-a-random-secret
PRIVATE_CHAT_ONLY=true
DAILY_REQUEST_LIMIT=0
```

`DAILY_REQUEST_LIMIT=0` means unlimited. Set it to a positive integer to cap how many replies the bot sends per Vietnam day (`Asia/Ho_Chi_Minh`).

Run the Worker locally:

```bash
npx wrangler dev
```

The default webhook path is `/telegram`.

## Cloudflare configuration

`wrangler.toml` defines one non-secret variable:

- `WEBHOOK_PATH` default: `/telegram`
- `PRIVATE_CHAT_ONLY` default: `true`
- `DAILY_REQUEST_LIMIT` default: `0`

The Worker also binds one Durable Object:

- `DAILY_QUOTA_LIMITER` stores the persistent reply counter used by `DAILY_REQUEST_LIMIT`

Set the required secrets in Cloudflare:

```bash
npx wrangler secret put BOT_TOKEN
npx wrangler secret put TELEGRAM_WEBHOOK_SECRET
```

Deploy the Worker:

```bash
npx wrangler deploy
```

## Workers Builds settings

If you use the Cloudflare Git import screen, use these values:

- Build command: leave blank
- Deploy command: `npx wrangler deploy`

With `package.json` present, Cloudflare should detect Node and install dependencies automatically before running the deploy command.
If Cloudflare auto-fills `npm run build`, that is also safe because `package.json` includes a no-op `build` script.

The Worker name in Cloudflare should match the `name` field in `wrangler.toml`.
If you change the Durable Object class name or add more Durable Objects later, update the migration section in `wrangler.toml` before deploying.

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
- Non-private chats are ignored when `PRIVATE_CHAT_ONLY=true`.
- If `DAILY_REQUEST_LIMIT` is greater than `0`, the bot stops replying after it reaches that many replies in a Vietnam day (`Asia/Ho_Chi_Minh`).
- The daily cap is applied to bot replies, not to incoming webhook deliveries.
- The counter is stored in Durable Object storage and is reset automatically when the Vietnam date changes.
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

Run the JS renderer tests with:

```bash
npm test
```

## License

MIT. See `LICENSE`.
