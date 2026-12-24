"use client";

import { useRef, useState } from "react";
import type { AgentReceipt } from "@/lib/agent/agent-events";

// The wall: a tile for every API the agent can pay. At rest each tile asks a question; while the agent works the wall
// dims and the APIs it picked light up as it pays them; after that only the paid ones stay.

export type WallApi = {
  slug: string;
  /** The gateway's own name, which the agent's events and receipts use. */
  name: string;
  /** The tile's short name. */
  label: string;
  /** What the tile turns into. */
  question: string;
  /** What it really asks, with the address or link the short question leaves out. */
  ask: string;
  /** Price in $AUTONOMO. */
  autonomo: string;
};

/** What one API is doing for the question being answered. */
export type Light = { state: "asking" | "paying" | "paid" | "stopped"; paid: AgentReceipt[]; /** When it isn't the tile's own price. */ price?: string };
/** By the API's name. */
export type Lights = Record<string, Light>;

const GRID = "grid grid-cols-2 gap-2 sm:grid-cols-3 sm:gap-2.5 lg:grid-cols-5 xl:grid-cols-6";
const TILE = "flex h-17 flex-col items-center justify-center rounded-md border px-2 text-center text-[15px] leading-tight max-[350px]:text-[13px] sm:text-base sm:leading-tight";
const amountOf = (r: AgentReceipt) => Number(r.amount.replace(/,/g, ""));

/** "✓ 214", or "✓ 2 × 143" when the same API was paid more than once. */
export function paidText(paid: AgentReceipt[]) {
  if (paid.length > 1 && paid.every((r) => r.amount === paid[0].amount)) return `✓ ${paid.length} × ${paid[0].amount}`;
  return `✓ ${paid.reduce((sum, r) => sum + amountOf(r), 0).toLocaleString("en-US")}`;
}

/** Every API as a question to ask. */
export function Wall({ apis, onAsk }: { apis: WallApi[]; onAsk: (question: string) => void }) {
  // A finger can't point at a tile, so there the first tap turns it over and the second one asks.
  const [turned, setTurned] = useState<string | null>(null);
  const touch = useRef(false);
  return (
    <ul className={GRID}>
      {apis.map((a) => (
        <li key={a.slug}>
          <button
            type="button"
            className="wall-tile block h-17 w-full"
            data-turned={turned === a.slug}
            aria-label={`${a.label}. Ask: ${a.question} The agent pays ${a.autonomo} $AUTONOMO.`}
            onPointerDown={(e) => {
              touch.current = e.pointerType === "touch";
            }}
            onKeyDown={() => {
              touch.current = false;
            }}
            onClick={() => {
              if (touch.current && turned !== a.slug) setTurned(a.slug);
              else onAsk(a.ask);
            }}
          >
            <span className="wall-turn" aria-hidden>
              <span className={`${TILE} wall-face border-line bg-surface font-medium text-ink`}>{a.label}</span>
              <span className={`${TILE} wall-face wall-back border-ink bg-ink font-semibold text-on-brand`}>
                {a.question}
                <span className="mt-1 font-mono text-sm leading-none font-medium">
                  <span className="hidden [@media(hover:none)]:inline">Ask · </span>
                  {a.autonomo}
                </span>
              </span>
            </span>
          </button>
        </li>
      ))}
    </ul>
  );
}

/** The wall while the agent works. The status line above it says the same in words, so screen readers skip it. */
export function WorkingWall({ apis, lights }: { apis: WallApi[]; lights: Lights }) {
  return (
    // On a phone the wall is taller than the screen, so the lit tiles come first and the rest fades out.
    <ul className={`${GRID} max-sm:max-h-74 max-sm:overflow-hidden max-sm:[mask-image:linear-gradient(#000_55%,transparent)]`} aria-hidden>
      {apis.map((a) => {
        const light = lights[a.name];
        if (!light) {
          return (
            <li key={a.slug} className={`${TILE} wall-dim border-line bg-surface font-medium`}>
              {a.label}
            </li>
          );
        }
        const tone =
          light.state === "paid"
            ? "wall-lit border-brand bg-brand text-on-brand"
            : light.state === "stopped"
              ? "border-warn bg-surface text-ink"
              : "border-brand bg-surface text-ink outline-1 -outline-offset-2 outline-brand";
        return (
          <li key={a.slug} className={`${TILE} font-semibold max-sm:order-first ${tone}`}>
            {a.label}
            <span className={`mt-1 font-mono text-sm leading-none font-medium ${light.state === "stopped" ? "text-warn" : light.state === "paid" ? "" : "animate-pulse text-accent"}`}>
              {light.state === "asking" ? "price?" : light.state === "paying" ? `paying ${light.price ?? a.autonomo}…` : light.state === "paid" ? paidText(light.paid) : "stopped"}
            </span>
          </li>
        );
      })}
    </ul>
  );
}

/** What was paid, once the agent is done: the tiles that lit up, each with a link to its payment on-chain. */
export function PaidTiles({ apis, receipts, title }: { apis: WallApi[]; receipts: AgentReceipt[]; title: string }) {
  if (!receipts.length) return null;
  const total = receipts.reduce((sum, r) => sum + amountOf(r), 0);
  return (
    <div>
      <p className="text-lg">
        {title} <b className="font-semibold text-accent">{total.toLocaleString("en-US")} $AUTONOMO</b>
      </p>
      <ul className={`mt-3 ${GRID}`}>
        {receipts.map((r, i) => {
          const label = apis.find((a) => a.name === r.api)?.label ?? r.api;
          const face = (
            <>
              {label}
              <span className="mt-1 font-mono text-sm leading-none font-medium">
                ✓ {r.amount}
                {r.explorer && r.tx && " ↗"}
              </span>
            </>
          );
          const tile = `${TILE} border-brand bg-brand font-semibold text-on-brand`;
          return (
            <li key={`${r.tx ?? r.api}-${i}`}>
              {r.explorer && r.tx ? (
                <a href={r.explorer} target="_blank" rel="noopener noreferrer" className={`${tile} hover:brightness-95`} aria-label={`${label}, paid ${r.amount} $AUTONOMO. See the payment on-chain`}>
                  {face}
                </a>
              ) : (
                <span className={tile}>{face}</span>
              )}
            </li>
          );
        })}
      </ul>
    </div>
  );
}
