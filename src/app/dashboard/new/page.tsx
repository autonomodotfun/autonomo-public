import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { getAddress } from "viem";
import { baseCoverage, ownerPayTo, secretsEnabled } from "@/lib/gateway/gateway";
import { currentOwner } from "@/lib/auth/session";
import { burnPercent } from "@/lib/payments/burn";
import { dayPriceOrNull } from "@/lib/payments/pool-price";
import { ListingForm } from "./listing-form";

export const metadata: Metadata = { title: "List your API", robots: { index: false } };

export default async function NewGatewayPage() {
  const owner = await currentOwner();
  if (!owner) redirect("/dashboard");
  const [payTo, tokenUsd] = await Promise.all([ownerPayTo(owner), dayPriceOrNull()]);
  return (
    <ListingForm
      site={process.env.NEXT_PUBLIC_SITE_URL ?? ""}
      secretsEnabled={secretsEnabled()}
      burnPercent={burnPercent()}
      tokenUsd={tokenUsd}
      baseOffered={baseCoverage() === "all"}
      payTo={getAddress(payTo ?? owner)}
      paysSafe={payTo !== null && payTo.toLowerCase() !== owner}
    />
  );
}
