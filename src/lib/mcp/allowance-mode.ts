import { formatUnits, type Hex } from "viem";
import { isArenaGateway } from "@/lib/arena/arena";
import { officialPathAllowed } from "@/lib/gateway/official-paths";
import type { AllowancePayer } from "./hosted";
import {
  CALL_BUDGET_MS,
  FIRST_VERSION,
  HELD_MS,
  HELD_PREFIX,
  LAST_PREFIX,
  LOCK_MS,
  LOOK_MS,
  MIN_CHARGE_USDG,
  OWED_PREFIX,
  PENDING_LOOKS,
  PENDING_PREFIX,
  PENDING_STEP_MS,
  REPEAT_MS,
  SEND_MARGIN_MS,
  USDG_ADDRESS,
  contractOf,
  heldName,
  heldPrefixOf,
  lastName,
  lockName,
  over,
  parseHeld,
  parseLast,
  parseOwed,
  parsePending,
  pendingName,
  priceIn,
  refusal,
  type AgentKey,
  type Allowance,
  type ChargeState,
  type Held,
  type LastCall,
  type PayeeState,
  type Pending,
  type Sent,
} from "./allowance-rules";
import { ALLOWANCE_PAGE } from "./hosted-info";
import { answerText, text, type ToolResult } from "./x402-pass";

// Allowance mode: a call paid from an agent key's on-chain allowance instead of by x402 (allowance-rules.ts says why).
// The order matches the gateway's: check the key, price the call, check the allowance covers it, call the API, charge
// only when the API answered below 400, and give the answer only once its charge has landed, as x402 withholds an
// answer whose payment doesn't settle. The charge is the operator's transaction on the allowance contract (AgentKeys,
// or the first version, AgentAllowance); the money goes from the developer's wallet to the API payee's burn splitter.
// The answer carries the transaction.
//
// On AgentKeys a key pays the payees that were payable when its owner made it, or last accepted the payees. An API
// whose payee was listed later is refused before it is called, with where the owner can include it (the Agent keys
// page): the key stays the same.
//
// The key is checked before anything else: a key that doesn't open an allowance of the wallet it names gets the same
// short refusal, and nothing of that wallet is locked, read or charged for it. The same goes for a key whose allowance
// was closed or has ended (a leaked key is revoked by closing its allowance): it is told so, and that is all.
//
// Everything else is per wallet (the key's owner), since a wallet's allowances share its balance and approval: its
// calls run one at a time. A charge the contract refuses, or that can no longer land, leaves nothing owed: the answer
// is withheld.
//
// Before a charge is sent, the call's row, its answer and the signed charge are stored (the pending record). So a
// charge that is out is always on record, even if the call is stopped right after sending it. The call then waits for
// the charge, within its time (CALL_BUDGET_MS from its start): once it lands the record is cleared and the answer
// given; if it isn't seen to land in that time, the call says the answer is held. The wallet's next call waits until it
// has landed (the call is marked paid and the allowance tool gives its answer for an hour) or can no longer land
// (nothing is charged). The watch settles these every 10 minutes too (settlePending), except while a call of the
// wallet runs: the charge is then that call's to send and to settle.
//
// From the moment a charge is on record, only the chain says where it stands (chargeState), never the error its send
// ended in: a send that failed may have arrived all the same. A call is told that nothing was charged only when nothing
// was sent, or when the chain shows that its charge can never land. One signed transaction is out for a call at a time:
// it is sent again as it is if the node lost it, and another is signed only once it can never land. So a call can't be
// charged twice; the contract also refuses a call id it has charged.
//
// A key's last paid call is kept for two minutes (REPEAT_MS): the same call again from that key in that time gets the
// answer it paid for, not a second charge. A client that gave up on a call and asked again, or whose request reached
// us late, so pays once.
//
// Everything that touches the chain, the database or the API comes in `deps`, so the order of things is tested
// without them (allowance-mode.test.ts). allowance-chain.ts gives the real ones.

export type GatewayLike = { id: number; slug: string; name: string; status: string; owner: string; payTo: string | null; upstreamUrl: string };

export type { ChargeState };

/** What is needed to mark a call paid: its row, or for an old record the call's API, amount and time. */
export type PaidCall = { slug: string; amount: string; at: string; row?: number };

export type AllowanceDeps = {
  chain: {
    allowanceOf(id: Hex): Promise<Allowance>;
    chargeable(id: Hex): Promise<bigint>;
    /** Whether the allowance `id` can pay `recipient`, and if not, whether its owner could let it (PayeeState). */
    payee(id: Hex, recipient: string): Promise<PayeeState>;
    /**
     * Sends the charge and waits for it. Throws if the contract refuses it, if it reverts or if it isn't seen to land;
     * a contract refusal throws an error named after it.
     *
     * `onSigned` is awaited with the signed transaction before it is sent. If it throws, the transaction is not sent
     * and the error is thrown on. Once it has run, an error doesn't say whether the charge landed or still can: that
     * is for chargeState to say. It runs a second time, with another transaction, only if the first can never land.
     * The wait for the receipt ends by `waitBy`.
     */
    charge(id: Hex, recipient: string, amount: bigint, callId: Hex, how: { onSigned(sent: Sent): Promise<void>; waitBy: Date }): Promise<{ tx: string }>;
    /**
     * Where a sent charge stands: "charged" when its call id is charged, "failed" when it can never land (it reverted,
     * or its nonce went to another transaction), else "unknown". An unknown one the node has lost is sent again as it
     * is: the same signed transaction, so never a second charge. With `within` (ms), "unknown" when the chain hasn't
     * said by then.
     */
    chargeState(p: Sent & { id: Hex; callId: Hex }, within?: number): Promise<ChargeState>;
    /** Whether the contract `on` has charged this call id on this allowance; null when the chain couldn't say. */
    wasCharged(id: Hex, callId: Hex, on: Hex): Promise<boolean | null>;
    /** The transaction that charged this call id, looked for as far back as old owed charges go; null when not found. */
    chargeTx(id: Hex, callId: Hex): Promise<string | null>;
    /** The allowance's latest charges, newest first, or null when the chain couldn't say. */
    lastCharges(id: Hex): Promise<{ tx: string; amount: bigint; recipient: string }[] | null>;
  };
  state: {
    /** Takes the named lock until `until`, unless someone else holds it. */
    acquire(name: string, until: Date, now: Date): Promise<boolean>;
    release(name: string, until: Date): Promise<void>;
    get(name: string): Promise<string | null>;
    set(name: string, value: string): Promise<void>;
    remove(name: string): Promise<void>;
    /** The values whose names start with `prefix`. */
    list(prefix: string): Promise<{ name: string; value: string }[]>;
  };
  gateway: {
    get(slug: string): Promise<GatewayLike | null>;
    forward(g: GatewayLike, request: Request, path: string): Promise<Response>;
    /** Logs the call; returns its row's id. */
    record(row: { gatewayId: number; path: string; status: number; latencyMs: number; asset: string; amount: string; payer: string; settled: boolean; tx: string | null }): Promise<number | null>;
    /** Marks a call of this wallet paid by its charge's transaction, once the charge is seen. False when its row isn't found. */
    settle(wallet: string, call: PaidCall, tx: string): Promise<boolean>;
    /** After a charge: flushes the payee's burn splitter, as the gateway does after a paid call. Runs after the answer. */
    flush(payee: string): void;
  };
  /** The gateway's unpaid 402 for this address, as the given wallet: its price list. */
  quote(url: string, payer: string): Promise<{ accepts: { scheme?: string; network: string; asset: string; amount: string; payTo: string }[] } | null>;
  /** Tells the team about a charge that failed or landed late. */
  alert(title: string, lines: string[]): Promise<unknown>;
  /** Notes a key whose allowance exists, so the rate limit can tell it from made-up ones (limit.ts). */
  known(id: Hex): void;
  now(): Date;
  /** A new call id for a charge of `amount` from allowance `id` to `recipient`, signed for exactly that charge. */
  callId(f: { id: Hex; recipient: string; amount: bigint }): Hex;
  sleep(ms: number): Promise<void>;
};

export const CHARGE_META = "autonomo/allowance-charge";

export const NO_ALLOWANCE = "No open allowance for this agent key.";

const TOKENS: Record<string, { symbol: string; decimals: number }> = {
  "0x5fc5360d0400a0fd4f2af552add042d716f1d168": { symbol: "USDG", decimals: 6 },
  "0xe83c85e1ead16fcfe85401e2b337fb4fb5b5cc96": { symbol: "AUTONOMO", decimals: 18 },
};
const tokenOf = (address: string) => TOKENS[address.toLowerCase()] ?? { symbol: address, decimals: 18 };
export const amountText = (amount: bigint, token: string) => `${formatUnits(amount, tokenOf(token).decimals)} ${tokenOf(token).symbol}`;

/** Whether the allowance read for a key is the wallet's own: the key's proof (see allowancePayer). */
const ownedBy = (a: Allowance, wallet: string) => a.owner.toLowerCase() === wallet.toLowerCase() && a.owner !== "0x0000000000000000000000000000000000000000";

/** Why a charge didn't go through, for the agent. */
const WHY: Record<string, string> = {
  TransferFailed: "the wallet's balance or approval didn't cover it",
  AllowanceClosed: "the allowance was closed",
  AllowanceExpired: "the allowance has ended",
  OverPerCallCap: "it is over the allowance's cap per call",
  OverTotalCap: "what is left of the allowance doesn't cover it",
  OverDailyCap: "today's cap of the allowance is reached",
  PayeeNotListed: "this API can't be paid from an allowance",
  PayeeListedLater: "this API was added after the key was made, and the key's owner hasn't included it yet",
  EnforcedPause: "allowances are paused",
  ChargeReverted: "the charge was refused on chain",
  ChargeTooLate: "the call took too long for its payment to be made in time",
};
const why = (failure: string) => WHY[failure] ?? "the charge didn't go through";

const pendingText = (p: Pending) =>
  `${amountText(BigInt(p.amount), p.token)} for an earlier call (${p.slug}), sent in ${p.tx} and not confirmed yet. If it lands, that call's answer is given by the allowance tool for an hour after the call; if it can't land, nothing is charged. This wallet's calls wait until then.`;

const logged = (what: string) => (e: unknown) => console.error(what, (e as Error)?.name);

/** Marks a call paid; false when it couldn't be. */
const markPaid = (deps: AllowanceDeps, wallet: string, call: PaidCall, tx: string) =>
  deps.gateway.settle(wallet, call, tx).catch((e) => (console.error("allowance call log failed", (e as Error)?.name), false));

/** A pending charge that landed: settled, its call marked paid, its payee's splitter flushed. The caller holds the wallet's lock. */
async function landed(deps: AllowanceDeps, wallet: string, p: Pending): Promise<void> {
  await deps.state.remove(pendingName(wallet));
  const marked = await markPaid(deps, wallet, p, p.tx);
  deps.gateway.flush(p.recipient);
  await deps.alert("Allowance charge landed late", [
    `API ${p.slug}`,
    `wallet ${wallet}`,
    `amount ${amountText(BigInt(p.amount), p.token)}`,
    `tx ${p.tx}`,
    marked ? "Its call is now marked paid." : "Its call couldn't be marked paid: mark it by hand.",
    "Its answer is given by the allowance tool for an hour after the call.",
  ]);
}

/** A pending charge that can never land: nothing was charged, so nothing is owed, and its held answer goes. The caller holds the wallet's lock. */
async function dropped(deps: AllowanceDeps, wallet: string, p: Pending): Promise<void> {
  await deps.state.remove(pendingName(wallet));
  await deps.state.remove(heldName(wallet, p.callId));
  await deps.alert("Allowance charge didn't land", [
    `API ${p.slug}`,
    `wallet ${wallet}`,
    `amount ${amountText(BigInt(p.amount), p.token)}`,
    `tx ${p.tx}`,
    "Nothing was charged, and its answer wasn't given.",
  ]);
}

/**
 * Run by the allowance watch every 10 minutes (/api/cron/allowance-watch), so a pending charge is settled without
 * waiting for its wallet's next call: one that landed is settled, one that can no longer land is dropped, one not known
 * yet stays (sent again as it is if the node lost it). All of it inside the wallet's lock, so never for a call that still
 * runs. Also settles or drops charges owed under the old rules (before Dec 17, 2026), and removes held answers past
 * their hour and last paid calls past their two minutes.
 */
export async function settlePending(deps: AllowanceDeps): Promise<{ settled: number; dropped: number }> {
  const out = { settled: 0, dropped: 0 };
  const waiting = new Set<string>();
  for (const { name, value } of await deps.state.list(PENDING_PREFIX)) {
    const wallet = name.slice(PENDING_PREFIX.length);
    const listed = parsePending(value);
    if (!listed) {
      console.error("allowance pending record unreadable", wallet);
      continue;
    }
    const now = deps.now();
    const until = new Date(now.getTime() + LOCK_MS);
    // The lock first, then the chain: asking where a charge stands can send it (chargeState), and while a call of this
    // wallet runs that is the call's to do. Its charge is on record before it is sent, so it may be about to send it.
    if (!(await deps.state.acquire(lockName(wallet), until, now))) {
      waiting.add(listed.callId.toLowerCase());
      continue;
    }
    try {
      // Read again inside the lock: the call that just ended may have settled it.
      const p = parsePending(await deps.state.get(name));
      if (!p) continue;
      const state = await deps.chain.chargeState(p, LOOK_MS);
      if (state === "charged") {
        await landed(deps, wallet, p);
        out.settled++;
      } else if (state === "failed") {
        await dropped(deps, wallet, p);
        out.dropped++;
      } else waiting.add(p.callId.toLowerCase());
    } finally {
      await deps.state.release(lockName(wallet), until).catch((e) => console.error("allowance lock release failed", (e as Error)?.name));
    }
  }

  // Owed under the old rules: the answer was given before its charge landed. One that landed is marked paid; any
  // other is dropped, since nothing is charged after a call any more.
  for (const { name, value } of await deps.state.list(OWED_PREFIX)) {
    const wallet = name.slice(OWED_PREFIX.length);
    const owed = parseOwed(value);
    // Owed charges are all older than AgentKeys: they were made on the first version.
    const charged = owed ? await deps.chain.wasCharged(owed.id, owed.callId, FIRST_VERSION as Hex) : false;
    if (charged === null) continue;
    await deps.state.remove(name);
    if (!owed) continue;
    const tx = charged ? ((await deps.chain.chargeTx(owed.id, owed.callId)) ?? owed.tx ?? null) : null;
    const marked = tx ? await markPaid(deps, wallet, owed, tx) : false;
    if (charged) {
      out.settled++;
      deps.gateway.flush(owed.recipient);
    } else out.dropped++;
    await deps.alert(charged ? "Allowance charge landed late" : "Old owed allowance charge dropped", [
      `API ${owed.slug}`,
      `wallet ${wallet}`,
      `amount ${amountText(BigInt(owed.amount), owed.token)}`,
      ...(charged ? [tx ? `tx ${tx}` : "Its transaction wasn't found.", marked ? "Its call is now marked paid." : "Its call couldn't be marked paid: mark it by hand."] : ["Owed under the old rules: its call was answered and never charged. It isn't retried."]),
    ]);
  }

  // Held answers past their hour, unless their charge is still pending.
  const now = deps.now().getTime();
  for (const { name, value } of await deps.state.list(HELD_PREFIX)) {
    const h = parseHeld(value);
    if (h && waiting.has(h.callId.toLowerCase())) continue;
    if (!h || now - Date.parse(h.at) > HELD_MS) await deps.state.remove(name);
  }

  // Last paid calls past their two minutes.
  for (const { name, value } of await deps.state.list(LAST_PREFIX)) {
    const l = parseLast(value);
    if (!l || now - Date.parse(l.at) > REPEAT_MS) await deps.state.remove(name);
  }
  return out;
}

export function allowancePayer({ key, origin, deps }: { key: AgentKey; origin: string; deps: AllowanceDeps }): AllowancePayer {
  const base = origin.replace(/\/+$/, "");
  const wallet = key.owner;

  async function call(slug: string, pathAndQuery: string): Promise<ToolResult> {
    const g = await deps.gateway.get(slug);
    if (!g) return text("No such API.", true);
    if (g.status !== "active") return text("This API is paused.", true);
    const path = pathAndQuery.split("?")[0] || "/";
    if (isArenaGateway(g.slug)) return text("The Agent Arena's calls can't be paid from an allowance.", true);
    if (!officialPathAllowed(g, path)) return text("No such path for this API.", true);

    // The key first. Its id is keccak256(owner, keccak256(secret)), so an allowance of the wallet it names exists
    // under that id only for the key's real secret. Any other key gets the same short refusal, before the wallet is
    // locked, read or charged.
    const now = deps.now();
    const mine = await deps.chain.allowanceOf(key.id);
    if (!ownedBy(mine, wallet)) return text(NO_ALLOWANCE, true);
    // A key whose allowance was closed or has ended stops here too: an owner revokes a leaked key by closing its
    // allowance, and from then on it must not take the wallet's lock or be told the wallet's pending charge. Neither
    // can change back, so this needs no lock. It isn't noted as known either: it keeps the limit of made-up keys.
    const ended = over(mine, now);
    if (ended) return text(ended, true);
    deps.known(key.id);

    const until = new Date(now.getTime() + LOCK_MS);
    if (!(await deps.state.acquire(lockName(wallet), until, now))) {
      return text("Another call paid from this wallet is still running. Calls from one wallet run one at a time.", true);
    }
    try {
      const waiting = await resolvePending();
      if (waiting) return text(waiting, true);

      // The same call from this key again, soon after it was paid: its answer again, not charged again.
      const last = parseLast(await deps.state.get(lastName(key.id)));
      const ago = last ? now.getTime() - Date.parse(last.at) : Infinity;
      if (last && last.id.toLowerCase() === key.id.toLowerCase() && last.slug === slug && last.path === pathAndQuery && ago >= 0 && ago <= REPEAT_MS) {
        return {
          content: [
            { type: "text", text: last.answer },
            { type: "text", text: `The same call as ${Math.round(ago / 1000)} s ago from this agent key: its answer again, not charged again (it was paid ${last.charged} in ${last.tx}).` },
          ],
          _meta: { [CHARGE_META]: { charged: null, repeatOf: last.tx, network: "eip155:4663" } },
        };
      }

      // Read again inside the lock: a call of this wallet that just ended may have spent from it.
      const a = await deps.chain.allowanceOf(key.id);
      if (!ownedBy(a, wallet)) return text(NO_ALLOWANCE, true);
      const url = `${base}/x/${slug}${pathAndQuery}`;
      // Priced as the owner's wallet, so a holder gets the holder price, like any payer.
      const required = await deps.quote(url, a.owner);
      const price = required ? priceIn(required.accepts, a.token) : null;
      if (price === null) return text(`This API can't be paid in ${tokenOf(a.token).symbol} from an allowance.`, true);
      const dollars = required ? priceIn(required.accepts, USDG_ADDRESS) : null;
      if (dollars !== null && dollars < MIN_CHARGE_USDG) {
        return text("This call costs less than the gas of a charge, so it can't be paid from an allowance. Pay it with x402 instead.", true);
      }
      // The recipient is the API's payee as the gateway knows it, never anything from the request.
      const recipient = g.payTo ?? g.owner;
      const [chargeable, payee] = await Promise.all([deps.chain.chargeable(key.id), deps.chain.payee(key.id, recipient)]);
      const no = refusal(a, chargeable, price, now, payee, `${base}${ALLOWANCE_PAGE}`);
      if (no) return text(no, true);

      const started = Date.now();
      const res = await deps.gateway.forward(g, new Request(url), path);
      const body = await res.text();
      const row = { gatewayId: g.id, path: path.slice(0, 300), status: res.status, latencyMs: Date.now() - started, asset: a.token, amount: price.toString(), payer: wallet };
      if (res.status >= 400) {
        await deps.gateway.record({ ...row, settled: false, tx: null }).catch((e) => console.error("allowance call log failed", e?.name));
        let message = "";
        try {
          const parsed = JSON.parse(body);
          message = typeof parsed?.message === "string" ? parsed.message : "";
        } catch {}
        return text(`The API answered ${res.status}${message ? `: ${message.slice(0, 300)}` : "."} Nothing was charged.`, true);
      }

      const callId = deps.callId({ id: key.id, recipient, amount: price });
      const charge = amountText(price, a.token);
      const answer = answerText(body);
      const at = now.toISOString();
      const by = now.getTime() + CALL_BUDGET_MS;
      const record = (settled: boolean, tx: string | null) => deps.gateway.record({ ...row, settled, tx }).catch((e) => (console.error("allowance call log failed", e?.name), null));

      // The call's row first, unpaid: it is marked paid once its charge is seen.
      const rowId = await record(false, null);
      // Then, with the charge signed and before it is sent: the answer, and the charge itself (the pending record). A
      // charge that is out is so always on record, whatever happens to this call after. If either can't be stored,
      // the charge isn't sent. The answer goes first, so a pending record never stands without its answer.
      let stored = false;
      const store = async (sent: Sent) => {
        if (deps.now().getTime() > by - SEND_MARGIN_MS) throw Object.assign(new Error("too late to charge"), { name: "ChargeTooLate" });
        stored = true;
        const held: Held = { id: key.id, callId, slug, at, answer, ...(sent.contract ? { contract: sent.contract } : {}) };
        const pending: Pending = { id: key.id, recipient, amount: price.toString(), callId, token: a.token, slug, at, ...(rowId ? { row: rowId } : {}), ...sent };
        await deps.state.set(heldName(wallet, callId), JSON.stringify(held));
        await deps.state.set(pendingName(wallet), JSON.stringify(pending));
      };
      /** Clears the record of a charge whose outcome is known. The pending record first: without it nothing is sent again. */
      const clear = async () => {
        if (!stored) return;
        await deps.state.remove(pendingName(wallet)).catch(logged("allowance pending record not cleared"));
        await deps.state.remove(heldName(wallet, callId)).catch(logged("allowance held answer not cleared"));
      };
      const paid = await chargeCall(key.id, recipient, price, callId, by, store);

      if (paid.tx) {
        if (rowId) await markPaid(deps, wallet, { slug, amount: price.toString(), at, row: rowId }, paid.tx);
        else await record(true, paid.tx);
        // Kept inside the wallet's lock, so the same call right after this one finds it.
        const kept: LastCall = { id: key.id, slug, path: pathAndQuery, at: deps.now().toISOString(), tx: paid.tx, charged: charge, answer };
        await deps.state.set(lastName(key.id), JSON.stringify(kept)).catch(logged("allowance last call not kept"));
        await clear();
        deps.gateway.flush(recipient);
        return { content: [{ type: "text", text: answer }], _meta: { [CHARGE_META]: { charged: charge, network: "eip155:4663", transaction: paid.tx } } };
      }

      if (paid.sent) {
        // Sent and not seen to land in this call's time: the answer stays held until it does.
        await deps.alert("Allowance charge not confirmed", [`API ${slug}`, `wallet ${wallet}`, `allowance ${key.id}`, `amount ${charge}`, paid.failure, `Sent in ${paid.sent.tx}. Its answer is held until it lands; nothing is charged if it can't.`]);
        return {
          ...text(
            `The API answered, but its payment (${charge}) was sent in ${paid.sent.tx} and isn't confirmed yet, so the answer is held. If the payment lands, the allowance tool gives this answer for an hour; if it can't land, nothing is charged. Until then, this wallet's calls wait.`,
            true,
          ),
          _meta: { [CHARGE_META]: { charged: null, pending: charge, network: "eip155:4663", transaction: paid.sent.tx } },
        };
      }

      // Not charged, and it can't be any more: the answer is withheld and nothing is owed.
      await clear();
      await deps.alert("Allowance charge failed", [`API ${slug}`, `wallet ${wallet}`, `allowance ${key.id}`, `amount ${charge}`, paid.failure, "The answer was withheld; nothing is owed."]);
      return {
        ...text(`The API answered, but the payment from the allowance didn't go through (${why(paid.failure)}), so the answer is withheld. Nothing was charged.`, true),
        _meta: { [CHARGE_META]: { charged: null } },
      };
    } finally {
      await deps.state.release(lockName(wallet), until).catch((e) => console.error("allowance lock release failed", e?.name));
    }
  }

  /**
   * Charges a served call. The transaction once it landed; or the signed transaction while it may still land, after
   * looking at it again until the call's time is up (`by`); or neither, with why. `store` is run with the signed
   * transaction before it is sent.
   */
  async function chargeCall(id: Hex, recipient: string, amount: bigint, callId: Hex, by: number, store: (sent: Sent) => Promise<void>): Promise<{ tx?: string; sent?: Sent; failure: string }> {
    // The signed charge, once it is on record. From then on the error says why, and the chain whether it landed.
    let sent = null as Sent | null;
    const onSigned = async (s: Sent) => {
      await store(s);
      sent = s;
    };
    try {
      return { tx: (await deps.chain.charge(id, recipient, amount, callId, { onSigned, waitBy: new Date(by) })).tx, failure: "" };
    } catch (e) {
      const failure = String((e as Error)?.name ?? e);
      if (!sent) return { failure };
      // One look always; more only while the call has time left.
      for (let i = 0; i < PENDING_LOOKS; i++) {
        const state = await deps.chain.chargeState({ ...sent, id, callId }, LOOK_MS);
        if (state === "charged") return { tx: sent.tx, failure: "" };
        if (state === "failed") return { failure };
        if (i === PENDING_LOOKS - 1 || deps.now().getTime() + PENDING_STEP_MS >= by) break;
        await deps.sleep(PENDING_STEP_MS);
      }
      return { sent, failure };
    }
  }

  /** Settles the wallet's pending charge, if any. Null when nothing is pending any more; else why its calls wait. */
  async function resolvePending(): Promise<string | null> {
    const p = parsePending(await deps.state.get(pendingName(wallet)));
    if (!p) return null;
    const state = await deps.chain.chargeState(p, LOOK_MS);
    if (state === "charged") await landed(deps, wallet, p);
    else if (state === "failed") await dropped(deps, wallet, p);
    else return `An earlier call paid from this wallet is waiting for its payment: ${pendingText(p)}`;
    return null;
  }

  async function status() {
    // One read for a key that opens nothing, so made-up keys cost little.
    const a = await deps.chain.allowanceOf(key.id);
    if (!ownedBy(a, wallet)) return { open: false, note: NO_ALLOWANCE };
    const now = deps.now();
    // A closed or ended allowance is still shown to its key, but nothing of the wallet beside it: its pending charge
    // can be another allowance's. Such a key isn't noted as known either (see call).
    const isOpen = over(a, now) === null;
    if (isOpen) deps.known(key.id);
    const [chargeable, last, pendingNow, heldRows] = await Promise.all([
      deps.chain.chargeable(key.id),
      deps.chain.lastCharges(key.id),
      isOpen ? deps.state.get(pendingName(wallet)).then(parsePending) : null,
      deps.state.list(heldPrefixOf(wallet)),
    ]);
    // A charge the chain shows as made isn't pending, even before it is settled: it landed late.
    const pending = pendingNow && (await deps.chain.wasCharged(pendingNow.id, pendingNow.callId, contractOf(pendingNow))) !== true ? pendingNow : null;
    // Answers held for this key's calls whose charge has landed, within their hour.
    const heldAnswers: { api: string; calledAt: string; answer: string }[] = [];
    for (const h of heldRows.map((r) => parseHeld(r.value))) {
      if (!h || h.id.toLowerCase() !== key.id.toLowerCase() || now.getTime() - Date.parse(h.at) > HELD_MS) continue;
      if ((await deps.chain.wasCharged(h.id, h.callId, contractOf(h))) === true) heldAnswers.push({ api: h.slug, calledAt: h.at, answer: h.answer });
    }
    const today = BigInt(Math.floor(now.getTime() / 86_400_000));
    const spentToday = a.day === today ? a.daySpent : 0n;
    // A key with no daily limit has a day's cap as high as its total, so the day never has more left than the key.
    const left = a.totalCap - a.spent;
    const leftToday = a.dailyCap - spentToday;
    return {
      open: isOpen,
      owner: a.owner,
      token: tokenOf(a.token).symbol,
      left: formatUnits(left, tokenOf(a.token).decimals),
      totalCap: formatUnits(a.totalCap, tokenOf(a.token).decimals),
      perCallCap: formatUnits(a.perCallCap, tokenOf(a.token).decimals),
      leftToday: formatUnits(leftToday < left ? leftToday : left, tokenOf(a.token).decimals),
      dailyCap: formatUnits(a.dailyCap, tokenOf(a.token).decimals),
      nextCallUpTo: formatUnits(chargeable, tokenOf(a.token).decimals),
      ends: new Date(Number(a.expiry) * 1000).toISOString(),
      closed: a.closed,
      // AgentKeys: the key pays the APIs whose payee was payable by then. Its owner moves it on the Agent keys page.
      ...(a.payeesAsOf !== undefined ? { paysApisListedBy: new Date(Number(a.payeesAsOf) * 1000).toISOString() } : {}),
      lastCharges: last?.slice(0, 10).map((c) => ({ amount: formatUnits(c.amount, tokenOf(a.token).decimals), to: c.recipient, transaction: c.tx })) ?? null,
      ...(pending ? { pending: pendingText(pending) } : {}),
      ...(heldAnswers.length ? { heldAnswers } : {}),
    };
  }

  return { call, status };
}
