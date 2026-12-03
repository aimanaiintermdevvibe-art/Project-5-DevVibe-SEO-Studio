import { requestNow } from "@/lib/time";
import Link from "next/link";
import type { Metadata } from "next";
import { requireUser } from "@/lib/auth";
import { store } from "@/lib/db";
import { AUDIENCES, getAudience } from "@/lib/audiences";
import { SERVICES, targetLabel } from "@/lib/taxonomy";
import { normalize } from "@/lib/scoring";
import { FULL_SCAN_EVERY_HOURS } from "@/lib/scan";
import { gscEnabled } from "@/lib/gsc";
import { ActionForm } from "@/components/ActionForm";
import { SubmitButton } from "@/components/SubmitButton";
import { PageHead, Score, ScoreParts, timeAgo } from "@/components/ui";
import { keywordStatusAction, startFromKeywordAction } from "@/app/actions";
import type { KeywordRow, KeywordSource } from "@/lib/db/types";

export const metadata: Metadata = { title: "Keywords" };

const SOURCE_LABEL: Record<KeywordSource, string> = {
  autocomplete: "Autocomplete",
  "search-console": "Search Console",
  "seo-file": "Old SEO file",
  serp: "Related searches",
  brief: "Used in a brief",
};

const VIEWS = [
  { key: "best", label: "Best to write", test: (k: KeywordRow) => k.status === "new" || k.status === "target" },
  { key: "target", label: "Targets", test: (k: KeywordRow) => k.status === "target" },
  { key: "quick", label: "Quick wins", test: (k: KeywordRow) => !!k.quickWin && k.status !== "ignored" },
  { key: "used", label: "Used by posts", test: (k: KeywordRow) => k.status === "used" },
  { key: "ignored", label: "Ignored", test: (k: KeywordRow) => k.status === "ignored" },
] as const;

export default async function KeywordsPage({ searchParams }: PageProps<"/keywords">) {
  await requireUser();
  const sp = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
  const service = one(sp.service);
  const audience = one(sp.audience);
  const q = normalize(one(sp.q)).trim();
  const view = VIEWS.find((v) => v.key === one(sp.view)) ?? VIEWS[0];
  const now = requestNow();

  const all = await store().list<KeywordRow>("keywords", { order: ["score", "desc"], limit: 1000 });
  const scoped = all.filter((k) => (!service || k.service === service) && (!audience || k.audience === audience) && (!q || normalize(k.keyword).includes(q)));
  const list = scoped.filter(view.test);
  const fromGsc = all.filter((k) => k.gsc).length;

  const link = (params: Record<string, string>) => {
    const p = new URLSearchParams({ service, audience, view: view.key, q: one(sp.q), ...params });
    for (const [k, v] of [...p.entries()]) if (!v) p.delete(k);
    return `/keywords?${p}`;
  };

  return (
    <>
      <PageHead
        title="Keyword bank"
        sub={`The company has no target keywords, so the app researches them itself: every ${FULL_SCAN_EVERY_HOURS} hours, Google Autocomplete for each sub-service in each audience's country; weekly, the searches people already find devvibe.com with (Search Console); plus the old SEO file and competitors' related searches. Each keyword is scored like a trend, including what the app has learned.`}
      />

      <div className="grid four">
        <div className="card kpi">
          <span className="v">{all.length}</span>
          <span className="l">Keywords in the bank</span>
        </div>
        <div className="card kpi">
          <span className="v">{all.filter((k) => k.status === "target").length}</span>
          <span className="l">Targets (drafted first)</span>
        </div>
        <div className="card kpi">
          <span className="v">{all.filter((k) => k.quickWin).length}</span>
          <span className="l">Quick wins (position 8–20)</span>
        </div>
        <div className="card kpi">
          <span className="v">{fromGsc || (gscEnabled() ? 0 : "—")}</span>
          <span className="l">{gscEnabled() ? "From Search Console" : "Search Console not connected"}</span>
        </div>
      </div>

      <div className="stack tight">
        <div className="chips">
          <Link className={`chip ${!service ? "on" : ""}`} href={link({ service: "" })}>
            All services
          </Link>
          {SERVICES.map((s) => (
            <Link key={s.slug} className={`chip ${service === s.slug ? "on" : ""}`} href={link({ service: s.slug })}>
              {s.name} <span className="faint" style={{ marginLeft: 6 }}>{all.filter((k) => k.service === s.slug && k.status !== "ignored").length}</span>
            </Link>
          ))}
        </div>
        <div className="row between">
          <div className="chips">
            <Link className={`chip ${!audience ? "on" : ""}`} href={link({ audience: "" })}>
              All audiences
            </Link>
            {AUDIENCES.map((a) => (
              <Link key={a.id} className={`chip ${audience === a.id ? "on" : ""}`} href={link({ audience: a.id })}>
                {a.name}
              </Link>
            ))}
          </div>
          <form className="row" action="/keywords">
            {service ? <input type="hidden" name="service" value={service} /> : null}
            {audience ? <input type="hidden" name="audience" value={audience} /> : null}
            <input type="hidden" name="view" value={view.key} />
            <input name="q" type="search" defaultValue={one(sp.q)} placeholder="Find a keyword" style={{ width: 200 }} />
            <button className="btn secondary sm">Search</button>
          </form>
        </div>
        <div className="chips">
          {VIEWS.map((v) => (
            <Link key={v.key} className={`chip ${v.key === view.key ? "on" : ""}`} href={link({ view: v.key })}>
              {v.label} <span className="faint" style={{ marginLeft: 6 }}>{scoped.filter(v.test).length}</span>
            </Link>
          ))}
        </div>
      </div>

      <section className="card">
        {list.length ? (
          <div className="table-wrap">
            <table className="t">
              <thead>
                <tr>
                  <th>Score</th>
                  <th>Keyword</th>
                  <th>Fits</th>
                  <th>Why</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {list.slice(0, 200).map((k) => (
                  <tr key={k.id}>
                    <td>
                      <Score value={k.score} />
                    </td>
                    <td className="title-cell" style={{ minWidth: 240 }}>
                      {k.keyword}
                      <div className="tags" style={{ marginTop: 4 }}>
                        {k.status === "target" ? <span className="badge accent">Target</span> : null}
                        {k.quickWin ? <span className="badge good">Quick win</span> : null}
                        {k.sources.map((src) => (
                          <span key={src} className="badge">
                            {SOURCE_LABEL[src] ?? src}
                          </span>
                        ))}
                      </div>
                      <div className="small muted">
                        {k.gsc ? `${k.gsc.impressions} impressions · ${k.gsc.clicks} clicks · position ${k.gsc.position} · ` : ""}
                        {k.rank !== undefined ? `suggested #${k.rank + 1} · ` : ""}seen {k.seenCount}× · {timeAgo(k.lastSeen, now)}
                      </div>
                    </td>
                    <td className="small" style={{ minWidth: 150 }}>
                      {targetLabel(k.service, k.sub)}
                      <div className="muted">{getAudience(k.audience)?.name}</div>
                    </td>
                    <td className="small" style={{ minWidth: 220 }}>
                      <details>
                        <summary>{k.opportunity.reasons[0] ?? "Score details"}</summary>
                        <div style={{ marginTop: 8 }}>
                          <ScoreParts op={k.opportunity} />
                        </div>
                      </details>
                    </td>
                    <td>
                      <div className="stack tight">
                        {k.status !== "used" && k.status !== "ignored" ? (
                          <ActionForm action={startFromKeywordAction}>
                            <input type="hidden" name="keywordId" value={k.id} />
                            <SubmitButton className="btn sm" pending="Creating…">
                              Start post
                            </SubmitButton>
                          </ActionForm>
                        ) : null}
                        {k.status === "used" && k.postIds?.length ? (
                          <Link href={`/posts/${k.postIds[k.postIds.length - 1]}`} className="small">
                            Open post
                          </Link>
                        ) : null}
                        {k.status === "new" || k.status === "target" ? (
                          <ActionForm action={keywordStatusAction}>
                            <input type="hidden" name="keywordId" value={k.id} />
                            <input type="hidden" name="status" value={k.status === "target" ? "new" : "target"} />
                            <SubmitButton className="btn secondary sm" pending="…">
                              {k.status === "target" ? "Untarget" : "Make target"}
                            </SubmitButton>
                          </ActionForm>
                        ) : null}
                        {k.status !== "used" ? (
                          <ActionForm action={keywordStatusAction}>
                            <input type="hidden" name="keywordId" value={k.id} />
                            <input type="hidden" name="status" value={k.status === "ignored" ? "new" : "ignored"} />
                            <SubmitButton className="btn ghost sm" pending="…">
                              {k.status === "ignored" ? "Restore" : "Ignore"}
                            </SubmitButton>
                          </ActionForm>
                        ) : null}
                      </div>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="empty">{all.length ? "No keywords in this view." : "The bank is empty. The first scan fills it (use “Scan trends now” on the dashboard)."}</div>
        )}
        {list.length > 200 ? <p className="small muted">Showing the best 200 of {list.length}. Narrow it with the filters.</p> : null}
      </section>
    </>
  );
}
