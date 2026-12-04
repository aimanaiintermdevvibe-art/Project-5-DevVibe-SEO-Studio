import "server-only";
import { getSetting, setSetting, store } from "@/lib/db";
import { googleTrendsInterest, serpEnabled, serpUsage } from "@/lib/sources/serpapi";
import type { TrendRow } from "@/lib/db/types";

/**
 * Google search interest for the dashboard's top trends (the "trend" line next to each topic).
 * After every scan, the best new trends are turned into short search phrases (Gemini's suggestion,
 * the Google Trends query itself, or the matched service term) and ONE SerpApi Google Trends search
 * returns the last 7 days for up to 5 of them. About 60 searches a month at two scans a day.
 */

export type InterestSeries = {
  term: string;
  trendIds: string[];
  /** Search interest every 6 hours over the last 7 days (0-100, relative to the busiest phrase). */
  points: { t: number; v: number }[];
  /** Average interest over the 7 days (same 0-100 scale), comparable between phrases. */
  avg: number;
  /** Last 24 hours compared with the 6 days before, in %. Null when there was no earlier interest. */
  change: number | null;
  /** Too few searches to draw a meaningful line (Google Trends reports almost only zeros). */
  low: boolean;
};

export type TrendInterest = { at: string; terms: InterestSeries[] };

/** SerpApi searches always left for competitor research and the AI answers check. */
const KEEP_FOR_OTHER_JOBS = 40;

/** The short Google search that stands for a trend. */
export function interestTerm(t: Pick<TrendRow, "ai" | "source" | "title" | "match">): string | null {
  const raw = t.ai?.query || (t.source === "google-trends" ? t.title : t.match?.matched?.[0]);
  const term = raw
    ?.toLowerCase()
    .replace(/[,"']/g, " ")
    .replace(/\s+/g, " ")
    .trim();
  return term && term.length >= 2 && term.length <= 60 ? term : null;
}

function sixHourly(points: { t: number; v: number }[]): { t: number; v: number }[] {
  const out: { t: number; v: number }[] = [];
  for (let i = 0; i < points.length; i += 6) {
    const chunk = points.slice(i, i + 6);
    out.push({ t: chunk[0].t, v: Math.round((chunk.reduce((a, p) => a + p.v, 0) / chunk.length) * 10) / 10 });
  }
  return out;
}

function lastDayChange(points: { t: number; v: number }[]): number | null {
  if (points.length < 48) return null;
  const avg = (list: { v: number }[]) => list.reduce((a, p) => a + p.v, 0) / Math.max(1, list.length);
  const recent = avg(points.slice(-24));
  const before = avg(points.slice(0, -24));
  if (before < 0.5) return null;
  return Math.round(((recent - before) / before) * 100);
}

export async function refreshTrendInterest(): Promise<TrendInterest | null> {
  if (!serpEnabled()) return null;
  const usage = await serpUsage();
  if (usage.used >= usage.limit - KEEP_FOR_OTHER_JOBS) return null;
  const since = new Date(Date.now() - 3 * 86400000).toISOString();
  const rows = await store().list<TrendRow>("trends", { eq: { status: "new" }, gte: ["created_at", since], order: ["score", "desc"], limit: 30 });
  const byTerm = new Map<string, string[]>();
  for (const r of rows) {
    const term = interestTerm(r);
    if (!term) continue;
    if (!byTerm.has(term) && byTerm.size >= 5) continue;
    byTerm.set(term, [...(byTerm.get(term) ?? []), r.id]);
  }
  if (!byTerm.size) return null;
  const raw = await googleTrendsInterest([...byTerm.keys()]);
  const result: TrendInterest = {
    at: new Date().toISOString(),
    terms: raw
      .filter((r) => r.points.length)
      .map((r) => ({
        term: r.query,
        trendIds: byTerm.get(r.query) ?? [],
        points: sixHourly(r.points),
        avg: r.avg,
        change: lastDayChange(r.points),
        low: Math.max(...r.points.map((p) => p.v)) < 3,
      })),
  };
  await setSetting("trends:interest", result);
  return result;
}

export async function getTrendInterest(): Promise<TrendInterest | null> {
  return getSetting<TrendInterest | null>("trends:interest", null);
}
