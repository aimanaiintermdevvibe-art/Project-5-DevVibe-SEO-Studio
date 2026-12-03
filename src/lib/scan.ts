import "server-only";
import { AUDIENCES, audienceForCountry, getAudience, type Audience, type AudienceId } from "@/lib/audiences";
import { getSub, SERVICES, targetLabel, type Service } from "@/lib/taxonomy";
import { getSetting, logEvent, newId, setSetting, store } from "@/lib/db";
import { env } from "@/lib/env";
import { buzzCounts, fingerprint, matchText, scoreOpportunity } from "@/lib/scoring";
import { generateJson, getUsage } from "@/lib/gemini";
import { cleanupAlerts, notify, WRITERS } from "@/lib/notify";
import { getLearning, learnedFor, type Learning } from "@/lib/learning";
import { pruneKeywords, researchKeywords } from "@/lib/keywords";
import { runReminders } from "@/lib/reminders";
import { pool } from "@/lib/sources/http";
import { githubRising, googleNews, googleTrends, hackerNews, TECH_FEEDS, techFeed, type RawTrend } from "@/lib/sources";
import type { TrendRow } from "@/lib/db/types";

/**
 * The trend scan, every 2 hours. Every run:
 * 1. reads the shared signals once (Google Trends in 11 countries, Hacker News, GitHub, 17 feeds),
 * 2. loops over every DevVibe service: its own Google News searches per audience and Hacker News searches,
 * 3. keeps only topics that fit a service and its buyers (skipped ones keep their reason),
 * 4. asks Gemini for a second opinion on the best new topics (one batch call),
 * 5. alerts the team in the app about hot trends and due publish slots.
 * Every 12 hours the scan is "full": it also searches Google News per sub-service and runs keyword
 * research (Google Autocomplete per sub-service and country). Keywords change slowly, and doing that
 * every 2 hours would send Google so many requests that it could start blocking the app.
 * Auto-drafting runs right after each scan (see lib/autodraft.ts and the scheduler).
 */

export const SCAN_EVERY_HOURS = 2;
/** Keyword research and sub-service news searches run on the first scan after this many hours. */
export const FULL_SCAN_EVERY_HOURS = 12;
export const HOT_THRESHOLD = 70;
const MIN_FIT = 45;

export type ServiceScan = {
  slug: string;
  name: string;
  read: number;
  matched: number;
  hot: number;
  keywords: { added: number; updated: number; queries: number };
  top?: { id: string; title: string; score: number };
  errors: number;
};

export type ScanStats = {
  at: string;
  trigger: string;
  ms: number;
  seen: number;
  matched: number;
  skipped: number;
  added: number;
  updated: number;
  hot: number;
  aiChecked: number;
  alerts: number;
  run?: number;
  /** Full scan: also keyword research and sub-service news (every 12 hours). */
  full?: boolean;
  services?: ServiceScan[];
  reminders?: number;
  sources: { name: string; items: number; error?: string }[];
};

type Item = RawTrend & { audience: AudienceId };
type Job = { name: string; run: () => Promise<RawTrend[]>; audience?: AudienceId };

/** Strongest terms of a list, as a Google News OR query. */
function orQuery(terms: string[]): string {
  return terms.map((t) => `"${t}"`).join(" OR ");
}

/** Hacker News searches per service (community signals before search peaks). */
const HN_QUERIES: Record<string, string[]> = {
  "ai-native-engineering": ["AI agent", "LLM"],
  "product-engineering": ["SaaS", "MVP"],
  "robotics-connected-systems": ["IoT", "robotics"],
  "enterprise-systems-automation": ["ERP", "workflow automation"],
};

const GITHUB_TOPICS = ["ai-agents", "llm", "rag", "iot", "robotics"];

async function runJobs(jobs: Job[], limit: number, items: Item[], sources: ScanStats["sources"]) {
  await pool(jobs, limit, async (job) => {
    try {
      const got = await job.run();
      sources.push({ name: job.name, items: got.length });
      for (const g of got) {
        // Country sources belong to that audience; global sources (HN, GitHub, feeds) go to the primary US audience.
        const audience = job.audience ?? (g.country ? audienceForCountry(g.country)?.id : undefined) ?? "us";
        items.push({ ...g, audience });
      }
    } catch (err) {
      sources.push({ name: job.name, items: 0, error: err instanceof Error ? err.message.slice(0, 160) : String(err) });
    }
  });
}

/** Signals that are not tied to one service: read once per run. */
function globalJobs(): Job[] {
  const jobs: Job[] = [];
  for (const a of AUDIENCES) for (const c of a.countries) jobs.push({ name: `Google Trends ${c.code}`, run: () => googleTrends(c.code), audience: a.id });
  jobs.push({ name: "Hacker News front page", run: () => hackerNews() });
  for (const t of GITHUB_TOPICS) jobs.push({ name: `GitHub · ${t}`, run: () => githubRising(t) });
  for (const f of TECH_FEEDS) jobs.push({ name: f.label, run: () => techFeed(f) });
  return jobs;
}

/** One service's own searches: Google News per audience and per sub-service, plus Hacker News. */
function serviceJobs(svc: Service, full: boolean): Job[] {
  const jobs: Job[] = [];
  const serviceQuery = orQuery(svc.subs.map((s) => s.terms[0]).slice(0, 6));
  for (const a of AUDIENCES) jobs.push({ name: `Google News ${a.news.gl} · ${svc.name}`, run: () => googleNews(serviceQuery, a, "1d"), audience: a.id });
  // Full scans only: each sub-service in the two primary editions (US and Europe).
  const primary = AUDIENCES.filter((a) => a.tier === "primary");
  for (const sub of full ? svc.subs : []) {
    for (const a of primary) jobs.push({ name: `Google News ${a.news.gl} · ${sub.name}`, run: () => googleNews(orQuery(sub.terms.slice(0, 3)), a, "1d"), audience: a.id });
  }
  for (const q of HN_QUERIES[svc.slug] ?? []) jobs.push({ name: `Hacker News · ${q}`, run: () => hackerNews(q) });
  return jobs;
}

type AiVerdict = { id: string; fits: boolean; sub_service: string; buyer_fit: number; angle: string; reason: string };

/** Optional second opinion from the fast Gemini model, in one batch call. */
async function aiCheck(rows: TrendRow[]): Promise<Map<string, AiVerdict & { model: string }>> {
  const out = new Map<string, AiVerdict & { model: string }>();
  if (!env.geminiKey || !rows.length) return out;
  const usage = await getUsage();
  if (usage.fast >= env.geminiScanChecksPerDay) return out;
  const subs = SERVICES.flatMap((s) => s.subs.map((x) => `${x.slug} (${s.name} › ${x.name})`)).join("\n");
  const list = rows.map((r) => ({ id: r.id, title: r.title, summary: r.summary ?? r.related?.join(" | ") ?? "", guess: r.match?.sub }));
  const { data, model } = await generateJson<{ items: AiVerdict[] }>({
    purpose: "fast",
    system:
      "You screen trending topics for DevVibe, a software engineering company whose clients range from individuals and startups to industrial enterprises. A topic FITS only if a useful blog post about it would attract people or businesses who might hire DevVibe for one of its sub-services. Consumer news, celebrity, sports, stock moves, gadget deals and pure research gossip do NOT fit.",
    prompt: `DevVibe sub-services:\n${subs}\n\nTopics (JSON):\n${JSON.stringify(list)}\n\nFor every topic return: id, fits (true/false), sub_service (slug from the list), buyer_fit (0-100: how likely a reader is a potential client), angle (one line: the business angle DevVibe should take), reason (short).`,
    schema: {
      type: "object",
      properties: {
        items: {
          type: "array",
          items: {
            type: "object",
            properties: {
              id: { type: "string" },
              fits: { type: "boolean" },
              sub_service: { type: "string" },
              buyer_fit: { type: "integer" },
              angle: { type: "string" },
              reason: { type: "string" },
            },
            required: ["id", "fits", "sub_service", "buyer_fit", "angle", "reason"],
          },
        },
      },
      required: ["items"],
    },
    temperature: 0.2,
  });
  for (const v of data.items ?? []) out.set(v.id, { ...v, model });
  return out;
}

const globalScan = globalThis as unknown as { __scanRunning?: boolean };

export function scanRunning(): boolean {
  return !!globalScan.__scanRunning;
}

export async function runScan(trigger: string): Promise<ScanStats> {
  if (globalScan.__scanRunning) throw new Error("A scan is already running. Try again in a few minutes.");
  globalScan.__scanRunning = true;
  const started = Date.now();
  try {
    const s = store();
    const learning: Learning = await getLearning();
    const run = (await getSetting<number>("scan:runs", 0)) + 1;
    await setSetting("scan:runs", run);
    // Full scan (keyword research + sub-service news) every 12 hours, and whenever someone clicks "Scan now".
    const lastFull = await getSetting<string | null>("scan:lastFull", null);
    const full = trigger === "manual" || !lastFull || Date.now() - Date.parse(lastFull) >= (FULL_SCAN_EVERY_HOURS - 0.5) * 3600000;
    const fullRun = full ? (await getSetting<number>("scan:fullRuns", 0)) + 1 : 0;
    if (full) await setSetting("scan:fullRuns", fullRun);

    const items: Item[] = [];
    const sources: ScanStats["sources"] = [];
    await runJobs(globalJobs(), 5, items, sources);

    // The loop over every service: its own searches (and keyword research on full scans).
    const perService: ServiceScan[] = [];
    for (const svc of SERVICES) {
      const before = items.length;
      const srcBefore = sources.length;
      await runJobs(serviceJobs(svc, full), 5, items, sources);
      let keywords = { added: 0, updated: 0, queries: 0 };
      if (full) {
        try {
          const k = await researchKeywords(svc, fullRun, learning);
          keywords = { added: k.added, updated: k.updated, queries: k.queries };
          if (k.errors.length) sources.push({ name: `Keyword research · ${svc.name}`, items: k.added + k.updated, error: k.errors[0] });
        } catch (err) {
          sources.push({ name: `Keyword research · ${svc.name}`, items: 0, error: err instanceof Error ? err.message.slice(0, 160) : String(err) });
        }
      }
      perService.push({
        slug: svc.slug,
        name: svc.name,
        read: items.length - before,
        matched: 0,
        hot: 0,
        keywords,
        errors: sources.slice(srcBefore).filter((x) => x.error).length,
      });
    }

    const now = new Date().toISOString();
    const stats: ScanStats = { at: now, trigger, ms: 0, seen: items.length, matched: 0, skipped: 0, added: 0, updated: 0, hot: 0, aiChecked: 0, alerts: 0, run, full, sources };

    // Deduplicate within this scan. The same article often appears in several countries' news;
    // it is kept once, under the first (highest-tier) audience that saw it.
    const byPrint = new Map<string, Item>();
    for (const it of items) {
      const fp = fingerprint(it.title, "");
      const prev = byPrint.get(fp);
      if (!prev) byPrint.set(fp, it);
      else if ((it.traffic ?? 0) > (prev.traffic ?? 0)) byPrint.set(fp, { ...it, audience: prev.audience });
    }
    // Buzz: how many stories in this scan cover the same thing (a real trend shows up in many places).
    const unique = [...byPrint.values()];
    const buzzList = buzzCounts(unique.map((u) => u.title));
    const buzzOf = new Map(unique.map((u, i) => [u, buzzList[i]]));

    const prints = [...byPrint.keys()];
    const existing = new Map<string, TrendRow>();
    for (let i = 0; i < prints.length; i += 150) {
      for (const row of await s.list<TrendRow>("trends", { in: ["fingerprint", prints.slice(i, i + 150)] })) existing.set(row.fingerprint, row);
    }

    const fresh: TrendRow[] = [];
    const touched: TrendRow[] = [];
    for (const [fp, it] of byPrint) {
      const audience = getAudience(it.audience) as Audience;
      const match = matchText(`${it.title} ${it.summary ?? ""} ${(it.related ?? []).join(" ")}`);
      if (!match || match.fit < 25) {
        stats.skipped++;
        continue;
      }
      const buzz = buzzOf.get(it) ?? 0;
      const learned = learnedFor(learning, match.service, match.sub, it.source);
      const opportunity = scoreOpportunity({ ...it, match, audience, buzz, learned });
      const nearMiss = match.fit < MIN_FIT;
      const prev = existing.get(fp);
      if (prev) {
        const traffic = Math.max(prev.traffic ?? 0, it.traffic ?? 0) || undefined;
        const b = Math.max(prev.buzz ?? 0, buzz);
        const op = scoreOpportunity({
          ...it,
          publishedAt: prev.publishedAt ?? it.publishedAt,
          traffic,
          match,
          audience: getAudience(prev.audience)!,
          buzz: b,
          ai: prev.ai ? { fits: prev.ai.fits, buyerFit: prev.ai.buyerFit } : null,
          learned,
        });
        await s.update("trends", prev.id, { lastSeen: now, seenCount: (prev.seenCount ?? 1) + 1, traffic, buzz: b, opportunity: op, score: op.score, related: it.related ?? prev.related });
        if (prev.status === "new") touched.push({ ...prev, score: op.score, opportunity: op });
        stats.updated++;
        continue;
      }
      const row: TrendRow = {
        id: newId(),
        fingerprint: fp,
        status: nearMiss ? "skipped" : "new",
        audience: it.audience,
        score: opportunity.score,
        created_at: now,
        updated_at: now,
        title: it.title,
        source: it.source,
        sourceLabel: it.sourceLabel,
        url: it.url,
        country: it.country,
        traffic: it.traffic,
        publishedAt: it.publishedAt ?? now,
        summary: it.summary,
        related: it.related,
        buzz,
        match,
        opportunity,
        skipReason: nearMiss ? `Weak match to ${targetLabel(match.service, match.sub)} (${match.matched.join(", ") || "few words"}). Not strong enough to post.` : undefined,
        seenCount: 1,
        lastSeen: now,
      };
      await s.insert("trends", row);
      stats.added++;
      if (nearMiss) stats.skipped++;
      else {
        stats.matched++;
        fresh.push(row);
      }
    }

    // AI second opinion on the strongest new candidates: the best 6 of every service, in one call.
    const toCheck = SERVICES.flatMap((svc) =>
      fresh
        .filter((r) => r.match!.service === svc.slug && r.score >= 50)
        .sort((a, b) => b.score - a.score)
        .slice(0, 6),
    );
    try {
      const verdicts = await aiCheck(toCheck);
      for (const row of toCheck) {
        const v = verdicts.get(row.id);
        if (!v) continue;
        stats.aiChecked++;
        const sub = getSub(row.match!.service, v.sub_service) ? v.sub_service : row.match!.sub;
        const ai = { fits: v.fits, buyerFit: Math.max(0, Math.min(100, v.buyer_fit)), angle: v.angle, reason: v.reason, model: v.model };
        const match = { ...row.match!, sub };
        const op = scoreOpportunity({ ...row, match, audience: getAudience(row.audience)!, ai, learned: learnedFor(learning, match.service, sub, row.source) });
        Object.assign(row, { ai, match, opportunity: op, score: op.score });
        await s.update("trends", row.id, {
          ai,
          match,
          opportunity: op,
          score: op.score,
          ...(v.fits ? {} : { status: "skipped", skipReason: `AI check: ${v.reason}` }),
        });
        if (!v.fits) row.status = "skipped";
      }
    } catch (err) {
      sources.push({ name: "Gemini relevance check", items: 0, error: err instanceof Error ? err.message.slice(0, 160) : String(err) });
    }

    // Per-service results of the loop.
    const live = [...fresh.filter((r) => r.status === "new"), ...touched];
    for (const ps of perService) {
      const mine = live.filter((r) => r.match?.service === ps.slug).sort((a, b) => b.score - a.score);
      ps.matched = fresh.filter((r) => r.status === "new" && r.match?.service === ps.slug).length;
      ps.hot = mine.filter((r) => r.score >= HOT_THRESHOLD && r.opportunity?.kind === "hot" && fresh.includes(r)).length;
      if (mine[0]) ps.top = { id: mine[0].id, title: mine[0].title, score: mine[0].score };
    }
    stats.services = perService;

    const hot = fresh.filter((r) => r.status === "new" && r.score >= HOT_THRESHOLD && r.opportunity?.kind === "hot").sort((a, b) => b.score - a.score);
    stats.hot = hot.length;
    if (hot.length) {
      await notify({
        type: "hot-trends",
        title: `${hot.length} hot trend${hot.length > 1 ? "s" : ""} fit DevVibe services`,
        body: hot
          .slice(0, 3)
          .map((r) => `${r.score} · ${r.title} (${targetLabel(r.match!.service, r.match!.sub)}, ${getAudience(r.audience)!.name})`)
          .join("\n"),
        link: hot.length === 1 ? `/trends?focus=${hot[0].id}` : "/trends",
        roles: WRITERS,
        tone: "hot",
      });
      stats.alerts = 1;
    }

    stats.reminders = (await runReminders().catch(() => ({ reminded: 0 }))).reminded;
    await cleanup();
    if (full) await setSetting("scan:lastFull", now);
    stats.ms = Date.now() - started;
    await setSetting("scan:last", stats);
    const history = await getSetting<ScanStats[]>("scan:history", []);
    await setSetting("scan:history", [{ ...stats, sources: stats.sources.filter((x) => x.error) }, ...history].slice(0, 60));
    await logEvent("scan", { note: `${stats.matched} matched, ${stats.skipped} skipped, ${stats.hot} hot`, meta: { trigger } });
    return stats;
  } finally {
    globalScan.__scanRunning = false;
  }
}

/** Keeps the free database small: drops old skipped items and stale new ones, old alerts and unused keywords. */
async function cleanup() {
  const s = store();
  const old = new Date(Date.now() - 14 * 86400000).toISOString();
  const rows = await s.list<TrendRow>("trends", { order: ["created_at", "asc"], limit: 400 });
  for (const r of rows) {
    if (r.created_at >= old) break;
    if (r.status === "skipped" || r.status === "dismissed" || r.status === "new") await s.remove("trends", r.id);
  }
  await cleanupAlerts().catch(() => null);
  await pruneKeywords().catch(() => null);
}

/** The scheduler runs at minute 7 of every second hour, UTC (.github/workflows/scheduler.yml). */
export const SCAN_MINUTE_UTC = 7;

/** When the next automatic scan is due (GitHub may start it a few minutes late). */
export function nextScanAt(now: number): number {
  const d = new Date(now);
  for (let h = 0; h <= 24; h += SCAN_EVERY_HOURS) {
    const t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate(), h, SCAN_MINUTE_UTC);
    if (t > now) return t;
  }
  return now + SCAN_EVERY_HOURS * 3600000;
}
