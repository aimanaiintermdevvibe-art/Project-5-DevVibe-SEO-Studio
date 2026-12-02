import "server-only";
import { AUDIENCES, audienceForCountry, getAudience, type AudienceId } from "@/lib/audiences";
import { SERVICES, targetLabel } from "@/lib/taxonomy";
import { getSetting, logEvent, store } from "@/lib/db";
import { env } from "@/lib/env";
import { generateJson, getUsage } from "@/lib/gemini";
import { matchText } from "@/lib/scoring";
import { siteIndex } from "@/lib/site";
import { ALPHA3, gscEnabled, gscQuery, type GscRow } from "@/lib/gsc";
import { googleSearch, serpEnabled, serpUsage } from "@/lib/sources/serpapi";
import { getCompany, rangeValue } from "@/lib/settings";
import { getLearning, saveLearning, sourceIndex, targetIndex, type LearnedStat, type Learning, type SourceStat } from "@/lib/learning";
import { rescoreKeywords, upsertKeywords, type KeywordInput } from "@/lib/keywords";
import { notify } from "@/lib/notify";
import { latestCrawl } from "@/lib/crawler";
import type { ScanStats } from "@/lib/scan";
import type { EventRow, LeadRow, PostRow, TrendRow } from "@/lib/db/types";

/**
 * Weekly analytics (every Monday, after the site check). It:
 * 1. saves every blog in one library: posts made by the tool AND the older posts on devvibe.com,
 * 2. measures them: Search Console clicks, impressions, CTR and position (or SerpApi rank checks without it),
 *    plus leads logged by the team with their budget range,
 * 3. flags blogs to refresh, retire or watch, and lists "quick win" searches (position 8-20),
 * 4. compares tool posts with the other posts (the plan's "SEO team test"),
 * 5. learns: rebuilds the track record per service/sub-service and per trend source, writes lessons
 *    for the AI writer, adds Search Console queries to the keyword bank and re-scores it.
 */

export type BlogFlag = "rising" | "declining" | "refresh" | "retire" | "new";

export type BlogStat = {
  url: string;
  title: string;
  origin: "tool" | "site";
  postId?: string;
  service?: string;
  sub?: string | null;
  audience?: AudienceId;
  published?: string;
  week: { clicks: number; impressions: number; position: number | null };
  prev: { clicks: number; impressions: number };
  month: { clicks: number; impressions: number; ctr: number; position: number | null };
  topQueries: { query: string; clicks: number; impressions: number; position: number }[];
  rank?: { keyword: string; position: number | null; country: string };
  leads: number;
  leadRanges: Record<string, number>;
  flags: BlogFlag[];
  why: string[];
};

export type Cohort = { blogs: number; clicks: number; impressions: number; position: number | null; leads: number; clicksPerBlog: number; leadsPerBlog: number };

export type TargetReport = Omit<LearnedStat, "note"> & { service: string; sub: string | null; allBlogs: number; note: string };

export type WeeklyReport = {
  id: string;
  created_at: string;
  ms: number;
  range: { week: [string, string]; prev: [string, string]; month: [string, string] };
  data: { gsc: boolean; gscError?: string; serp: boolean; rankChecks: number; leadsTracked: boolean };
  totals: {
    clicks: number;
    impressions: number;
    prevClicks: number;
    prevImpressions: number;
    ctr: number;
    position: number | null;
    leadsWeek: number;
    leadsAll: number;
    leadsByRange: Record<string, number>;
    blogs: number;
    toolBlogs: number;
  };
  pipeline: {
    trendsFound: number;
    created: number;
    autoDrafted: number;
    submitted: number;
    approved: number;
    changes: number;
    published: number;
    dismissed: number;
    avgQuality: number | null;
    approvalRate: number | null;
  };
  targets: TargetReport[];
  audiences: { id: string; name: string; clicks: number; impressions: number; leads: number }[];
  teamTest: { tool: Cohort; site: Cohort; verdict: string };
  quickWins: { query: string; page: string; impressions: number; clicks: number; position: number; target?: string }[];
  blogs: BlogStat[];
  learned: { lessons: string[]; topicInsights: string[]; changes: string[]; model?: string; error?: string; keywordsAdded: number };
};

/* ------------------------------ helpers ------------------------------ */

const day = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (d: Date, n: number) => new Date(d.getTime() + n * 86400000);
export const normUrl = (u: string) =>
  u
    .toLowerCase()
    .replace(/^https?:\/\/(www\.)?/, "")
    .split(/[?#]/)[0]
    .replace(/\/$/, "");

export function isoWeek(date: Date): string {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const week = Math.ceil(((d.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(week).padStart(2, "0")}`;
}

const ageDays = (iso?: string) => (iso ? (Date.now() - Date.parse(iso)) / 86400000 : Infinity);

function wasApproved(p: PostRow): boolean {
  return p.status === "approved" || p.status === "published" || p.history.some((h) => h.action === "Approved");
}

function sentences(md: string): string[] {
  return md
    .split(/\n+/)
    .flatMap((l) => l.replace(/^#+\s*|^[-*>]\s*|\*\*/g, "").split(/(?<=[.!?])\s+/))
    .map((x) => x.trim())
    .filter((x) => x.split(" ").length >= 5 && !/^\[\[/.test(x));
}

/** What people changed in an AI draft before it was approved (sentence level). */
function humanEdits(p: PostRow): { removed: string[]; added: string[] } | null {
  if (!p.ai_draft_md || !p.draft_md || p.ai_draft_md === p.draft_md) return null;
  const a = sentences(p.ai_draft_md);
  const b = sentences(p.draft_md);
  const as = new Set(a);
  const bs = new Set(b);
  const cut = (x: string) => x.slice(0, 220);
  return { removed: a.filter((x) => !bs.has(x)).slice(0, 12).map(cut), added: b.filter((x) => !as.has(x)).slice(0, 12).map(cut) };
}

function cohort(list: BlogStat[]): Cohort {
  const clicks = list.reduce((s, b) => s + b.month.clicks, 0);
  const impressions = list.reduce((s, b) => s + b.month.impressions, 0);
  const weighted = list.filter((b) => b.month.position !== null && b.month.impressions > 0);
  const wi = weighted.reduce((s, b) => s + b.month.impressions, 0);
  const position = wi ? weighted.reduce((s, b) => s + (b.month.position ?? 0) * b.month.impressions, 0) / wi : null;
  const leads = list.reduce((s, b) => s + b.leads, 0);
  return {
    blogs: list.length,
    clicks,
    impressions,
    position: position === null ? null : Math.round(position * 10) / 10,
    leads,
    clicksPerBlog: list.length ? Math.round((clicks / list.length) * 10) / 10 : 0,
    leadsPerBlog: list.length ? Math.round((leads / list.length) * 100) / 100 : 0,
  };
}

/* ------------------------------ the weekly job ------------------------------ */

const globalAnalytics = globalThis as unknown as { __analyticsRunning?: boolean };

export function analyticsRunning(): boolean {
  return !!globalAnalytics.__analyticsRunning;
}

export async function runWeeklyAnalytics(trigger = "cron"): Promise<WeeklyReport> {
  if (globalAnalytics.__analyticsRunning) throw new Error("The weekly analytics are already running.");
  globalAnalytics.__analyticsRunning = true;
  const started = Date.now();
  try {
    const s = store();
    const now = new Date();
    const end = addDays(now, -3); // Search Console data is final after ~2-3 days
    const range: WeeklyReport["range"] = {
      week: [day(addDays(end, -6)), day(end)],
      prev: [day(addDays(end, -13)), day(addDays(end, -7))],
      month: [day(addDays(end, -27)), day(end)],
    };
    const weekAgo = addDays(now, -7).toISOString();
    const [posts, pages, leads, company, before, crawl, events, dismissed, scans] = await Promise.all([
      s.list<PostRow>("posts", { limit: 1000 }),
      siteIndex().catch(() => []),
      s.list<LeadRow>("leads", { order: ["created_at", "desc"], limit: 1000 }),
      getCompany(),
      getLearning(),
      latestCrawl().catch(() => null),
      s.list<EventRow>("events", { gte: ["created_at", weekAgo], order: ["created_at", "desc"], limit: 1000 }),
      s.list<TrendRow>("trends", { eq: { status: "dismissed" }, limit: 1000 }),
      getSetting<ScanStats[]>("scan:history", []),
    ]);
    const leadsTracked = leads.length > 0;

    /* 1. One library of every blog. */
    const zero = () => ({
      week: { clicks: 0, impressions: 0, position: null },
      prev: { clicks: 0, impressions: 0 },
      month: { clicks: 0, impressions: 0, ctr: 0, position: null },
      topQueries: [],
      leads: 0,
      leadRanges: {},
      flags: [],
      why: [],
    });
    const blogs = new Map<string, BlogStat>();
    for (const p of posts.filter((x) => x.status === "published" && x.published_url)) {
      blogs.set(normUrl(p.published_url!), {
        url: p.published_url!,
        title: p.title ?? p.topic,
        origin: "tool",
        postId: p.id,
        service: p.service,
        sub: p.sub_service,
        audience: p.audience,
        published: p.published_at,
        ...zero(),
      });
    }
    for (const pg of pages.filter((x) => x.type === "post")) {
      const key = normUrl(pg.url);
      if (blogs.has(key)) continue;
      const m = matchText(`${pg.title} ${pg.url.replace(/[-/]/g, " ")}`);
      const fits = m && m.fit >= 40;
      blogs.set(key, { url: pg.url, title: pg.title, origin: "site", service: fits ? m.service : undefined, sub: fits ? m.sub : undefined, published: pg.lastmod, ...zero() });
    }

    /* 2. Search Console. */
    let gsc = false;
    let gscError: string | undefined;
    let pageWeek: GscRow[] = [];
    let pagePrev: GscRow[] = [];
    let pageMonth: GscRow[] = [];
    let pageQuery: GscRow[] = [];
    let queryCountry: GscRow[] = [];
    let countryWeek: GscRow[] = [];
    if (gscEnabled()) {
      try {
        [pageWeek, pagePrev, pageMonth, pageQuery, queryCountry, countryWeek] = await Promise.all([
          gscQuery({ startDate: range.week[0], endDate: range.week[1], dimensions: ["page"], rowLimit: 2000 }),
          gscQuery({ startDate: range.prev[0], endDate: range.prev[1], dimensions: ["page"], rowLimit: 2000 }),
          gscQuery({ startDate: range.month[0], endDate: range.month[1], dimensions: ["page"], rowLimit: 2000 }),
          gscQuery({ startDate: range.month[0], endDate: range.month[1], dimensions: ["page", "query"], rowLimit: 5000 }),
          gscQuery({ startDate: range.month[0], endDate: range.month[1], dimensions: ["query", "country"], rowLimit: 5000 }),
          gscQuery({ startDate: range.week[0], endDate: range.week[1], dimensions: ["country"], rowLimit: 250 }),
        ]);
        gsc = true;
      } catch (err) {
        gscError = err instanceof Error ? err.message : String(err);
      }
    }
    const each = (rows: GscRow[], fn: (b: BlogStat, r: GscRow) => void) => {
      for (const r of rows) {
        const b = blogs.get(normUrl(r.keys[0]));
        if (b) fn(b, r);
      }
    };
    each(pageWeek, (b, r) => (b.week = { clicks: r.clicks, impressions: r.impressions, position: r.position }));
    each(pagePrev, (b, r) => (b.prev = { clicks: r.clicks, impressions: r.impressions }));
    each(pageMonth, (b, r) => (b.month = { clicks: r.clicks, impressions: r.impressions, ctr: r.ctr, position: r.position }));
    each(pageQuery, (b, r) => b.topQueries.push({ query: r.keys[1], clicks: r.clicks, impressions: r.impressions, position: r.position }));
    for (const b of blogs.values()) b.topQueries = b.topQueries.sort((x, y) => y.clicks - x.clicks || y.impressions - x.impressions).slice(0, 5);

    /* 3. Without Search Console: check where tool posts rank (SerpApi, cached 7 days, max 10 a week). */
    let rankChecks = 0;
    if (!gsc && serpEnabled()) {
      const usage = await serpUsage();
      const budget = Math.max(0, Math.min(10, Math.floor(usage.limit * 0.7) - usage.used));
      for (const b of [...blogs.values()].filter((x) => x.origin === "tool").slice(0, budget)) {
        const p = posts.find((x) => x.id === b.postId);
        const country = getAudience(p?.audience)?.countries[0].code ?? "US";
        if (!p?.primary_keyword) continue;
        try {
          const r = await googleSearch(p.primary_keyword, country);
          const hit = r.organic.find((o) => o.domain.endsWith("devvibe.com") && normUrl(o.link) === normUrl(b.url)) ?? r.organic.find((o) => o.domain.endsWith("devvibe.com"));
          b.rank = { keyword: p.primary_keyword, position: hit?.position ?? null, country };
          rankChecks++;
        } catch {
          break;
        }
      }
    }

    /* 4. Leads, tagged by post and budget range. */
    const byPost = new Map([...blogs.values()].filter((b) => b.postId).map((b) => [b.postId!, b]));
    const leadsByRange: Record<string, number> = {};
    for (const l of leads) {
      leadsByRange[l.range] = (leadsByRange[l.range] ?? 0) + 1;
      const b = (l.post_id ? byPost.get(l.post_id) : undefined) ?? (l.url ? blogs.get(normUrl(l.url)) : undefined);
      if (!b) continue;
      b.leads++;
      b.leadRanges[l.range] = (b.leadRanges[l.range] ?? 0) + 1;
    }

    /* 5. Flags: what to refresh, retire or watch. */
    const offTopic = new Set((crawl?.pages ?? []).filter((p) => p.issues.some((i) => i.startsWith("Off-topic"))).map((p) => normUrl(p.url)));
    for (const b of blogs.values()) {
      const add = (f: BlogFlag, why?: string) => {
        if (!b.flags.includes(f)) b.flags.push(f);
        if (why) b.why.push(why);
      };
      if (ageDays(b.published) < 14) add("new", "Live for less than 2 weeks: too early to judge.");
      if (gsc) {
        if (b.week.clicks >= 5 && b.week.clicks >= 1.5 * Math.max(1, b.prev.clicks)) add("rising", `Clicks up from ${b.prev.clicks} to ${b.week.clicks} this week.`);
        if (b.prev.clicks >= 10 && b.week.clicks <= 0.6 * b.prev.clicks) {
          add("declining", `Clicks fell from ${b.prev.clicks} to ${b.week.clicks}.`);
          add("refresh");
        }
        const pos = b.month.position;
        if (pos !== null && pos >= 8 && pos <= 20 && b.month.impressions >= 50)
          add("refresh", `Position ${pos.toFixed(1)} with ${b.month.impressions} impressions: an update can reach the top of page 1.`);
        if (ageDays(b.published) > 90 && b.month.impressions < 10 && !b.leads && !b.flags.includes("new"))
          add("retire", "Almost no search visibility after 90+ days: merge into a stronger post, redirect or noindex.");
      }
      if (offTopic.has(normUrl(b.url))) add("retire", "Off-topic: does not lead to a DevVibe service.");
    }

    /* 6. Totals and audiences. */
    const sum = (rows: GscRow[], k: "clicks" | "impressions") => rows.reduce((a, r) => a + r[k], 0);
    const wImpr = sum(pageWeek, "impressions");
    const totals: WeeklyReport["totals"] = {
      clicks: sum(pageWeek, "clicks"),
      impressions: wImpr,
      prevClicks: sum(pagePrev, "clicks"),
      prevImpressions: sum(pagePrev, "impressions"),
      ctr: wImpr ? Math.round((sum(pageWeek, "clicks") / wImpr) * 1000) / 10 : 0,
      position: wImpr ? Math.round((pageWeek.reduce((a, r) => a + r.position * r.impressions, 0) / wImpr) * 10) / 10 : null,
      leadsWeek: leads.filter((l) => l.created_at >= weekAgo).length,
      leadsAll: leads.length,
      leadsByRange,
      blogs: blogs.size,
      toolBlogs: [...blogs.values()].filter((b) => b.origin === "tool").length,
    };
    const audienceRows = new Map<string, { id: string; name: string; clicks: number; impressions: number; leads: number }>(
      [...AUDIENCES.map((a) => [a.id, { id: a.id, name: a.name, clicks: 0, impressions: 0, leads: 0 }] as const), ["other", { id: "other", name: "Other countries", clicks: 0, impressions: 0, leads: 0 }] as const],
    );
    for (const r of countryWeek) {
      const code = ALPHA3[r.keys[0]];
      const row = audienceRows.get((code && audienceForCountry(code)?.id) || "other")!;
      row.clicks += r.clicks;
      row.impressions += r.impressions;
    }
    for (const l of leads.filter((x) => x.created_at >= weekAgo)) audienceRows.get(l.audience ?? "other")!.leads++;

    /* 7. Quick wins and Search Console keywords for the bank. */
    const quickWins = pageQuery
      .filter((r) => r.position >= 8 && r.position <= 20 && r.impressions >= 20)
      .sort((a, b) => b.impressions - a.impressions)
      .slice(0, 30)
      .map((r) => {
        const m = matchText(r.keys[1]);
        return { query: r.keys[1], page: r.keys[0], impressions: r.impressions, clicks: r.clicks, position: Math.round(r.position * 10) / 10, target: m && m.fit >= 45 ? targetLabel(m.service, m.sub) : undefined };
      });
    const bestPage = new Map<string, string>();
    for (const r of [...pageQuery].sort((a, b) => b.impressions - a.impressions)) if (!bestPage.has(r.keys[1])) bestPage.set(r.keys[1], r.keys[0]);
    const kwInputs: KeywordInput[] = queryCountry
      .filter((r) => r.impressions >= 5)
      .map((r) => {
        const code = ALPHA3[r.keys[1]];
        const audience = (code && audienceForCountry(code)?.id) || "us";
        return { keyword: r.keys[0], audience, source: "search-console" as const, gsc: { clicks: r.clicks, impressions: r.impressions, position: Math.round(r.position * 10) / 10, page: bestPage.get(r.keys[0]), at: now.toISOString() } };
      });

    /* 8. Pipeline this week (what the team and the loop did). */
    const count = (t: string) => events.filter((e) => e.type === t).length;
    const approvedW = count("post.approved");
    const changesW = count("post.changes_requested");
    const submittedPosts = posts.filter((p) => p.review?.submitted_at && p.review.submitted_at >= weekAgo && p.quality);
    const pipeline: WeeklyReport["pipeline"] = {
      trendsFound: scans.filter((x) => x.at >= weekAgo).reduce((a, x) => a + x.matched, 0),
      created: count("post.created"),
      autoDrafted: count("autodraft.drafted"),
      submitted: count("post.submitted"),
      approved: approvedW,
      changes: changesW,
      published: count("post.published"),
      dismissed: count("trend.dismissed"),
      avgQuality: submittedPosts.length ? Math.round(submittedPosts.reduce((a, p) => a + (p.quality?.score ?? 0), 0) / submittedPosts.length) : null,
      approvalRate: approvedW + changesW ? Math.round((100 * approvedW) / (approvedW + changesW)) : null,
    };

    /* 9. Learning: track record per service and sub-service. */
    type Acc = Omit<LearnedStat, "index" | "confidence" | "note"> & { posSum: number; posImpr: number; values: number[]; allBlogs: number; service: string; sub: string | null };
    const acc = new Map<string, Acc>();
    const target = (service: string, sub: string | null) => {
      const keys: [string, string | null][] = [[service, null]];
      if (sub) keys.push([service, sub]);
      return keys.map(([sv, sb]) => {
        const key = sb ? `${sv}/${sb}` : sv;
        let a = acc.get(key);
        if (!a) {
          a = { key, label: targetLabel(sv, sb), service: sv, sub: sb, posts: 0, approved: 0, changes: 0, archived: 0, blogs: 0, allBlogs: 0, clicks: 0, impressions: 0, position: null, leads: 0, leadValue: null, posSum: 0, posImpr: 0, values: [] };
          acc.set(key, a);
        }
        return a;
      });
    };
    for (const svc of SERVICES) target(svc.slug, null);
    for (const p of posts) {
      for (const a of target(p.service, p.sub_service)) {
        a.posts++;
        if (wasApproved(p)) a.approved++;
        a.changes += p.history.filter((h) => h.action === "Changes requested").length;
        if (p.status === "archived" && p.draft_md) a.archived++;
      }
    }
    for (const b of blogs.values()) {
      if (!b.service) continue;
      for (const a of target(b.service, b.sub ?? null)) {
        a.allBlogs++;
        if (!gsc) continue;
        a.blogs++;
        a.clicks += b.month.clicks;
        a.impressions += b.month.impressions;
        if (b.month.position !== null && b.month.impressions) {
          a.posSum += b.month.position * b.month.impressions;
          a.posImpr += b.month.impressions;
        }
      }
    }
    for (const l of leads) {
      const p = l.post_id ? posts.find((x) => x.id === l.post_id) : undefined;
      const service = l.service ?? p?.service;
      if (!service) continue;
      for (const a of target(service, l.sub ?? p?.sub_service ?? null)) {
        a.leads++;
        const v = rangeValue(company.budgetRanges, l.range);
        if (v !== null) a.values.push(v);
      }
    }
    const targets: TargetReport[] = [];
    const learnedTargets: Learning["targets"] = {};
    for (const a of acc.values()) {
      const position = a.posImpr ? Math.round((a.posSum / a.posImpr) * 10) / 10 : null;
      const leadValue = a.values.length ? Math.round(a.values.reduce((x, y) => x + y, 0) / a.values.length) : null;
      const stat = { key: a.key, label: a.label, posts: a.posts, approved: a.approved, changes: a.changes, archived: a.archived, blogs: a.blogs, clicks: a.clicks, impressions: a.impressions, position, leads: a.leads, leadValue };
      const idx = targetIndex(stat, { measured: gsc, leadsTracked });
      learnedTargets[a.key] = { ...stat, ...idx };
      targets.push({ ...stat, ...idx, service: a.service, sub: a.sub, allBlogs: a.allBlogs });
    }
    targets.sort((x, y) => x.key.localeCompare(y.key));

    /* Track record per trend source (do people approve posts from it?). */
    const sources: Learning["sources"] = {};
    const srcAcc: Record<string, Omit<SourceStat, "index" | "confidence">> = {};
    for (const p of posts) {
      const t = p.source?.type ?? "manual";
      const a = (srcAcc[t] ??= { posts: 0, approved: 0, published: 0, archived: 0, dismissed: 0 });
      a.posts++;
      if (wasApproved(p)) a.approved++;
      if (p.status === "published") a.published++;
      if (p.status === "archived" && p.draft_md) a.archived++;
    }
    for (const t of dismissed) (srcAcc[t.source] ??= { posts: 0, approved: 0, published: 0, archived: 0, dismissed: 0 }).dismissed++;
    for (const [k, v] of Object.entries(srcAcc)) sources[k] = { ...v, ...sourceIndex(v) };

    const changes = Object.values(learnedTargets)
      .filter((t) => t.confidence > 0)
      .map((t) => ({ t, delta: t.index - (before.targets[t.key]?.confidence ? before.targets[t.key].index : 50) }))
      .filter((x) => Math.abs(x.delta) >= 3)
      .sort((a, b) => Math.abs(b.delta) - Math.abs(a.delta))
      .slice(0, 8)
      .map(({ t, delta }) => `${t.label}: track record ${delta > 0 ? "up" : "down"} to ${t.index} (${t.note})`);

    /* 10. Lessons for the AI writer (1 Gemini call, only when there is evidence). */
    const learned: WeeklyReport["learned"] = { lessons: before.lessons, topicInsights: before.topicInsights, changes, model: before.lessonsModel, keywordsAdded: 0 };
    const monthAgo = addDays(now, -30).toISOString();
    const notes = posts.flatMap((p) => p.history.filter((h) => h.action === "Changes requested" && h.at >= monthAgo && h.note).map((h) => `"${p.title ?? p.topic}": ${h.note}`)).slice(0, 15);
    const edits = posts
      .filter((p) => wasApproved(p) && p.updated_at >= monthAgo)
      .map((p) => ({ p, e: humanEdits(p) }))
      .filter((x) => x.e && (x.e.removed.length || x.e.added.length))
      .slice(0, 4);
    const all = [...blogs.values()];
    const best = gsc ? [...all].sort((a, b) => b.month.clicks - a.month.clicks).slice(0, 5) : [];
    const weak = gsc ? all.filter((b) => b.origin === "tool" && ageDays(b.published) > 28).sort((a, b) => a.month.impressions - b.month.impressions).slice(0, 5) : [];
    const withLeads = all.filter((b) => b.leads).slice(0, 8);
    const evidence = notes.length + edits.length + best.length + withLeads.length;
    if (evidence && env.geminiKey) {
      const usage = await getUsage();
      if (usage.write < env.geminiDailyLimit - 2) {
        try {
          const { data, model } = await generateJson<{ lessons: string[]; topic_insights: string[] }>({
            purpose: "write",
            temperature: 0.3,
            schema: { type: "object", properties: { lessons: { type: "array", items: { type: "string" } }, topic_insights: { type: "array", items: { type: "string" } } }, required: ["lessons", "topic_insights"] },
            system: "You are the editor-in-chief of a B2B software company's blog. You turn evidence into short, specific rules for the AI writer. Only conclusions the evidence supports.",
            prompt: [
              notes.length ? `APPROVERS ASKED FOR CHANGES:\n${notes.map((n) => `- ${n}`).join("\n")}` : "",
              edits.length
                ? `WHAT PEOPLE CHANGED IN AI DRAFTS BEFORE APPROVAL:\n${edits
                    .map(({ p, e }) => `Post "${p.title ?? p.topic}"\n  removed: ${e!.removed.map((x) => `"${x}"`).join(" | ") || "-"}\n  added: ${e!.added.map((x) => `"${x}"`).join(" | ") || "-"}`)
                    .join("\n")}`
                : "",
              best.length ? `BEST BLOGS (28 days):\n${best.map((b) => `- "${b.title}" (${b.origin}): ${b.month.clicks} clicks, position ${b.month.position?.toFixed(1) ?? "?"}, top search "${b.topQueries[0]?.query ?? "-"}"`).join("\n")}` : "",
              weak.length ? `WEAKEST TOOL BLOGS (live 4+ weeks):\n${weak.map((b) => `- "${b.title}": ${b.month.impressions} impressions, ${b.month.clicks} clicks`).join("\n")}` : "",
              withLeads.length ? `BLOGS THAT BROUGHT LEADS:\n${withLeads.map((b) => `- "${b.title}": ${b.leads} lead(s), budget ${Object.keys(b.leadRanges).join(", ")}`).join("\n")}` : "",
              `PREVIOUS LESSONS (keep the ones still supported):\n${before.lessons.map((l) => `- ${l}`).join("\n") || "none"}`,
              "Return up to 8 lessons (how to write and structure posts) and up to 5 topic_insights (which services, topics, angles or budgets work). Each under 25 words, concrete, no generic advice.",
            ]
              .filter(Boolean)
              .join("\n\n"),
          });
          learned.lessons = (data.lessons ?? []).map((x) => x.trim()).filter(Boolean).slice(0, 8);
          learned.topicInsights = (data.topic_insights ?? []).map((x) => x.trim()).filter(Boolean).slice(0, 5);
          learned.model = model;
        } catch (err) {
          learned.error = err instanceof Error ? err.message.slice(0, 200) : String(err);
        }
      } else learned.error = "Skipped: today's AI writing budget is almost used.";
    }

    const learning: Learning = {
      ...before,
      updated_at: now.toISOString(),
      week: isoWeek(now),
      targets: learnedTargets,
      sources,
      lessons: learned.lessons,
      topicInsights: learned.topicInsights,
      lessonsModel: learned.model,
      lessonsAt: learned.model !== before.lessonsModel || learned.lessons !== before.lessons ? now.toISOString() : before.lessonsAt,
    };
    await saveLearning(learning);

    /* 11. Keyword bank: add Search Console queries, then re-score everything with what was learned. */
    if (kwInputs.length) learned.keywordsAdded = (await upsertKeywords(kwInputs, learning).catch(() => ({ added: 0 }))).added;
    await rescoreKeywords(learning).catch(() => 0);

    const tool = all.filter((b) => b.origin === "tool");
    const site = all.filter((b) => b.origin === "site");
    const toolC = cohort(tool);
    const siteC = cohort(site);
    const verdict =
      toolC.blogs < 3
        ? `Too early: ${toolC.blogs} tool post(s) are live. The comparison means something once 3+ tool posts have been live for 4+ weeks.`
        : !gsc && !leadsTracked
          ? "Connect Search Console and log leads to compare tool posts with the other posts."
          : `Per post, tool blogs get ${siteC.clicksPerBlog ? (toolC.clicksPerBlog / siteC.clicksPerBlog).toFixed(1) : "∞"}× the clicks and ${
              siteC.leadsPerBlog ? (toolC.leadsPerBlog / siteC.leadsPerBlog).toFixed(1) : toolC.leadsPerBlog ? "∞" : "0"
            }× the leads of the other blog posts. Adopt the tool if more of its posts become leads.`;

    const report: WeeklyReport = {
      id: isoWeek(now),
      created_at: now.toISOString(),
      ms: Date.now() - started,
      range,
      data: { gsc, gscError, serp: serpEnabled(), rankChecks, leadsTracked },
      totals,
      pipeline,
      targets,
      audiences: [...audienceRows.values()],
      teamTest: { tool: toolC, site: siteC, verdict },
      quickWins,
      blogs: all.sort((a, b) => Number(b.origin === "tool") - Number(a.origin === "tool") || b.month.clicks - a.month.clicks || a.title.localeCompare(b.title)),
      learned,
    };
    await s.upsert("analytics", report as unknown as Record<string, unknown> & { id: string });
    const old = await s.list<{ id: string }>("analytics", { order: ["created_at", "desc"], limit: 100 });
    for (const r of old.slice(26)) await s.remove("analytics", r.id);

    const toRefresh = all.filter((b) => b.flags.includes("refresh")).length;
    const change = totals.prevClicks ? Math.round(((totals.clicks - totals.prevClicks) / totals.prevClicks) * 100) : null;
    await notify({
      type: "weekly-report",
      title: `Weekly analytics ready (${report.id})`,
      body: [
        gsc ? `${totals.clicks} clicks${change !== null ? ` (${change >= 0 ? "+" : ""}${change}%)` : ""}, ${totals.impressions} impressions.` : "Search Console not connected yet.",
        `${totals.leadsWeek} lead(s) this week.`,
        toRefresh ? `${toRefresh} blog(s) to refresh.` : "",
        changes.length ? `Learned: ${changes[0]}.` : "",
      ]
        .filter(Boolean)
        .join(" "),
      link: "/analytics",
      tone: "info",
    });
    await logEvent("analytics", { note: `${report.id}: ${blogs.size} blogs, ${totals.leadsWeek} leads`, meta: { trigger } });
    return report;
  } finally {
    globalAnalytics.__analyticsRunning = false;
  }
}

export async function latestReport(): Promise<WeeklyReport | null> {
  const rows = await store().list<WeeklyReport>("analytics", { order: ["created_at", "desc"], limit: 1 });
  return rows[0] ?? null;
}

export async function reportHistory(limit = 8): Promise<Pick<WeeklyReport, "id" | "created_at" | "totals" | "pipeline">[]> {
  const rows = await store().list<WeeklyReport>("analytics", { order: ["created_at", "desc"], limit });
  return rows.map((r) => ({ id: r.id, created_at: r.created_at, totals: r.totals, pipeline: r.pipeline }));
}
