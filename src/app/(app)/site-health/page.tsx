import type { Metadata } from "next";
import { requireUser } from "@/lib/auth";
import { latestCrawl } from "@/lib/crawler";
import { ActionForm } from "@/components/ActionForm";
import { SubmitButton } from "@/components/SubmitButton";
import { CopyButton } from "@/components/CopyButton";
import { fmtDate, PageHead, safeHref } from "@/components/ui";
import { crawlNowAction } from "@/app/actions";

export const metadata: Metadata = { title: "Site health" };

export default async function SiteHealthPage() {
  await requireUser();
  const r = await latestCrawl();
  const withIssues = r?.pages.filter((p) => p.issues.length) ?? [];

  return (
    <>
      <PageHead
        title="Site health and AI-crawler readiness"
        sub="A read-only weekly check of devvibe.com from its public pages: AI crawler access, llms.txt, sitemaps, structured data, titles, descriptions and off-topic posts. Nothing is changed on the website."
        actions={
          <ActionForm action={crawlNowAction}>
            <SubmitButton pending="Checking ~80 pages (1–3 min)…">Run check now</SubmitButton>
          </ActionForm>
        }
      />
      {!r ? (
        <div className="empty">No check yet. Run the first one with the button above.</div>
      ) : (
        <>
          <p className="small muted">
            Last check {fmtDate(r.created_at)} · {Math.round(r.ms / 1000)}s
          </p>
          <div className="grid four">
            <div className="card kpi">
              <span className="v">{r.summary.checked}</span>
              <span className="l">Pages checked (of {r.sitemaps.total})</span>
            </div>
            <div className="card kpi">
              <span className="v">{r.summary.withIssues}</span>
              <span className="l">Pages with issues</span>
            </div>
            <div className="card kpi">
              <span className="v" style={{ color: r.summary.offTopic ? "var(--warn)" : undefined }}>{r.summary.offTopic}</span>
              <span className="l">Off-topic posts</span>
            </div>
            <div className="card kpi">
              <span className="v">{r.summary.noSchema}</span>
              <span className="l">Pages without structured data</span>
            </div>
          </div>

          <div className="grid two">
            <section className="card">
              <h2>AI crawlers</h2>
              <div className="table-wrap">
                <table className="t">
                  <thead>
                    <tr>
                      <th>Bot</th>
                      <th>robots.txt</th>
                      <th>Test request</th>
                    </tr>
                  </thead>
                  <tbody>
                    {r.bots.map((b) => (
                      <tr key={b.bot}>
                        <td>{b.bot}</td>
                        <td>
                          <span className={`badge ${b.robots === "allowed" ? "good" : b.robots === "blocked" ? "bad" : "warn"}`}>{b.robots}</span>
                        </td>
                        <td className="small">
                          {b.status !== undefined ? <span className={`badge ${b.status === 200 ? "good" : "warn"}`}>{b.status || "error"}</span> : null} <span className="muted">{b.note}</span>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <p className="small muted">Test requests use the bots&apos; user agents from this server; real bots come from verified IP ranges, so a 403 here can still be fine. A 429 means the host is rate-limiting that crawler.</p>
            </section>
            <section className="card">
              <h2>Sitemaps and llms.txt</h2>
              <div className="small stack tight">
                <div>
                  {r.sitemaps.total} URLs ·{" "}
                  {Object.entries(r.sitemaps.byType)
                    .map(([k, v]) => `${v} ${k}s`)
                    .join(", ")}
                </div>
                {r.sitemaps.sameLastmodShare >= 30 ? (
                  <div className="notice warn">
                    {r.sitemaps.sameLastmodShare}% of URLs share the same last-modified date ({r.sitemaps.sameLastmodDate}). Bulk dates make search engines trust lastmod less; only real edits should change it.
                  </div>
                ) : (
                  <div>Last-modified dates look natural.</div>
                )}
                <div>
                  <b>llms.txt:</b> {r.llms.status === 200 ? `found, ${r.llms.links} links` : "not found"}
                </div>
                {r.llms.issues.length ? (
                  <ul style={{ margin: 0, paddingLeft: 18 }}>
                    {r.llms.issues.slice(0, 8).map((i, k) => (
                      <li key={k}>{i}</li>
                    ))}
                  </ul>
                ) : null}
              </div>
            </section>
          </div>

          <section className="card">
            <div className="card-head">
              <h2>Suggested llms.txt</h2>
              <CopyButton text={r.llmsTxt} label="Copy llms.txt" />
            </div>
            <p className="small muted">Built from the live services, projects and on-topic posts, with real titles and descriptions. Give it to the website team after testing (it replaces the auto-generated file).</p>
            <pre className="code">{r.llmsTxt}</pre>
          </section>

          <section className="card">
            <div className="card-head">
              <h2>Pages with issues</h2>
              <span className="hint">{withIssues.length} pages</span>
            </div>
            <div className="table-wrap">
              <table className="t">
                <thead>
                  <tr>
                    <th>Page</th>
                    <th>Type</th>
                    <th>Schema</th>
                    <th>Issues</th>
                  </tr>
                </thead>
                <tbody>
                  {withIssues.map((p) => (
                    <tr key={p.url}>
                      <td style={{ minWidth: 240 }}>
                        <a href={safeHref(p.url)} target="_blank" rel="noreferrer">
                          {p.title || p.url}
                        </a>
                        <div className="small faint">
                          {p.url.replace("https://devvibe.com", "")} · {p.words} words{p.topic ? ` · ${p.topic}` : ""}
                        </div>
                      </td>
                      <td className="small">{p.type}</td>
                      <td className="small">{p.schema.join(", ") || "none"}</td>
                      <td className="small">
                        <ul style={{ margin: 0, paddingLeft: 16 }}>
                          {p.issues.map((i, k) => (
                            <li key={k} style={i.startsWith("Off-topic") ? { color: "var(--warn)" } : undefined}>
                              {i}
                            </li>
                          ))}
                        </ul>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </>
  );
}
