import { requestNow } from "@/lib/time";
import Link from "next/link";
import type { Metadata } from "next";
import { requireUser } from "@/lib/auth";
import { getSetting, store } from "@/lib/db";
import { AUDIENCES, getAudience } from "@/lib/audiences";
import { targetLabel } from "@/lib/taxonomy";
import { HOT_THRESHOLD, SCAN_EVERY_HOURS, type ScanStats } from "@/lib/scan";
import { ActionForm } from "@/components/ActionForm";
import { SubmitButton } from "@/components/SubmitButton";
import { KindBadge, PageHead, safeHref, Score, ScoreParts, sourceName, timeAgo } from "@/components/ui";
import { createFromTrendAction, dismissTrendAction, scanNowAction } from "@/app/actions";
import type { TrendRow } from "@/lib/db/types";

export const metadata: Metadata = { title: "Live trends" };

export default async function TrendsPage({ searchParams }: PageProps<"/trends">) {
  await requireUser();
  const sp = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
  const audienceFilter = one(sp.audience);
  const view = one(sp.view) || "new";
  const focus = one(sp.focus);
  const now = requestNow();
  const since = new Date(now - 4 * 86400000).toISOString();

  const rows = await store().list<TrendRow>("trends", { gte: ["created_at", since], order: ["score", "desc"], limit: 600 });
  const filtered = rows.filter((r) => (!audienceFilter || r.audience === audienceFilter) && (view === "skipped" ? r.status === "skipped" || r.status === "dismissed" : r.status === "new"));
  const focused = focus ? rows.find((r) => r.id === focus) : undefined;
  const list = focused && !filtered.some((r) => r.id === focused.id) ? [focused, ...filtered] : filtered;
  const history = await getSetting<ScanStats[]>("scan:history", []);
  const last = await getSetting<ScanStats | null>("scan:last", null);

  const link = (params: Record<string, string>) => {
    const q = new URLSearchParams({ ...(audienceFilter ? { audience: audienceFilter } : {}), view, ...params });
    for (const [k, v] of [...q.entries()]) if (!v) q.delete(k);
    return `/trends?${q}`;
  };

  return (
    <>
      <PageHead
        title="Live trends"
        sub={`Checked every ${SCAN_EVERY_HOURS} hours in a loop over every DevVibe service: Google Trends (11 countries), Google News per service and sub-service, Hacker News, GitHub, Reddit and 17 release/industry feeds. Only topics that fit a service and its buyers are kept; skipped ones keep their reason.`}
        actions={
          <ActionForm action={scanNowAction}>
            <SubmitButton className="btn secondary" pending="Starting…">
              Scan now
            </SubmitButton>
          </ActionForm>
        }
      />

      <div className="row between">
        <div className="chips">
          <Link className={`chip ${!audienceFilter ? "on" : ""}`} href={link({ audience: "" })}>
            All audiences
          </Link>
          {AUDIENCES.map((a) => (
            <Link key={a.id} className={`chip ${audienceFilter === a.id ? "on" : ""}`} href={link({ audience: a.id })}>
              {a.name}
            </Link>
          ))}
        </div>
        <div className="chips">
          <Link className={`chip ${view === "new" ? "on" : ""}`} href={link({ view: "new" })}>
            Matches
          </Link>
          <Link className={`chip ${view === "skipped" ? "on" : ""}`} href={link({ view: "skipped" })}>
            Skipped (with reason)
          </Link>
        </div>
      </div>

      <section className="card">
        {list.length ? (
          <div className="table-wrap">
            <table className="t">
              <thead>
                <tr>
                  <th>Score</th>
                  <th>Trend</th>
                  <th>Fits</th>
                  <th>{view === "skipped" ? "Why skipped" : "Score details"}</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {list.slice(0, 150).map((t) => (
                  <tr key={t.id} id={t.id} style={t.id === focus ? { background: "var(--accent-soft)" } : undefined}>
                    <td>
                      <Score value={t.score} />
                    </td>
                    <td className="title-cell" style={{ minWidth: 260 }}>
                      {t.url ? (
                        <a href={safeHref(t.url)} target="_blank" rel="noreferrer" style={{ color: "var(--ink)" }}>
                          {t.title}
                        </a>
                      ) : (
                        t.title
                      )}
                      <div className="small muted">
                        {t.sourceLabel || sourceName(t.source)} · {timeAgo(t.created_at, now)}
                        {t.seenCount > 1 ? ` · seen ${t.seenCount}×` : ""} {t.opportunity ? <KindBadge kind={t.opportunity.kind} /> : null}
                        {t.score >= HOT_THRESHOLD && t.status === "new" ? <span className="badge hot" style={{ marginLeft: 4 }}>Alerted</span> : null}
                      </div>
                      {t.related?.length ? <div className="small faint">{t.related.slice(0, 2).join(" · ")}</div> : null}
                      {t.ai?.angle && t.ai.fits ? <div className="small">Angle: {t.ai.angle}</div> : null}
                    </td>
                    <td className="small" style={{ minWidth: 150 }}>
                      {t.match ? targetLabel(t.match.service, t.match.sub) : "—"}
                      <div className="muted">{getAudience(t.audience)?.name}</div>
                    </td>
                    <td className="small" style={{ minWidth: 220 }}>
                      {view === "skipped" ? (
                        <span>{t.skipReason}</span>
                      ) : t.opportunity ? (
                        <details>
                          <summary>{t.opportunity.reasons[0]}</summary>
                          <div style={{ marginTop: 8 }}>
                            <ScoreParts op={t.opportunity} />
                          </div>
                        </details>
                      ) : null}
                    </td>
                    <td>
                      {t.status === "new" ? (
                        <div className="stack tight">
                          <ActionForm action={createFromTrendAction}>
                            <input type="hidden" name="trendId" value={t.id} />
                            <SubmitButton className="btn sm" pending="Creating…">
                              Start post
                            </SubmitButton>
                          </ActionForm>
                          <ActionForm action={dismissTrendAction}>
                            <input type="hidden" name="trendId" value={t.id} />
                            <SubmitButton className="btn ghost sm" pending="…">
                              Dismiss
                            </SubmitButton>
                          </ActionForm>
                        </div>
                      ) : t.status === "used" && t.postId ? (
                        <Link href={`/posts/${t.postId}`} className="small">
                          Open post
                        </Link>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="empty">{view === "skipped" ? "Nothing skipped in the last 4 days." : "No matching trends in the last 4 days. Run a scan."}</div>
        )}
      </section>

      <section className="card">
        <div className="card-head">
          <h2>Scan log</h2>
          <span className="hint">{last ? `Last: ${timeAgo(last.at, now)} · ${Math.round(last.ms / 1000)}s · ${last.sources.length} sources` : "No scan yet"}</span>
        </div>
        {history.length ? (
          <div className="table-wrap">
            <table className="t">
              <thead>
                <tr>
                  <th>When</th>
                  <th>Trigger</th>
                  <th>Read</th>
                  <th>Matched</th>
                  <th>Skipped</th>
                  <th>Hot</th>
                  <th>AI checked</th>
                  <th>Per service (new trends · new keywords)</th>
                  <th>Sources with errors</th>
                </tr>
              </thead>
              <tbody>
                {history.slice(0, 12).map((h, i) => (
                  <tr key={i}>
                    <td className="num">{timeAgo(h.at, now)}</td>
                    <td>{h.trigger}</td>
                    <td className="num">{h.seen}</td>
                    <td className="num">{h.matched}</td>
                    <td className="num">{h.skipped}</td>
                    <td className="num">{h.hot}</td>
                    <td className="num">{h.aiChecked}</td>
                    <td className="small">{h.services?.length ? h.services.map((x) => `${x.name.split(" ")[0]} ${x.matched}·${x.keywords.added}`).join(", ") : "—"}</td>
                    <td className="small muted">{h.sources.length ? h.sources.map((x) => x.name).join(", ") : "none"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="empty">The {SCAN_EVERY_HOURS}-hour scan runs from GitHub Actions after deploying. Use “Scan now” to test it.</div>
        )}
      </section>
    </>
  );
}
