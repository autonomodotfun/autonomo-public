import { desc, eq, sql } from "drizzle-orm";
import { connection } from "next/server";
import { isAddress } from "viem";
import { getDb, schema } from "@/db";
import { PAYOUT_CHANGES } from "@/lib/admin/review";
import { payeeOf } from "@/lib/gateway/gateway";
import { isContractWallet, verifiedStatus } from "@/lib/trust/verified";
import { setCreatorPayTo, switchCreatorWallet } from "../actions";
import { ActionForm, LookupForm, SubmitButton } from "../forms";
import { Link } from "../link";
import { Opening } from "../nav";
import { codeBox, Fact, Facts, Field, Note, Panel, Panels, pickClass, PickText, quiet, Sub } from "../panels";
import { Wallet, when, WholeWallet } from "../ui";

type Params = { change?: string; from?: string; to?: string; owner?: string; payTo?: string };

const PAST = 5;

/** Where a creator's APIs pay, and which wallet signs in for them: which change, what it would do, then the confirmation.
 * What creators ask for themselves is in Waiting. */
export default async function PayoutsPage({ searchParams }: { searchParams: Promise<Params> }) {
  await connection();
  const params = await searchParams;
  const switching = params.change === "wallet" || Boolean(params.from || params.to);
  const clean = (a?: string) => a?.trim().toLowerCase() ?? "";
  const a = clean(switching ? params.from : params.owner);
  const b = clean(switching ? params.to : params.payTo);
  const typed = Boolean(a && b);
  const valid = isAddress(a) && isAddress(b) && !(switching && a === b);

  const db = await getDb();
  const [[waiting], past, apis, status, contract] = await Promise.all([
    db.select({ n: sql<number>`count(*)::int` }).from(schema.payToRequests).where(eq(schema.payToRequests.status, "pending")),
    db.select().from(schema.walletSwitches).orderBy(desc(schema.walletSwitches.createdAt)).limit(20),
    valid ? db.select({ slug: schema.gateways.slug, owner: schema.gateways.owner, payTo: schema.gateways.payTo }).from(schema.gateways).where(eq(schema.gateways.owner, a)) : [],
    valid ? verifiedStatus(b) : null,
    valid && switching ? isContractWallet(b) : false,
  ]);
  const paysOwner = apis.some((g) => !g.payTo);
  // With a wallet of their own to be paid at, a new sign-in wallet doesn't hold for Verified.
  const holds = !switching || paysOwner;
  const them = apis.length === 1 ? "this API" : "these APIs";
  const wallet = switching ? "new wallet" : "payout wallet";

  return (
    <Panels>
      <Panel n={1} title="Pick a change">
        {waiting.n > 0 && (
          <p className="text-accent">
            {waiting.n} {waiting.n === 1 ? "creator asks" : "creators ask"} to be paid at another Safe.{" "}
            <Link href="/admin" className={`${quiet} text-ink`}>
              Decide in Waiting
            </Link>
          </p>
        )}
        <ul className="-mx-3.5">
          <li>
            <Link href="/admin/payouts" aria-current={switching ? undefined : "true"} className={pickClass(!switching)}>
              <PickText name="Where they get paid" about="They keep signing in with their own wallet" state={<Opening />} />
            </Link>
          </li>
          <li>
            <Link href="/admin/payouts?change=wallet" aria-current={switching ? "true" : undefined} className={pickClass(switching)}>
              <PickText name="Which wallet signs in" about="All their APIs move to a new wallet" state={<Opening />} />
            </Link>
          </li>
        </ul>
        <LookupForm key={String(switching)} action="/admin/payouts" className="grid gap-4">
          {switching && <input type="hidden" name="change" value="wallet" />}
          <Field label={switching ? "The wallet they use now" : "The wallet they sign in with"}>
            <input name={switching ? "from" : "owner"} required defaultValue={a} placeholder="0x…" spellCheck={false} autoComplete="off" className={codeBox} />
          </Field>
          <Field label={switching ? "Their new wallet" : "The wallet to pay, such as a Safe"}>
            <input name={switching ? "to" : "payTo"} required defaultValue={b} placeholder="0x…" spellCheck={false} autoComplete="off" className={codeBox} />
          </Field>
          <SubmitButton busy="Reading the chain…" className="min-h-14 w-full px-4">
            Preview
          </SubmitButton>
        </LookupForm>
      </Panel>

      <Panel n={2} title="What would change">
        {!valid ? (
          <>
            {typed && <Note warn>{switching && a === b && isAddress(a) ? "Those are the same wallet." : "Those addresses aren't valid."}</Note>}
            <Note>
              {switching
                ? "The new wallet signs in for all of the creator's APIs, and gets paid unless they have a separate payout wallet. Payments already made stay where they went."
                : "All of the creator's APIs pay the wallet you name, and it holds the tokens for Verified. Name their own wallet to undo it."}
            </Note>
            <Note>Fill in both wallets to see it here first. Nothing changes until you confirm.</Note>
          </>
        ) : apis.length === 0 ? (
          <Note warn>That wallet has no APIs, so there&apos;s nothing to change.</Note>
        ) : (
          <>
            <p>
              {apis.length} {apis.length === 1 ? "API" : "APIs"} would {switching ? "move to" : "pay"} {!switching && a === b ? "their own wallet again" : "this wallet"}.
            </p>
            <WholeWallet label={switching ? "New wallet" : "Would pay"} address={b} />
            <Facts>
              {apis.map((g) => (
                <Fact key={g.slug} label={`/x/${g.slug}`}>
                  {switching ? g.payTo ? "Keeps its payout wallet" : "Pays the new wallet" : <>Pays {<Wallet address={payeeOf(g)} copy={false} />} now</>}
                </Fact>
              ))}
            </Facts>
            {!holds && <Note>They keep paying their payout wallet, which holds for Verified.</Note>}
            {holds && status?.verified === false && (
              <Note warn>
                The {wallet} holds {status.balance ?? "an unknown amount of"} $AUTONOMO and needs {status.required ?? "the Verified amount"}, so {them} would lose Verified.
              </Note>
            )}
            {holds && status?.verified && <Note>The {wallet} holds enough for Verified.</Note>}
            {contract && <Note warn>The new wallet is a contract, such as a Safe. It can&apos;t sign in to manage {them}. To keep their dashboard, change where they get paid instead.</Note>}
            {contract === null && <Note warn>We couldn&apos;t check whether the new wallet is a contract.</Note>}
          </>
        )}
      </Panel>

      <Panel n={3} title="Confirm">
        {!PAYOUT_CHANGES && <Note>These changes are switched off for now. You can still preview one.</Note>}
        {apis.length > 0 && (
          <ActionForm key={`${switching} ${a} ${b}`} action={switching ? switchCreatorWallet : setCreatorPayTo} clears className="grid gap-4">
            <input type="hidden" name={switching ? "from" : "owner"} value={a} />
            <input type="hidden" name={switching ? "to" : "payTo"} value={b} />
            <Field label={`The ${wallet}'s last 6 characters`}>
              <input name="confirm" required autoComplete="off" spellCheck={false} disabled={!PAYOUT_CHANGES} className={`${codeBox} disabled:opacity-60`} />
            </Field>
            <SubmitButton look="brand" busy="Changing it…" disabled={!PAYOUT_CHANGES} className="min-h-14 w-full px-4 disabled:cursor-default">
              {switching ? "Switch the wallet" : "Pay this wallet"}
            </SubmitButton>
          </ActionForm>
        )}
        {past.length > 0 && (
          <div>
            <Sub>Past changes</Sub>
            <ul>
              {past.slice(0, PAST).map((s) => (
                <Past key={s.id} s={s} />
              ))}
            </ul>
            {past.length > PAST && (
              <details className="border-t border-line pt-2.5">
                <summary className="cursor-pointer">{past.length - PAST} more</summary>
                <ul className="mt-2.5">
                  {past.slice(PAST).map((s) => (
                    <Past key={s.id} s={s} />
                  ))}
                </ul>
              </details>
            )}
          </div>
        )}
      </Panel>
    </Panels>
  );
}

const KINDS: Record<string, string> = {
  pay_to: "Payout wallet, set here",
  pay_to_signed: "Payout wallet, signed by its creator",
  pay_to_safe_signed: "Payout wallet, signed by its creator and the Safe",
};

function Past({ s }: { s: typeof schema.walletSwitches.$inferSelect }) {
  return (
    <li className="border-t border-line py-3 text-base first:border-0">
      <p>{KINDS[s.kind] ?? "Sign-in wallet"}</p>
      <p className="mt-1">
        <Wallet address={s.fromOwner} copy={false} /> to <Wallet address={s.toOwner} copy={false} />
      </p>
      <p className="mt-1 text-ink/80">
        {s.slugs.length} {s.slugs.length === 1 ? "API" : "APIs"}, {when(s.createdAt)}
      </p>
    </li>
  );
}
