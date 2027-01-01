import "server-only";
import {
  BaseError, concat, ContractFunctionRevertedError, encodeFunctionData, ExecutionRevertedError, getContractError, HttpRequestError, keccak256, RpcRequestError,
  type Abi, type Account, type Chain, type Client, type Hex, type PublicActions, type TransactionReceipt, type Transport, type WalletActions,
} from "viem";
import type { LocalAccount } from "viem/accounts";

// Sends the transactions that settle payments on Robinhood Chain (payments.ts), all from one gas wallet, from any
// number of servers at once.
//
// A wallet's transactions are numbered, and the chain takes each number once. Two payments that arrive together read
// the same next number: the chain takes one and refuses the other, "nonce too low". So payments on one server take
// turns, each with the number after the last one's, and a payment refused because another server was first is signed
// again with the next free number, until it is in.
//
// The payer's own signature works once, so a payment sent twice can't be charged twice. But the second transaction
// would fail on the chain, and a paid call would be reported as unpaid. So every transaction is signed here, where its
// hash is known before it goes out: one whose answer never came is sent again as it is, and before a payment is signed
// anew, the ones already signed for it are looked for on the chain.

/**
 * Why a payment didn't settle when the fault is ours: no gas in the wallet, no answer from the chain, no free number in
 * time. The payer did nothing wrong, and nothing was charged. The router doesn't pause a wallet for it.
 */
export const SETTLE_UNAVAILABLE = "settlement_unavailable";
/** The same for a payment that couldn't be checked, before the API is called. */
export const CHECK_UNAVAILABLE = "verification_unavailable";
/** A payment whose signature was used or cancelled before, in the library's own word for it. */
export const PAYMENT_USED = "invalid_exact_evm_nonce_already_used";

/** How long a payment keeps trying for a free number. */
const TRY_FOR_MS = 15_000;
/** The longest a payment waits for the one before it on this server, so one slow answer doesn't hold up the rest. */
const TURN_MS = 2_000;
/** How long the number after our last transaction is trusted over the node's own count, which can lag behind. */
const NEXT_MS = 10_000;
/** How long a transaction is looked for when its number is used and it isn't known by whom. */
const LOOK_FOR_MS = 3_000;

const TAKEN = /already known|already imported/i;
const TOO_LOW = /nonce too low/i;
const TOO_HIGH = /nonce too high/i;
/** The next free number, as the node names it when it refuses one: "nonce too low: address 0x…, tx: 5 state: 6". */
const STATE = /\bstate: ?(\d+)/i;

type SettleClient = Client<Transport, Chain, Account> & PublicActions<Transport, Chain, Account> & WalletActions<Chain, Account>;
type ContractCall = { address: Hex; abi: readonly unknown[]; functionName: string; args: readonly unknown[]; gas?: bigint; dataSuffix?: Hex };

/** Everything an error says, its cause's words too. Only for matching: it can carry the RPC's address. */
const textOf = (e: unknown) => (e instanceof BaseError ? `${e.message} ${e.details ?? ""}` : String((e as Error)?.message ?? e));

/** An error in a few words for the log, without the RPC's address. */
export function safeText(e: unknown) {
  const text = e instanceof BaseError ? `${e.shortMessage} ${e.details ?? ""}` : String((e as Error)?.message ?? e);
  return text.replace(/\b(?:https?|wss?):\/\/\S+/gi, "<rpc>").replace(/\s+/g, " ").trim().slice(0, 300);
}

/** Whether the token contract refused the payment: the money moved, the signature was used. Not when our wallet has no gas, which reads much the same. */
function refusedByContract(e: unknown) {
  if (!(e instanceof BaseError) || /gas required exceeds allowance|insufficient funds/i.test(textOf(e))) return false;
  return Boolean(e.walk((x) => x instanceof ExecutionRevertedError || x instanceof ContractFunctionRevertedError));
}

/** Whether the node said no. Anything else (a timeout, a dropped connection, a 5xx) leaves open whether it took the transaction. */
function nodeRefused(e: unknown) {
  if (!(e instanceof BaseError)) return false;
  if (e.walk((x) => x instanceof RpcRequestError)) return true;
  const http = e.walk((x) => x instanceof HttpRequestError) as HttpRequestError | null;
  return Boolean(http?.status && http.status >= 400 && http.status < 500);
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));
/** A short wait of random length, so payments that clashed don't meet again. */
const pause = () => sleep(20 + Math.random() * 80);

export function settleSender(client: SettleClient, account: LocalAccount) {
  // The number after the last one known to be used, from our own transactions and the node's refusals.
  let next = { nonce: 0, at: 0 };
  const known = () => (Date.now() - next.at < NEXT_MS ? next.nonce : 0);

  let line: Promise<unknown> = Promise.resolve();
  /** Runs one after another, in the order asked. */
  const inTurn = <T>(run: () => Promise<T>): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const waited = Promise.race([line, new Promise((r) => (timer = setTimeout(r, TURN_MS)))]).finally(() => clearTimeout(timer));
    const mine = waited.then(run);
    line = mine.catch(() => {});
    return mine;
  };

  /** The first of these transactions that is on the chain, or null. */
  const landed = async (hashes: Hex[]) => {
    for (const hash of hashes) if (await client.getTransactionReceipt({ hash }).catch(() => null)) return hash;
    return null;
  };

  /**
   * Hands a signed transaction to the node: whether it is in, or its number isn't the next one. `unclear` when a try got
   * no answer, so the node may have taken it. After two such tries it counts as in: waiting for its receipt then tells.
   */
  const push = async (raw: Hex, nonce: number): Promise<{ in: boolean; unclear: boolean }> => {
    for (let unclear = false; ; unclear = true) {
      try {
        await client.sendRawTransaction({ serializedTransaction: raw });
        next = { nonce: nonce + 1, at: Date.now() };
        return { in: true, unclear };
      } catch (e) {
        const text = textOf(e);
        if (TAKEN.test(text)) return { in: true, unclear };
        const low = TOO_LOW.test(text);
        if (low || TOO_HIGH.test(text)) {
          const state = STATE.exec(text)?.[1];
          // Without the node's word: past this number when it is used, and back to the node's count when it is ahead.
          next = state ? { nonce: Number(state), at: Date.now() } : low ? { nonce: Math.max(known(), nonce + 1), at: Date.now() } : { nonce: 0, at: 0 };
          return { in: false, unclear };
        }
        // A refusal settles it only when no earlier try is open, and once the chain doesn't have the transaction after all:
        // a provider can answer with an error of its own after passing it on.
        if (!unclear && nodeRefused(e)) {
          if (await landed([keccak256(raw)])) return { in: true, unclear };
          throw e;
        }
        console.error("no answer to a payment's transaction", safeText(e));
        if (unclear) return { in: true, unclear };
        await pause();
      }
    }
  };

  const send = async ({ to, data, gas }: { to: Hex; data: Hex; gas?: bigint }): Promise<Hex> => {
    // Gas and fees once, before any number is taken. A payment the token refuses stops here and costs nothing.
    const [request, first] = await Promise.all([
      client.prepareTransactionRequest({ account, to, data, gas, parameters: ["chainId", "type", "fees", "gas"] } as never),
      client.getTransactionCount({ address: account.address, blockTag: "pending" }),
    ]);
    let count = first;
    const until = Date.now() + TRY_FOR_MS;
    const signed: Hex[] = [];
    for (;;) {
      const sent = await inTurn(async () => {
        const nonce = Math.max(count, known());
        const raw = (await account.signTransaction({ ...(request as object), nonce } as never)) as Hex;
        signed.push(keccak256(raw));
        return push(raw, nonce);
      });
      if (sent.in) return signed.at(-1)!;
      // Its number is used. By another payment, or by this very one when an answer was lost: so it is looked for before
      // it is signed anew, and for longer when that may have happened.
      const lookUntil = Date.now() + (sent.unclear ? LOOK_FOR_MS : 0);
      for (;;) {
        const mine = await landed(signed);
        if (mine) return mine;
        if (Date.now() >= lookUntil) break;
        await sleep(200);
      }
      if (Date.now() > until) throw new Error("no free transaction number in time");
      await pause();
      count = await client.getTransactionCount({ address: account.address, blockTag: "pending" });
    }
  };

  /** Our own failures leave under one name, with the reason in the log. The contract's refusals pass as they are. */
  const guarded = async (run: () => Promise<Hex>, refusal: (e: unknown) => unknown = (e) => e) => {
    try {
      return await run();
    } catch (e) {
      if (refusedByContract(e)) throw refusal(e);
      console.error("payment not sent", safeText(e));
      throw new Error(SETTLE_UNAVAILABLE);
    }
  };

  return {
    writeContract: ({ address, abi, functionName, args, gas, dataSuffix }: ContractCall) => {
      const call = encodeFunctionData({ abi: abi as Abi, functionName, args });
      return guarded(
        () => send({ to: address, data: dataSuffix ? concat([call, dataSuffix]) : call, gas }),
        // With the contract's own error name on it, which x402 reads to say why.
        (e) => getContractError(e as BaseError, { abi: abi as Abi, address, args, functionName, sender: account.address }),
      );
    },
    sendTransaction: ({ to, data }: { to: Hex; data: Hex }) => guarded(() => send({ to, data })),
    /** The receipt of this very transaction: viem also answers with that of another one that took its number. */
    waitForTransactionReceipt: async (args: { hash: Hex; timeout?: number }): Promise<TransactionReceipt> => {
      const receipt = await client.waitForTransactionReceipt(args);
      if (receipt.transactionHash.toLowerCase() !== args.hash.toLowerCase()) throw new Error("another transaction took this one's number");
      return receipt;
    },
  };
}

/** The short code a reason starts with. */
const codeOf = (reason: string | undefined) => /^[a-z0-9_]+(?=$|:)/.exec(reason ?? "")?.[0];

/** A refused payment as the caller may see it: the short code alone, like a failed settle below. */
export function publicRefusal<T extends { isValid: boolean; invalidReason?: string; invalidMessage?: string }>(out: T): T {
  if (out.isValid) return out;
  const { invalidMessage: _, ...rest } = out;
  return { ...rest, invalidReason: codeOf(out.invalidReason) ?? "invalid_payment" } as T;
}

/**
 * A failed settle as the caller may see it: the short code alone. The library's own text can carry the RPC's address,
 * and tells our failures apart from the payer's only in words.
 */
export function publicFailure<T extends { success: boolean; errorReason?: string; errorMessage?: string }>(out: T): T {
  if (out.success) return out;
  const { errorMessage, ...rest } = out;
  const ours = `${out.errorReason} ${errorMessage}`.includes(SETTLE_UNAVAILABLE);
  return { ...rest, errorReason: ours ? SETTLE_UNAVAILABLE : (codeOf(out.errorReason) ?? "settlement_failed") } as T;
}
