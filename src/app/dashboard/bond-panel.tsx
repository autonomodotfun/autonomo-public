import Link from "next/link";
import { BondedBadge, fmtBond, fmtDay } from "@/components/bonded";
import { bondUsd, walletBondOrNull } from "@/lib/trust/bond";
import { shortOfMinimum } from "@/lib/trust/bond-rules";
import { TOKEN } from "@/lib/constants";
import { privyEnabled } from "@/lib/auth/privy";
import { isContractWallet } from "@/lib/trust/verified";
import { BondStepsBrowser, BondStepsManual, BondStepsPrivy, type BondStepsProps } from "./bond-steps";

/**
 * In the dashboard's "Bond" window: the bond of the wallet the owner's APIs pay, and how to lock it or take it out. The
 * bond is read on the paid wallet, like Verified, so a Safe bonds from the Safe.
 *
 * `earlier` is for a wallet the APIs were paid at before: a bond left there no longer counts for them, but it is still
 * the creator's and can still be slashed, so it stays in view until it is taken out. Nothing shows once it is empty and
 * no slash is open on it.
 *
 * `held` are the APIs, out of `apis`, that can't show the badge before a day, whatever is locked here: they carry a
 * slash from a wallet they were paid at before (bond-carry.ts).
 */
export async function BondPanel({ owner, payee, earlier = false, apis = 0, held: reading }: { owner: string; payee: string; earlier?: boolean; apis?: number; held?: Promise<Held[]> }) {
  const [read, held = []] = await Promise.all([walletBondOrNull(payee), reading]);
  if (!read) return earlier ? null : <p className="px-5 pt-1 pb-8 text-sm text-muted sm:px-6">Your bond couldn&apos;t be read just now. Reload in a moment.</p>;
  const { contract, settings, bond, heldBySlash } = read;
  if (earlier && BigInt(bond.amount) === 0n && bond.openSlashId === 0) return null;
  const required = BigInt(bond.required) * 10n ** 18n;
  const state = {
    amount: BigInt(bond.amount),
    pendingWithdraw: BigInt(bond.pendingWithdraw),
    withdrawReadyAt: bond.withdrawReadyAt,
    nextSlashAt: bond.hiddenUntil ?? 0,
    openSlashId: BigInt(bond.openSlashId),
  };
  const short = shortOfMinimum(state, required);
  const contractWallet = payee !== owner ? await isContractWallet(payee) : false;
  const shown = apis - held.length;

  const steps: BondStepsProps = {
    bond: contract,
    payee,
    amount: bond.amount,
    pendingWithdraw: bond.pendingWithdraw,
    withdrawReadyAt: bond.withdrawReadyAt,
    short: short.toString(),
    cooldownDays: Math.round(settings.cooldownS / 86400),
    cooldownS: settings.cooldownS,
    nextSlashAt: state.nextSlashAt,
    heldBySlash,
    noDeposit: earlier,
  };

  return (
    <section className={`px-5 pb-6 text-sm sm:px-6 ${earlier ? "border-t border-line pt-6" : ""}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="heading text-xl">{earlier ? "Bond on an earlier wallet" : "Provider bond"}</h2>
        <Link href="/bond" className="text-muted underline hover:text-ink">
          How the bond works
        </Link>
      </div>
      {earlier ? (
        <p className="mt-1 text-muted">
          Your APIs were paid at this wallet before. What is locked here no longer counts for their <BondedBadge /> badge, and
          it can still be slashed for calls from that time. You get it back {steps.cooldownDays} days after asking.
        </p>
      ) : (
        <p className="mt-1 text-muted">
          Lock {TOKEN.symbol} from the wallet your APIs pay and they show as <BondedBadge />. If one of them takes payments and
          doesn&apos;t deliver, up to {settings.maxSlashBps / 100}% of the bond can be slashed. You get the rest back{" "}
          {steps.cooldownDays} days after asking.
        </p>
      )}

      <dl className="mt-4 grid gap-2 sm:grid-cols-3">
        <Fact label="Locked" value={`${fmtBond(bond.amount)} ${TOKEN.symbol}`} />
        {!earlier && <Fact label="Amount to show as Bonded" value={`${bond.required.toLocaleString("en-US")} ${TOKEN.symbol}`} />}
        <Fact
          label="Status"
          value={
            bond.hiddenUntil !== null
              ? earlier
                ? `Slashed. No second slash before ${fmtDay(bond.hiddenUntil)}`
                : `Slashed. Badge hidden until ${fmtDay(bond.hiddenUntil)}`
              : earlier
                ? "No longer counts for your APIs"
                : bond.bonded
                  ? held.length === 0
                    ? "Bonded"
                    : shown > 0
                      ? `Bonded on ${shown} of ${apis} APIs`
                      : `Badge hidden until ${fmtDay(Math.min(...held.map((h) => h.until)))}`
                  : state.amount === 0n
                    ? "Not bonded"
                    : `Not bonded: ${fmtBond(short.toString())} short`
          }
        />
      </dl>
      {!earlier && (
        <p className="mt-2 text-muted">
          {bond.locked
            ? `Your amount is locked at ${bond.required.toLocaleString("en-US")} ${TOKEN.symbol}: it won't go up if the price falls, and it moves down if the weekly amount falls below it.`
            : `That's about $${bondUsd().toLocaleString("en-US")} at last week's average price, set once a week. Once your APIs show as Bonded, your amount is locked and won't go up.`}
        </p>
      )}
      {bond.hiddenUntil !== null && state.amount > 0n && (
        <p className="mt-3 text-muted">
          No second slash can be opened before {fmtDay(bond.hiddenUntil)}. If you ask to withdraw at any time before then, the
          wait ends on that day at the latest, so you can always take the rest out first.
        </p>
      )}
      {held.length > 0 && (
        <p className="mt-3 text-muted">
          A slash follows an API to the next wallet it pays. {heldWords(held, apis)} See it on{" "}
          <Link href="/bond#slashes" className="underline hover:text-ink">
            the slash list
          </Link>
          .
        </p>
      )}
      {bond.openSlashId > 0 && (
        <p className="mt-3 text-warn">
          Slash {bond.openSlashId} is open against this bond. See it on{" "}
          <Link href="/bond#slashes" className="underline">
            the slash list
          </Link>
          , and write to us on{" "}
          <a href="https://t.me/autonomodotfun" className="underline">
            Telegram
          </a>{" "}
          to dispute it before its window ends.
        </p>
      )}
      <p className="mt-3 font-mono text-xs break-all text-faint">
        Bonding wallet {payee} · contract{" "}
        <a href={`${TOKEN.explorer}/address/${contract}`} target="_blank" rel="noreferrer" className="underline hover:text-ink">
          {contract}
        </a>
      </p>

      {payee !== owner ? (
        <BondStepsManual {...steps} safe={contractWallet !== false} />
      ) : privyEnabled() ? (
        <BondStepsPrivy {...steps} />
      ) : (
        <BondStepsBrowser {...steps} />
      )}
    </section>
  );
}

type Held = { name: string; until: number };

/** "Tide Times and City Air can't show as Bonded before Jan 4, 2027.", with a sentence for each day. */
function heldWords(held: Held[], apis: number) {
  const days = [...new Set(held.map((h) => fmtDay(h.until)))];
  return days
    .map((day) => {
      const names = held.filter((h) => fmtDay(h.until) === day).map((h) => h.name);
      return `${names.length === apis && apis > 1 ? "Your APIs" : new Intl.ListFormat("en").format(names)} can't show as Bonded before ${day}.`;
    })
    .join(" ");
}

function Fact({ label, value }: { label: string; value: string }) {
  return (
    <div className="rounded-md border border-line bg-surface p-3">
      <dt className="text-xs text-faint">{label}</dt>
      <dd className="mt-0.5">{value}</dd>
    </div>
  );
}
