import { connection } from "next/server";
import { CAPABILITIES, ROUTER } from "@/lib/router/router";
import { OFFICIAL_ROUTES } from "@/lib/router/router-apis";
import { routerEnabled, routerOverview, type RouterRow } from "@/lib/router/router-gateway";
import { runRouterJobsNow, saveRouting, stopRoutingApi, testRouting } from "../actions";
import { ActionForm, SubmitButton } from "../forms";
import { Link } from "../link";
import { Opening } from "../nav";
import { box, codeBox, Fact, Facts, Field, Note, Panel, Panels, Picks, pickClass, PickText, quiet, Sub } from "../panels";

const wide = "min-h-14 w-full px-4";
const NEW = "new";

/**
 * Which APIs an agent's call to /route/<capability> can go to: the APIs, how the picked one is routed, then its record
 * and the buttons that test it, switch it on or take it out.
 */
export default async function RouterPage({ searchParams }: { searchParams: Promise<{ api?: string }> }) {
  await connection();
  const { api } = await searchParams;
  let rows: RouterRow[] | null = null;
  try {
    rows = await routerOverview();
  } catch (e) {
    console.error("router overview failed", e);
  }
  const on = routerEnabled();
  const row = api === NEW ? undefined : (rows?.find((r) => r.gateway.slug === api) ?? rows?.[0]);
  const adding = api === NEW || !row;

  return (
    <Panels>
      <Panel n={1} title="Routed APIs" aside={<span className={on ? "text-green-700 dark:text-green-400" : "text-warn"}>{on ? "On" : "Off"}</span>} list away={Boolean(api)}>
        <Note>
          An agent asks for a service and Autonomo picks the API. {on ? "" : "It's off: /route answers 404 and the scheduled probes are skipped. ROUTER_ENABLED=1 switches it on. Testing here works either way."}
        </Note>
        {rows === null ? (
          <Missing what="router" />
        ) : (
          <>
            <Picks>
              {rows.map((r) => (
                <li key={r.gateway.id}>
                  <Link href={`/admin/router?api=${r.gateway.slug}`} aria-current={r === row ? "true" : undefined} className={pickClass(r === row)}>
                    <PickText
                      name={r.gateway.name}
                      about={r.settings.capability}
                      state={
                        <span className={`inline-flex items-center gap-2 ${stateOf(r).color}`}>
                          <Opening /> {stateOf(r).short}
                        </span>
                      }
                    />
                  </Link>
                </li>
              ))}
              <li>
                <Link href={`/admin/router?api=${NEW}`} aria-current={adding ? "true" : undefined} className={pickClass(adding)}>
                  <PickText name="Route another API" about="One that isn't in this list" state={<Opening />} />
                </Link>
              </li>
            </Picks>
            {rows.length > 0 && (
              <ActionForm action={runRouterJobsNow}>
                <SubmitButton busy="Running, up to 40 seconds" className={wide}>
                  Run the probes that are due
                </SubmitButton>
              </ActionForm>
            )}
          </>
        )}
      </Panel>

      <Panel
        n={2}
        title={row ? row.gateway.name : "Route another API"}
        away={!api}
        back={
          <Link href="/admin/router" className={quiet}>
            ← All routed APIs
          </Link>
        }
      >
        <ActionForm key={row?.gateway.slug ?? NEW} action={saveRouting} className="grid gap-5">
          {row ? (
            <input type="hidden" name="slug" value={row.gateway.slug} />
          ) : (
            <Field label="Its paid address, the part after /x/">
              <input name="slug" required placeholder="token-lookup" spellCheck={false} autoComplete="off" className={codeBox} />
            </Field>
          )}
          <Field label="What it's for">
            <select name="capability" defaultValue={row?.settings.capability ?? ""} className={box}>
              <option value="">Nothing, don&apos;t route it</option>
              {Object.keys(CAPABILITIES).map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Path, with its inputs in braces">
            <input name="path" defaultValue={row?.settings.path ?? ""} placeholder="/price/{token}?chain={chain}" spellCheck={false} autoComplete="off" className={codeBox} />
          </Field>
          <Field label="Where each field is in its answer" aside={<span className="text-ink/80">As JSON. Leave it empty if the API already uses the standard names.</span>}>
            <textarea
              name="mapping"
              rows={6}
              defaultValue={row?.settings.mapping ? JSON.stringify(row.settings.mapping, null, 2) : ""}
              placeholder={'{"price_usd": "priceUsd", "as_of": "updatedAt"}'}
              spellCheck={false}
              className={`${codeBox} py-3`}
            />
          </Field>
          <div>
            <SubmitButton look="brand" busy="Saving…" className={wide}>
              Save
            </SubmitButton>
            <p className="mt-3 text-base text-ink/80">
              {row && preset(row) ? "These come from our own list; saving puts yours in their place. " : ""}
              Saving takes it out of routing until it passes the test again.
            </p>
          </div>
        </ActionForm>
        <details>
          <summary className="cursor-pointer">The fields each answer needs</summary>
          <ul className="mt-3 grid gap-3 text-base">
            {Object.entries(CAPABILITIES).map(([name, fields]) => (
              <li key={name}>
                <span className="font-semibold">{name}</span>
                <br />
                <span className="font-mono text-[15px] break-words text-ink/80">{Object.keys(fields).join(", ")}</span>
              </li>
            ))}
          </ul>
        </details>
      </Panel>

      <Panel n={3} title="Its record" live={Boolean(row)} away={!api}>
        {row && <Record row={row} />}
        <div className="grid gap-1.5">
          <Sub>When an API is picked</Sub>
          <Note>
            Once it passed the test and has {ROUTER.measuredWindow} measured calls with {ROUTER.minAnswerRate * 100}% good answers. Probes build that record: three a day at first, then one a day.
          </Note>
        </div>
      </Panel>
    </Panels>
  );
}

const percent = (share: number) => `${Math.round(share * 1000) / 10}%`;
const preset = ({ gateway: g }: RouterRow) => g.routeCapability === null && g.slug in OFFICIAL_ROUTES;

/** How an API stands with the router: in a word for the list, and in full. */
function stateOf({ api, stats, eligible }: RouterRow): { short: string; text: string; color: string } {
  if (eligible) return { short: "Routed", text: "Routed", color: "text-green-700 dark:text-green-400" };
  if (!api.formatOk) return { short: "Not tested", text: "Not tested yet", color: "text-muted" };
  if (!api.launched) return { short: "Paused", text: "Paused, so not routed", color: "text-warn" };
  if (api.unlisted) return { short: "Not listed", text: "Not listed, so not routed", color: "text-warn" };
  if (stats.measured < ROUTER.measuredWindow) return { short: `${stats.measured} of ${ROUTER.measuredWindow}`, text: `Building its record, ${stats.measured} of ${ROUTER.measuredWindow} calls`, color: "text-muted" };
  return { short: "Off", text: "Off its record", color: "text-warn" };
}

function Record({ row }: { row: RouterRow }) {
  const { gateway: g, api, stats } = row;
  const state = stateOf(row);
  return (
    <>
      <p className={state.color}>{state.text}</p>
      <Facts>
        <Fact label="Price">${api.priceUsd}</Fact>
        <Fact label="Good answers">{stats.measured === 0 ? "No measured calls yet" : `${stats.valid} of ${stats.measured}, ${percent(stats.answerRate)}`}</Fact>
        {stats.medianMs !== null && <Fact label="Middle speed">{Math.round(stats.medianMs)} ms</Fact>}
        <Fact label="Up in 7 days">{percent(stats.uptime)}</Fact>
        {stats.lastSlash ? <Fact label="Slashed">{new Date(stats.lastSlash).toISOString().slice(0, 10)}</Fact> : null}
        {api.official && <Fact label="Official">Never tier 1</Fact>}
      </Facts>
      <div className="grid gap-3">
        <ActionForm action={testRouting}>
          <input type="hidden" name="id" value={g.id} />
          <SubmitButton look={api.formatOk ? "plain" : "brand"} busy="Testing…" className={wide}>
            {api.formatOk ? "Run the test again" : "Test it and switch it on"}
          </SubmitButton>
        </ActionForm>
        {api.formatOk && (
          <ActionForm action={stopRoutingApi}>
            <input type="hidden" name="id" value={g.id} />
            <SubmitButton busy="Taking it out…" className={wide}>
              Take it out of routing
            </SubmitButton>
          </ActionForm>
        )}
      </div>
    </>
  );
}

function Missing({ what }: { what: string }) {
  return (
    <Note warn>
      The {what}&apos;s tables can&apos;t be read. Run the database update (npm run db:migrate) against this database once.
    </Note>
  );
}
