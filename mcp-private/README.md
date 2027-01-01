# Autonomo Private

Ask Autonomo's APIs about tokens and wallets on Robinhood from your own computer, without showing which wallet is asking. Two ways to use it:

- **With a pass** you bought at [autonomo.fun/private](https://autonomo.fun/private): [set it up](#with-a-pass).
- **Free, as a $AUTONOMO holder**, a number of calls a week: [set it up](#free-calls-for-holders).

It works as an MCP server in Claude, Codex, Cursor and other AI apps, or from the command line.

## With a pass

A pass holds 100 credits. Most answers cost one, a Token Report ten, and one that fails costs nothing.

1. Save the pass file from [autonomo.fun/private](https://autonomo.fun/private) on your computer, where only you can read it (`chmod 600`). Whoever has it can use it.
2. Add the program to your AI app, for example in Claude Code:

```
claude mcp add autonomo-pass -e AUTONOMO_PASS_FILE=/path/to/autonomo-private-pass.txt -- npx -y autonomo-private@0.2.0
```

Or in an app with a JSON file:

```json
{
  "mcpServers": {
    "autonomo-pass": {
      "command": "npx",
      "args": ["-y", "autonomo-private@0.2.0"],
      "env": { "AUTONOMO_PASS_FILE": "/path/to/autonomo-private-pass.txt" }
    }
  }
}
```

3. Ask: "Check this token privately: 0x…"

The pass keeps working on the page too. Neither knows what the other spent, so a credit that turns out to be used is replaced by another. Buying the pass was public, like any transaction: what stays hidden is which questions are yours. You are one among everyone who bought a pass, and `status` says how many that is.

## Free calls for holders

| $AUTONOMO held | Calls a week |
| --- | --- |
| 250,000 | 20 |
| 1,000,000 | 40 |
| 2,500,000 | 100 |
| 5,000,000 | 200 |

What counts is your average balance at the last seven midnights, UTC. After a purchase, calls come after a few days. Weeks start on Monday, 00:00 UTC. Most answers count for one call, a Token Report for five. A call that fails costs nothing. All holders together also have a limit for the week, so the calls can run out sooner.

### Set it up

1. Make a new wallet and send it your $AUTONOMO, and nothing else. **Never use your main wallet**: this program needs the wallet's private key in a file on your computer, and whoever gets that file gets the tokens.
2. Save its private key in a file only you can read (`chmod 600 key.txt`).
3. Add the program to your AI app, for example in Claude Code:

```
claude mcp add autonomo-private -e AUTONOMO_HOLDER_KEY_FILE=/path/to/key.txt -- npx -y autonomo-private@0.2.0
```

Or in an app with a JSON file:

```json
{
  "mcpServers": {
    "autonomo-private": {
      "command": "npx",
      "args": ["-y", "autonomo-private@0.2.0"],
      "env": { "AUTONOMO_HOLDER_KEY_FILE": "/path/to/key.txt" }
    }
  }
}
```

4. Ask: "Check this token privately: 0x…"

From the command line: `npx autonomo-private@0.2.0 status`, `apis`, or `call token-risk /risk/0x…`, with the same variable set.

It needs Node.js 22 or later on Linux or macOS (on Windows, inside WSL), about 400 MB of disk and 1 GB of free memory: the proof tool is large. A holder's first proof also downloads a public file of 4 MB from Aztec, who make that tool, and checks its fingerprint. It doesn't run on a phone.

## How it works

With a pass, it reads the list of all passes from a Robinhood node, and proves in zero knowledge: "I know the secret of one of them, and this is a credit of it." The credit's stamp stops it from being spent twice, and says nothing about whose it is. As a holder:

1. It reads the list of holders and their transfers of the last week from a Robinhood node, and works out who has how many calls.
2. It proves in zero knowledge: "I hold the key of one of the wallets in this list, and I have calls left this week."
3. It encrypts your question and the proof and sends them through public relays that Autonomo doesn't run.
4. Autonomo checks the proof, asks the API, and sends the answer back the same way.

It never contacts autonomo.fun, and never falls back to it. If the relays don't work, it says so.

## Who sees what

| | Autonomo | The relays | The Robinhood node | Your AI app |
| --- | --- | --- | --- | --- |
| Which wallet is asking | No | No | No | No |
| How much it holds, or how many calls it used | No | No | No | The calls left |
| Your question and the answer | **Yes** | No | No | **Yes** |
| When you ask | **Yes** | **Yes** | When you read the list | **Yes** |
| Your IP address | No | **Yes** | **Yes** | Yes |

What it can't hide:

- With a pass, the wallet that bought it is on the chain. With few passes sold, or a question right after the purchase, someone could guess.
- As a holder, you are one among the wallets on the list. `status` says how many there are. Some may belong to the same person.
- A question can say who you are: asking about your own wallet does. So does asking the same thing on the site, or with a tool that pays from your wallet.
- Autonomo and a relay together could link your IP address to your question. A VPN hides it from the relays.
- Sending tokens from your main wallet to the new one is public. It doesn't show that you use this.

You don't have to trust Autonomo for the list. The program checks it against the chain and refuses one that leaves out a holder with calls: a shorter list could be used to find out who is asking.

## Read the code

- `index.mjs` is the whole program, not minified. It is put together from `mcp-private/src` and `src/lib/private` in Autonomo's repository.
- `pass-proof.mjs` makes a pass's proofs, with Semaphore's circuit (`pass/`), and checks those files' fingerprints first.
- `proof.mjs` makes a holder's proof, and `setup.mjs` fetches and checks the public file it is built on. `circuit/src/main.nr` is what gets proven, in Noir, and `circuit.json` is that file compiled with Noir 1.0.0.
- The version above is fixed on purpose. A new one only runs when you change the number.

What is kept on your computer, in `~/.autonomo-private`: which of the week's calls or the pass's credits are used, and the day's list of holders. No key, no pass and no question.

## Settings

| Variable | |
| --- | --- |
| `AUTONOMO_PASS_FILE` | The file with your pass. Not together with a holder's key: to use both, add the program twice |
| `AUTONOMO_HOLDER_KEY_FILE` | The file with the wallet's private key |
| `AUTONOMO_HOLDER_KEY` | Or the key itself. A file is safer |
| `ROBINHOOD_RPC_URL` | Another Robinhood node than the public one |
| `PRIVATE_LINE_KEY`, `PRIVATE_LINE_RELAYS` | Another desk or other relays. Built in otherwise |
| `PRIVATE_PASS_ADDRESS` | Another pass contract. Built in otherwise |
| `AUTONOMO_PRIVATE_DIR` | Another folder than `~/.autonomo-private` |

MIT. A holder's proof uses [Noir](https://noir-lang.org) and [Barretenberg](https://github.com/AztecProtocol/barretenberg), messages use Nostr's public standards (NIP-01, NIP-44). A pass's proof uses [Semaphore](https://semaphore.pse.dev)'s circuit, run by [snarkjs](https://github.com/iden3/snarkjs), which npm installs as a package of its own, under GPL-3.0.
