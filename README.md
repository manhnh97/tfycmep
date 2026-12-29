# tfycmep

[@tfycmepbot](https://t.me/tfycmepbot) is a running example of this bot. It turns a formatted Telegram message into Telegram HTML (`<b>`, `<tg-emoji>`, and the rest of the official tag set) and sends that HTML back as a rendered message. A custom emoji is optional: when one is present, the bot also replies with its id.

You do not need that bot to run your own. Deploy this Worker with your BotFather token.

1. A message that contains one or more custom/premium emoji gets one reply per emoji, in order, each with Info, URL, Copy ID, HTML, and MDv2.
2. `/encode` converts a formatted message — bold, italic, links, code, and custom emoji — into short Telegram HTML tags (`<b>`, `<tg-emoji>`). A custom emoji is not required.
3. `/decode` renders that HTML with `parse_mode=HTML`, including a message that has no `<tg-emoji>`. Pasting `<tg-emoji>` HTML without a command still renders it. `<strong>` and `<em>` are rewritten to `<b>` and `<i>` so the copy matches the short tags.

## What changed

The bot is a dependency-free JavaScript Cloudflare Worker. It receives updates over HTTPS through Telegram webhooks, instead of the old long-lived Telethon client.

## Features

- Runs on standard Cloudflare Workers using JavaScript.
- Uses direct webhook responses for the first outgoing message to reduce extra Telegram API calls.
- Sends a normal message instead of quoting the user's message.
- Filters to private chats by default.
- Supports an optional daily reply cap backed by Durable Object storage.
- Spaces outgoing messages and retries Telegram flood-control responses.
- Replies when a message contains custom/premium emoji or `<tg-emoji>` HTML.
- Supports `/start`, `/encode`, `/decode`, and `/help`. `/text` and `/decrypt` still work as aliases. `/start` and `/help` also show Encode and Decode on a reply keyboard.
- Points support questions to `SUPPORT_CONTACT` when that variable is set. Leave it unset and `/start` and `/help` do not name a contact.
- Preserves common Telegram formatting when converting entities to HTML.

## Runtime requirements

- Cloudflare account with Workers enabled
- Telegram bot token from BotFather
- Node.js 20 or newer for local tooling

## Project files

- `wrangler.toml` defines the Worker entrypoint and compatibility settings.
- `src/index.js` handles webhook requests and Telegram replies.
- `src/render.js` converts Bot API entities into Telegram HTML. It stays dependency-free: the official tag set is small enough to map directly, and a general HTML or Markdown library would not fit a long-lived Worker.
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
QUOTA_TIME_ZONE=UTC
# Optional. A Telegram @username or a t.me / http(s) URL. Leave unset for a public fork.
# SUPPORT_CONTACT=@example
```

`DAILY_REQUEST_LIMIT=10000` is the default daily reply cap. The day boundary follows `QUOTA_TIME_ZONE`, which defaults to `UTC` when it is unset or not a valid IANA time zone. Set it to `0` for unlimited.

A deploy that previously counted a Vietnam day needs `QUOTA_TIME_ZONE=Asia/Ho_Chi_Minh` in Cloudflare vars (or in local `.dev.vars`). Leaving the new default in place changes that reset from midnight in Vietnam to midnight UTC. Set `SUPPORT_CONTACT=@manhjisme` the same way if `/start` and `/help` should keep naming that contact. Do not put `SUPPORT_CONTACT` in `wrangler.toml`; that file is public.

Only these secrets/variables are used by the Worker:

- `BOT_TOKEN`
- `TELEGRAM_WEBHOOK_SECRET`
- `PRIVATE_CHAT_ONLY`
- `DAILY_REQUEST_LIMIT`
- `QUOTA_TIME_ZONE`
- `SUPPORT_CONTACT` (optional)

`API_ID` and `API_HASH` are not used in this Cloudflare Worker version.

Run the Worker locally:

```bash
npx wrangler dev
```

The default webhook path is `/telegram`.

## Cloudflare configuration

`wrangler.toml` defines these non-secret variables:

- `WEBHOOK_PATH` default: `/telegram`
- `PRIVATE_CHAT_ONLY` default: `true`
- `DAILY_REQUEST_LIMIT` default: `10000`
- `QUOTA_TIME_ZONE` default: `UTC`

`SUPPORT_CONTACT` is not in `wrangler.toml`. Set it per deploy with `npx wrangler secret put SUPPORT_CONTACT` or as a Cloudflare var, for example `@manhjisme` or `https://t.me/manhjisme`. An empty value, or a value that is not a Telegram `@username` or a `t.me` / `http(s)` URL, is ignored.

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
  -d "{\"commands\":[{\"command\":\"start\",\"description\":\"See what this bot can do\"},{\"command\":\"encode\",\"description\":\"Turn a message into Telegram HTML\"},{\"command\":\"decode\",\"description\":\"Render Telegram HTML as a message\"},{\"command\":\"help\",\"description\":\"Show simple usage examples\"}]}"
```

## Quota and storage

`DAILY_REQUEST_LIMIT` is a global daily reply cap for the bot.

- The counter is stored in Cloudflare Durable Object storage.
- The stored fields are the current date key in `QUOTA_TIME_ZONE` and the current reply count.
- The limit is checked only for replies the bot sends, not for incoming webhook deliveries.
- The counter resets automatically when the date changes in `QUOTA_TIME_ZONE` (default `UTC`). `Asia/Ho_Chi_Minh` still works when that zone is configured.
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
- the next day in `QUOTA_TIME_ZONE` starts again from `0`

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
- Messages longer than Telegram's 4,096-character limit are still split into smaller messages. HTML longer than Telegram's 256-character copy limit is sent as its own plain-text message instead of a truncated button.

## Behavior

- `/start` shows a short introduction and an Encode and Decode keyboard. When `SUPPORT_CONTACT` is set, it also names that contact.
- `/help` shows usage instructions and the same keyboard. When `SUPPORT_CONTACT` is set, it also names that contact.
- Tapping Encode or Decode works the same as sending `/encode` or `/decode` without extra text.
- `/encode` converts formatted text and custom emoji into Telegram HTML (`<b>`, `<i>`, `<u>`, `<s>`, `<tg-emoji>`). `/text` is an alias.
- `/decode` sends the following HTML back with `parse_mode=HTML`, so the message is rendered. A `<tg-emoji>` tag is optional. Long tags such as `<strong>` and `<em>` are rewritten to `<b>` and `<i>`. `/decrypt` is an alias.
- Non-private chats are ignored when `PRIVATE_CHAT_ONLY=true`.
- If `DAILY_REQUEST_LIMIT` is greater than `0`, the bot stops replying after it reaches that many replies in one day of `QUOTA_TIME_ZONE` (default `UTC`; set `Asia/Ho_Chi_Minh` to keep a Vietnam day).
- The daily cap is applied to bot replies, not to incoming webhook deliveries.
- The counter is stored in Durable Object storage and is reset automatically when the date in `QUOTA_TIME_ZONE` changes.
- Normal deploys keep the stored counter; the count is not reset just because new code is deployed.
- Messages without custom emoji and without `<tg-emoji>` HTML are ignored.
- A message that contains one or more custom/premium emoji gets one reply per emoji, in the order they appear. Each reply contains only that emoji and its own buttons. The id, HTML, and MarkdownV2 are available from the buttons. See [Telegram rate limits](#telegram-rate-limits) for the 20-emoji cap and send pacing.
- Info opens a mini app at `/emoji` with syntax-highlighted sticker JSON from `getCustomEmojiStickers`. It includes Copy JSON and tap-to-copy values. The Info button uses the primary style.
- URL is on the same row and opens `https://t.me/addemoji/<set_name>` for the sticker set. Copy ID, HTML, and MDv2 copy those values and use the success style.
- The same custom emoji is listed once. Use `/encode` when you want the whole message, including formatting and surrounding text, converted to Telegram HTML.
- Messages that contain `<tg-emoji emoji-id="...">` HTML are sent back with `parse_mode=HTML`, so Telegram renders premium emoji. Use `/decode` for any Telegram HTML, with or without that tag.

Supported entity conversions follow Telegram's [HTML style](https://core.telegram.org/bots/api#html-style) and [MessageEntity](https://core.telegram.org/bots/api#messageentity) types. Output uses the short tags:

- `bold` → `<b>` (`<strong>` is rewritten to `<b>`)
- `italic` → `<i>` (`<em>` is rewritten to `<i>`)
- `underline` → `<u>` (`<ins>` is rewritten to `<u>`)
- `strikethrough` → `<s>` (`<strike>` and `<del>` are rewritten to `<s>`)
- `spoiler` → `<tg-spoiler>` (`<span class="tg-spoiler">` is rewritten to `<tg-spoiler>`)
- `code` → `<code>`
- `pre` → `<pre><code>`, with `class="language-..."` when a language is set
- `blockquote` → `<blockquote>`
- `expandable_blockquote` → `<blockquote expandable>`
- `email` → `<a href="mailto:...">`
- `phone_number` → `<a href="tel:...">`
- `url` and `text_link` → `<a href="...">`
- `text_mention` → `<a href="tg://user?id=...">`
- `custom_emoji` → `<tg-emoji emoji-id="...">`
- `date_time` → `<tg-time unix="..." format="...">` (`format` is omitted when Telegram leaves it empty)

`mention`, `hashtag`, `cashtag`, `bot_command`, `bank_card_number`, and `ton_address` stay plain text. They are not HTML formatting. Rich-message quote types such as subscript, superscript, and mathematical expressions have no Bot API HTML tag, so they are not converted.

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

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md) for how to run the tests and how to extend the Telegram HTML tags. Bug reports can use the GitHub issue template.

## License

MIT. See `LICENSE`.
