export const EMOJI_MINI_APP_HTML = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>Info</title>
  <script src="https://telegram.org/js/telegram-web-app.js"></script>
  <style>
    :root {
      color-scheme: dark;
      --bg: var(--tg-theme-secondary-bg-color, #17212b);
      --card: var(--tg-theme-bg-color, #0e1621);
      --text: var(--tg-theme-text-color, #f5f7fb);
      --muted: var(--tg-theme-hint-color, #8b9bb0);
      --button: var(--tg-theme-button-color, #2ea6ff);
      --button-text: var(--tg-theme-button-text-color, #ffffff);
      --key: #7dd3fc;
      --string: #86efac;
      --number: #fca5a5;
      --literal: #c4b5fd;
    }
    * { box-sizing: border-box; }
    body { margin: 0; background: var(--bg); color: var(--text); font: 15px/1.45 -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; }
    main { display: flex; flex-direction: column; gap: 12px; min-height: 100vh; padding: 16px; }
    header { display: flex; align-items: center; justify-content: space-between; gap: 12px; }
    h1 { margin: 0; font-size: 18px; }
    p { margin: 2px 0 0; color: var(--muted); font-size: 13px; }
    button { border: 0; border-radius: 12px; background: var(--button); color: var(--button-text); font: 600 15px/1 inherit; padding: 12px 16px; }
    button:disabled { opacity: 0.55; }
    pre { flex: 1; overflow: auto; margin: 0; padding: 16px; border-radius: 16px; background: var(--card); color: var(--text); font: 13px/1.55 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; white-space: pre; }
    .key { color: var(--key); }
    .string { color: var(--string); }
    .number { color: var(--number); }
    .literal { color: var(--literal); }
  </style>
</head>
<body>
  <main>
    <header>
      <div>
        <h1>Emoji info</h1>
        <p id="status">Loading JSON...</p>
      </div>
      <button id="copy" type="button" disabled>Copy JSON</button>
    </header>
    <pre id="json"></pre>
  </main>
  <script>
    const output = document.querySelector("#json");
    const button = document.querySelector("#copy");
    const status = document.querySelector("#status");
    const telegram = window.Telegram?.WebApp;
    const id = new URLSearchParams(location.search).get("id") || "";
    let raw = "";

    telegram?.ready();
    telegram?.expand();

    button.addEventListener("click", async () => {
      if (!raw) return;
      let copied = false;
      if (navigator.clipboard?.writeText) {
        try {
          await navigator.clipboard.writeText(raw);
          copied = true;
        } catch {}
      }
      if (!copied) {
        const area = document.createElement("textarea");
        area.value = raw;
        area.setAttribute("readonly", "");
        area.style.position = "fixed";
        area.style.opacity = "0";
        document.body.append(area);
        area.select();
        copied = document.execCommand("copy");
        area.remove();
      }
      button.textContent = copied ? "Copied" : "Copy failed";
      status.textContent = copied ? "JSON copied" : "Could not copy JSON";
      if (copied) telegram?.HapticFeedback?.notificationOccurred("success");
    });

    function escapeHtml(value) {
      return String(value).replace(/[&<>]/g, (char) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" })[char]);
    }

    function highlight(value) {
      return escapeHtml(value).replace(/("(?:\\\\.|[^"\\\\])*")\\s*:|("(?:\\\\.|[^"\\\\])*")|\\b(true|false|null)\\b|-?\\d+(?:\\.\\d+)?(?:[eE][+-]?\\d+)?/g, (token, key, string, literal) => {
        if (key) return '<span class="key">' + key + "</span>:";
        if (string) return '<span class="string">' + string + "</span>";
        if (literal) return '<span class="literal">' + literal + "</span>";
        return '<span class="number">' + token + "</span>";
      });
    }

    fetch("/emoji.json?id=" + encodeURIComponent(id))
      .then(async (response) => {
        const payload = await response.json();
        if (!response.ok) throw new Error(payload.description || "Failed to load JSON.");
        raw = JSON.stringify(payload, null, 2);
        output.innerHTML = highlight(raw);
        button.disabled = false;
        status.textContent = "Tap a value or copy the full JSON";
      })
      .catch((error) => {
        output.textContent = error.message;
        status.textContent = "Could not load JSON";
      });

    output.addEventListener("click", (event) => {
      const token = event.target.closest(".string, .number, .literal");
      if (!token || !navigator.clipboard?.writeText) return;
      const value = token.classList.contains("string") ? JSON.parse(token.textContent) : token.textContent;
      navigator.clipboard.writeText(String(value)).then(() => {
        status.textContent = "Copied value";
      }).catch(() => {});
    });
  </script>
</body>
</html>`;

