// topup.mjs: buy CREDIT with USDG and activate it to this wallet, so the
// wallet's Orbio key has a balance. Run it once before the first question,
// then whenever the balance runs low.
//
//   AGENT_PRIVATE_KEY=0x... node topup.mjs 5
import { createOrbio, formatCredit } from "@orbiodotso/sdk";
import { parseUnits } from "viem";
import { privateKeyToAccount } from "viem/accounts";

const amount = process.argv[2] ?? "5"; // in USDG

const orbio = await createOrbio({
  account: privateKeyToAccount(process.env.AGENT_PRIVATE_KEY),
  // Orbio's SDK has no default RPC. This is Robinhood Chain's public one.
  rpcUrl: process.env.ROBINHOOD_RPC_URL ?? "https://rpc.mainnet.chain.robinhood.com",
});

// Buys CREDIT, activates it to this same wallet and waits until Orbio's
// gateway sees it. Orbio's swap reads the amount in USDG's base units, 6
// decimals, so 5 USDG goes as "5000000".
const result = await orbio.topUp({ token: "USDG", amount: parseUnits(amount, 6).toString() });
if (result.warning) console.warn(result.warning);
else console.log(`Credited ${formatCredit(result.creditedMicroUsd)} dollars of Orbio usage.`);
