"use client";

import { useState } from "react";
import { x402Client } from "@x402/core/client";
import { toClientEvmSigner } from "@x402/evm";
import { ExactEvmScheme } from "@x402/evm/exact/client";
import { wrapFetchWithPayment } from "@x402/fetch";
import { createWalletClient, custom, defineChain, getAddress } from "viem";
import { ARENA, USDG_ADDRESS } from "@/lib/arena/arena";
import { TOKEN } from "@/lib/constants";

type Eip1193 = { request(args: { method: string; params?: unknown[] }): Promise<unknown> };

const robinhood = defineChain({
  id: TOKEN.chainId,
  name: TOKEN.chainName,
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [TOKEN.rpcUrl] } },
  blockExplorers: { default: { name: "Blockscout", url: TOKEN.explorer } },
});
const CHAIN_HEX = `0x${TOKEN.chainId.toString(16)}`;
/** The most one pack may cost, in USDG's 6 decimals: its price and not a unit more. */
const MAX_UNITS = String(Math.round(ARENA.pack.usd * 1e6));
const PRICE = `$${ARENA.pack.usd.toFixed(2)}`;

async function onRobinhood(eth: Eip1193) {
  try {
    await eth.request({ method: "wallet_switchEthereumChain", params: [{ chainId: CHAIN_HEX }] });
  } catch (e) {
    if ((e as { code?: number }).code !== 4902) throw e;
    await eth.request({
      method: "wallet_addEthereumChain",
      params: [{ chainId: CHAIN_HEX, chainName: TOKEN.chainName, nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 }, rpcUrls: [TOKEN.rpcUrl], blockExplorerUrls: [TOKEN.explorer] }],
    });
  }
}

/**
 * Buys a pack of trades for an entered desk: an x402 payment in USDG on Robinhood Chain, signed in the browser
 * wallet. USDG pays by signature (EIP-3009), so the wallet sends no transaction and needs no ETH. The trades are
 * added once the payment settles.
 */
/** `onBought` reads the entry again and gives its trades left, or null when it couldn't be read. */
export function BuyPack({ account, tradesLeft, onBought }: { account: string; tradesLeft: number; onBought: () => Promise<number | null> }) {
  const [busy, setBusy] = useState(false);
  // Paid, and waiting for the trades to show: the wallet has nothing left to ask.
  const [adding, setAdding] = useState(false);
  const [note, setNote] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function buy() {
    const eth = (globalThis as { ethereum?: Eip1193 }).ethereum;
    if (!eth) return setError("No browser wallet found.");
    const before = tradesLeft;
    setBusy(true);
    setError(null);
    setNote(null);
    try {
      await onRobinhood(eth);
      const address = getAddress(account);
      const wallet = createWalletClient({ chain: robinhood, transport: custom(eth), account: address });
      const signer = toClientEvmSigner({
        address,
        signTypedData: (m) => wallet.signTypedData({ account: address, ...m } as Parameters<typeof wallet.signTypedData>[0]),
      });
      const client = x402Client.fromConfig({
        schemes: [{ network: TOKEN.network, client: new ExactEvmScheme(signer, { rpcUrl: TOKEN.rpcUrl }) }],
        spendControls: { allowedAssets: [{ network: TOKEN.network, asset: USDG_ADDRESS, maxAmountPerPayment: MAX_UNITS }], maxAmountPerPayment: false },
        paymentRequirementsSelector: (_v, reqs) => {
          const usdg = reqs.find((r) => r.scheme === "exact" && r.network === TOKEN.network && r.asset.toLowerCase() === USDG_ADDRESS);
          if (!usdg) throw new Error("Packs can't be paid in USDG right now. Nothing was charged.");
          return usdg;
        },
      });
      const res = await wrapFetchWithPayment(fetch, client)("/x/arena-pack/pack", { cache: "no-store" });
      const r = await res.json().catch(() => null);
      if (!res.ok) throw new Error(r?.message ?? `The pack didn't go through (${res.status}). Nothing was charged.`);
      setNote(`Paid. ${ARENA.pack.trades} trades are on their way to this desk.`);
      setAdding(true);
      // The trades are credited right after the payment settles, a moment after this answer.
      for (let i = 0; i < 6; i++) {
        await new Promise((ok) => setTimeout(ok, 2000));
        const now = await onBought();
        if (now !== null && now > before) {
          setNote(`Paid. ${ARENA.pack.trades} trades added to this desk.`);
          break;
        }
      }
    } catch (e) {
      const code = (e as { code?: number }).code;
      setError(code === 4001 ? "The payment was rejected in the wallet. Nothing was charged." : e instanceof Error ? e.message : "The pack didn't go through.");
    } finally {
      setBusy(false);
      setAdding(false);
    }
  }

  return (
    <div className="mt-5 rounded-lg border border-line p-4">
      <p className="text-sm">
        <span className="font-medium">{tradesLeft}</span> {tradesLeft === 1 ? "trade" : "trades"} left. Each buy or sell uses one; a desk with none left stops
        trading until it gets more.
      </p>
      <button onClick={buy} disabled={busy} className="btn-brand mt-3 px-4 py-2 text-sm">
        {adding ? "Adding your trades…" : busy ? "Check your wallet…" : `Buy ${ARENA.pack.trades} trades for ${PRICE} in USDG`}
      </button>
      <p className="mt-2 text-xs text-muted">Paid from this wallet on {TOKEN.chainName} with a signature: it needs {PRICE} in USDG, no ETH. Packs aren&apos;t refunded.</p>
      {note && <p className="mt-2 text-sm">{note}</p>}
      {error && (
        <p className="mt-2 text-sm text-warn" role="alert">
          {error}
        </p>
      )}
    </div>
  );
}
