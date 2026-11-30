"use server";

import { and, eq, ne, sql } from "drizzle-orm";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { isAddress, isHex, verifyMessage, type Hex } from "viem";
import { getDb, schema } from "@/db";
import { checkUpstream, encryptSecret, RESERVED_SLUGS, secretsEnabled, ownerPayTo, syncGatewayNetworks, testUpstream, type UpstreamTest } from "@/lib/gateway/gateway";
import { autonomoAmountFor, headerNameValid, slugError, usdPriceValid } from "@/lib/gateway/gateway-rules";
import { dayPriceUsd } from "@/lib/payments/pool-price";
import { deleteGatewayKeepingBaseTotal, hasBasePayments } from "@/lib/payments/burn-state";
import { applyPayTo, firstSafeMessage, safeChangeMessage } from "@/lib/payments/pay-to";
import { client } from "@/lib/payments/pool-price";
import { TOKEN } from "@/lib/constants";
import { currentOwner, seal, unseal } from "@/lib/auth/session";
import { revalidateCatalog } from "@/lib/directory/queries";
import { forgetRefCode, rewardsEnabled } from "@/lib/rewards/rewards";
import { registerRefCode } from "@/lib/rewards/rewards-store";
import { packSafeSignatures, safeAccepts, safeSignatures } from "@/lib/trust/safe-proof";
import { safeInfo } from "@/lib/trust/verified";

const { gateways, payToRequests } = schema;

// How long the message to set or change a Safe stays valid for signing. Long enough for a Safe's signers to each sign.
const SAFE_SIGN_TTL_S = 30 * 60;

export type GatewayFormState = {
  ok: boolean;
  errors?: Partial<Record<string, string>>;
  values?: Record<string, string>;
};

async function requireOwner() {
  const owner = await currentOwner();
  if (!owner) throw new Error("Not signed in");
  return owner;
}

function str(form: FormData, k: string, max = 500) {
  return String(form.get(k) ?? "").trim().slice(0, max);
}

/**
 * Step 1 of the launch form, checked before the creator moves on: the paid address is free and the API's address can
 * be reached. saveGateway checks both again on launch.
 */
export async function checkLaunchStep(slug: string, upstreamUrl: string): Promise<{ slug?: string; upstreamUrl?: string }> {
  await requireOwner();
  const errors: { slug?: string; upstreamUrl?: string } = {};
  const wanted = String(slug).trim().toLowerCase().slice(0, 40);
  if (RESERVED_SLUGS.has(wanted)) {
    errors.slug = "That name is reserved.";
  } else {
    const db = await getDb();
    const [taken] = await db.select({ id: gateways.id }).from(gateways).where(eq(gateways.slug, wanted)).limit(1);
    if (taken) errors.slug = "That paid address is taken.";
  }
  const upstream = await checkUpstream(String(upstreamUrl).trim().slice(0, 500));
  if (!upstream.ok) errors.upstreamUrl = upstream.error;
  return errors;
}

// Test calls per signed-in owner. Kept in memory: it only has to stop one browser hammering the button.
const TESTS_PER_MINUTE = 10;
const recentTests = new Map<string, number[]>();

/** "Test my API" on the launch form: one free GET to the creator's API, with their key if they typed one. */
export async function testApi(input: { upstreamUrl: string; path: string; authHeader: string; authSecret: string }): Promise<UpstreamTest> {
  const owner = await requireOwner();
  const now = Date.now();
  const recent = (recentTests.get(owner) ?? []).filter((t) => now - t < 60_000);
  if (recent.length >= TESTS_PER_MINUTE) return { ok: false, error: "That's a lot of tests. Wait a minute and try again." };
  recentTests.set(owner, [...recent, now]);

  const header = String(input.authHeader ?? "").trim().slice(0, 64);
  const secret = String(input.authSecret ?? "").slice(0, 2000);
  if (header && !headerNameValid(header)) {
    return { ok: false, error: "Use a plain header name for your key, like Authorization or X-API-Key." };
  }
  return testUpstream(
    String(input.upstreamUrl ?? "").trim().slice(0, 500),
    String(input.path ?? "").slice(0, 500),
    header && secret ? { header, secret } : undefined,
  );
}

/** Creates a gateway, or updates one when the form carries an id. */
export async function saveGateway(_prev: GatewayFormState, form: FormData): Promise<GatewayFormState> {
  const owner = await requireOwner();
  const id = Number(form.get("id")) || null;
  const values = {
    name: str(form, "name", 80),
    slug: str(form, "slug", 40).toLowerCase(),
    description: str(form, "description", 300),
    upstreamUrl: str(form, "upstreamUrl", 500),
    authHeader: str(form, "authHeader", 64),
    priceUsd: str(form, "priceUsd", 20),
    acceptUsdg: form.get("acceptUsdg") === "on" ? "on" : "",
    acceptAutonomo: form.get("acceptAutonomo") === "on" ? "on" : "",
    acceptBase: form.get("acceptBase") === "on" ? "on" : "",
    // Set when the form showed the Base box. Without it, the API's Base setting is left as it was.
    baseShown: form.get("baseShown") === "1" ? "1" : "",
  };
  const secret = String(form.get("authSecret") ?? "").slice(0, 2000);
  const clearSecret = form.get("clearSecret") === "on";
  const errors: Record<string, string> = {};

  if (!values.name) errors.name = "Give your API a name.";
  const badSlug = slugError(values.slug, RESERVED_SLUGS);
  if (badSlug) errors.slug = badSlug;
  const upstream = await checkUpstream(values.upstreamUrl);
  if (!upstream.ok) errors.upstreamUrl = upstream.error;

  const acceptUsdg = values.acceptUsdg === "on";
  const acceptAutonomo = values.acceptAutonomo === "on";
  const priceValid = usdPriceValid(values.priceUsd);
  // The dollar price is always needed: it is the USDG price, and the $AUTONOMO price follows it.
  if (!priceValid) errors.priceUsd = "A USD price between 0.000001 and 100, up to 6 decimals.";
  if (!acceptUsdg && !acceptAutonomo) errors.acceptUsdg = "Accept at least one payment option.";
  // Worked out here from the dollar price, never taken from the form.
  let autonomoAmount: string | null = null;
  if (acceptAutonomo && priceValid) {
    const tokenUsd = await dayPriceUsd().catch(() => null);
    if (tokenUsd) autonomoAmount = autonomoAmountFor(Number(values.priceUsd), tokenUsd);
    else errors.acceptUsdg = "The $AUTONOMO price can't be read right now, so its price per call can't be set. Try again in a minute.";
  }

  if (values.authHeader && !headerNameValid(values.authHeader)) {
    errors.authHeader = "Use a plain header name, like Authorization or X-API-Key.";
  }
  if (secret && !values.authHeader) errors.authHeader = "Say which header your API reads the key from.";
  if (secret && !secretsEnabled()) errors.authSecret = "Saving an API key isn't enabled on this deployment.";

  const db = await getDb();
  const existing = id
    ? (await db.select().from(gateways).where(and(eq(gateways.id, id), eq(gateways.owner, owner))).limit(1))[0]
    : null;
  if (id && !existing) throw new Error("Not found");
  if (!errors.slug) {
    const [taken] = await db
      .select({ id: gateways.id })
      .from(gateways)
      .where(id ? and(eq(gateways.slug, values.slug), ne(gateways.id, id)) : eq(gateways.slug, values.slug))
      .limit(1);
    if (taken) errors.slug = "That paid address is taken.";
  }
  if (Object.keys(errors).length) return { ok: false, errors, values };

  const fields = {
    slug: values.slug,
    name: values.name,
    description: values.description,
    upstreamUrl: upstream.ok ? upstream.url.href.replace(/\/+$/, "") : values.upstreamUrl,
    upstreamAuthHeader: values.authHeader || null,
    upstreamAuthSecret: secret
      ? encryptSecret(secret)
      : clearSecret || !values.authHeader
        ? null
        : (existing?.upstreamAuthSecret ?? null),
    priceUsd: values.priceUsd,
    acceptUsdg,
    autonomoAmount,
    // Only changed from the form when it offered Base. A new API launched while Base wasn't offered starts with
    // Base on if it takes USDG, so a token-only API never gets USDC added later on its own.
    acceptBase: values.baseShown ? values.acceptBase === "on" : (existing?.acceptBase ?? acceptUsdg),
    updatedAt: new Date(),
  };

  if (existing) {
    await db.update(gateways).set(fields).where(eq(gateways.id, existing.id));
    // A listed API's directory entry follows its Base setting, so Explore's chain filter stays right.
    if (existing.projectId && existing.acceptBase !== fields.acceptBase) await syncGatewayNetworks({ ...existing, ...fields });
  } else {
    await db.insert(gateways).values({ ...fields, owner, payTo: await ownerPayTo(owner) });
  }
  revalidatePath("/dashboard");
  revalidateCatalog();
  // The query flag drives the "saved" / "live" confirmation on the gateway page.
  redirect(`/dashboard/${values.slug}?${existing ? "saved" : "launched"}=1`);
}

async function ownedId(form: FormData) {
  const owner = await requireOwner();
  const db = await getDb();
  const [g] = await db
    .select()
    .from(gateways)
    .where(and(eq(gateways.id, Number(form.get("id"))), eq(gateways.owner, owner)))
    .limit(1);
  if (!g) throw new Error("Not found");
  return { db, g };
}

export async function setGatewayStatus(form: FormData) {
  const { db, g } = await ownedId(form);
  await db
    .update(gateways)
    .set({ status: g.status === "active" ? "paused" : "active", updatedAt: new Date() })
    .where(eq(gateways.id, g.id));
  revalidatePath(`/dashboard/${g.slug}`);
  revalidateCatalog();
}

export async function requestListing(form: FormData) {
  const { db, g } = await ownedId(form);
  if (g.listing === "unlisted" || g.listing === "rejected") {
    await db.update(gateways).set({ listing: "pending" }).where(eq(gateways.id, g.id));
  }
  revalidatePath(`/dashboard/${g.slug}`);
  revalidateCatalog();
}

export async function deleteGateway(form: FormData) {
  const { db, g } = await ownedId(form);
  if (String(form.get("confirm") ?? "").trim() !== g.slug) return;
  // Deleting an API deletes its call rows. Its payments on Base still count in the mirror burn's total, which can never
  // go down on-chain, so they are carried over in the same statement (src/lib/payments/burn-state.ts). If that can't be
  // done and the API has such payments, it is not deleted: losing them would stop the mirror burn.
  try {
    await deleteGatewayKeepingBaseTotal(g.id);
  } catch (e) {
    console.error("gateway delete failed", e);
    if (await hasBasePayments(g.id)) throw new Error("This API has payments on Base that the burn still counts, and they couldn't be carried over. It was not deleted. Pause it instead, or try again later.");
    await db.delete(gateways).where(eq(gateways.id, g.id));
  }
  if (g.projectId) await db.update(schema.projects).set({ status: "hidden" }).where(eq(schema.projects.id, g.projectId));
  revalidatePath("/dashboard");
  revalidateCatalog();
  redirect("/dashboard");
}

/**
 * The checks every Safe goes through before an owner's APIs can pay it. Returns an error to show, or the Safe and
 * the wallet the owner's APIs pay now (null while they pay the sign-in wallet).
 */
type SafeCheck =
  | { error: string }
  | { safe: { owners: string[]; threshold: number; version: string }; current: string | null };

async function checkSafe(owner: string, payTo: string): Promise<SafeCheck> {
  if (!isAddress(payTo) || /^0x0+$/.test(payTo)) return { error: "That isn't a wallet address." };
  if (payTo === owner) return { error: "That's your sign-in wallet. Enter your Safe's address." };
  const db = await getDb();
  const [mine] = await db.select({ payTo: gateways.payTo }).from(gateways).where(eq(gateways.owner, owner)).limit(1);
  if (!mine) return { error: "Launch an API first, then choose where it gets paid." };
  if (mine.payTo === payTo) return { error: "Your APIs already pay that Safe." };
  const safe = await safeInfo(payTo).catch(() => undefined);
  if (safe === undefined) return { error: "We couldn't read Robinhood Chain just now. Try again in a minute." };
  if (!safe) return { error: "That address isn't a Safe on Robinhood Chain. Create one first, as the guide shows." };
  if (safe.threshold < 2) return { error: "This Safe needs only one signature to move money. Set it to need at least 2, then try again." };
  return { safe, current: mine.payTo };
}

/**
 * Whether the Safe itself signed `message`: enough of its signers did, and the Safe confirms it. This is what shows
 * the owner controls the Safe they name. checkSafe alone only shows that the address is a Safe, which anyone's is.
 * Returns an error to show, or null when the Safe signed.
 */
async function safeApproved(safe: { owners: string[]; threshold: number }, address: string, message: string, signatures: unknown): Promise<string | null> {
  const given = Array.isArray(signatures) ? signatures.filter((s): s is string => typeof s === "string").slice(0, 50) : [];
  const signed = await safeSignatures(address, TOKEN.chainId, message, given, safe.owners);
  if (signed.length < safe.threshold) {
    return `This Safe needs ${safe.threshold} of its signers to sign, and ${signed.length === 0 ? "none has" : signed.length === 1 ? "only 1 has" : `only ${signed.length} have`}. Sign with ${safe.threshold - signed.length} more.`;
  }
  const yes = await safeAccepts(client, address, message, packSafeSignatures(signed, safe.threshold)).catch(() => undefined);
  if (yes === undefined) return "We couldn't read Robinhood Chain just now. Try again in a minute.";
  if (yes === null) return "This Safe can't confirm signed messages: it has no fallback handler. Safes made at app.safe.global have one. Ask us on Telegram if yours was made another way.";
  if (!yes) return "The Safe didn't accept those signatures. Its signers may have changed. Check the Safe again and sign the new message.";
  return null;
}

export type FirstSafeState = {
  error?: string;
  // Filled once the Safe passes the checks: what to show, what to sign, and a sealed copy of it to send back.
  safe?: { address: string; owners: string[]; threshold: number; version: string };
  message?: string;
  token?: string;
};

/** Checks the owner's first Safe and returns the message its signers and the sign-in wallet sign to set it. */
export async function prepareFirstSafe(rawPayTo: string): Promise<FirstSafeState> {
  const owner = await requireOwner();
  const payTo = rawPayTo.trim().slice(0, 64).toLowerCase();
  const check = await checkSafe(owner, payTo);
  if ("error" in check) return { error: check.error };
  if (check.current) return { error: "Your APIs already pay a Safe. Changing it needs a request below." };
  const message = firstSafeMessage(owner, payTo, new Date());
  return {
    safe: { address: payTo, ...check.safe },
    message,
    token: seal({ o: owner, p: payTo, m: message, k: "first" }, SAFE_SIGN_TTL_S),
  };
}

/**
 * Sets the owner's first Safe once the Safe's signers and the sign-in wallet have signed the message from
 * prepareFirstSafe. `safeSigs` are the signers' signatures, one each, in any order.
 */
export async function setFirstSafe(token: string, signature: string, safeSigs: string[]): Promise<{ error?: string }> {
  const owner = await requireOwner();
  const signed = unseal<{ o: string; p: string; m: string; k: string }>(token);
  if (!signed || signed.o !== owner || signed.k !== "first") return { error: "That took too long. Check the Safe again and sign the new message." };
  if (!isHex(signature)) return { error: "The signature couldn't be read. Try again." };
  // Signed by the sign-in wallet itself, not just this session's cookie.
  const valid = await verifyMessage({ address: owner as Hex, message: signed.m, signature }).catch(() => false);
  if (!valid) return { error: "That signature isn't from your sign-in wallet. Sign with the wallet shown above." };

  // Checked again: the Safe or the owner's APIs may have changed since the message was made.
  const check = await checkSafe(owner, signed.p);
  if ("error" in check) return { error: check.error };
  if (check.current) return { error: "Your APIs already pay a Safe. Changing it needs a request below." };
  // The Safe signed too: without this, any Safe could be named, including one the owner has no part in.
  const refused = await safeApproved(check.safe, signed.p, signed.m, safeSigs);
  if (refused) return { error: refused };

  const slugs = await applyPayTo(owner, signed.p, "pay_to_safe_signed");
  if (!slugs.length) return { error: "Launch an API first, then choose where it gets paid." };
  const db = await getDb();
  await db
    .update(payToRequests)
    .set({ status: "cancelled", reviewedAt: new Date() })
    .where(and(eq(payToRequests.owner, owner), eq(payToRequests.status, "pending")));
  return {};
}

/** Checks the Safe an owner wants to move their APIs to, and returns the message that Safe's signers sign. */
export async function prepareSafeChange(rawPayTo: string): Promise<FirstSafeState> {
  const owner = await requireOwner();
  const payTo = rawPayTo.trim().slice(0, 64).toLowerCase();
  const check = await checkSafe(owner, payTo);
  if ("error" in check) return { error: check.error };
  if (!check.current) return { error: "Your first Safe doesn't need a request. Set it with a signature above." };
  const message = safeChangeMessage(owner, check.current, payTo, new Date());
  return {
    safe: { address: payTo, ...check.safe },
    message,
    token: seal({ o: owner, p: payTo, m: message, k: "change" }, SAFE_SIGN_TTL_S),
  };
}

/**
 * Asks /admin to move the owner's APIs from their current Safe to another, once the new Safe's signers have signed
 * the message from prepareSafeChange. Replaces the Safe in any request waiting.
 */
export async function requestSafeChange(token: string, safeSigs: string[]): Promise<{ error?: string }> {
  const owner = await requireOwner();
  const signed = unseal<{ o: string; p: string; m: string; k: string }>(token);
  if (!signed || signed.o !== owner || signed.k !== "change") return { error: "That took too long. Check the Safe again and sign the new message." };
  // Checked again: the Safe or the owner's APIs may have changed since the message was made.
  const check = await checkSafe(owner, signed.p);
  if ("error" in check) return { error: check.error };
  if (!check.current) return { error: "Your first Safe doesn't need a request. Set it with a signature above." };
  const refused = await safeApproved(check.safe, signed.p, signed.m, safeSigs);
  if (refused) return { error: refused };

  const db = await getDb();
  await db
    .insert(payToRequests)
    .values({ owner, payTo: signed.p })
    .onConflictDoUpdate({
      target: payToRequests.owner,
      targetWhere: sql`${payToRequests.status} = 'pending'`,
      set: { payTo: signed.p, createdAt: new Date() },
    });
  revalidatePath("/dashboard");
  return {};
}

/** Registers the signed-in wallet's ref code for the monthly rewards. The wallet it signed in with is who gets paid. */
export async function registerRefCodeAction(form: FormData) {
  const owner = await requireOwner();
  if (!rewardsEnabled()) redirect("/dashboard");
  const typed = str(form, "code", 40);
  const result = await registerRefCode(await getDb(), owner, typed);
  if (result.ok) forgetRefCode(result.code);
  revalidatePath("/dashboard");
  const params: Record<string, string> = result.ok ? { refNote: `Your code ${result.code} is registered.` } : { refCode: typed, refNote: result.error };
  redirect(`/dashboard?${new URLSearchParams(params)}#ref-code`);
}

export async function cancelPayToRequest() {
  const owner = await requireOwner();
  const db = await getDb();
  await db
    .update(payToRequests)
    .set({ status: "cancelled", reviewedAt: new Date() })
    .where(and(eq(payToRequests.owner, owner), eq(payToRequests.status, "pending")));
  revalidatePath("/dashboard");
}
