import { CopyButton } from "@/components/copy-button";
import { shortAddress } from "@/lib/admin/review";
import { TOKEN } from "@/lib/constants";
import { quiet } from "./panels";

/** A date and time the way the admin pages show them: 2026-11-14 09:30, in UTC. */
export const when = (d: Date) => d.toISOString().slice(0, 16).replace("T", " ");

/** A wallet, short, with what's needed to look it up. The whole address shows when it's pointed at. */
export function Wallet({ address, copy = true }: { address: string; copy?: boolean }) {
  return (
    <span className="inline-flex max-w-full flex-wrap items-baseline justify-end gap-x-3">
      <a href={`${TOKEN.explorer}/address/${address}`} target="_blank" rel="noreferrer" title={address} className={`${quiet} font-mono text-base`}>
        {shortAddress(address)}
      </a>
      {copy && <CopyButton text={address} label="Copy the address" className={quiet} />}
    </span>
  );
}

/** A wallet written out, where money moves: two that look alike when they're short don't pass for each other. */
export function WholeWallet({ label, address }: { label: string; address: string }) {
  return (
    <div className="border-t border-line pt-3">
      <p className="flex items-baseline justify-between gap-4">
        <span className="text-ink/80">{label}</span>
        <CopyButton text={address} label="Copy the address" className={quiet} />
      </p>
      <a href={`${TOKEN.explorer}/address/${address}`} target="_blank" rel="noreferrer" className="mt-1 block font-mono text-[15px] break-all hover:underline">
        {address}
      </a>
    </div>
  );
}

/** A link that opens beside the page. */
export function Out({ href, children }: { href: string; children: React.ReactNode }) {
  return (
    <a href={href} target="_blank" rel="noreferrer" className={`${quiet} wrap-anywhere`}>
      {children}
    </a>
  );
}
