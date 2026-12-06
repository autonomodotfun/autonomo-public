// The directory's topics and price bands: the two filters on the Explore page that aren't a column of their own.
//
// Projects carry free-form tags (thousands of different ones, and many projects have none), so a topic is a short
// list of words looked for in a project's name and description, plus the tags that mean the same thing. An API can
// match several topics. Kept free of server-only imports so the lists can be tested on their own.

export type Topic = {
  id: string;
  label: string;
  /** Single words, with no hyphens, matched in the name and description with English stemming ("token" finds "tokens"). */
  words: string[];
  /** Tags that put a project in this topic, matched exactly. */
  tags: string[];
  /** What it holds, in a few words, for its tile on the Explore page. */
  example: string;
  /** A 24 by 24 line drawing. */
  icon: string;
};

export const TOPICS: Topic[] = [
  {
    id: "crypto",
    label: "Crypto and tokens",
    words: ["crypto", "defi", "token", "onchain", "wallet", "solana", "evm", "nft", "dex", "swap", "blockchain", "trading", "bitcoin", "ethereum"],
    tags: ["crypto", "defi", "token", "onchain", "on-chain", "wallet", "market-data", "crypto-data", "solana", "evm", "nft", "dex", "trading"],
    example: "Token checks, prices, wallets, swaps",
    icon: "M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18M9 8h4.5a2 2 0 0 1 0 4H9zM9 12h5a2 2 0 0 1 0 4H9zM10.5 6v2M10.5 16v2",
  },
  {
    id: "web",
    label: "Web and search",
    words: ["search", "scrape", "scraper", "crawl", "markdown", "seo", "browser", "screenshot", "webpage", "url"],
    tags: ["web", "search", "scraping", "scraper", "crawl", "markdown", "seo", "browser", "screenshot"],
    example: "Search, page text, screenshots",
    icon: "M12 3a9 9 0 1 0 0 18a9 9 0 1 0 0-18M3 12h18M12 3c2.5 2.7 3.8 5.7 3.8 9s-1.3 6.3-3.8 9c-2.5-2.7-3.8-5.7-3.8-9S9.5 5.7 12 3z",
  },
  {
    id: "agents",
    label: "Agent tools",
    // "agent" is in most descriptions ("any agent can pay"), so only tags and narrower words count here.
    words: ["mcp", "a2a", "orchestration"],
    tags: ["agents", "agent", "ai-agents", "ai-agent", "mcp", "a2a", "workflow", "memory", "orchestration"],
    example: "MCP tools, memory, workflows",
    icon: "M6 8h12v10H6zM12 4v4M9.5 12.5h.01M14.5 12.5h.01M9 15.5h6M3 12v3M21 12v3",
  },
  {
    id: "research",
    label: "Research and data",
    words: ["research", "finance", "financial", "weather", "news", "dataset", "analytics", "statistics", "economic"],
    tags: ["research", "data", "finance", "weather", "weather-data", "news", "sec", "analytics", "economic-research", "company-data"],
    example: "Market data, news, weather",
    icon: "M4 20V10M10 20V4M16 20v-7M22 20H2",
  },
  {
    id: "ai",
    label: "AI models",
    words: ["llm", "nlp", "inference", "gpt", "embedding", "transcription", "speech"],
    tags: ["ai", "llm", "nlp", "inference", "image-generation", "text-to-image", "text-to-speech", "embeddings", "transcription", "speech", "vision", "generator"],
    example: "Chat models, images, speech",
    icon: "M12 3l1.8 5.2L19 10l-5.2 1.8L12 17l-1.8-5.2L5 10l5.2-1.8zM19 15l.8 2.2L22 18l-2.2.8L19 21l-.8-2.2L16 18l2.2-.8z",
  },
  {
    id: "compliance",
    label: "Compliance and risk",
    words: ["compliance", "sanction", "ofac", "aml", "kyc", "audit", "cve", "vulnerability", "fraud", "security"],
    tags: ["compliance", "sanctions", "ofac", "aml", "kyc", "audit", "risk", "security", "due-diligence", "verification", "software-security"],
    example: "Sanctions, security, trust scores",
    icon: "M12 3l7 3v5c0 4.5-3 8.3-7 10-4-1.7-7-5.5-7-10V6l7-3z",
  },
  {
    id: "utilities",
    label: "Time and utilities",
    words: ["timezone", "clock", "converter", "qr", "pdf", "email", "validator", "formatter"],
    tags: ["time", "timezone", "clock", "world-clock", "now", "utility", "utilities", "converter", "qr", "pdf", "email"],
    example: "Time, currency, PDFs, email",
    icon: "M12 7a5 5 0 1 0 0 10a5 5 0 1 0 0-10M12 2v3M12 19v3M2 12h3M19 12h3M4.9 4.9l2.1 2.1M17 17l2.1 2.1M4.9 19.1L7 17M17 7l2.1-2.1",
  },
];

export const topic = (id: string | undefined): Topic | undefined => TOPICS.find((t) => t.id === id);

/** A topic's words as a Postgres text-search query: any one of them. */
export const topicTsQuery = (t: Topic): string => t.words.join(" | ");

export type PriceBand = { id: string; label: string; over: number | null; upTo: number | null };

/** Price per call of a project's cheapest endpoint, in dollars. A band takes prices over `over`, up to `upTo`. */
export const PRICE_BANDS: PriceBand[] = [
  { id: "1c", label: "Up to $0.01", over: null, upTo: 0.01 },
  { id: "5c", label: "$0.01 to $0.05", over: 0.01, upTo: 0.05 },
  { id: "25c", label: "$0.05 to $0.25", over: 0.05, upTo: 0.25 },
  { id: "more", label: "Over $0.25", over: 0.25, upTo: null },
];

export const priceBand = (id: string | undefined): PriceBand | undefined => PRICE_BANDS.find((b) => b.id === id);
