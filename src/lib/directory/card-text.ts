import { isTestnet, networkLabel } from "@/lib/payments/networks";

// The words on the directory's cards.

/** The chains an API takes, short: "Base", "Base and Solana", "Base, Solana and 2 more". Test networks only count when
 * there is nothing else, and a chain we have no name for is only counted. `first` is the chain the list is filtered on. */
export function chainLine(networks: string[], first?: string): string {
  const real = networks.filter((n) => !isTestnet(n));
  const all = [...new Set(real.length ? real : networks)];
  const named = all.filter((n) => !/^EVM chain|:/.test(networkLabel(n)));
  const shown = (named.length ? named : all).sort((a, b) => Number(b === first) - Number(a === first)).slice(0, 2).map(networkLabel);
  const more = all.length - shown.length;
  if (more) return `${shown.join(", ")} and ${more} more`;
  return shown.join(" and ");
}

/** A listing's own text without its Markdown marks and line breaks. */
export function plainText(text: string | null | undefined): string {
  return (text ?? "")
    .replace(/\[([^\]]+)\]\([^)]*\)/g, "$1")
    .replace(/[*`#]+|__/g, "")
    .replace(/\s+/g, " ")
    .trim();
}
