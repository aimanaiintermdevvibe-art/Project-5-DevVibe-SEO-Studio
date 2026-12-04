import "server-only";
import { cache } from "react";
import { cached } from "@/lib/db";
import { gscEnabled, gscQuery } from "@/lib/gsc";

/**
 * Data for the dashboard charts that is not already stored by the scan:
 * Search Console clicks per day for the last 28 days (cached 12 hours, so the dashboard stays fast).
 */

export type DaySearch = { date: string; clicks: number; impressions: number; position: number | null };
export type WeekTotals = { clicks: number; impressions: number; ctr: number; position: number | null };
export type SearchTrend = { days: DaySearch[]; last7: WeekTotals; prev7: WeekTotals; range: [string, string] };

const day = (d: Date) => d.toISOString().slice(0, 10);

function totals(days: DaySearch[]): WeekTotals {
  const clicks = days.reduce((a, d) => a + d.clicks, 0);
  const impressions = days.reduce((a, d) => a + d.impressions, 0);
  const weighted = days.filter((d) => d.position !== null && d.impressions > 0);
  const wi = weighted.reduce((a, d) => a + d.impressions, 0);
  return {
    clicks,
    impressions,
    ctr: impressions ? Math.round((clicks / impressions) * 1000) / 10 : 0,
    position: wi ? Math.round((weighted.reduce((a, d) => a + (d.position ?? 0) * d.impressions, 0) / wi) * 10) / 10 : null,
  };
}

/** Last 28 days of Search Console (data is final after ~2 days, so the range ends 2 days ago). */
export const searchTrend = cache(async (): Promise<SearchTrend | null> => {
  if (!gscEnabled()) return null;
  const endDate = new Date(Date.now() - 2 * 86400000);
  const startDate = new Date(endDate.getTime() - 27 * 86400000);
  const range: [string, string] = [day(startDate), day(endDate)];
  try {
    return await cached(`gsc:daily:${range[1]}`, 12 * 60, async () => {
      const rows = await gscQuery({ startDate: range[0], endDate: range[1], dimensions: ["date"], rowLimit: 60 });
      const byDate = new Map(rows.map((r) => [r.keys[0], r]));
      const days: DaySearch[] = [];
      for (let i = 0; i < 28; i++) {
        const d = day(new Date(startDate.getTime() + i * 86400000));
        const r = byDate.get(d);
        days.push({ date: d, clicks: r?.clicks ?? 0, impressions: r?.impressions ?? 0, position: r ? Math.round(r.position * 10) / 10 : null });
      }
      return { days, last7: totals(days.slice(-7)), prev7: totals(days.slice(-14, -7)), range };
    });
  } catch (err) {
    console.error("[dashboard] Search Console", err);
    return null;
  }
});
