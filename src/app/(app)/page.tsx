import { Suspense } from "react";
import Link from "next/link";
import { requestNow } from "@/lib/time";
import { requireUser, can } from "@/lib/auth";
import { getSetting, store } from "@/lib/db";
import { AUDIENCES, localNow, nextSlot, slotLabel, getAudience } from "@/lib/audiences";
import { SERVICES, getService, targetLabel } from "@/lib/taxonomy";
import { getAuto, getCompany, readiness } from "@/lib/settings";
import { getUsage } from "@/lib/gemini";
import { serpUsage } from "@/lib/sources/serpapi";
import { keyStatus, env } from "@/lib/env";
import { HOT_THRESHOLD, nextScanAt, SCAN_EVERY_HOURS, type ScanStats } from "@/lib/scan";
import { lastAutoDrafts } from "@/lib/autodraft";
import { getTrendInterest, interestTerm, type InterestSeries } from "@/lib/interest";
import { searchTrend } from "@/lib/dashboard";
import { ActionForm } from "@/components/ActionForm";
import { SubmitButton } from "@/components/SubmitButton";
import { AreaChart, BarList, ColumnChart, Sparkline, type ChartPoint } from "@/components/charts";
import { IconClock, IconFlame, IconGauge, IconGlobe, IconInbox, IconLayers, IconPen, IconPlug, IconSearch, IconTrend } from "@/components/icons";
import { Delta, fmtDate, KindBadge, Score, sourceName, StatusBadge, timeAgo, timeUntil } from "@/components/ui";
import { autoDraftNowAction, scanNowAction } from "@/app/actions";
import type { PostRow, TrendRow } from "@/lib/db/types";

/* ------------------------------ formatting ------------------------------ */

const PKT = "Asia/Karachi";
const fmt = (opts: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat("en-GB", { timeZone: PKT, ...opts });
const dayLabel = fmt({ weekday: "short", day: "numeric", month: "short" });
const dayTick = fmt({ day: "numeric", month: "short" });
const weekdayTick = fmt({ weekday: "short" });
const slotTime = fmt({ weekday: "short", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" });

function greeting(now: number): string {
  const h = Number(fmt({ hour: "numeric", hourCycle: "h23" }).format(new Date(now)));
  return h < 12 ? "Good morning" : h < 17 ? "Good afternoon" : "Good evening";
}

/** What the trend's demand looks like: searches (Google Trends), related stories, points or stars. */
function volumeOf(t: TrendRow): string {
  return t.opportunity?.parts.find((p) => p.key === "demand")?.note || t.sourceLabel;
}

const isHot = (t: TrendRow) => t.score >= HOT_THRESHOLD && t.opportunity?.kind === "hot";

function interestPoints(s: InterestSeries): ChartPoint[] {
  return s.points.map((p) => ({ label: `${slotTime.format(new Date(p.t))} PKT`, tick: weekdayTick.format(new Date(p.t)), value: p.v }));
}

function Change({ value }: { value: number | null }) {
  if (value === null) return <span className="chg">—</span>;
  const cls = value > 0 ? "up" : value < 0 ? "down" : "";
  return (
    <span className={`chg ${cls}`} title="Last 24 hours vs the 6 days before">
      {value > 0 ? "▲" : value < 0 ? "▼" : ""} {Math.abs(value)}%
    </span>
  );
}

/* ------------------------------ page ------------------------------ */

export default async function Dashboard() {
  const user = await requireUser();
  const now = requestNow();
  const s = store();
  const since = new Date(now - 3 * 86400000).toISOString();
  const [posts, trends, company, usage, serp, lastScan, history, drafts, auto, interest] = await Promise.all([
    s.list<PostRow>("posts", { order: ["updated_at", "desc"], limit: 500 }),
    s.list<TrendRow>("trends", { eq: { status: "new" }, gte: ["created_at", since], order: ["score", "desc"], limit: 300 }),
    getCompany(),
    getUsage(),
    serpUsage(),
    getSetting<ScanStats | null>("scan:last", null),
    getSetting<ScanStats[]>("scan:history", []),
    lastAutoDrafts(),
    getAuto(),
    getTrendInterest(),
  ]);

  const ready = readiness(company);
  const count = (st: PostRow["status"][]) => posts.filter((p) => st.includes(p.status)).length;
  const hot = trends.filter(isHot);
  const aiWaiting = posts.filter((p) => p.auto && p.status === "draft").length;
  const attention = posts.filter((p) =>
    can(user, "approve")
      ? p.status === "in_review" || p.status === "approved"
      : p.status === "changes_requested" || p.status === "approved" || (p.auto && p.status === "draft") || (p.status === "in_review" && p.review?.submitted_by_id === user.id),
  );
  const next = nextScanAt(now);
  const byService = new Map((lastScan?.services ?? []).map((x) => [x.slug, x]));

  // Search interest per trend: by trend id, or by the trend's search phrase.
  const seriesById = new Map<string, InterestSeries>();
  const seriesByTerm = new Map<string, InterestSeries>();
  for (const t of interest?.terms ?? []) {
    seriesByTerm.set(t.term, t);
    for (const id of t.trendIds) seriesById.set(id, t);
  }
  const seriesFor = (t: TrendRow) => seriesById.get(t.id) ?? seriesByTerm.get(interestTerm(t) ?? "");
  const isLow = (s: InterestSeries) => s.low ?? Math.max(0, ...s.points.map((p) => p.v)) < 3;

  // The big chart features the best-scoring trend that people actually search for on Google.
  const top = trends.slice(0, 6);
  const featured = top.find((t) => {
    const s = seriesFor(t);
    return s && !isLow(s);
  }) ?? top[0];
  const featuredRank = featured ? top.indexOf(featured) + 1 : 0;
  const featuredSeries = featured ? seriesFor(featured) : undefined;
  const rest = top.filter((t) => t !== featured);

  const scans = history.slice(0, 14).reverse();
  const scanBars: ChartPoint[] = scans.map((h) => ({ label: `${fmtDate(h.at)} · ${h.matched} new`, tick: dayTick.format(new Date(h.at)), value: h.matched }));
  const scanSpark: ChartPoint[] = scans.map((h) => ({ label: fmtDate(h.at), value: h.matched }));

  const perService = SERVICES.map((svc) => {
    const mine = trends.filter((t) => t.match?.service === svc.slug);
    const hotN = mine.filter(isHot).length;
    return { label: svc.name, value: mine.length, note: hotN ? `${hotN} hot` : undefined };
  }).sort((a, b) => b.value - a.value);

  const pipeline = [
    { label: "Brief", value: count(["brief"]) },
    { label: "Draft", value: count(["draft"]) },
    { label: "Changes requested", value: count(["changes_requested"]) },
    { label: "Waiting for approval", value: count(["in_review"]) },
    { label: "Approved", value: count(["approved"]) },
    { label: "Published", value: count(["published"]) },
  ];

  return (
    <>
      <header className="dash-head">
        <div>
          <div className="eyebrow">Dashboard</div>
          <h1>
            {greeting(now)}, {user.name.split(" ")[0]}
          </h1>
          <p className="sub">
            {dayLabel.format(new Date(now))}
            <span className="sep">·</span>
            Next scan {timeUntil(next, now)}
            <span className="sep">·</span>
            Last scan {lastScan ? timeAgo(lastScan.at, now) : "never"}
          </p>
        </div>
        <div className="row">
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
        </div>
      </header>

      {/* ---------- KPI row ---------- */}
      <div className="kpis">
        <div className="card tile">
          <div className="tile-top">
            <Link href="/trends" className="lbl">New trends · last 3 days</Link>
            <span className="ico">
              <IconTrend />
            </span>
          </div>
          <span className="val">{trends.length >= 300 ? "300+" : trends.length}</span>
          <div className="foot">
            <span className={hot.length ? "hot-text" : ""}>
              {hot.length ? (
                <>
                  <IconFlame size={13} /> {hot.length} hot
                </>
              ) : (
                "No hot trend right now"
              )}
            </span>
            <Sparkline points={scanSpark} kind="number" label="New trends per scan" />
          </div>
        </div>
        <div className="card tile">
          <div className="tile-top">
            <Link href="/posts" className="lbl">AI drafts to edit</Link>
            <span className="ico">
              <IconPen />
            </span>
          </div>
          <span className="val">{aiWaiting}</span>
          <div className="foot">
            <span>{count(["brief", "draft", "changes_requested"])} posts being written</span>
          </div>
        </div>
        <div className="card tile">
          <div className="tile-top">
            <Link href="/posts" className="lbl">Waiting for approval</Link>
            <span className="ico">
              <IconInbox />
            </span>
          </div>
          <span className="val">{count(["in_review"])}</span>
          <div className="foot">
            <span>
              {count(["approved"])} approved · {count(["published"])} live
            </span>
          </div>
        </div>
        <Suspense fallback={<TileSkeleton label="Search clicks · last 7 days" />}>
          <ClicksTile />
        </Suspense>
      </div>

      {/* ---------- Trending now ---------- */}
      <section className="card hero">
        {featured ? (
          <>
            <div className="feat">
              <div className="row between">
                <span className="badge accent">{featuredRank === 1 ? "#1 trending now" : `#${featuredRank} trending · most searched`}</span>
                {isHot(featured) ? (
                  <span className="badge hot">
                    <IconFlame size={12} /> Hot
                  </span>
                ) : null}
              </div>
              <Link href={`/trends?focus=${featured.id}`} className="feat-title">
                {featured.title}
              </Link>
              <div className="tags">
                {featured.match ? <span className="badge">{targetLabel(featured.match.service, featured.match.sub)}</span> : null}
                <span className="badge">{getAudience(featured.audience)?.name}</span>
                <span className="badge">{sourceName(featured.source)}</span>
              </div>
              <div className="feat-stats">
                <div>
                  <span>Opportunity</span>
                  <b>{featured.score}</b>
                </div>
                <div>
                  <span>Volume</span>
                  <b className="small-b">{volumeOf(featured)}</b>
                </div>
                <div>
                  <span>Interest, 24h</span>
                  <b>{featuredSeries && !isLow(featuredSeries) ? <Change value={featuredSeries.change} /> : "—"}</b>
                </div>
              </div>
              {featuredSeries && !isLow(featuredSeries) ? (
                <div className="stack tight">
                  <span className="mini-head">Google searches for “{featuredSeries.term}” · last 7 days</span>
                  <AreaChart points={interestPoints(featuredSeries)} height={150} kind="index" label={`Google search interest for ${featuredSeries.term}, last 7 days`} />
                </div>
              ) : (
                <div className="empty small">
                  {featuredSeries
                    ? `Too few Google searches for “${featuredSeries.term}” to draw a trend yet: new topics often start in the news before people search for them.`
                    : "Search interest for this topic appears after the next scan."}
                </div>
              )}
            </div>
            <div className="list">
              <div className="card-head">
                <h2>Trending now</h2>
                <Link href="/trends" className="small">
                  All trends →
                </Link>
              </div>
              <div className="trow thead">
                <span>#</span>
                <span>Topic</span>
                <span>Volume</span>
                <span>Search trend · 7d</span>
                <span>Score</span>
              </div>
              {rest.map((t) => {
                const series = seriesFor(t);
                return (
                  <div key={t.id} className="trow">
                    <span className="rk">{top.indexOf(t) + 1}</span>
                    <span className="tt">
                      <Link href={`/trends?focus=${t.id}`}>{t.title}</Link>
                      <span className="meta">
                        {isHot(t) ? (
                          <>
                            <span className="hot-text">Hot</span>
                            {" · "}
                          </>
                        ) : null}
                        {t.match ? getService(t.match.service)?.name : ""} · {getAudience(t.audience)?.name} · {timeAgo(t.created_at, now)}
                      </span>
                    </span>
                    <span className="vol">{volumeOf(t)}</span>
                    <span className="trend-cell">
                      {series && !isLow(series) ? (
                        <>
                          <Sparkline points={interestPoints(series)} label={`Search interest for ${series.term}`} />
                          <Change value={series.change} />
                        </>
                      ) : (
                        <span className="faint small">{series ? "Few searches yet" : "After next scan"}</span>
                      )}
                    </span>
                    <span>
                      <Score value={t.score} />
                    </span>
                  </div>
                );
              })}
              <p className="faint small foot-note">
                Search trend: Google Trends, worldwide, 0–100 (100 = busiest hour among these topics)
                {interest ? ` · updated ${timeAgo(interest.at, now)}` : ""}. Volume: Google searches, related news stories, points or stars, by source.
              </p>
            </div>
          </>
        ) : (
          <div className="empty" style={{ margin: 18 }}>
            No live trends yet. {lastScan ? `Last scan ${timeAgo(lastScan.at, now)}.` : "Run the first scan with the button above."}
          </div>
        )}
      </section>

      {/* ---------- Trend charts ---------- */}
      <div className="grid two">
        <section className="card">
          <div className="card-head">
            <div>
              <h2>New trends per scan</h2>
              <span className="hint">
                Every {SCAN_EVERY_HOURS} hours · next {fmtDate(new Date(next).toISOString())}
              </span>
            </div>
            <span className="ico-badge">
              <IconLayers />
            </span>
          </div>
          {scanBars.length ? (
            <>
              <ColumnChart bars={scanBars} label="New trends found per scan" />
              <details className="tableview">
                <summary>Show as table</summary>
                <table className="t">
                  <tbody>
                    {scans
                      .slice()
                      .reverse()
                      .map((h) => (
                        <tr key={h.at}>
                          <td>{fmtDate(h.at)}</td>
                          <td className="num">{h.matched} new</td>
                          <td className="num">{h.hot} hot</td>
                        </tr>
                      ))}
                  </tbody>
                </table>
              </details>
            </>
          ) : (
            <div className="empty">No scans yet.</div>
          )}
        </section>

        <section className="card">
          <div className="card-head">
            <div>
              <h2>New trends by service</h2>
              <span className="hint">Last 3 days, waiting to be used</span>
            </div>
            <span className="ico-badge">
              <IconTrend />
            </span>
          </div>
          <BarList rows={perService} />
          <div className="svc-mini">
            {SERVICES.map((svc) => {
              const sc = byService.get(svc.slug);
              const d = drafts[svc.slug];
              return (
                <div key={svc.slug}>
                  <b className="svc-name">{svc.name}</b>
                  <span className="small muted">
                    Last scan: {sc?.matched ?? 0} new{sc?.hot ? ` · ${sc.hot} hot` : ""} · +{sc?.keywords.added ?? 0} keywords
                  </span>
                  {d?.status === "drafted" && d.postId ? (
                    <Link href={`/posts/${d.postId}`} className="last" title={d.title}>
                      Drafted: {d.title}
                    </Link>
                  ) : (
                    <span className="last faint" title={d?.reason}>
                      {d ? (d.status === "failed" ? "Last auto-draft failed" : "No new draft (daily limit)") : "No auto-draft yet"}
                    </span>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      </div>

      {/* ---------- Search + pipeline ---------- */}
      <div className="grid two">
        <Suspense fallback={<CardSkeleton title="Search clicks" />}>
          <SearchCard />
        </Suspense>

        <section className="card">
          <div className="card-head">
            <div>
              <h2>Content pipeline</h2>
              <span className="hint">Every post, from brief to published</span>
            </div>
            <Link href="/posts" className="small">
              All posts →
            </Link>
          </div>
          <BarList rows={pipeline} />
          <div className="needs">
            <span className="mini-head">Needs you</span>
            {attention.length ? (
              attention.slice(0, 4).map((p) => (
                <div key={p.id} className="nrow">
                  <Link href={`/posts/${p.id}`} title={p.title ?? p.topic}>
                    {p.title ?? p.topic}
                  </Link>
                  <span className="row" style={{ flexWrap: "nowrap", gap: 6 }}>
                    <KindBadge kind={p.kind} />
                    <StatusBadge status={p.status} />
                  </span>
                </div>
              ))
            ) : (
              <span className="faint small">Nothing waiting for you.</span>
            )}
          </div>
        </section>
      </div>

      {/* ---------- Status row ---------- */}
      <div className="grid three">
        <section className="card">
          <div className="card-head">
            <h2>Free quotas</h2>
            <span className="ico-badge">
              <IconGauge />
            </span>
          </div>
          <Meter label="Gemini writing today" used={usage.write} limit={env.geminiDailyLimit} note={`${auto.reserveCalls} kept for the team`} />
          <Meter label="Gemini quick checks today" used={usage.fast} limit={env.geminiScanChecksPerDay} />
          <Meter label="Gemini image checks today" used={usage.image ?? 0} limit={env.geminiImageChecksPerDay} note="Flash-Lite only, after the drafts" />
          {env.serpApiKey ? <Meter label="SerpApi this month" used={serp.used} limit={serp.limit} /> : <span className="faint small">SerpApi key not added</span>}
          <span className="faint small">Gemini resets daily at 13:00 PKT.</span>
        </section>

        <section className="card">
          <div className="card-head">
            <h2>Connections</h2>
            <span className="ico-badge">
              <IconPlug />
            </span>
          </div>
          <div className="conn">
            {keyStatus().map((k) => (
              <span key={k.key} className="conn-row">
                <i className={`dot ${k.set ? "pass" : k.required ? "fail" : "warn"}`} />
                {k.label}
                <b>{k.set ? "On" : k.required ? "Missing" : "Later"}</b>
              </span>
            ))}
            <span className="conn-row">
              <i className={`dot ${ready.ready ? "pass" : "warn"}`} />
              Company details
              <b>{ready.ready ? "Complete" : `${ready.missing} missing`}</b>
            </span>
          </div>
        </section>

        <section className="card">
          <div className="card-head">
            <h2>Audience clock</h2>
            <span className="ico-badge">
              <IconGlobe />
            </span>
          </div>
          <div className="clock-list">
            {AUDIENCES.map((a) => (
              <div key={a.id}>
                <span>{a.name}</span>
                <b>{localNow(a, new Date(now))}</b>
                <span className="faint" title="Next publishing slot for planned posts">
                  <IconClock size={12} /> {slotLabel(a, nextSlot(a, new Date(now)))}
                </span>
              </div>
            ))}
          </div>
        </section>
      </div>
    </>
  );
}

/* ------------------------------ pieces ------------------------------ */

function Meter({ label, used, limit, note }: { label: string; used: number; limit: number; note?: string }) {
  const pct = Math.min(100, (used / Math.max(1, limit)) * 100);
  return (
    <div className="meter">
      <div className="row between small">
        <span>{label}</span>
        <span className="mono">
          {used} / {limit}
        </span>
      </div>
      <div className={`bar ${pct >= 85 ? "high" : ""}`}>
        <i style={{ width: `${pct}%` }} />
      </div>
      {note ? <span className="faint small">{note}</span> : null}
    </div>
  );
}

function TileSkeleton({ label }: { label: string }) {
  return (
    <div className="card tile">
      <div className="tile-top">
        <span className="lbl">{label}</span>
        <span className="ico">
          <IconSearch />
        </span>
      </div>
      <span className="val faint">…</span>
      <div className="foot">
        <span>Loading Search Console</span>
      </div>
    </div>
  );
}

function CardSkeleton({ title }: { title: string }) {
  return (
    <section className="card">
      <h2>{title}</h2>
      <div className="loading">Loading Search Console…</div>
    </section>
  );
}

async function ClicksTile() {
  const st = await searchTrend();
  return (
    <div className="card tile">
      <div className="tile-top">
        <Link href="/analytics" className="lbl">Search clicks · last 7 days</Link>
        <span className="ico">
          <IconSearch />
        </span>
      </div>
      <span className="val">
        {st ? st.last7.clicks.toLocaleString("en-US") : "—"}
        {st ? <Delta now={st.last7.clicks} before={st.prev7.clicks} /> : null}
      </span>
      <div className="foot">
        <span>{st ? "vs the week before" : "Connect Search Console"}</span>
        {st ? <Sparkline points={st.days.map((d) => ({ label: `${dayLabel.format(new Date(d.date))} · ${d.clicks} clicks`, value: d.clicks }))} kind="number" label="Search clicks per day, last 28 days" /> : null}
      </div>
    </div>
  );
}

async function SearchCard() {
  const st = await searchTrend();
  if (!st) {
    return (
      <section className="card">
        <h2>Search clicks</h2>
        <div className="empty">Connect Google Search Console (Settings → Connections) to see clicks and rankings here.</div>
      </section>
    );
  }
  const points: ChartPoint[] = st.days.map((d) => ({ label: `${dayLabel.format(new Date(d.date))} · ${d.impressions.toLocaleString("en-US")} impressions`, tick: dayTick.format(new Date(d.date)), value: d.clicks }));
  const pos = st.last7.position;
  const prevPos = st.prev7.position;
  return (
    <section className="card">
      <div className="card-head">
        <div>
          <h2>Search clicks</h2>
          <span className="hint">devvibe.com on Google · last 28 days</span>
        </div>
        <Link href="/analytics" className="small">
          Analytics →
        </Link>
      </div>
      <AreaChart points={points} height={190} label="Google search clicks per day, last 28 days" />
      <div className="mini-stats">
        <div>
          <span>Impressions · 7d</span>
          <b>
            {st.last7.impressions.toLocaleString("en-US")}
            <Delta now={st.last7.impressions} before={st.prev7.impressions} />
          </b>
        </div>
        <div>
          <span>Click rate · 7d</span>
          <b>{st.last7.ctr}%</b>
        </div>
        <div>
          <span>Avg position · 7d</span>
          <b>
            {pos ?? "—"}
            {pos !== null && prevPos !== null && pos !== prevPos ? (
              <span className={`delta ${pos < prevPos ? "good" : "bad"}`}>
                {pos < prevPos ? "▲" : "▼"} {Math.abs(Math.round((pos - prevPos) * 10) / 10)}
              </span>
            ) : null}
          </b>
        </div>
      </div>
      <details className="tableview">
        <summary>Show as table</summary>
        <table className="t">
          <tbody>
            {st.days
              .slice()
              .reverse()
              .map((d) => (
                <tr key={d.date}>
                  <td>{dayLabel.format(new Date(d.date))}</td>
                  <td className="num">{d.clicks} clicks</td>
                  <td className="num">{d.impressions.toLocaleString("en-US")} impr.</td>
                  <td className="num">{d.position ?? "—"} pos.</td>
                </tr>
              ))}
          </tbody>
        </table>
      </details>
    </section>
  );
}
