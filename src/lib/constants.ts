// Plain constants shared by server and client code (no database imports here).
export const CATEGORIES = [
  "service",
  "agent",
  "facilitator",
  "sdk",
  "extension",
  "tooling",
  "wallet",
  "explorer",
  "infrastructure",
] as const;
export type Category = (typeof CATEGORIES)[number];

/** Kann Audits' public report on the contracts (Dec 2026). */
export const AUDIT_REPORT = "https://kannaudits.com/audits/autonomo-x402-launchpad-december-2026";
/**
 * Kann Audits' public report on agent keys (Dec 19, 2026): the first version of the contract, AgentAllowance, and the
 * server code that charges it. It doesn't cover AgentKeys, the version after it: Kann confirmed that one on Dec 22, 2026,
 * and no report on it was public then. So the site says which version the report is on.
 */
export const ALLOWANCE_AUDIT_REPORT = "https://kannaudits.com/audits/autonomo-agent-allowances-december-2026";

export const TOKEN = {
  symbol: "$AUTONOMO",
  address: "0xe83c85e1ead16fcfe85401e2b337fb4fb5b5cc96",
  decimals: 18,
  // Robinhood Chain mainnet (Arbitrum Orbit), CAIP-2 id used by x402.
  network: "eip155:4663",
  chainName: "Robinhood Chain",
  chainId: 4663,
  rpcUrl: "https://rpc.mainnet.chain.robinhood.com",
  explorer: "https://robinhoodchain.blockscout.com",
} as const;
