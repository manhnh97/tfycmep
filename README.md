# tfycmep

Telegram webhook bot for Cloudflare Workers. It listens for Telegram Bot API updates and handles these conversions:

1. A message that contains one or more custom/premium emoji gets one reply per emoji, in order, each with Info, URL, Copy ID, HTML, and MDv2.
2. `/encode` converts a formatted message — bold, italic, links, code, and custom emoji — into the short Telegram HTML tags the shop dashboard inserts (`<b>`, `<tg-emoji>`). A custom emoji is not required.
3. `/decode` renders that HTML with `parse_mode=HTML`, including a message that has no `<tg-emoji>`. Pasting `<tg-emoji>` HTML without a command still renders it. `<strong>` and `<em>` are rewritten to `<b>` and `<i>` so the copy matches what the shop stores.

## What changed

This project no longer runs as a long-lived Telethon client and no longer depends on the Cloudflare Python Workers runtime. It now runs as a standard JavaScript Cloudflare Worker that receives updates over HTTPS through Telegram webhooks.

## Features

- Runs on standard Cloudflare Workers using JavaScript.
- Uses direct webhook responses for the first outgoing message to reduce extra Telegram API calls.
- Sends a normal message instead of quoting the user's message.
- Filters to private chats by default.
- Supports an optional daily reply cap backed by Durable Object storage.
- Spaces outgoing messages and retries Telegram flood-control responses.
- Replies when a message contains custom/premium emoji or `<tg-emoji>` HTML.
- Supports `/start`, `/encode`, `/decode`, and `/help`. `/text` and `/decrypt` still work as aliases. `/start` and `/help` also show Encode and Decode on a reply keyboard.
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
DAILY_REQUEST_LIMIT=10000
```

`DAILY_REQUEST_LIMIT=10000` is the default daily reply cap (Vietnam day, `Asia/Ho_Chi_Minh`). Set it to `0` for unlimited.

Only these secrets/variables are used by the Worker:

- `BOT_TOKEN`
- `TELEGRAM_WEBHOOK_SECRET`
- `PRIVATE_CHAT_ONLY`
- `DAILY_REQUEST_LIMIT`

`API_ID` and `API_HASH` are not used in this Cloudflare Worker version.

Run the Worker locally:

```bash
npx wrangler dev
```

The default webhook path is `/telegram`.

## Cloudflare configuration

`wrangler.toml` defines one non-secret variable:

- `WEBHOOK_PATH` default: `/telegram`
- `PRIVATE_CHAT_ONLY` default: `true`
- `DAILY_REQUEST_LIMIT` default: `10000`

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

After changing Worker variables or secrets in Cloudflare, trigger a new deployment so the running Worker picks up the updated values.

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

Register the menu button so Telegram shows `/start`, `/encode`, `/decode`, and `/help`. The Worker also calls `setMyCommands` on the first update after deploy, so the menu updates by itself:

```bash
curl -X POST "https://api.telegram.org/bot<BOT_TOKEN>/setMyCommands" \
  -H "Content-Type: application/json" \
  -d "{\"commands\":[{\"command\":\"start\",\"description\":\"See what this bot can do\"},{\"command\":\"encode\",\"description\":\"Turn emoji and text into HTML\"},{\"command\":\"decode\",\"description\":\"Turn HTML back into emoji\"},{\"command\":\"help\",\"description\":\"Show simple usage examples\"}]}"
```

## Quota and storage

`DAILY_REQUEST_LIMIT` is a global daily reply cap for the bot.

- The counter is stored in Cloudflare Durable Object storage.
- The stored fields are the current Vietnam date key and the current reply count.
- The limit is checked only for replies the bot sends, not for incoming webhook deliveries.
- The counter resets automatically when the Vietnam date changes (`Asia/Ho_Chi_Minh`).
- A normal code deploy does not reset the counter.

What increments the counter:

- `/start`
- `/encode` (`/text` still works)
- `/decode` (`/decrypt` still works)
- `/help`
- private messages with one or more custom emoji
- private messages that contain `<tg-emoji>` HTML

What does not increment the counter:

- non-private chats when `PRIVATE_CHAT_ONLY=true`
- messages without custom emoji or `<tg-emoji>` HTML
- ignored updates such as health checks

Example:

- `DAILY_REQUEST_LIMIT=100`
- current stored count is `87`
- the bot continues replying until it reaches `100`
- the next Vietnam day starts again from `0`

To test quickly, set:

```env
DAILY_REQUEST_LIMIT=2
```

Then send three qualifying private messages. The first two should get replies and the third should be ignored.

## Telegram rate limits

The daily cap limits how many user requests the bot accepts. These separate limits keep the bot inside Telegram's message flood limits:

- One user message can produce replies for at most 20 unique custom emoji. Extra emoji are skipped, and the bot sends a short notice asking the user to send them in another message.
- The first reply uses the webhook response. Every later reply in the same chat waits about 1.1 seconds.
- All chats together are also paced at about 25 messages per second, below Telegram's roughly 30 messages per second across different chats.
- If Telegram returns HTTP 429, the bot waits for the requested `retry_after` time, up to 30 seconds, and retries that message up to 3 times.
- Messages longer than Telegram's 4,096-character limit are still split into smaller messages.

## Behavior

- `/start` shows a short introduction, an Encode and Decode keyboard, and points users to `@manhjisme`.
- `/help` shows usage instructions, the same keyboard, and points users to `@manhjisme`.
- Tapping Encode or Decode works the same as sending `/encode` or `/decode` without extra text.
- `/encode` converts formatted text and custom emoji into shop HTML (`<b>`, `<i>`, `<u>`, `<s>`, `<tg-emoji>`). `/text` is an alias.
- `/decode` sends the following HTML back with `parse_mode=HTML`, so the seller sees the message a buyer would see. A `<tg-emoji>` tag is optional. Long tags such as `<strong>` and `<em>` are rewritten to `<b>` and `<i>`. `/decrypt` is an alias.
- Non-private chats are ignored when `PRIVATE_CHAT_ONLY=true`.
- If `DAILY_REQUEST_LIMIT` is greater than `0`, the bot stops replying after it reaches that many replies in a Vietnam day (`Asia/Ho_Chi_Minh`).
- The daily cap is applied to bot replies, not to incoming webhook deliveries.
- The counter is stored in Durable Object storage and is reset automatically when the Vietnam date changes.
- Normal deploys keep the stored counter; the count is not reset just because new code is deployed.
- Messages without custom emoji and without `<tg-emoji>` HTML are ignored.
- A message that contains one or more custom/premium emoji gets one reply per emoji, in the order they appear. Each reply contains only that emoji and its own buttons. The id, HTML, and MarkdownV2 are available from the buttons. See [Telegram rate limits](#telegram-rate-limits) for the 20-emoji cap and send pacing.
- Info opens a mini app at `/emoji` with syntax-highlighted sticker JSON from `getCustomEmojiStickers`. It includes Copy JSON and tap-to-copy values. The Info button uses the primary style.
- URL is on the same row and opens `https://t.me/addemoji/<set_name>` for the sticker set. Copy ID, HTML, and MDv2 copy those values and use the success style.
- The same custom emoji is listed once. Use `/encode` when you want the whole message, including formatting and surrounding text, converted to shop HTML.
- Messages that contain `<tg-emoji emoji-id="...">` HTML are sent back with `parse_mode=HTML`, so Telegram renders premium emoji. Use `/decode` for any shop HTML, with or without that tag.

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

## Troubleshooting

- `https://<your-worker>.workers.dev/` should return a plain health message.
- `https://<your-worker>.workers.dev/telegram` should return `405 Method not allowed` for a browser GET request.
- `getWebhookInfo` should show a non-empty webhook URL after `setWebhook`.
- If Telegram reports `500 Internal Server Error`, check that `BOT_TOKEN` exists in Cloudflare secrets and redeploy.
- If the bot stops replying without webhook errors, check whether `DAILY_REQUEST_LIMIT` has been reached.

## License

MIT. See `LICENSE`.
