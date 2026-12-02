import "server-only";
import { env } from "@/lib/env";
import { cached, getSetting, setSetting } from "@/lib/db";
import { fetchJson } from "./http";

/**
 * SerpApi free plan: 250 searches a month. Results are cached for 7 days and every
 * search is counted, so the free plan is never exceeded by accident.
 */

export type SerpResult = {
  organic: { position: number; title: string; link: string; snippet?: string; domain: string }[];
  questions: string[];
  related: string[];
};

function month() {
  return new Date().toISOString().slice(0, 7);
}

export async function serpUsage(): Promise<{ used: number; limit: number }> {
  return { used: await getSetting<number>(`usage:serpapi:${month()}`, 0), limit: env.serpApiMonthlyLimit };
}

export function serpEnabled() {
  return !!env.serpApiKey;
}

export async function googleSearch(query: string, country: string): Promise<SerpResult> {
  if (!env.serpApiKey) throw new Error("SerpApi key is not set yet. Add SERPAPI_KEY to .env.local to find competitors automatically.");
  const key = `serp:${country.toLowerCase()}:${query.toLowerCase().trim()}`;
  return cached(key, 7 * 24 * 60, async () => {
    const usage = await serpUsage();
    if (usage.used >= usage.limit) throw new Error(`SerpApi free searches for this month are used (${usage.used}/${usage.limit}).`);
    const params = new URLSearchParams({ engine: "google", q: query, gl: country.toLowerCase(), hl: "en", num: "10", api_key: env.serpApiKey! });
    const data = await fetchJson<{
      error?: string;
      organic_results?: { position: number; title: string; link: string; snippet?: string }[];
      related_questions?: { question: string }[];
      related_searches?: { query: string }[];
    }>(`https://serpapi.com/search.json?${params}`, { timeoutMs: 30000 });
    await setSetting(`usage:serpapi:${month()}`, usage.used + 1);
    if (data.error) throw new Error(`SerpApi: ${data.error}`);
    return {
      organic: (data.organic_results ?? []).slice(0, 10).map((o) => ({ ...o, domain: safeDomain(o.link) })),
      questions: (data.related_questions ?? []).map((q) => q.question).slice(0, 8),
      related: (data.related_searches ?? []).map((r) => r.query).slice(0, 8),
    };
  });
}

export function safeDomain(url: string): string {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}
