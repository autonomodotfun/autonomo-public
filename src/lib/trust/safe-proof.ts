import { BaseError, concat, ContractFunctionRevertedError, ContractFunctionZeroDataError, hashMessage, parseAbi, recoverTypedDataAddress, type Hex, type PublicClient } from "viem";

// How a Safe says yes to being a payout wallet. A Safe has no key of its own: its signers each sign the same message,
// and the Safe contract itself confirms those signatures add up to its own (ERC-1271, `safeAccepts` below).
// This is the proof that whoever names a Safe controls it. Checking only that an address is a Safe would let a creator
// name anyone's, and show that Safe's Verified badge and bond on their own APIs.
//
// What each signer signs is Safe's standard for a message, the same one Safe{Wallet} uses: typed data named
// SafeMessage, tied to the Safe's address and chain, holding the hash of the text. It is free and not a transaction.
// This file runs in the browser and on the server, so both build exactly the same thing to sign.

/** What a Safe signer signs to approve `message` (the plain text) for this Safe. */
export function safeMessageTypedData(safe: string, chainId: number, message: string) {
  return {
    domain: { chainId, verifyingContract: safe as Hex },
    types: { SafeMessage: [{ name: "message", type: "bytes" }] },
    primaryType: "SafeMessage",
    message: { message: hashMessage(message) },
  } as const;
}

/** The same, as the JSON a wallet takes in eth_signTypedData_v4. */
export function safeMessageJson(safe: string, chainId: number, message: string) {
  const data = safeMessageTypedData(safe, chainId, message);
  return JSON.stringify({
    ...data,
    types: {
      EIP712Domain: [
        { name: "chainId", type: "uint256" },
        { name: "verifyingContract", type: "address" },
      ],
      ...data.types,
    },
  });
}

/** Who signed. Throws when the signature can't be read. */
export async function safeSigner(safe: string, chainId: number, message: string, signature: Hex) {
  return (await recoverTypedDataAddress({ ...safeMessageTypedData(safe, chainId, message), signature })).toLowerCase();
}

// A Safe reads the last byte of each signature as its kind, and takes 27 or 28 for a plain signature like these.
// Some wallets end theirs with 0 or 1 instead, which a Safe would read as another kind.
function plain(signature: Hex): Hex {
  const v = parseInt(signature.slice(-2), 16);
  return v < 27 ? (`${signature.slice(0, -2)}${(v + 27).toString(16)}` as Hex) : signature;
}

export type SafeSignature = { signer: string; signature: Hex };

/**
 * The signatures that count: readable, from one of the Safe's signers, one per signer. In the order a Safe wants
 * them, which is by signer address, lowest first.
 */
export async function safeSignatures(safe: string, chainId: number, message: string, signatures: string[], owners: string[]) {
  const found = new Map<string, Hex>();
  for (const s of signatures) {
    if (!/^0x[0-9a-fA-F]{130}$/.test(s)) continue;
    const signer = await safeSigner(safe, chainId, message, s as Hex).catch(() => null);
    if (signer && owners.includes(signer) && !found.has(signer)) found.set(signer, plain(s as Hex));
  }
  return [...found]
    .map(([signer, signature]): SafeSignature => ({ signer, signature }))
    .sort((a, b) => (BigInt(a.signer) < BigInt(b.signer) ? -1 : 1));
}

/** The bytes to hand the Safe: the first `threshold` signatures, one after the other. */
export function packSafeSignatures(sorted: SafeSignature[], threshold: number): Hex {
  return concat(sorted.slice(0, threshold).map((s) => s.signature));
}

const erc1271Abi = parseAbi(["function isValidSignature(bytes32 hash, bytes signature) view returns (bytes4)"]);
const ERC1271_YES = "0x1626ba7e";

/**
 * Asks the Safe itself whether `signature` (from packSafeSignatures) is its signature on `message`. The Safe checks
 * that enough of its signers signed, so this stays right however its signers and threshold are set.
 *   true or false: the Safe's answer. A Safe says no by refusing the call (GS026 for a signer that isn't one of its own).
 *   null: nothing at the address answers the question. A Safe answers through its fallback handler, which Safes made
 *         at app.safe.global have.
 * Throws when the chain can't be read, so a slow RPC is never taken for a "no".
 */
export async function safeAccepts(client: Pick<PublicClient, "readContract">, safe: string, message: string, signature: Hex): Promise<boolean | null> {
  try {
    const answer = await client.readContract({ address: safe as Hex, abi: erc1271Abi, functionName: "isValidSignature", args: [hashMessage(message), signature] });
    return answer.toLowerCase() === ERC1271_YES;
  } catch (e) {
    if (!(e instanceof BaseError)) throw e;
    if (e.walk((x) => x instanceof ContractFunctionRevertedError)) return false;
    if (e.walk((x) => x instanceof ContractFunctionZeroDataError)) return null;
    throw e;
  }
}
