# Contributing

Thanks for helping. This bot converts Telegram messages to HTML and HTML back to messages. Keep that behavior stable.

## Run the tests

Node.js 20 or newer:

```bash
npm install
npm test
```

`npm test` runs `test/index.test.js` and `test/render.test.js`. No Cloudflare account is required. One existing test waits on retry timing and takes about 20 seconds.

## Stay dependency-free

Do not add an HTML or Markdown library. The Worker maps Bot API tags directly in `src/render.js`. A general parser does not fit a long-lived Worker and is not needed for Telegram's small tag set.

To support a new tag:

1. Check the current list at [Telegram HTML style](https://core.telegram.org/bots/api#html-style).
2. Extend `src/render.js` and the matching cases in `test/render.test.js`.
3. Keep pull requests aligned with that page. If Telegram adds or renames a tag, update the encoder, the decoder rewrite, and the README list together.

## Pull requests

- Change only what the issue needs. Do not change encode/decode tag behavior unless that is the point of the change.
- Do not hardcode a personal contact, locale, or time zone. Use `SUPPORT_CONTACT` and `QUOTA_TIME_ZONE`.
- Do not put `SUPPORT_CONTACT` in `wrangler.toml`.
- Leave the daily cap number at `10000` unless a change is specifically about the cap.

## Reporting a bug

Open a GitHub issue with the bug report template: what happened, what you expected, and the Worker and Telegram versions you used.
