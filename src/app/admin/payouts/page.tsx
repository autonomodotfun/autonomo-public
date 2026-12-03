import { desc, eq, sql } from "drizzle-orm";
import { Link } from "../link";
import { connection } from "next/server";
import { isAddress } from "viem";
import { getDb, schema } from "@/db";
import { payeeOf } from "@/lib/gateway/gateway";
import { isContractWallet, verifiedStatus } from "@/lib/trust/verified";
import { setCreatorPayTo, switchCreatorWallet } from "../actions";
import { ActionForm, LookupForm, SubmitButton } from "../forms";
import { Title, when } from "../ui";

type Params = { from?: string; to?: string; owner?: string; payTo?: string };

/** Where creators get paid and which wallet signs in for them. Their own requests are in the review inbox. */
export default async function PayoutsPage({ searchParams }: { searchParams: Promise<Params> }) {
  await connection();
  const params = await searchParams;
  const db = await getDb();
  const [[waiting], switches] = await Promise.all([
    db.select({ n: sql<number>`count(*)::int` }).from(schema.payToRequests).where(eq(schema.payToRequests.status, "pending")),
    db.select().from(schema.walletSwitches).orderBy(desc(schema.walletSwitches.createdAt)).limit(20),
  ]);
  return (
    <div className="mt-8">
      {waiting.n > 0 && (
        <p className="mb-8 rounded-lg border border-brand p-3 text-sm">
          {waiting.n} {waiting.n === 1 ? "creator asks" : "creators ask"} to be paid at another Safe.{" "}
          <Link href="/admin" className="underline">
            Decide in Review
          </Link>
        </p>
      )}
      <SetPayTo owner={params.owner} payTo={params.payTo} />
      <SwitchWallet from={params.from} to={params.to} />
      {switches.length > 0 && (
        <section className="mt-12">
          <Title>Past changes</Title>
          <ul className="mt-2 grid gap-2 font-mono text-xs text-muted">
            {switches.map((s) => (
              <li key={s.id} className="break-all">
                {when(s.createdAt)} · {KINDS[s.kind] ?? ""}
                {s.fromOwner} → {s.toOwner} · {s.slugs.length} {s.slugs.length === 1 ? "API" : "APIs"}
              </li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

const KINDS: Record<string, string> = {
  pay_to: "pay-to · ",
  pay_to_signed: "pay-to, signed by creator · ",
  pay_to_safe_signed: "pay-to, signed by creator and the Safe · ",
};

/** All of a wallet's APIs pay the wallet named here. Shows what that changes before it's done. */
async function SetPayTo({ owner: rawOwner, payTo: rawPayTo }: { owner?: string; payTo?: string }) {
  const owner = rawOwner?.trim().toLowerCase() ?? "";
  const payTo = rawPayTo?.trim().toLowerCase() ?? "";
  const ready = isAddress(owner) && isAddress(payTo);
  const db = await getDb();
  const [gateways, status] = ready
    ? await Promise.all([
        db.select({ slug: schema.gateways.slug, owner: schema.gateways.owner, payTo: schema.gateways.payTo }).from(schema.gateways).where(eq(schema.gateways.owner, owner)),
        verifiedStatus(payTo),
      ])
    : [[], null];

  return (
    <section>
      <Title about="All of a wallet's APIs pay the wallet you name here, such as a Safe, and it holds the tokens for Verified. The creator keeps signing in with their own wallet. Name their own wallet to undo this.">
        Set where an API creator gets paid
      </Title>
      <LookupForm action="/admin/payouts" className="mt-3 grid gap-3 text-sm sm:max-w-xl">
        <label className="grid gap-1">
          Sign-in wallet
          <input name="owner" required defaultValue={owner} placeholder="0x…" spellCheck={false} className="field font-mono" />
        </label>
        <label className="grid gap-1">
          Pay-to wallet
          <input name="payTo" required defaultValue={payTo} placeholder="0x…" spellCheck={false} className="field font-mono" />
        </label>
        <div>
          <SubmitButton busy="Reading the chain…" className="px-3 py-2">
            Preview
          </SubmitButton>
        </div>
      </LookupForm>

      {ready && (
        <div className="mt-4 rounded-lg border border-line bg-surface p-5 text-sm">
          {gateways.length === 0 ? (
            <p>That wallet has no APIs, so there&apos;s nothing to change.</p>
          ) : (
            <>
              <p className="font-medium">
                {gateways.length} {gateways.length === 1 ? "API" : "APIs"} will pay {payTo === owner ? "the sign-in wallet again" : "this wallet"}:
              </p>
              <ul className="mt-2 grid gap-1 font-mono text-xs break-all text-muted">
                {gateways.map((g) => (
                  <li key={g.slug}>
                    /x/{g.slug}, now paying {payeeOf(g)}
                  </li>
                ))}
              </ul>
              <ul className="mt-3 grid gap-1 text-muted">
                {status?.verified === false && (
                  <li className="text-warn">
                    The pay-to wallet holds {status.balance ?? "an unknown amount of"} $AUTONOMO and needs{" "}
                    {status.required ?? "the Verified amount"}, so these APIs would lose Verified.
                  </li>
                )}
                {status?.verified && <li>The pay-to wallet holds enough for Verified.</li>}
              </ul>
              <ActionForm action={setCreatorPayTo} clears className="mt-4 flex flex-wrap items-end gap-3">
                <input type="hidden" name="owner" value={owner} />
                <input type="hidden" name="payTo" value={payTo} />
                <label className="grid gap-1">
                  Type the pay-to wallet&apos;s last 6 characters
                  <input name="confirm" required autoComplete="off" spellCheck={false} className="field w-48 font-mono" />
                </label>
                <SubmitButton look="brand" busy="Setting it…" className="px-3 py-2">
                  Set pay-to
                </SubmitButton>
              </ActionForm>
            </>
          )}
        </div>
      )}
    </section>
  );
}

/** Moves all of a wallet's APIs to another wallet. Shows what that changes before it's done. */
async function SwitchWallet({ from: rawFrom, to: rawTo }: { from?: string; to?: string }) {
  const from = rawFrom?.trim().toLowerCase() ?? "";
  const to = rawTo?.trim().toLowerCase() ?? "";
  const ready = isAddress(from) && isAddress(to) && from !== to;
  const db = await getDb();
  const [moving, status, contract] = ready
    ? await Promise.all([
        db.select({ slug: schema.gateways.slug, payTo: schema.gateways.payTo }).from(schema.gateways).where(eq(schema.gateways.owner, from)),
        verifiedStatus(to),
        isContractWallet(to),
      ])
    : [[], null, false];
  const paysOwner = moving.some((g) => !g.payTo);

  return (
    <section className="mt-12">
      <Title about="Moves all of a wallet's APIs to a new wallet, which then signs in for them and gets paid unless they have a separate pay-to wallet. Payments already made stay where they went.">
        Switch an API creator&apos;s wallet
      </Title>
      <LookupForm action="/admin/payouts" className="mt-3 grid gap-3 text-sm sm:max-w-xl">
        <label className="grid gap-1">
          Current wallet
          <input name="from" required defaultValue={from} placeholder="0x…" spellCheck={false} className="field font-mono" />
        </label>
        <label className="grid gap-1">
          New wallet
          <input name="to" required defaultValue={to} placeholder="0x…" spellCheck={false} className="field font-mono" />
        </label>
        <div>
          <SubmitButton busy="Reading the chain…" className="px-3 py-2">
            Preview
          </SubmitButton>
        </div>
      </LookupForm>

      {ready && (
        <div className="mt-4 rounded-lg border border-line bg-surface p-5 text-sm">
          {moving.length === 0 ? (
            <p>That wallet has no APIs, so there&apos;s nothing to move.</p>
          ) : (
            <>
              <p className="font-medium">
                {moving.length} {moving.length === 1 ? "API" : "APIs"} will move:
              </p>
              <ul className="mt-2 grid gap-1 font-mono text-xs text-muted">
                {moving.map((g) => (
                  <li key={g.slug}>/x/{g.slug}</li>
                ))}
              </ul>
              <ul className="mt-3 grid gap-1 text-muted">
                {!paysOwner && <li>These APIs keep paying their pay-to wallet, which holds for Verified.</li>}
                {paysOwner && status?.verified === false && (
                  <li className="text-warn">
                    The new wallet holds {status.balance ?? "an unknown amount of"} $AUTONOMO and needs{" "}
                    {status.required ?? "the Verified amount"}, so these APIs would lose Verified.
                  </li>
                )}
                {paysOwner && status?.verified && <li>The new wallet holds enough for Verified.</li>}
                {contract && (
                  <li className="text-warn">
                    The new wallet is a contract, such as a Safe. It can&apos;t sign in to manage these APIs. To keep the dashboard,
                    make it the pay-to wallet instead.
                  </li>
                )}
                {contract === null && <li className="text-warn">Couldn&apos;t check whether the new wallet is a contract.</li>}
              </ul>
              <ActionForm action={switchCreatorWallet} clears className="mt-4 flex flex-wrap items-end gap-3">
                <input type="hidden" name="from" value={from} />
                <input type="hidden" name="to" value={to} />
                <label className="grid gap-1">
                  Type the new wallet&apos;s last 6 characters
                  <input name="confirm" required autoComplete="off" spellCheck={false} className="field w-48 font-mono" />
                </label>
                <SubmitButton look="brand" busy="Switching…" className="px-3 py-2">
                  Switch wallet
                </SubmitButton>
              </ActionForm>
            </>
          )}
        </div>
      )}
    </section>
  );
}
