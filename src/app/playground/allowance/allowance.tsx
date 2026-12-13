"use client";

import { useState } from "react";
import { createPublicClient, defineChain, encodeFunctionData, erc20Abi, formatUnits, http, keccak256, parseAbi, parseUnits, toHex, type Hex } from "viem";
import { CopyButton } from "@/components/copy-button";
import { onRobinhood } from "@/app/dashboard/bond-steps";
import { TOKEN } from "@/lib/constants";

// Opening an agent allowance (src/lib/mcp/allowance-rules.ts), from the developer's own browser wallet.
//
// 1. A random secret is made here, in the browser. Only its hash goes on chain; the agent key is shown once and never
//    leaves the page except to the clipboard.
// 2. The wallet approves the contract for the token. One approval covers all of this wallet's allowances in that token
//    (an ERC-20 approval is set, not added), so the amount asked for is what is left on its open allowances plus the
//    new one's total cap. Asking for the new cap alone would starve the others.
// 3. The wallet opens the allowance.

type Eip1193 = { request(args: { method: string; params?: unknown[] }): Promise<unknown> };

const robinhood = defineChain({
  id: TOKEN.chainId,
  name: TOKEN.chainName,
  nativeCurrency: { name: "Ether", symbol: "ETH", decimals: 18 },
  rpcUrls: { default: { http: [TOKEN.rpcUrl] } },
});
const reader = createPublicClient({ chain: robinhood, transport: http(TOKEN.rpcUrl) });

const ABI = parseAbi([
  "function open(bytes32 keyHash, address token, uint128 totalCap, uint128 perCallCap, uint128 dailyCap, uint64 expiry) returns (bytes32)",
  "function close(bytes32 id)",
  "function allowanceOf(bytes32 id) view returns ((address owner, uint64 expiry, bool closed, address token, uint64 day, uint128 totalCap, uint128 spent, uint128 perCallCap, uint128 dailyCap, uint128 daySpent))",
  "function maxTotalCap(address token) view returns (uint128)",
  "event Opened(bytes32 indexed id, address indexed owner, bytes32 keyHash, address token, uint128 totalCap, uint128 perCallCap, uint128 dailyCap, uint64 expiry)",
]);

const TOKENS = {
  usdg: { symbol: "USDG", address: "0x5fc5360D0400a0Fd4f2af552ADD042D716F1d168" as Hex, decimals: 6 },
  autonomo: { symbol: TOKEN.symbol, address: TOKEN.address as Hex, decimals: TOKEN.decimals },
} as const;
type TokenKey = keyof typeof TOKENS;

type Open = { id: Hex; token: Hex; left: bigint; ends: Date; spent: bigint; totalCap: bigint };

/** The public RPC answers at most this many blocks of events at once (10M); the chain makes about 8.7 blocks a second. */
const EVENT_RANGE = 9_000_000n;

/** The wallet's allowances that are still open, from its Opened events, read in pieces the RPC accepts. */
async function openAllowances(contract: Hex, owner: Hex, fromBlock: bigint): Promise<Open[]> {
  const latest = await reader.getBlockNumber();
  const ranges: [bigint, bigint][] = [];
  for (let from = fromBlock; from <= latest; from += EVENT_RANGE) ranges.push([from, from + EVENT_RANGE - 1n < latest ? from + EVENT_RANGE - 1n : latest]);
  const logs = [];
  for (let i = 0; i < ranges.length; i += 4) {
    const part = await Promise.all(
      ranges.slice(i, i + 4).map(([from, to]) => reader.getContractEvents({ address: contract, abi: ABI, eventName: "Opened", args: { owner }, fromBlock: from, toBlock: to })),
    );
    logs.push(...part.flat());
  }
  const now = Date.now() / 1000;
  const rows = await Promise.all(
    logs.map(async (l) => {
      const id = l.args.id as Hex;
      const a = await reader.readContract({ address: contract, abi: ABI, functionName: "allowanceOf", args: [id] });
      return { id, a };
    }),
  );
  return rows
    .filter(({ a }) => !a.closed && Number(a.expiry) > now)
    .map(({ id, a }) => ({ id, token: a.token, left: a.totalCap - a.spent, ends: new Date(Number(a.expiry) * 1000), spent: a.spent, totalCap: a.totalCap }));
}

async function connect(): Promise<{ provider: Eip1193; account: Hex }> {
  const eth = (globalThis as { ethereum?: Eip1193 }).ethereum;
  if (!eth) throw new Error("No browser wallet found. Open this page in a browser with a wallet.");
  const [account] = (await eth.request({ method: "eth_requestAccounts" })) as Hex[];
  if (!account) throw new Error("The wallet gave no account.");
  await onRobinhood(eth);
  return { provider: eth, account };
}

async function send(provider: Eip1193, from: Hex, to: Hex, data: Hex) {
  const hash = (await provider.request({ method: "eth_sendTransaction", params: [{ from, to, data, value: "0x0" }] })) as Hex;
  const receipt = await reader.waitForTransactionReceipt({ hash, timeout: 120_000 });
  if (receipt.status !== "success") throw new Error("The transaction failed on-chain.");
  return hash;
}

export function OpenAllowance({ contract, startBlock, mcpUrl }: { contract: Hex; startBlock: string; mcpUrl: string }) {
  const [token, setToken] = useState<TokenKey>("usdg");
  const [total, setTotal] = useState("5");
  const [perCall, setPerCall] = useState("0.5");
  const [daily, setDaily] = useState("2");
  const [days, setDays] = useState("30");
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [agentKey, setAgentKey] = useState<string | null>(null);
  const [mine, setMine] = useState<{ owner: Hex; list: Open[] } | null>(null);

  const t = TOKENS[token];

  async function refresh(owner: Hex) {
    setMine({ owner, list: await openAllowances(contract, owner, BigInt(startBlock)) });
  }

  async function openOne() {
    setError(null);
    setAgentKey(null);
    try {
      const totalCap = parseUnits(total, t.decimals);
      const perCallCap = parseUnits(perCall, t.decimals);
      const dailyCap = parseUnits(daily, t.decimals);
      const d = Number(days);
      if (!(perCallCap > 0n && perCallCap <= dailyCap && dailyCap <= totalCap)) throw new Error("The caps go up: per call, then per day, then in all.");
      if (!Number.isInteger(d) || d < 1 || d > 365) throw new Error("Days: a whole number from 1 to 365.");
      const max = await reader.readContract({ address: contract, abi: ABI, functionName: "maxTotalCap", args: [t.address] });
      if (totalCap > max) throw new Error(`The most an allowance can hold for now is ${formatUnits(max, t.decimals)} ${t.symbol}.`);

      setBusy("Connecting…");
      const { provider, account } = await connect();
      const secret = toHex(crypto.getRandomValues(new Uint8Array(32)));
      const keyHash = keccak256(secret);

      // One approval for every open allowance of this wallet in this token, plus the new one.
      setBusy("Reading your open allowances…");
      const open = (await openAllowances(contract, account, BigInt(startBlock))).filter((o) => o.token.toLowerCase() === t.address.toLowerCase());
      const need = open.reduce((s, o) => s + o.left, 0n) + totalCap;
      const approved = await reader.readContract({ address: t.address, abi: erc20Abi, functionName: "allowance", args: [account, contract] });
      if (approved < need) {
        setBusy(`Approve ${formatUnits(need, t.decimals)} ${t.symbol} in your wallet…`);
        await send(provider, account, t.address, encodeFunctionData({ abi: erc20Abi, functionName: "approve", args: [contract, need] }));
      }
      setBusy("Open the allowance in your wallet…");
      const expiry = BigInt(Math.floor(Date.now() / 1000) + d * 86_400);
      await send(provider, account, contract, encodeFunctionData({ abi: ABI, functionName: "open", args: [keyHash, t.address, totalCap, perCallCap, dailyCap, expiry] }));
      setAgentKey(`${account.toLowerCase()}.${secret.slice(2)}`);
      await refresh(account);
    } catch (e) {
      const code = (e as { code?: number }).code;
      setError(code === 4001 ? "Rejected in your wallet." : e instanceof Error ? e.message : "That didn't work.");
    } finally {
      setBusy(null);
    }
  }

  async function closeOne(id: Hex) {
    setError(null);
    try {
      setBusy("Close it in your wallet…");
      const { provider, account } = await connect();
      await send(provider, account, contract, encodeFunctionData({ abi: ABI, functionName: "close", args: [id] }));
      await refresh(account);
    } catch (e) {
      const code = (e as { code?: number }).code;
      setError(code === 4001 ? "Rejected in your wallet." : e instanceof Error ? e.message : "That didn't work.");
    } finally {
      setBusy(null);
    }
  }

  const field = (label: string, value: string, set: (v: string) => void, unit: string) => (
    <label className="block text-sm">
      <span className="text-muted">{label}</span>
      <span className="mt-1 flex items-center gap-2">
        <input value={value} onChange={(e) => set(e.target.value)} inputMode="decimal" className="field min-w-0 flex-1 font-mono" />
        <span className="text-muted">{unit}</span>
      </span>
    </label>
  );

  return (
    <div className="space-y-6">
      <div className="space-y-3 rounded-lg border border-line p-4">
        <label className="block text-sm">
          <span className="text-muted">Token</span>
          <select value={token} onChange={(e) => setToken(e.target.value as TokenKey)} className="field mt-1 block">
            <option value="usdg">USDG</option>
            <option value="autonomo">{TOKEN.symbol}</option>
          </select>
        </label>
        {field("In all, at most", total, setTotal, t.symbol)}
        {field("Per call, at most", perCall, setPerCall, t.symbol)}
        {field("Per UTC day, at most", daily, setDaily, t.symbol)}
        {field("Ends after", days, setDays, "days")}
        <button onClick={openOne} disabled={busy !== null} className="btn-brand px-4 py-2 text-sm">
          {busy ?? "Open the allowance"}
        </button>
        {error && <p className="text-sm text-red-400">{error}</p>}
      </div>

      {agentKey && (
        <div className="space-y-2 rounded-lg border border-accent p-4">
          <p className="font-medium">Your agent key</p>
          <p className="text-sm text-muted">
            Shown once: it isn&apos;t kept anywhere. Keep it like a password: whoever has it can have calls charged to this
            allowance, up to its caps (never more, and never to anyone but the APIs&apos; payees). Give it to your agent as the MCP server&apos;s authorization, with the address {mcpUrl}.
          </p>
          <div className="flex items-center gap-2">
            <code className="min-w-0 flex-1 truncate">{agentKey}</code>
            <CopyButton text={agentKey} label="Copy the agent key" />
          </div>
        </div>
      )}

      {mine && (
        <div className="space-y-2">
          <p className="font-medium">Your open allowances</p>
          {mine.list.length === 0 && <p className="text-sm text-muted">None.</p>}
          {mine.list.map((o) => {
            const tk = Object.values(TOKENS).find((x) => x.address.toLowerCase() === o.token.toLowerCase()) ?? TOKENS.usdg;
            return (
              <div key={o.id} className="flex items-center justify-between gap-3 text-sm">
                <span className="font-mono">
                  {formatUnits(o.left, tk.decimals)} of {formatUnits(o.totalCap, tk.decimals)} {tk.symbol} left, ends {o.ends.toISOString().slice(0, 10)}
                </span>
                <button onClick={() => closeOne(o.id)} disabled={busy !== null} className="text-muted underline hover:text-ink">
                  Close
                </button>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
