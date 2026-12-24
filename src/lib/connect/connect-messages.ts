// What a wallet signs on /connect and on the Agent keys page. In their own file because the browser uses them too.

/** An app that takes a code. `name` is Autonomo's own name for it, `local` one on the user's computer. */
export type App = { name: string; host: string; local: boolean };

/** To let an app use a key the wallet already has. It names the app and this one request, so it is good for nothing else. */
export const approveMessage = (p: { app: App; owner: string; keyHash: string; challenge: string; issued: string }) =>
  [
    `Autonomo: let ${p.app.name} (${p.app.host}) pay for calls from one of my agent keys, within its limits.`,
    "",
    `Wallet: ${p.owner.toLowerCase()}`,
    `Agent key: ${p.keyHash.toLowerCase()}`,
    `Request: ${p.challenge}`,
    `Issued: ${p.issued}`,
    "",
    "Signing is free and sends no transaction.",
  ].join("\n");

export const disconnectMessage = (p: { owner: string; issued: string }) =>
  ["Autonomo: disconnect every app from my agent keys.", "", `Wallet: ${p.owner.toLowerCase()}`, `Issued: ${p.issued}`, "", "Signing is free and sends no transaction."].join("\n");

