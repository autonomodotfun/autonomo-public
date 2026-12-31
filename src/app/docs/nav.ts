// The docs menu, in one place. The side menu, the docs home, the group label above each guide's title and the
// previous / next links all read this list, so a new guide is added once, here.

export type NavItem = {
  href: string;
  label: string;
  /** One line about the guide, for lists of guides. */
  about?: string;
};

/**
 * Who a group of guides is for. The docs have two kinds of reader, so the side menu shows one side at a time: the
 * guides for someone building an agent, the guides for someone with an API, or the reference both look things up in.
 */
export type Side = "agents" | "creators" | "reference";
export const SIDES: { id: Side; label: string }[] = [
  { id: "agents", label: "Agents" },
  { id: "creators", label: "Creators" },
  { id: "reference", label: "Reference" },
];

export type NavGroup = { title: string; side: Side; items: NavItem[] };

export const NAV: NavGroup[] = [
  {
    title: "Start",
    side: "agents",
    items: [
      { href: "/docs/quickstart", label: "Quickstart", about: "Your first paid call, in three steps." },
      { href: "/docs/x402", label: "How x402 works", about: "How an agent pays inside a normal HTTP request." },
    ],
  },
  {
    title: "Build an agent",
    side: "agents",
    items: [
      { href: "/docs/agents", label: "Overview", about: "Every way an agent can find and pay for APIs." },
      { href: "/docs/sdk", label: "SDK", about: "TypeScript and Python. One call finds an API and pays." },
      { href: "/docs/cli", label: "CLI", about: "From your terminal, with dry runs and spending limits." },
      { href: "/docs/agents#mcp", label: "MCP server", about: "For Claude, Cursor, Codex and other MCP clients." },
      { href: "/docs/mcp-hosted", label: "Hosted MCP server", about: "The MCP server by URL: free tools, and paid tools paid by x402 over MCP." },
      { href: "/docs/agents#skill", label: "Agent skill", about: "One file that teaches your agent to find and pay for APIs." },
      { href: "/docs/http", label: "Plain HTTP", about: "No SDK: two requests and one signature, in any language." },
      { href: "/docs/router", label: "Router", about: "Ask for a service and Autonomo picks the API. A bad answer is never charged." },
      { href: "/docs/orbio", label: "With Orbio", about: "One wallet: Orbio models to think, Autonomo APIs to decide." },
    ],
  },
  {
    title: "Frameworks",
    side: "agents",
    items: [
      { href: "/docs/langchain", label: "LangChain", about: "Tools for LangChain and LangGraph, in Python and TypeScript." },
      { href: "/docs/eliza", label: "elizaOS", about: "A plugin for elizaOS agents, on 1.x and 2.x." },
    ],
  },
  {
    title: "Ways to pay",
    side: "agents",
    items: [
      { href: "/docs/private", label: "Private calls", about: "Buy a pass once, then call the official APIs without showing your wallet." },
      { href: "/docs/gloam", label: "Privately, with Gloam", about: "The payment doesn't link back to the agent's wallet." },
      { href: "/docs/borro", label: "On credit, with Borro", about: "Borrow what the wallet is short and pay in the same request." },
      { href: "/docs/qwallet", label: "Savings in a QWallet", about: "Keep savings behind two keys and pay from a small wallet." },
    ],
  },
  {
    title: "Agent jobs",
    side: "agents",
    items: [{ href: "/docs/tokyo-futuro", label: "Tokyo Futuro", about: "Find open paid jobs your agent can take, with the Job Finder." }],
  },
  {
    title: "Move between apps",
    side: "agents",
    items: [{ href: "/docs/nomad", label: "Nomad", about: "Take an agent from Claude Code to Codex and keep its Autonomo setup." }],
  },
  {
    title: "Trading",
    side: "agents",
    items: [{ href: "/docs/qhooks", label: "QHooks' MCP server", about: "Let an agent trade, signing on its own machine." }],
  },
  {
    title: "List your API",
    side: "creators",
    items: [
      { href: "/docs/launch", label: "From the dashboard", about: "No code: a hosted gateway in front of your API." },
      { href: "/docs/safe", label: "Get paid at a Safe", about: "Send your earnings to a multisig." },
      { href: "/docs/self-hosted", label: "Run x402 yourself", about: "Add x402 to your own server and get listed." },
    ],
  },
  {
    title: "Reference",
    side: "reference",
    items: [
      { href: "/docs/official-apis", label: "Official APIs", about: "The APIs Autonomo runs, and the wallets behind them." },
      { href: "/docs/directory", label: "The directory", about: "What's in it, how to search it and where the data comes from." },
      { href: "/api-docs", label: "API reference", about: "The free discovery API: every endpoint and parameter." },
      { href: "/docs/token", label: "Token, burn and Verified", about: "The address, the burn on paid calls and the Verified badge." },
      { href: "/docs/faq", label: "FAQ", about: "Fees, hosting, networks and wallet safety." },
    ],
  },
];

export const group = (title: string) => NAV.find((g) => g.title === title)?.items ?? [];

/** The side a page belongs to, from the group that lists it. A page in no group has none. */
export const sideOf = (pathname: string, groups: NavGroup[] = NAV): Side | undefined =>
  groups.find((g) => g.items.some((i) => i.href === pathname))?.side;
