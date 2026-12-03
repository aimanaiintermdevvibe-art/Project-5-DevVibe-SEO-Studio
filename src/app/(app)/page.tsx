import { requestNow } from "@/lib/time";
import Link from "next/link";
import { requireUser, can } from "@/lib/auth";
import { getSetting, store } from "@/lib/db";
import { AUDIENCES, busyHoursPkt, localNow, nextSlot, slotLabel, getAudience, TIER_LABEL } from "@/lib/audiences";
import { SERVICES, targetLabel } from "@/lib/taxonomy";
import { getAuto, getCompany, readiness } from "@/lib/settings";
import { getUsage } from "@/lib/gemini";
import { serpUsage } from "@/lib/sources/serpapi";
import { keyStatus, env } from "@/lib/env";
import { HOT_THRESHOLD, nextScanAt, SCAN_EVERY_HOURS, type ScanStats } from "@/lib/scan";
import { hourLabel, lastAutoDrafts } from "@/lib/autodraft";
import { latestReport } from "@/lib/analytics";
import { ActionForm } from "@/components/ActionForm";
import { SubmitButton } from "@/components/SubmitButton";
import { Delta, fmtDate, KindBadge, PageHead, Score, StatusBadge, timeAgo, timeUntil, sourceName } from "@/components/ui";
import { autoDraftNowAction, scanNowAction } from "@/app/actions";
import type { PostRow, TrendRow } from "@/lib/db/types";

export default async function Dashboard() {
  const user = await requireUser();
  const now = requestNow();
  const s = store();
  const since = new Date(now - 3 * 86400000).toISOString();
  const [posts, trends, company, usage, serp, lastScan, drafts, auto, report] = await Promise.all([
    s.list<PostRow>("posts", { order: ["updated_at", "desc"], limit: 500 }),
    s.list<TrendRow>("trends", { eq: { status: "new" }, gte: ["created_at", since], order: ["score", "desc"], limit: 8 }),
    getCompany(),
    getUsage(),
    serpUsage(),
    getSetting<ScanStats | null>("scan:last", null),
    lastAutoDrafts(),
    getAuto(),
    latestReport(),
  ]);
  const ready = readiness(company);
  const count = (st: PostRow["status"][]) => posts.filter((p) => st.includes(p.status)).length;
  const hotCount = trends.filter((t) => t.score >= HOT_THRESHOLD).length;
  const aiWaiting = posts.filter((p) => p.auto && p.status === "draft").length;
  const attention = posts.filter((p) =>
    can(user, "approve")
      ? p.status === "in_review" || p.status === "approved"
      : p.status === "changes_requested" || p.status === "approved" || (p.auto && p.status === "draft") || (p.status === "in_review" && p.review?.submitted_by_id === user.id),
  );
  const keys = keyStatus();
  const next = nextScanAt(now);
  const byService = new Map((lastScan?.services ?? []).map((x) => [x.slug, x]));

  return (
    <>
      <PageHead
        title={`Hello, ${user.name.split(" ")[0]}`}
        sub={`Every ${SCAN_EVERY_HOURS} hours the app scans live trends for all ${SERVICES.length} DevVibe services. Each day it drafts the best topic across them (plus one for a hot trend). A person edits and approves every post.`}
        actions={
          <>
            <ActionForm action={scanNowAction} className="row">
              <SubmitButton className="btn secondary" pending="Starting…">
                Scan trends now
              </SubmitButton>
            </ActionForm>
            {user.role === "admin" ? (
              <ActionForm action={autoDraftNowAction} className="row">
                <SubmitButton className="btn secondary" pending="Starting…" disabled={!auto.enabled}>
                  Auto-draft now
                </SubmitButton>
              </ActionForm>
            ) : null}
            <Link className="btn" href="/services">
              Start a post
            </Link>
          </>
        }
      />

      <div className="grid four">
        <div className="card kpi">
          <span className="v" style={{ color: hotCount ? "var(--hot)" : undefined }}>{hotCount}</span>
          <span className="l">Hot trends now (score {HOT_THRESHOLD}+)</span>
        </div>
        <div className="card kpi">
          <span className="v">
            {count(["brief", "draft", "changes_requested"])} {aiWaiting ? <span className="faint" style={{ fontSize: 15 }}>· {aiWaiting} AI drafts to edit</span> : null}
          </span>
          <span className="l">Posts being written</span>
        </div>
        <div className="card kpi">
          <span className="v">{count(["in_review"])}</span>
          <span className="l">Waiting for approval</span>
        </div>
        <div className="card kpi">
          <span className="v">
            {count(["approved"])} <span className="faint" style={{ fontSize: 15 }}>/ {count(["published"])} live</span>
          </span>
          <span className="l">Approved to publish</span>
        </div>
      </div>

      <section className="card">
        <div className="card-head">
          <h2>The {SCAN_EVERY_HOURS}-hour trend scan</h2>
          <span className="hint">
            Next scan {timeUntil(next, now)} ({fmtDate(new Date(next).toISOString())}) · last {lastScan ? `${timeAgo(lastScan.at, now)} (${lastScan.trigger})` : "never"} ·{" "}
            {auto.enabled ? (
              `auto-draft ${auto.dailyTotal}/day from ${hourLabel(auto.draftHour)}${auto.hotExtra ? " + 1 for a hot trend" : ""}`
            ) : (
              <Link href="/settings#automation">auto-draft off</Link>
            )}
          </span>
        </div>
        <div className="loop">
          {SERVICES.map((svc) => {
            const sc = byService.get(svc.slug);
            const d = drafts[svc.slug];
            return (
              <div key={svc.slug}>
                <b>{svc.name}</b>
                {sc ? (
                  <>
                    <span>
                      {sc.matched} new trend{sc.matched === 1 ? "" : "s"}
                      {sc.hot ? <span style={{ color: "var(--hot)" }}> · {sc.hot} hot</span> : null} · +{sc.keywords.added} keywords
                    </span>
                    {sc.top ? (
                      <Link href={`/trends?focus=${sc.top.id}`} className="small" style={{ color: "var(--ink)" }}>
                        Top: {sc.top.title.slice(0, 80)} ({sc.top.score})
                      </Link>
                    ) : (
                      <span className="faint">No live trend above the bar.</span>
                    )}
                  </>
                ) : (
                  <span className="faint">Not scanned yet.</span>
                )}
                {d && d.status !== "skipped" ? (
                  <span className={d.status === "failed" ? "" : "muted"} style={d.status === "failed" ? { color: "var(--bad)" } : undefined}>
                    {d.status === "drafted" && d.postId ? (
                      <>
                        Drafted <Link href={`/posts/${d.postId}`}>{d.title?.slice(0, 60)}</Link> · quality {d.quality}
                      </>
                    ) : (
                      `Auto-draft ${d.status}: ${d.reason}`
                    )}{" "}
                    <span className="faint">({timeAgo(d.at, now)})</span>
                  </span>
                ) : (
                  <span className="faint">No auto-draft yet.</span>
                )}
              </div>
            );
          })}
        </div>
        {auto.enabled && drafts.all ? (
          <p className="small muted" style={{ marginBottom: 0 }}>
            Last auto-draft check ({timeAgo(drafts.all.at, now)}):{" "}
            {drafts.all.status === "drafted" && drafts.all.postId ? (
              <>
                drafted <Link href={`/posts/${drafts.all.postId}`}>{drafts.all.title?.slice(0, 70)}</Link> for {drafts.all.name}.
              </>
            ) : (
              drafts.all.reason
            )}
          </p>
        ) : null}
      </section>

      <div className="grid two">
        <section className="card">
          <div className="card-head">
            <h2>Top opportunities</h2>
            <Link href="/trends" className="small">
              All trends →
            </Link>
          </div>
          {trends.length ? (
            <div className="stack tight">
              {trends.slice(0, 6).map((t) => (
                <div key={t.id} className="row" style={{ alignItems: "flex-start", flexWrap: "nowrap" }}>
                  <Score value={t.score} />
                  <div style={{ minWidth: 0 }}>
                    <Link href={`/trends?focus=${t.id}`} style={{ color: "var(--ink)", fontWeight: 600 }}>
                      {t.title}
                    </Link>
                    <div className="small muted">
                      {t.match ? targetLabel(t.match.service, t.match.sub) : ""} · {getAudience(t.audience)?.name} · {sourceName(t.source)} · {timeAgo(t.created_at, now)}
                    </div>
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="empty">
              No live matches yet. {lastScan ? `Last scan ${timeAgo(lastScan.at, now)}.` : "Run the first scan with the button above."}
            </div>
          )}
        </section>

        <section className="card">
          <div className="card-head">
            <h2>Needs you</h2>
            <Link href="/posts" className="small">
              All posts →
            </Link>
          </div>
          {attention.length ? (
            <div className="stack tight">
              {attention.slice(0, 7).map((p) => (
                <div key={p.id} className="row between" style={{ flexWrap: "nowrap" }}>
                  <div style={{ minWidth: 0 }}>
                    <Link href={`/posts/${p.id}`} style={{ color: "var(--ink)", fontWeight: 600 }}>
                      {p.title ?? p.topic}
                    </Link>
                    <div className="small muted">
                      {p.status === "approved" && p.slot ? `Publish: ${p.slot.label}` : p.auto && p.status === "draft" ? "AI draft: edit, add proof, send for approval" : targetLabel(p.service, p.sub_service)}
                    </div>
                  </div>
                  <div className="row" style={{ flexWrap: "nowrap" }}>
                    <KindBadge kind={p.kind} />
                    <StatusBadge status={p.status} />
                  </div>
                </div>
              ))}
            </div>
          ) : (
            <div className="empty">Nothing waiting for you.</div>
          )}
        </section>
      </div>

      <section className="card">
        <div className="card-head">
          <h2>This week</h2>
          <Link href="/analytics" className="small">
            Analytics →
          </Link>
        </div>
        {report ? (
          <div className="grid four small">
            <div className="kpi">
              <span className="v">
                {report.data.gsc ? report.totals.clicks.toLocaleString("en-US") : "—"}
                {report.data.gsc ? <Delta now={report.totals.clicks} before={report.totals.prevClicks} /> : null}
              </span>
              <span className="l">{report.data.gsc ? "Search clicks (devvibe.com)" : "Connect Search Console for clicks"}</span>
            </div>
            <div className="kpi">
              <span className="v">{report.totals.leadsWeek}</span>
              <span className="l">Leads logged this week</span>
            </div>
            <div className="kpi">
              <span className="v">{report.blogs.filter((b) => b.flags.includes("refresh")).length}</span>
              <span className="l">Blogs to refresh</span>
            </div>
            <div className="kpi">
              <span className="v">{report.pipeline.approvalRate === null ? "—" : `${report.pipeline.approvalRate}%`}</span>
              <span className="l">Approved first time ({report.id})</span>
            </div>
          </div>
        ) : (
          <div className="empty">The first weekly analytics run on Monday (or run them from the Analytics page).</div>
        )}
      </section>

      <section className="card">
        <div className="card-head">
          <h2>Audience clock</h2>
          <span className="hint">Planned posts go out at the audience&apos;s morning; hot trends go out right after approval.</span>
        </div>
        <div className="clock">
          {AUDIENCES.map((a) => {
            const slot = nextSlot(a, new Date(now));
            return (
              <div key={a.id}>
                <span className="muted">
                  {a.name} · {TIER_LABEL[a.tier]}
                </span>
                <b>{localNow(a, new Date(now))}</b>
                <span>Next slot: {slotLabel(a, slot)}</span>
                <span className="faint">Busy: {busyHoursPkt(a, new Date(now))}</span>
              </div>
            );
          })}
        </div>
      </section>

      <div className="grid two">
        <section className="card">
          <div className="card-head">
            <h2>Setup</h2>
            <Link href="/settings" className="small">
              Settings →
            </Link>
          </div>
          <div className="stack tight small">
            {keys.map((k) => (
              <div key={k.key} className="row between">
                <span>{k.label}</span>
                <span className={`badge ${k.set ? "good" : k.required ? "warn" : ""}`}>{k.set ? "Connected" : k.required ? "Missing" : "Later"}</span>
              </div>
            ))}
            <div className="row between">
              <span>Company details for publishing</span>
              <span className={`badge ${ready.ready ? "good" : "warn"}`}>{ready.ready ? "Complete" : `${ready.missing} missing`}</span>
            </div>
          </div>
        </section>
        <section className="card">
          <h2>Free quotas</h2>
          <div className="stack small">
            <div>
              <div className="row between">
                <span>Gemini writing calls today</span>
                <span className="mono">
                  {usage.write} / {env.geminiDailyLimit} <span className="faint">({auto.reserveCalls} kept for the team)</span>
                </span>
              </div>
              <div className="bar">
                <i style={{ width: `${Math.min(100, (usage.write / env.geminiDailyLimit) * 100)}%` }} />
              </div>
            </div>
            <div>
              <div className="row between">
                <span>Gemini quick checks today (trend screening)</span>
                <span className="mono">
                  {usage.fast} / {env.geminiScanChecksPerDay}
                </span>
              </div>
              <div className="bar">
                <i style={{ width: `${Math.min(100, (usage.fast / env.geminiScanChecksPerDay) * 100)}%` }} />
              </div>
            </div>
            <div>
              <div className="row between">
                <span>SerpApi searches this month</span>
                <span className="mono">{env.serpApiKey ? `${serp.used} / ${serp.limit}` : "key not added"}</span>
              </div>
              <div className="bar">
                <i style={{ width: `${Math.min(100, (serp.used / serp.limit) * 100)}%` }} />
              </div>
            </div>
            <p className="faint">
              Last trend scan: {lastScan ? `${timeAgo(lastScan.at, now)} (${lastScan.matched} new matches, ${lastScan.skipped} skipped)` : "never"}. Gemini quota resets at midnight Pacific (13:00 PKT).
            </p>
          </div>
        </section>
      </div>
    </>
  );
}
