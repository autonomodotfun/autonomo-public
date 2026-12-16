// Alerts for the team from the tools API, the same way the site sends them (src/lib/alerts.ts): a Telegram message to
// the team chat, and always a log line.
//
// Env: ALERT_TELEGRAM_CHAT_ID (the chat that gets alerts) and TELEGRAM_BOT_TOKEN (the bot that sends them). Without
// both, alerts only reach the log.

const esc = (s) => String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/** Sends the alert to the team chat and always writes it to the log. Returns whether the chat got it. Never throws. */
export async function alertTeam(title, lines, { fetcher = fetch } = {}) {
  console.error(`ALERT: ${title}`, lines);
  const chat = process.env.ALERT_TELEGRAM_CHAT_ID?.trim();
  const token = process.env.TELEGRAM_BOT_TOKEN?.trim();
  if (!chat || !token) return false;
  const text = [`<b>${esc(title)}</b>`, ...lines.map((l) => `• ${esc(l)}`)].join("\n");
  try {
    const res = await fetcher(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: chat, text, parse_mode: "HTML", disable_web_page_preview: true }),
      signal: AbortSignal.timeout(5_000),
    });
    return res.ok;
  } catch {
    // The address carries the bot's token, so the error itself is never logged.
    console.error("alert: Telegram didn't take the message");
    return false;
  }
}
