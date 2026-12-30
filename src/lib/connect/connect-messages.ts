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

/** To let an app use the wallet's free holder calls. It names no key and no amount, since there is no money in it. */
export const freeMessage = (p: { app: App; owner: string; challenge: string; issued: string }) =>
  [
    `Autonomo: let ${p.app.name} (${p.app.host}) use the holder calls of this wallet.`,
    "",
    `Wallet: ${p.owner.toLowerCase()}`,
    `Request: ${p.challenge}`,
    `Issued: ${p.issued}`,
    "",
    "Signing is free and sends no transaction. It gives no access to your tokens or money.",
  ].join("\n");

export const disconnectMessage = (p: { owner: string; issued: string }) =>
  ["Autonomo: disconnect every app from my agent keys.", "", `Wallet: ${p.owner.toLowerCase()}`, `Issued: ${p.issued}`, "", "Signing is free and sends no transaction."].join("\n");

