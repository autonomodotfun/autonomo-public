import type { PassState } from "@/lib/private/pass-ask";
import { readSecret, secretText } from "@/lib/private/pass-client";
import { PASS_CREDITS } from "@/lib/private/pass-rules";

// The pass as this browser keeps it: its secret and the credits already used. Nothing of it is ever sent.

/** `restored`: pasted in from a saved copy, so credits used elsewhere aren't known here. */
export type SavedPass = PassState & { restored: boolean };

const key = (contract: string) => `autonomo-private-pass:${contract.toLowerCase()}`;
const numbers = (v: unknown) => (Array.isArray(v) ? [...new Set(v.filter((n): n is number => Number.isInteger(n) && n >= 0 && n < PASS_CREDITS))] : []);

export function loadPass(contract: string): SavedPass | null {
  try {
    const raw = JSON.parse(localStorage.getItem(key(contract)) ?? "null") as { secret?: unknown; used?: unknown; shown?: unknown; restored?: unknown } | null;
    const secret = typeof raw?.secret === "string" ? readSecret(raw.secret) : null;
    if (!secret) return null;
    const used = numbers(raw?.used);
    return { secret, used, shown: numbers(raw?.shown).filter((n) => !used.includes(n)), restored: raw?.restored === true };
  } catch {
    return null;
  }
}

/** Saves it, and says whether that worked: a blocked storage must not lose a pass someone is about to pay for. */
export function savePass(contract: string, pass: SavedPass) {
  try {
    const text = JSON.stringify({ secret: secretText(pass.secret), used: pass.used, shown: pass.shown, restored: pass.restored });
    localStorage.setItem(key(contract), text);
    return localStorage.getItem(key(contract)) === text;
  } catch {
    return false;
  }
}
