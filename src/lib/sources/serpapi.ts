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

/* ------------------------------ Google AI Mode ------------------------------ */

export type AiModeAnswer = {
  /** The answer as plain text (headings, paragraphs, "- " list items and table rows). */
  text: string;
  references: { title: string; link: string; source?: string; domain: string }[];
};

type AiBlock = { type?: string; snippet?: string; title?: string; list?: AiBlock[]; text_blocks?: AiBlock[]; table?: string[][] };

const clean = (s: string) =>
  s
    .replace(/\[Highlight (start|end)\]/g, "")
    .replace(/\s+/g, " ")
    .trim();

function walkBlocks(blocks: AiBlock[] | undefined, out: string[], depth: number) {
  for (const b of blocks ?? []) {
    if (b.type === "list") {
      walkBlocks(b.list, out, depth + 1);
      continue;
    }
    const line = clean(b.title ? `${b.title}${b.snippet ? ` — ${b.snippet}` : ""}` : (b.snippet ?? ""));
    if (line) out.push(depth ? `${"  ".repeat(depth - 1)}- ${line}` : b.type === "heading" ? `## ${line}` : line);
    if (b.table?.length) out.push(b.table.map((r) => r.join(" | ")).join("\n"));
    if (b.list) walkBlocks(b.list, out, depth + 1);
    if (b.text_blocks) walkBlocks(b.text_blocks, out, depth);
  }
}

/**
 * Google's AI Mode answer to a question (engine=google_ai_mode). One search per question, cached
 * 3 days so a repeated manual check in the same week costs nothing.
 */
export async function googleAiMode(query: string, country: string): Promise<AiModeAnswer> {
  if (!env.serpApiKey) throw new Error("SerpApi key is not set yet. Add SERPAPI_KEY to .env.local.");
  const key = `aimode:${country.toLowerCase()}:${query.toLowerCase().trim()}`;
  return cached(key, 3 * 24 * 60, async () => {
    const usage = await serpUsage();
    if (usage.used >= usage.limit) throw new Error(`SerpApi free searches for this month are used (${usage.used}/${usage.limit}).`);
    const params = new URLSearchParams({ engine: "google_ai_mode", q: query, gl: country.toLowerCase(), hl: "en", api_key: env.serpApiKey! });
    const data = await fetchJson<{
      error?: string;
      text_blocks?: AiBlock[];
      reconstructed_markdown?: string;
      references?: { title?: string; link?: string; source?: string }[];
    }>(`https://serpapi.com/search.json?${params}`, { timeoutMs: 90000 });
    await setSetting(`usage:serpapi:${month()}`, usage.used + 1);
    if (data.error) throw new Error(`SerpApi: ${data.error}`);
    const out: string[] = [];
    walkBlocks(data.text_blocks, out, 0);
    const text = out.join("\n") || clean(data.reconstructed_markdown ?? "").replace(/\\([\\`*_{}[\]()#+\-.!|>~])/g, "$1");
    return {
      text,
      references: (data.references ?? []).filter((r) => r.link).map((r) => ({ title: r.title ?? "", link: r.link!, source: r.source, domain: safeDomain(r.link!) })),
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
