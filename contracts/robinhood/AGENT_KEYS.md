# AgentKeys: notes for the review

**Status: deployed and in use, confirmed by Kann Audits on Dec 22, 2026.** Kann's public
[report](https://kannaudits.com/audits/autonomo-agent-allowances-december-2026) covers the first
version, not this one. Written and deployed on Dec 21, 2026, at
[`0xe57658D156d488A48bd7eB79018c80D33a92F1eC`](https://robinhoodchain.blockscout.com/address/0xe57658D156d488A48bd7eB79018c80D33a92F1eC) (block 143465770), with
its source verified on the explorer. The site works with either version: the address in its settings says which (see
"Moving from the first version").

`src/AgentKeys.sol` is the second version of `AgentAllowance` (see [`AGENT_ALLOWANCE.md`](AGENT_ALLOWANCE.md), which
stays the record of the first). It does the same job: an agent with no wallet pays per API call from its developer's
wallet, within a total cap, a cap per call, a cap per UTC day and an end date, and each charge goes straight to the
burn splitter of the API's payee. The name follows the product: the page where a developer makes one is "Agent keys".

## Why a new contract

`AgentAllowance` can't be changed. Its audit left three points for "the next version", and the first of them has to be
in place before any payee that isn't Autonomo's own is listed: an allowance there pays any payee that is payable when
the charge is made, also one listed after the developer opened it. This is that version.

## What changed from AgentAllowance

| Change | In the code | It answers |
|---|---|---|
| An allowance pays only the payees that were payable at one moment, which its owner names when opening it | `Allowance.payeesAsOf`, set in `open` from its new last argument `asOf`; `charge` keeps the first version's payee check and adds one: `payeeFrom[recipient] <= payeesAsOf`, or it reverts with `PayeeListedLater` | The audit's I-02, with its first option |
| The allowance's own owner, and nobody else, can move that moment forward | `acceptPayees(id, asOf)`, and the event `PayeesAccepted`, which `open` emits too | Not in the audit. It keeps the rule above usable while APIs are being added (see the next section) |
| The moment is the one the owner names, not the time of the block that runs the transaction | `asOf` in both: never later than the block, and in `acceptPayees` never earlier than the moment the allowance has, or `BadAsOf` | A transaction that runs later than it was signed (see "The moment is the developer's") |
| The server can ask whether one allowance can pay one payee | `canPay(id, recipient)`, a view | Needed with the rule above: `isPayee` no longer says it |
| A removal that changes nothing emits nothing | `setPayee(x, false)` returns early when `x` isn't listed | The audit's I-04 |
| The trust-model comment names the owner, the payees and the operator apart, and says what a stolen key of each can do | The contract's header comment | The audit's I-03 |
| The name | `AgentKeys` | The product's name |

Nothing else differs: the same events, constructor arguments, caps, delays, pause and guardian. `open` takes one more
argument, and there are one new function, one view, one event and two errors. Without comments, 20 lines are new (the
field, the event, the two errors, the check of the moment in `open` and the event it emits there, one condition in
`charge`, the nine lines of `acceptPayees`, the three of `canPay`, the early return) and three places changed (the
contract's name, `open`'s arguments, and the line that sets the new field). In `charge` the only difference is that
one added condition, so for the same allowance and the same payee list it accepts no charge the first version would
refuse. An allowance's id is derived the same way (`keccak256(owner, keyHash)`), so the same agent key can be opened
here.

`payeesAsOf` shares a storage slot with `daySpent`, so an allowance takes no more slots than before.

## The payee rule, and accepting payees

**The rule.** An allowance pays the payees that were payable at one moment, which its owner names when opening it. A
payee that became payable after that moment can't be paid from it: one listed later, one still in its one-day delay
then, or one removed and listed again since.

**What the rule would cost alone.** Every API listed after a developer made their key would be out of that key's reach
for good. To use it the developer would open a new key and put it in the agent's configuration, and do so again for
the next API. A payee removed and listed again, or one that moves to a new address, would cut every open key off.

**`acceptPayees`.** The developer who opened an allowance can move its moment forward, with one transaction from the
same wallet. From then on the allowance pays the payees that were payable at the moment that transaction names. The
agent key stays the same, so nothing changes for the agent.

- Only the allowance's owner can call it. The contract's owner, the operator and the guardian can't: nobody accepts a
  payee in a developer's name.
- It takes the payees whose delay was over at the moment named, never one still in its delay then. That moment can't
  be later than the block, so nobody can slip a payee in ahead of the developer's transaction: every payee it accepts,
  other than those given at deployment, had been publicly listed for a day by the moment named.
- It changes nothing else. The caps, what was spent, the day's count, the end date and the call ids already charged
  all stay.
- It doesn't work while paused, or on a closed allowance.

**Why it isn't automatic.** Automatic is what the first version does, and what the audit's I-02 is about: a later
payee would be payable from allowances whose developers never saw it. Here a developer who does nothing is never
charged towards a payee listed after their last signature.

## The moment is the developer's

`open` and `acceptPayees` don't take the moment from the block that runs them. The developer names it (`asOf`), and
the page gives the chain's time when it read the list of payees it shows.

**Why.** A transaction can run later than it was signed. One signed by the owners of a Safe can be run by anyone who
has the signatures, and one that failed keeps its place and can be run again. Any transaction can wait. Dated by its
block, a transaction signed today and run next month would accept what is payable next month. A stolen owner key
could use that: list a payee of its own, name itself operator, wait a day, then run a developer's old signed
`acceptPayees`. With `asOf` that transaction accepts what was payable at the moment it names, whenever it runs, so
the old signature gains nothing.

**What the contract checks.**

- The moment can't be later than the block that runs the transaction (`BadAsOf`).
- `acceptPayees` can't move it back (`BadAsOf`): an older transaction run after a newer one fails and changes nothing.
- A moment long past is allowed: it can only pay fewer payees. An allowance opened for a moment before the deployment
  pays nobody until its owner accepts the payees.

**What it can't check.** The contract compares the moment with the block that runs the transaction, not with the time
it was signed at. A developer who signs a moment still to come accepts whatever becomes payable by then. So a front
end names a moment already past. The page does: the time of the latest block it read, less five seconds (a wallet
tries a transaction on its own node first, which can be a little behind).

## What a stolen key can do now

**The owner key.** In the first version it could list a payee of its own, name itself operator, wait a day and charge
every open allowance to that payee. Here it can charge that payee only from allowances whose developers open, or
accept payees, naming a moment at which it was already payable, a day after its listing became public. Running a
developer's older signed transaction doesn't help it. A pause stops accepting as well as opening and charging. On
every other allowance it can only do what a stolen operator key can. It still moves no money at once; at once it can
pause and unpause, remove a payee, and change the guardian and the highest cap of new allowances.

**The operator key.** It can charge an open allowance, within its caps, towards any payee that allowance can pay. If
one of those is an outside API's payee, 95% goes to that provider, and a refund depends on them. A developer accepts
the list as it stood at the moment they name, so the page has to show it.

## Not changed, and still true

Accepted in the first version's notes, and the same here:

- A stolen owner Safe can remove the guardian and unpause at once. The one-day delay on a new operator or payee, the
  watch's alerts and, now, the payee rule are what stand against it.
- The day cap is per UTC day, so up to twice `dailyCap` can be charged around 00:00 UTC.
- The operator can see a `close` in the mempool and charge before it, within the caps.
- One token approval is shared by all of an owner's allowances in that token.

New with the rule, and accepted:

- `acceptPayees` takes all the payees payable at its moment or none: a developer can't pick among them. The page
  names each one before the wallet asks.
- A payee removed and listed again is out of reach of every open allowance until each developer accepts the payees.

## A second pass before deployment

Before the deployment the contract was read and attacked a second time, independently of its writing. This was our own
check, not Kann's.

- **One finding, low: fixed.** The first draft dated `open` and `acceptPayees` by their block. Shown on a fork with a
  real Safe: a developer's signed `acceptPayees`, run by a thief a day after the thief listed a payee, accepted that
  payee. `asOf` is the fix. The same sequence run again accepts nothing new, and both charges revert with
  `PayeeListedLater`.
- **What remains of it:** a moment still to come when it is signed, as described above. The contract can't see when
  a transaction was signed.
- **Compared with the first version:** 400 random runs of the two contracts side by side. Every charge this one took,
  the first version took with the same result. Every charge it refused, the first version refused for the same
  reason, except those refused as `PayeeListedLater`. Every opening had the same result and the same id.
- **The deploy script** passed wrong settings in a simulation (the two Safes swapped, caps 20 times the first
  version's and more). It now reads the first version's parties and caps from the chain and stops on any other.

## Tests

- `test/AgentKeys.t.sol`: 87 tests, fuzz at 2,000 runs (`FOUNDRY_FUZZ_RUNS=2000 forge test --match-path
  test/AgentKeys.t.sol`). The first version's 63 tests are all there, three of them rewritten for the new rule. New
  for the rule: the auditor's I-02 case turned around (a payee listed 14 days after an allowance was opened isn't paid
  from it), an allowance opened during a payee's delay, the second a payee becomes payable, a payee removed and listed
  again, a stolen owner key, `canPay`. New for `acceptPayees`: it lets an older allowance pay a later payee and moves
  nothing else, it doesn't take a payee still in its delay, only the allowance's owner can call it, not when closed,
  not while paused, a payee listed again, the caps and the end date still bind, a charged call id stays charged. New
  for the moment: `open` stores and emits the one given, one later than the block is refused in both functions,
  `acceptPayees` can't move it back, an acceptance or an opening run later than it was signed takes only what was
  payable at its moment, and a stolen owner key that runs a developer's old signed acceptance gains nothing (with a
  wallet whose signed calls anyone can run later, as a Safe's are). New for `setPayee`: the auditor's I-04 case turned
  around. Two fuzz properties: an allowance pays a payee if and only if the payee was payable at the moment it was
  opened for; and what an open allowance can pay grows only when its own owner accepts, and then to exactly the payees
  payable at the moment named, whatever the contract's owner lists, removes and lists again.
- Control check: 29 changes that each undo or break one part each fail at least one test. For the rule: the new
  condition removed, the first version's payee check removed, the moment's own second excluded, the moment not stored,
  the early return removed, `canPay` asking only about now, `canPay` not asking about now, no delay on a listing. For
  `acceptPayees`: callable by anyone, on a closed allowance, while paused, taking payees still in their delay, taking
  every future payee, writing nothing, emitting nothing, forgetting what was spent, forgetting what was spent that
  day, and not answering for an unknown allowance. For the moment, in `acceptPayees` and in `open`: dated by the block
  that runs it, a moment later than the block taken, the block's own second refused, the event carrying the block's
  time; and for `acceptPayees` the moment moving back and the moment it already has refused; for `open`, no event.
- `test/AgentKeysFork.t.sol`: 5 tests on a fork of Robinhood Chain with the deployed factory, the real USDG and
  $AUTONOMO: the first version's four, and the payee rule with `acceptPayees` on the real USDG. Run with the public
  RPC: `ROBINHOOD_RPC_URL=https://rpc.mainnet.chain.robinhood.com forge test --match-path test/AgentKeysFork.t.sol`.
- The first version's own tests still pass beside them, unchanged.

- `script/DeployAgentKeys.s.sol` is the first version's deploy script for this contract, with the same settings and
  the same checks (the owner a Safe with two signers, roles that don't share a key, small caps). This deployment keeps
  the first version's parties and caps, so the script reads them from the first version on chain and stops on another
  owner, operator, guardian or cap, and on a payee the first version doesn't pay. Simulated against the chain: the
  planned settings pass, and seven wrong ones each stop it (a cap with one more zero, the caps swapped, the two Safes
  swapped, the operator and the guardian swapped, a payee the first version doesn't pay). Rehearsed on a fork of the
  chain as the deploying wallet: the deployment, then 61 checks of what it left (the roles and caps, a key's life with
  real USDG, the payee rule with `acceptPayees` and its moment, pause and close). The creation code it sends is the
  build's plus the constructor arguments. Its checks after the deployment run in the simulation only, so after the
  real one the code and the roles are read from the chain.
- `flat/AgentKeys.flat.sol` is the one-file copy for the explorer. Compiled alone with the project's settings, its
  code is the build's.
- Slither 0.11.6 gives this contract two informational notes, both in the token transfer helper (inline assembly and
  a low-level call), the same two it gives the first version, and none in the new code.
- The site's own tests (`src/lib/mcp/allowance-mode.test.ts`, `allowance-chain.test.ts`, `allowance-watch.test.ts`)
  cover both versions: the refusal for an API listed later, `canPay`, the first version's shorter allowance, a charge
  on its way during a switch, a charge on record from before records named their contract, the watch's place per
  contract and its line about the first version. 19 changes that each undo one part each fail at least one test.
- On a fork of the chain, with the contract as the deploy script leaves it: the site's own code in 13 steps (a paid
  call, the refusals, an acceptance signed before an API was payable and run after, the same key after
  `acceptPayees`, the first version beside it, the watch), and the page in a browser with a stand-in wallet, 67 checks
  on this contract and 38 on the first version (what a new key pays, the note on a key's row, the include, a rejection
  in the wallet, phone and desktop widths). In the page's test the chain moves ten minutes on between the page's
  reading of the payees and each transaction, and the key's moment is the reading's. A page changed to date them when
  it sends fails those two checks.

## Moving from the first version

A new contract has a new address, and nothing moves over by itself: each developer opens a key here and approves this
contract for the token. On Dec 21, 2026 (block 143290538) the first version had 3 allowances, all opened by the team's
own two wallets, 2 of them still open, and 16 charges, all to the official APIs' payee. So today the move costs
nothing to anyone else.

The site works with either contract, and the address in its settings (`AGENT_ALLOWANCE_ADDRESS`, with
`AGENT_ALLOWANCE_START_BLOCK`) says which: `src/lib/mcp/allowance-rules.ts` knows the first version by its address and
takes any other for AgentKeys. So the code can be live before the switch, and the switch, or the way back, is a change
of those two settings.

- **The server** asks `canPay` where it asked `isPayee`, reads `payeesAsOf`, and tells a key that can't pay a newer
  API where its owner can include it. A charge that is on its way during the switch is settled on the contract it was
  sent to: each charge on record names its contract, and one from before that names none is the first version's.
- **The page** (`/mcp/allowance`) says which APIs a new key pays before a developer makes one, read from the
  contract's events each time the dialog opens. A key that doesn't pay a newer API says so on its row, with a button
  that calls `acceptPayees`. Both transactions carry the moment of the reading the page shows, so the wallet signs for
  the APIs the page names.
- **The watch** keeps its place per contract, so it reads the new one from its start block. While the first version
  isn't paused it says so on every run.

In order:

1. The deployment, with `script/DeployAgentKeys.s.sol`, and the source verified on the explorer. Done on Dec 21,
   2026: the creation code on chain is the build's plus the settings below, and the roles, caps and payee read back
   from the chain are those settings.
2. A first transaction from the owner Safe, which has sent none yet (Dec 21, 2026). Only it can unpause, list a payee
   or change a cap here, so it should be known to work before it is needed.
3. The two settings, and a redeploy of the site.
4. One paid call with a new key.
5. The first version: paused by the guardian, its open allowances closed, the approvals to it set to zero. Until it is
   paused, the operator's key can still charge its open allowances, and nothing watches it.
6. The outside review of this contract, as a comparison with the first version: confirmed by Kann on Dec 22, 2026. The
   caps stay small for now.
7. The guide, these notes and the changelog.

## Settings for the deployment

The script takes the first version's settings, and stops on any other party or cap than the first version's own:

1. **The payees listed at deployment:** the official APIs' payee only. It is payable from the deployment's own second.
   Any other is listed later by the owner, is payable a day after, and then only by keys made, or accepting payees,
   for a moment after that.
2. **The name:** the contract is renamed. Every function, event and error keeps the first version's name, which keeps
   the comparison small, and the server's files, its settings and the `allowance` tool keep the old word.
3. **The caps:** 50 USDG and 360,000 $AUTONOMO per allowance, as the first version has.
4. **The roles:** the first version's owner Safe, operator and guardian.

## For the reviewer

- `charge` is the first version's with one condition added after the payee check. Nothing in it was removed or
  reordered.
- `acceptPayees` is not among the audit's options for I-02. Does it keep I-02's point: that a developer who does
  nothing can't be charged towards a payee listed after they opened?
- The moment comes from the caller in `open` and in `acceptPayees`. Is there a moment a caller can name, or an order
  of transactions, that lets an allowance pay a payee that wasn't payable at a moment its owner named? The one case
  known is a moment still to come when it was signed.
- `open` emits `Opened`, as in the first version, then `PayeesAccepted` with the moment. An allowance's moment is the
  `asOf` of its last `PayeesAccepted`. It can be earlier than that event's block, and zero.
- `canPay` has no check that the allowance exists: an unknown id has `payeesAsOf` zero, and a payable payee's date is
  never zero.
- Can any sequence of calls by anyone but an allowance's owner make it able to pay a payee it couldn't pay before?
