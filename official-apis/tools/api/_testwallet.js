// A made-up wallet for trades that are only ever run, never signed: Token Report's and Safe Swap's round trip (_roundtrip.js). It owns nothing on
// chain. For a run it is lent what it needs, in the first call of the simulation, by a contract that holds plenty of it: a simulation asks for no
// signature, so any address can be the sender. That works for every token, without knowing how each one keeps its balances.

import { encodeFunctionData, parseAbi } from "viem";
import { ETH } from "./_pools.js";

/** Nobody's wallet: the last 20 bytes of keccak256("autonomo round trip"). It holds nothing and has never sent anything. */
export const WALLET = "0xcfab6c126122cc02c5134d067be5733898d3f139";
const FOR_FEES = 10n ** 18n;
const abi = parseAbi(["function transfer(address to, uint256 amount) returns (bool)"]);

/**
 * A node's `request` where the made-up wallet holds `amount` of `token` at the start of every simulation, lent by `from`, and ETH for the
 * network's fees. ETH itself needs no lender. A loan that fails throws: what follows would say nothing about the token.
 */
export function lentRequest(request, { token, amount, from }) {
  const eth = token === ETH;
  const stateOverrides = { [WALLET]: { balance: `0x${(FOR_FEES + (eth ? amount : 0n)).toString(16)}` } };
  const loan = { from, to: token, data: encodeFunctionData({ abi, functionName: "transfer", args: [WALLET, amount] }) };
  return async (method, params) => {
    if (method !== "eth_simulateV1") return request(method, params);
    const [first, ...rest] = params[0].blockStateCalls;
    const blocks = await request(method, [{ ...params[0], blockStateCalls: [{ ...first, stateOverrides, calls: eth ? first.calls : [loan, ...first.calls] }, ...rest] }, ...params.slice(1)]);
    if (eth) return blocks;
    const [lent, ...calls] = blocks[0].calls;
    if (lent?.status !== "0x1") throw new Error("the made-up wallet couldn't be lent its money");
    return [{ ...blocks[0], calls }, ...blocks.slice(1)];
  };
}

/** The same for reads: KyberSwap's builder wants to see the balance it is about to spend. */
export const lentClient = (client, { token, amount }) => ({
  ...client,
  getBalance: (q) => (q.address === WALLET ? Promise.resolve(FOR_FEES + (token === ETH ? amount : 0n)) : client.getBalance(q)),
  readContract: (q) => (q.functionName === "balanceOf" && q.args[0] === WALLET ? Promise.resolve(q.address === token ? amount : 0n) : client.readContract(q)),
});
