import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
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
    <div className="mx-auto max-w-6xl px-4 pt-8 sm:px-6 lg:pt-12">
      <Link href="/dashboard" className="inline-flex min-h-11 items-center text-base text-muted hover:text-ink">← Your APIs</Link>
      <ListingForm
        site={process.env.NEXT_PUBLIC_SITE_URL ?? ""}
        secretsEnabled={secretsEnabled()}
        burnPercent={burnPercent()}
        tokenUsd={tokenUsd}
        baseOffered={baseCoverage() === "all"}
        paysSafe={payTo !== null && payTo.toLowerCase() !== owner}
      />
    </div>
  );
}
