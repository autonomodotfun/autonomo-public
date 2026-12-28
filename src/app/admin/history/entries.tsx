"use client";

import { useLayoutEffect, useRef, useState } from "react";
import { Link } from "../link";
import { Opening } from "../nav";
import { Fact, Facts, Note, Panel, Panels, Picks, pickClass, PickText, quiet } from "../panels";

export type Entry = { id: number; what: string; warn: boolean; subject: string; detail: string | null; note: string | null; at: string; page: string | null };

/** The three panels of History. Picking an entry only shows it: nothing is loaded for it. */
export function Entries({ group, groups, entries, full }: { group: string; groups: { key: string; label: string; about: string }[]; entries: Entry[] | null; full: boolean }) {
  const [picked, setPicked] = useState<number | null>(null);
  const e = entries?.find((x) => x.id === picked) ?? entries?.[0];
  const open = picked !== null;
  // On a phone the entry takes the list's place, so it starts at its top, and the list is where it was after it.
  const at = useRef(0);
  const pick = (id: number | null) => {
    if (id !== null) at.current = window.scrollY;
    setPicked(id);
  };
  useLayoutEffect(() => {
    if (!window.matchMedia("(min-width: 80rem)").matches) window.scrollTo(0, open ? 0 : at.current);
  }, [open]);
  return (
    <Panels>
      <Panel n={1} title="Show" away={open}>
        <Picks>
          {groups.map((g) => (
            <li key={g.key}>
              <Link href={g.key === "all" ? "/admin/history" : `/admin/history?group=${g.key}`} scroll={false} aria-current={g.key === group ? "true" : undefined} className={pickClass(g.key === group)}>
                <PickText name={g.label} about={g.about} state={<Opening />} />
              </Link>
            </li>
          ))}
        </Picks>
        <Note>Newest first. Times are in UTC.</Note>
      </Panel>

      <Panel n={2} title={groups.find((g) => g.key === group)!.label} away={open}>
        {entries === null ? (
          <Note warn>History isn&apos;t recording yet: its table is missing. Run the database update (npm run db:migrate) once. Everything else here still works; it just isn&apos;t written down.</Note>
        ) : entries.length === 0 ? (
          <Note>Nothing here yet.</Note>
        ) : (
          <Picks>
            {entries.map((x) => (
              <li key={x.id}>
                <button type="button" onClick={() => pick(x.id)} aria-current={x === e ? "true" : undefined} className={`cursor-pointer ${pickClass(x === e)}`}>
                  <PickText name={<span className={x.warn ? "text-warn" : ""}>{x.what}</span>} about={<span className="break-all">{x.subject}</span>} state={<span className="text-ink/80">{x.at.slice(5)}</span>} />
                </button>
              </li>
            ))}
          </Picks>
        )}
        {full && <Note>These are the newest {entries?.length}.</Note>}
      </Panel>

      <Panel
        n={3}
        title={e?.what ?? "The entry"}
        live={Boolean(e)}
        away={!open}
        back={
          <button type="button" onClick={() => pick(null)} className={quiet}>
            ← All entries
          </button>
        }
      >
        {e && (
          <>
            <p className="break-all">{e.subject}</p>
            {e.detail && <Note>{e.detail}</Note>}
            <Facts>
              <Fact label="When">{e.at}</Fact>
              {e.note && <Fact label="Reason given">{e.note}</Fact>}
            </Facts>
            {e.page && (
              <p>
                <Link href={e.page} className={quiet}>
                  Open it in Listings
                </Link>
              </p>
            )}
          </>
        )}
      </Panel>
    </Panels>
  );
}
