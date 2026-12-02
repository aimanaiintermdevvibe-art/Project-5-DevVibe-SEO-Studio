import { requestNow } from "@/lib/time";
import Link from "next/link";
import type { Metadata } from "next";
import { requireUser } from "@/lib/auth";
import { targetLabel } from "@/lib/taxonomy";
import { latestReport, reportHistory, type BlogFlag, type BlogStat } from "@/lib/analytics";
import { getLearning } from "@/lib/learning";
import { gscEnabled } from "@/lib/gsc";
import { ActionForm } from "@/components/ActionForm";
import { SubmitButton } from "@/components/SubmitButton";
import { Delta, fmtDate, PageHead, safeHref, Score, timeAgo } from "@/components/ui";
import { analyticsNowAction, refreshBlogAction } from "@/app/actions";

export const metadata: Metadata = { title: "Analytics" };

const FLAG: Record<BlogFlag, { label: string; cls: string }> = {
  rising: { label: "Rising", cls: "good" },
  declining: { label: "Declining", cls: "bad" },
  refresh: { label: "Refresh", cls: "warn" },
  retire: { label: "Retire / merge", cls: "bad" },
  new: { label: "New", cls: "accent" },
};

const FILTERS = [
  { key: "all", label: "All blogs", test: () => true },
  { key: "tool", label: "Made by the tool", test: (b: BlogStat) => b.origin === "tool" },
  { key: "refresh", label: "To refresh", test: (b: BlogStat) => b.flags.includes("refresh") },
  { key: "retire", label: "To retire", test: (b: BlogStat) => b.flags.includes("retire") },
  { key: "leads", label: "Brought leads", test: (b: BlogStat) => b.leads > 0 },
] as const;

export default async function AnalyticsPage({ searchParams }: PageProps<"/analytics">) {
  const user = await requireUser();
  const sp = await searchParams;
  const filter = FILTERS.find((f) => f.key === (Array.isArray(sp.blogs) ? sp.blogs[0] : sp.blogs)) ?? FILTERS[0];
  const now = requestNow();
  const [r, history, learning] = await Promise.all([latestReport(), reportHistory(8), getLearning()]);
  const canRun = user.role === "admin" || user.role === "approver";

  const runButton = canRun ? (
    <ActionForm action={analyticsNowAction}>
      <SubmitButton pending="Starting…">Run analytics now</SubmitButton>
    </ActionForm>
  ) : null;

  if (!r) {
    return (
      <>
        <PageHead title="Weekly analytics" sub="Every Monday the app measures every blog, compares tool posts with the others, and learns from the results." actions={runButton} />
        <div className="empty">
          No report yet. It runs every Monday after the site check{canRun ? ", or start one now with the button above" : ""}.{" "}
          {gscEnabled() ? "" : "Connect Google Search Console in .env.local to get clicks, impressions and rankings (see Settings → Connections)."}
        </div>
      </>
    );
  }

  const blogs = r.blogs.filter(filter.test);
  const t = r.totals;
  const services = r.targets.filter((x) => !x.sub);

  return (
    <>
      <PageHead
        title={`Weekly analytics · ${r.id}`}
        sub={`Search data ${r.range.week[0]} to ${r.range.week[1]} (compared with the week before). Built ${timeAgo(r.created_at, now)}. Every blog is saved here: tool-made and older site posts.`}
        actions={runButton}
      />

      {!r.data.gsc ? (
        <div className="notice warn small">
          {r.data.gscError ? `Search Console error: ${r.data.gscError}` : "Search Console is not connected, so clicks, impressions and rankings are missing."}{" "}
          {r.data.rankChecks ? `Instead, ${r.data.rankChecks} tool post(s) were rank-checked with SerpApi.` : ""} Add the keys in .env.local (Settings → Connections) for full analytics.
        </div>
      ) : null}
      {!r.data.leadsTracked ? (
        <div className="notice small">
          No leads logged yet. <Link href="/leads">Log each lead</Link> with its post and budget range: that is what teaches the app which topics bring clients.
        </div>
      ) : null}

      <div className="grid four">
        <div className="card kpi">
          <span className="v">
            {r.data.gsc ? t.clicks.toLocaleString("en-US") : "—"}
            {r.data.gsc ? <Delta now={t.clicks} before={t.prevClicks} /> : null}
          </span>
          <span className="l">Search clicks this week (whole site)</span>
        </div>
        <div className="card kpi">
          <span className="v">
            {r.data.gsc ? t.impressions.toLocaleString("en-US") : "—"}
            {r.data.gsc ? <Delta now={t.impressions} before={t.prevImpressions} /> : null}
          </span>
          <span className="l">Impressions · CTR {r.data.gsc ? `${t.ctr}%` : "—"} · avg position {t.position ?? "—"}</span>
        </div>
        <div className="card kpi">
          <span className="v">
            {t.leadsWeek} <span className="faint" style={{ fontSize: 15 }}>/ {t.leadsAll} all time</span>
          </span>
          <span className="l">
            Leads ·{" "}
            {Object.entries(t.leadsByRange)
              .map(([k, v]) => `${k}: ${v}`)
              .join(" · ") || "no ranges yet"}
          </span>
        </div>
        <div className="card kpi">
          <span className="v">
            {t.blogs} <span className="faint" style={{ fontSize: 15 }}>· {t.toolBlogs} by the tool</span>
          </span>
          <span className="l">Blogs in the library</span>
        </div>
      </div>

      <div className="grid two">
        <section className="card">
          <div className="card-head">
            <h2>SEO team test: tool posts vs other posts</h2>
            <span className="hint">last 28 days</span>
          </div>
          <div className="table-wrap">
            <table className="t">
              <thead>
                <tr>
                  <th />
                  <th>Blogs</th>
                  <th>Clicks / blog</th>
                  <th>Avg position</th>
                  <th>Leads / blog</th>
                </tr>
              </thead>
              <tbody>
                {(
                  [
                    ["Made by the tool", r.teamTest.tool],
                    ["Other blog posts", r.teamTest.site],
                  ] as const
                ).map(([label, c]) => (
                  <tr key={label}>
                    <td>{label}</td>
                    <td className="num">{c.blogs}</td>
                    <td className="num">{r.data.gsc ? c.clicksPerBlog : "—"}</td>
                    <td className="num">{c.position ?? "—"}</td>
                    <td className="num">{c.leadsPerBlog}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="small">{r.teamTest.verdict}</p>
        </section>

        <section className="card">
          <div className="card-head">
            <h2>This week in the app</h2>
            <span className="hint">the loop and the team</span>
          </div>
          <div className="grid three small">
            {(
              [
                ["Trends found", r.pipeline.trendsFound],
                ["Auto-drafted", r.pipeline.autoDrafted],
                ["Posts started", r.pipeline.created],
                ["Sent for approval", r.pipeline.submitted],
                ["Approved", r.pipeline.approved],
                ["Changes requested", r.pipeline.changes],
                ["Published", r.pipeline.published],
                ["Trends dismissed", r.pipeline.dismissed],
                ["Avg quality sent", r.pipeline.avgQuality ?? "—"],
              ] as const
            ).map(([label, v]) => (
              <div key={label} className="kpi">
                <span className="v" style={{ fontSize: 20 }}>
                  {v}
                </span>
                <span className="l">{label}</span>
              </div>
            ))}
          </div>
        </section>
      </div>

      <section className="card">
        <div className="card-head">
          <h2>What the app learned</h2>
          <Link href="/settings#lessons" className="small">
            Edit lessons →
          </Link>
        </div>
        <div className="grid two small">
          <div className="stack tight">
            <b>Changes to the scoring</b>
            {r.learned.changes.length ? (
              <ul style={{ margin: 0, paddingLeft: 18 }}>
                {r.learned.changes.map((c, i) => (
                  <li key={i}>{c}</li>
                ))}
              </ul>
            ) : (
              <span className="muted">Not enough results yet to change any track record. Scores use the six standard parts until there is evidence.</span>
            )}
            {r.learned.keywordsAdded ? <span>{r.learned.keywordsAdded} new keywords from Search Console added to the bank.</span> : null}
          </div>
          <div className="stack tight">
            <b>Lessons for the AI writer {r.learned.model ? <span className="faint">({r.learned.model})</span> : null}</b>
            {r.learned.lessons.length ? (
              <ul style={{ margin: 0, paddingLeft: 18 }}>
                {r.learned.lessons.map((c, i) => (
                  <li key={i}>{c}</li>
                ))}
              </ul>
            ) : (
              <span className="muted">No lessons yet. They come from approver notes, human edits to AI drafts and the best and worst blogs.</span>
            )}
            {r.learned.error ? <span style={{ color: "var(--warn)" }}>{r.learned.error}</span> : null}
            {learning.topicInsights.length ? (
              <>
                <b>Topic insights</b>
                <ul style={{ margin: 0, paddingLeft: 18 }}>
                  {learning.topicInsights.map((c, i) => (
                    <li key={i}>{c}</li>
                  ))}
                </ul>
              </>
            ) : null}
          </div>
        </div>
      </section>

      <section className="card">
        <div className="card-head">
          <h2>Track record per service</h2>
          <span className="hint">used in every opportunity score, weighted by confidence</span>
        </div>
        <div className="table-wrap">
          <table className="t">
            <thead>
              <tr>
                <th>Track record</th>
                <th>Service / sub-service</th>
                <th>Posts (approved · sent back · archived)</th>
                <th>Blogs</th>
                <th>Clicks 28d</th>
                <th>Avg position</th>
                <th>Leads</th>
                <th>Confidence</th>
              </tr>
            </thead>
            <tbody>
              {services.flatMap((svc) => [svc, ...r.targets.filter((x) => x.service === svc.service && x.sub && (x.posts || x.allBlogs || x.leads))]).map((x) => (
                <tr key={x.key}>
                  <td>
                    <Score value={x.index} title="Track record (50 = no evidence either way)" />
                  </td>
                  <td className={x.sub ? "small" : ""} style={x.sub ? { paddingLeft: 22 } : { fontWeight: 600 }}>
                    {x.sub ? targetLabel(x.service, x.sub).split(" › ")[1] : x.label}
                  </td>
                  <td className="num">
                    {x.posts} <span className="faint">({x.approved} · {x.changes} · {x.archived})</span>
                  </td>
                  <td className="num">{x.allBlogs}</td>
                  <td className="num">{r.data.gsc ? x.clicks : "—"}</td>
                  <td className="num">{x.position ?? "—"}</td>
                  <td className="num">{x.leads}</td>
                  <td className="num">{Math.round(x.confidence * 100)}%</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      {r.quickWins.length ? (
        <section className="card">
          <div className="card-head">
            <h2>Quick wins from Search Console</h2>
            <span className="hint">searches where devvibe.com sits at position 8–20: a refresh can reach the top of page 1</span>
          </div>
          <div className="table-wrap">
            <table className="t">
              <thead>
                <tr>
                  <th>Search</th>
                  <th>Page</th>
                  <th>Position</th>
                  <th>Impressions</th>
                  <th>Clicks</th>
                </tr>
              </thead>
              <tbody>
                {r.quickWins.map((w) => (
                  <tr key={`${w.query}|${w.page}`}>
                    <td>
                      {w.query}
                      {w.target ? <div className="small muted">{w.target}</div> : null}
                    </td>
                    <td className="small">
                      <a href={safeHref(w.page)} target="_blank" rel="noreferrer">
                        {w.page.replace(/^https?:\/\/(www\.)?devvibe\.com/, "")}
                      </a>
                    </td>
                    <td className="num">{w.position}</td>
                    <td className="num">{w.impressions}</td>
                    <td className="num">{w.clicks}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      <section className="card" id="blogs">
        <div className="card-head">
          <h2>Blog library</h2>
          <div className="chips">
            {FILTERS.map((f) => (
              <Link key={f.key} className={`chip ${f.key === filter.key ? "on" : ""}`} href={`/analytics?blogs=${f.key}#blogs`}>
                {f.label} <span className="faint" style={{ marginLeft: 6 }}>{r.blogs.filter(f.test).length}</span>
              </Link>
            ))}
          </div>
        </div>
        {blogs.length ? (
          <div className="table-wrap">
            <table className="t">
              <thead>
                <tr>
                  <th>Blog</th>
                  <th>Clicks (week)</th>
                  <th>28 days</th>
                  <th>Position</th>
                  <th>Leads</th>
                  <th>Next step</th>
                </tr>
              </thead>
              <tbody>
                {blogs.slice(0, 150).map((b) => (
                  <tr key={b.url}>
                    <td className="title-cell" style={{ minWidth: 260 }}>
                      <a href={safeHref(b.url)} target="_blank" rel="noreferrer" style={{ color: "var(--ink)" }}>
                        {b.title}
                      </a>
                      <div className="small muted">
                        {b.origin === "tool" ? <span className="badge accent">Tool</span> : <span className="badge">Site</span>} {b.service ? targetLabel(b.service, b.sub) : "No service fit"}
                        {b.published ? ` · ${fmtDate(b.published).replace(/ \d\d:\d\d PKT$/, "")}` : ""}
                      </div>
                      {b.topQueries.length ? <div className="small faint">Searches: {b.topQueries.map((q) => q.query).join(" · ")}</div> : null}
                      {b.flags.length ? (
                        <div className="tags" style={{ marginTop: 4 }}>
                          {b.flags.map((f) => (
                            <span key={f} className={`badge ${FLAG[f].cls}`}>
                              {FLAG[f].label}
                            </span>
                          ))}
                        </div>
                      ) : null}
                    </td>
                    <td className="num">
                      {r.data.gsc ? b.week.clicks : "—"}
                      {r.data.gsc ? <Delta now={b.week.clicks} before={b.prev.clicks} /> : null}
                    </td>
                    <td className="num">{r.data.gsc ? `${b.month.clicks} / ${b.month.impressions}` : "—"}</td>
                    <td className="num">{b.month.position?.toFixed(1) ?? (b.rank ? (b.rank.position ? `#${b.rank.position} (${b.rank.country})` : "not top 10") : "—")}</td>
                    <td className="num">
                      {b.leads}
                      {b.leads ? <div className="small faint">{Object.keys(b.leadRanges).join(", ")}</div> : null}
                    </td>
                    <td className="small" style={{ minWidth: 200 }}>
                      {b.why.length ? <div className="muted">{b.why.join(" ")}</div> : null}
                      {b.flags.includes("refresh") || b.flags.includes("declining") ? (
                        <ActionForm action={refreshBlogAction}>
                          <input type="hidden" name="url" value={b.url} />
                          <input type="hidden" name="title" value={b.title} />
                          <input type="hidden" name="why" value={b.why.join(" ")} />
                          <input type="hidden" name="queries" value={b.topQueries.map((q) => q.query).join(" | ")} />
                          <SubmitButton className="btn secondary sm" pending="Creating…">
                            Refresh this post
                          </SubmitButton>
                        </ActionForm>
                      ) : b.postId ? (
                        <Link href={`/posts/${b.postId}`}>Open in the app</Link>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="empty">No blogs in this view.</div>
        )}
      </section>

      <div className="grid two">
        <section className="card">
          <h2>Audiences this week</h2>
          <div className="table-wrap">
            <table className="t">
              <thead>
                <tr>
                  <th>Audience</th>
                  <th>Clicks</th>
                  <th>Impressions</th>
                  <th>Leads</th>
                </tr>
              </thead>
              <tbody>
                {r.audiences.map((a) => (
                  <tr key={a.id}>
                    <td>{a.name}</td>
                    <td className="num">{r.data.gsc ? a.clicks : "—"}</td>
                    <td className="num">{r.data.gsc ? a.impressions : "—"}</td>
                    <td className="num">{a.leads}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
        <section className="card">
          <h2>Week by week</h2>
          <div className="table-wrap">
            <table className="t">
              <thead>
                <tr>
                  <th>Week</th>
                  <th>Clicks</th>
                  <th>Leads</th>
                  <th>Published</th>
                  <th>Approved first time</th>
                </tr>
              </thead>
              <tbody>
                {history.map((h) => (
                  <tr key={h.id}>
                    <td>{h.id}</td>
                    <td className="num">{h.totals.clicks}</td>
                    <td className="num">{h.totals.leadsWeek}</td>
                    <td className="num">{h.pipeline.published}</td>
                    <td className="num">{h.pipeline.approvalRate === null ? "—" : `${h.pipeline.approvalRate}%`}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      </div>
    </>
  );
}
