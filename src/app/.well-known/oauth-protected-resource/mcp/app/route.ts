import { issuer, protectedResource } from "@/lib/connect/connect-rules";
import { answer, connectOn, off, preflight } from "@/lib/connect/http";

// Which server signs people in for https://autonomo.fun/mcp/app (RFC 9728). Only that address has one: /mcp stays the
// address for agents that pay by x402 or with an agent key, and never asks anyone to sign in.
export const dynamic = "force-dynamic";
export const GET = () => (connectOn() ? answer(protectedResource(issuer())) : off());
export { preflight as OPTIONS };
