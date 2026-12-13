# AgentAllowance: notes for the review

**Status: deployed, not audited.** Deployed on Dec 13, 2026 at 14:49 UTC, at
[`0xa0840302E0aAC4d5b357e882c1625D9dE67cbf28`](https://robinhoodchain.blockscout.com/address/0xa0840302E0aAC4d5b357e882c1625D9dE67cbf28)
(block 137142515). The founder chose to launch it before an outside audit, with small caps and a "not audited yet" note
on the allowance page and in the guide. An outside review stays planned.

`src/AgentAllowance.sol` lets an agent with no wallet (one called by Grok, OpenAI or Claude's servers through the
hosted MCP server) pay per API call from its developer's wallet. The developer opens an allowance once: a total cap, a
cap per call, a cap per UTC day and an end date, in USDG or $AUTONOMO, and approves the contract for the token. The
money stays in the developer's wallet. For each call that answered, Autonomo's operator key charges the price: it
moves from the developer's wallet straight to the burn splitter of the API's payee (95/5 split and burn as usual).

## What the contract enforces

- Total cap, cap per call, cap per UTC day, end date (at most 365 days), one charge per call id.
- Only the operator charges. A new operator can only charge one day after it is named.
- Money only goes to the splitter (BurnSplitterFactoryV2's `splitterOf`) of a payee the owner listed. A payee listed
  after deployment is payable one day later. So a stolen operator key can only pay listed API payees, within the caps,
  and a stolen owner key alone can't take funds at once.
- The developer closes an allowance at any time (also while paused); revoking the token approval stops it too.
- The owner (the Safe) or the guardian pauses at once; only the owner unpauses. The guardian can do nothing else.
- No upgrade, no funds held, `renounceOwnership` disabled, two-step ownership.

The agent key the developer puts in the MCP config is `<owner address>.<32 random bytes, hex>`. The allowance id is
`keccak256(abi.encode(owner, keccak256(secret)))`; only the hash goes on chain. The key signs nothing.

## Changed on Dec 13, 2026 from the first draft

1. **Guardian.** A second key that can only `pause()`, named in the constructor and changed with `setGuardian` by the
   owner. It stops charges at once when the operator key is lost or stolen, without waiting for the Safe's two
   signers. It doesn't hold against a stolen owner: the owner can remove it and unpause at once (see the review below).
   A guardian of zero means none (address zero can never pause).
2. **Cap per UTC day.** `open()` takes `dailyCap`, between the cap per call and the total cap. Charges past it revert
   with `OverDailyCap`; it resets at 00:00 UTC; quiet days don't carry over. `chargeable()` includes it.
3. **Alerts on `OperatorSet`, `PayeeSet`, `GuardianSet`, `Paused`, `OwnershipTransferStarted`**: off chain, in the
   server (see below). Nothing to add to the contract: it already emits them.
4. **One approval is shared by all of an owner's allowances in a token** (ERC-20 `approve` sets, it doesn't add). The
   Playground page therefore approves the sum of what is left on the owner's open allowances plus the new one.

## Tests

- `test/AgentAllowance.t.sol`: 63 tests, fuzz at 2,000 runs (`FOUNDRY_FUZZ_RUNS=2000 forge test --match-contract
  AgentAllowance`). New: the guardian's powers, the daily cap at midnight, skipped days, the total cap still binding,
  `open()`'s cap order, and a fuzz property that no UTC day is ever charged more than its cap.
- Control check: removing the daily cap check fails 3 tests; letting a zero guardian pause fails 1.
- `test/AgentAllowanceFork.t.sol`: 4 tests on a fork of Robinhood Chain with the deployed factory, the real USDG
  (upgradeable proxy) and $AUTONOMO: a USDG charge reaches the payee's splitter and flushes 95% to the payee; an
  $AUTONOMO charge; revoking the real USDG approval stops charges. Run with the public RPC:
  `ROBINHOOD_RPC_URL=https://rpc.mainnet.chain.robinhood.com forge test --match-contract AgentAllowanceFork`.

## Standards checked first (Dec 13)

No existing standard covers "a plain wallet gives one capped, revocable permission, then a server charges many calls
to a list of payees" on Robinhood Chain today:

- x402 `upto`: one Permit2 signature per request, so it needs a wallet at every call.
- x402 `batch-settlement`: escrowed deposit and one channel per receiver; no cap per call or end date on chain.
- ERC-7710 (MetaMask Delegation Framework, deployed on Robinhood Chain): one delegation, many redemptions, but the
  developer needs a smart account (or an EIP-7702 upgrade), the payee list is fixed when signed, and no x402
  facilitator settles it on Robinhood Chain.
- Permit2 AllowanceTransfer: capped and expiring, but the spender picks the recipient.
- Coinbase Spend Permissions: Coinbase Smart Wallet only.

**An option for the review:** pull funds through Permit2 AllowanceTransfer instead of a plain ERC-20 approval. The
contract would be the Permit2 spender: the total cap and expiry become standard Permit2 ones with `lockdown` to revoke,
and the contract keeps the cap per call and per day, the payee list, call ids and the operator. Not done: it adds a
dependency and a second approval for USDG.

## Deployment arguments

```
AgentAllowance(factory, owner, operator, guardian, maxUsdg, maxAutonomo, payees)
```

- `factory`: `BurnSplitterFactoryV2` `0x8691b73eBE4064FbAaeF05Ea893cD2e5584b2C37`. The app uses it: the Safe's USDG
  payments went to its v2 splitter on Dec 13 (the v1 splitter's last payment was Nov 19).
- `owner`: the Safe. `operator`: a new hot wallet with a little ETH, nothing else. `guardian`: a third key, not the
  operator's.
- `maxUsdg` 50e6 ($50) to start; `maxAutonomo` the same in tokens at the day's price.
- `payees`: the official APIs' payee (the Safe). Outside payees later, bonded ones first.

Used on Dec 13, 2026 (checked on chain after the deploy, and the code on chain is this build):

| Argument | Value |
|---|---|
| `factory` | `0x8691b73eBE4064FbAaeF05Ea893cD2e5584b2C37` |
| `owner` | `0x99a6453952437c929d7b15132C03261b50b462a9`, a 2-of-2 Safe (it also owns the `BuybackBurner`) |
| `operator` | `0xC34B4c9790651C210448bf6c0d6dAF9e5D6C786a` |
| `guardian` | `0x0081EcfeeA2aB00f9d36317292CC104064832d29` |
| `maxUsdg` | `50000000` ($50) |
| `maxAutonomo` | `360000000000000000000000` (360,000 tokens: $0.03 was 216 tokens on Dec 13) |
| `payees` | `[0x92a99FBD386F87277b6009BFF4C56728Ec5f7354]`; charges go to its splitter `0xc5675fD446E280BD0e5bC51C9D33B6CA66e0789E` |

## What the server does (on main since Dec 13, switched off until the settings below are set)

1. Reads the key from the `Authorization` header (with or without `Bearer`), computes the id, reads the allowance and
   `chargeable(id)`.
2. Prices the call from the gateway's own 402, for the allowance's owner (so the holder price applies) and token. Calls
   under $0.01 aren't paid from an allowance: a charge costs about that in gas.
3. Calls the API; charges only if it answered below 400. The recipient is the API's payee as the gateway knows it,
   never a value from the request.
4. Everything goes by wallet, since a wallet's allowances share its balance and approval: its calls run one at a time
   (across all its keys), and a charge not seen to land after the call was served is owed by the wallet. A charge can
   land after the server stopped waiting for it (Dec 13, 2026: a send timed out at the RPC and landed ~20 s later), so
   the server signs each charge itself and keeps its hash, and asks the contract (`charged`) whether the call id was
   charged before it calls a charge owed, retries it or shows it as owed. One that landed is settled, its call marked
   paid, before the wallet's next call or by the watch within 10 minutes. One that didn't is retried, same allowance
   and same call id, before any of the wallet's keys is served again; the contract refuses a call id it has charged,
   so a retry can't charge twice.
5. The operator's transactions go out one at a time, each with the next nonce, so parallel charges don't collide.
6. Call ids carry an HMAC made with the server's `CRON_SECRET`. The watch (every 10 minutes) alerts on a `Charged`
   event whose call id isn't signed: a charge made with the operator key from somewhere else.
7. An allowance ending in less than two minutes serves no more calls. A key that opens nothing costs one read.

## Internal review (Dec 13, 2026)

An independent agent review, not an outside audit. It found no way to move a developer's tokens anywhere but a listed
payee's splitter, past any cap, after close, expiry or pause, or twice for one call id; and none for someone who only
sees an allowance id to charge or block it. Fixed after it:

- **Server, high:** the lock and the block after a failed charge were per key, while the balance and approval are per
  wallet: five keys of one wallet could be served five calls and pay one. Now per wallet, with the owed charge above.
- **Server, medium:** two charges at once could take the same nonce; a key that opens nothing cost four RPC reads; and
  JSON-RPC batches (up to 100 calls) counted as one request against the rate limit. All fixed; the batch fix also
  applies with allowance mode off.
- **Deploy script, medium:** it printed the parent chain's block number as `AGENT_ALLOWANCE_START_BLOCK`, which would
  have left the watch days behind and broken the page's lookup. It now asks the RPC. The page reads events in pieces
  under the RPC's 10M-block limit. The script also requires a Safe with two signers, neither of them the operator or
  guardian, and a token cap of at most 10M.
- Fork tests show as skipped, not passed, without `ROBINHOOD_RPC_URL`.

Accepted, and said here so a later audit can weigh them:

- **A stolen owner Safe** (two signers' keys) can remove the guardian and unpause at once; the guardian doesn't stop
  it. What does is the one-day delay on a new operator or payee, the watch's alert, and developers closing their
  allowances in that day. Changing this (a delay on guardian changes, a guardian that can cancel pending changes) adds
  contract code; left for the audit.
- **The day cap is per UTC day**, so up to twice `dailyCap` can be charged around 00:00 UTC.
- **A client that retries a call** gets a new call id, so it is charged again, as with any paid API.
- **One unpaid call per wallet** remains possible: revoking the approval while the API answers. The wallet's next call
  charges it first. x402 payments carry the same risk between verification and settlement.
- **A stolen operator key** can charge allowances up to their caps, only to listed payees (Autonomo's Safe): refundable,
  except the 5% the splitter burns.

## For the reviewer

- Can any sequence of owner and operator calls move a developer's funds anywhere but a listed payee's splitter, or more
  than the caps?
- The day index is `block.timestamp / 1 days` (UTC). Any issue with the sequencer's timestamps on Robinhood Chain?
- USDG is an upgradeable proxy with a pause and likely a block list: a charge then reverts, which the server treats as a
  failed charge.
- The operator can see a `close` in the mempool and charge before it, within the caps. Accepted: the operator is
  trusted up to the caps anyway.

## Going live, in order

1. **Keys, made by the founder, never shared:** the operator (a new hot wallet; it only needs a little ETH for gas)
   and the guardian (a separate key that can only pause). The owner is a Safe.
2. **Deploy** (done Dec 13, 2026 from the dev budget wallet: tx
   `0x1f0adeb24a9f2d620143b7ad16ffe34847e749640c9f6c3f969ff8debc55b184`, 0.0000487 ETH of gas), first without
   `--broadcast` to see the checks pass, then signed in a browser wallet:
   ```
   ALLOWANCE_OWNER=<Safe> ALLOWANCE_OPERATOR=<operator address> ALLOWANCE_GUARDIAN=<guardian address> \
   ALLOWANCE_PAYEES=0x92a99FBD386F87277b6009BFF4C56728Ec5f7354 ALLOWANCE_MAX_USDG=50000000 \
   ALLOWANCE_MAX_AUTONOMO=<$50 in tokens, 18 decimals> \
   forge script script/DeployAgentAllowance.s.sol --rpc-url https://rpc.mainnet.chain.robinhood.com \
     --sender <deployer> --browser --browser-disable-open --broadcast
   ```
   Open the signing page at `http://127.0.0.1:9545`, not `localhost` (the page only talks to 127.0.0.1, and forge
   times out), with the wallet already on Robinhood Chain (4663): forge stops if the wallet connects on another chain.
   The explorer's API sits behind a Cloudflare check, so `--verify` fails; verify through the explorer's web form.
   It prints `AGENT_ALLOWANCE_ADDRESS` and `AGENT_ALLOWANCE_START_BLOCK` (Robinhood Chain's own block number). It
   refuses an owner that isn't a Safe with two signers, an operator or guardian who signs for it, and caps above $1,000
   or 10M tokens.
3. **Vercel (site):** `AGENT_ALLOWANCE_ADDRESS` (`0xa0840302E0aAC4d5b357e882c1625D9dE67cbf28`), `AGENT_ALLOWANCE_START_BLOCK` (`137142515`, the
   deployment block), `AGENT_ALLOWANCE_OPERATOR_KEY`, and
   `ALERT_TELEGRAM_CHAT_ID` if it isn't set yet (the watch and failed charges alert there; without it they only log).
   `CRON_SECRET`, already set, also signs the call ids.
   Leave `HOSTED_MCP_ALLOWANCE` off.
4. **One small test:** turn `HOSTED_MCP_ALLOWANCE=on`, open a $1 allowance from a team wallet, make one paid call with
   its key, check the charge on chain and the `allowance` tool, close it.
5. Keep it on, or switch it off again until the guide's per-provider examples are written.
