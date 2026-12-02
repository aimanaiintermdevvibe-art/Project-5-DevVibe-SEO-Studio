import "server-only";
import * as cheerio from "cheerio";
import { fetchText, pool } from "@/lib/sources/http";
import { googleSearch, safeDomain, serpEnabled } from "@/lib/sources/serpapi";
import type { CompetitorPage, CompetitorReport } from "@/lib/db/types";

/** Big brands that are hard to outrank; many of them in the top 10 means high competition. */
const BIG = ["wikipedia.org", "ibm.com", "aws.amazon.com", "amazon.com", "microsoft.com", "google.com", "cloud.google.com", "oracle.com", "sap.com", "salesforce.com", "gartner.com", "forbes.com", "mckinsey.com", "techtarget.com", "g2.com", "clutch.co", "reddit.com", "youtube.com", "linkedin.com", "medium.com", "nvidia.com", "openai.com", "hubspot.com", "atlassian.com", "deloitte.com", "accenture.com", "investopedia.com", "coursera.org"];

const CTA_RE = /(contact|book|schedule|demo|quote|consult|free|get started|talk to|hire|call|estimate|audit|roadmap|whatsapp)/i;

/** Blocks local/private addresses so a pasted URL can't reach internal services. */
export function isSafePublicUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    if (!/^https?:$/.test(u.protocol)) return false;
    const h = u.hostname.toLowerCase();
    if (h === "localhost" || h.endsWith(".local") || h.endsWith(".internal")) return false;
    if (/^(127\.|10\.|192\.168\.|169\.254\.|0\.)/.test(h) || /^172\.(1[6-9]|2\d|3[01])\./.test(h) || h.includes(":")) return false;
    return h.includes(".");
  } catch {
    return false;
  }
}

export async function analyzePage(url: string, position?: number): Promise<CompetitorPage> {
  const base: CompetitorPage = { url, domain: safeDomain(url), position, title: "", h2: [], schema: [], ctas: [] };
  if (!isSafePublicUrl(url)) return { ...base, error: "Not a public web address" };
  try {
    const r = await fetchText(url, { timeoutMs: 15000, retry429: false, headers: { Accept: "text/html" } });
    if (r.status >= 400) return { ...base, error: `Answered ${r.status}` };
    const $ = cheerio.load(r.text);
    const schema = new Set<string>();
    $('script[type="application/ld+json"]').each((_, el) => {
      try {
        const collect = (n: unknown): void => {
          if (Array.isArray(n)) return n.forEach(collect);
          if (n && typeof n === "object") {
            const o = n as Record<string, unknown>;
            const t = o["@type"];
            if (typeof t === "string") schema.add(t);
            if (Array.isArray(t)) t.forEach((x) => typeof x === "string" && schema.add(x));
            if (o["@graph"]) collect(o["@graph"]);
          }
        };
        collect(JSON.parse($(el).text()));
      } catch {
        /* ignore broken JSON-LD */
      }
    });
    $("script, style, nav, footer, header, noscript").remove();
    const main = $("article").length ? $("article").first() : $("main").length ? $("main").first() : $("body");
    const words = main.text().replace(/\s+/g, " ").trim().split(" ").length;
    const ctas = new Set<string>();
    $("a, button").each((_, el) => {
      const t = $(el).text().replace(/\s+/g, " ").trim();
      if (t && t.length < 50 && CTA_RE.test(t)) ctas.add(t);
    });
    return {
      ...base,
      title: $("title").first().text().trim().slice(0, 160),
      words,
      h2: main
        .find("h2")
        .map((_, el) => $(el).text().replace(/\s+/g, " ").trim())
        .get()
        .filter(Boolean)
        .slice(0, 14),
      schema: [...schema].slice(0, 10),
      ctas: [...ctas].slice(0, 6),
    };
  } catch (err) {
    return { ...base, error: err instanceof Error ? err.message.slice(0, 120) : String(err) };
  }
}

/**
 * Who ranks for the keyword in the audience's country (SerpApi), plus what their pages contain.
 * Without a SerpApi key, the team can paste competitor URLs (or rival firms from Settings).
 */
export async function competitorReport(keyword: string, country: string, manualUrls: string[] = []): Promise<CompetitorReport> {
  let results: CompetitorPage[] = [];
  let questions: string[] = [];
  let related: string[] = [];
  let source: CompetitorReport["source"] = "manual";
  let bigBrands = 0;

  if (serpEnabled() && !manualUrls.length) {
    const serp = await googleSearch(keyword, country);
    source = "serpapi";
    questions = serp.questions;
    related = serp.related;
    bigBrands = serp.organic.filter((o) => BIG.some((b) => o.domain === b || o.domain.endsWith(`.${b}`))).length;
    const top = serp.organic.filter((o) => !o.domain.endsWith("devvibe.com")).slice(0, 6);
    const analyzed = await pool(top, 3, (o) => analyzePage(o.link, o.position));
    results = analyzed.ok.sort((a, b) => (a.position ?? 99) - (b.position ?? 99));
  } else {
    const urls = manualUrls.filter(isSafePublicUrl).slice(0, 6);
    if (!urls.length) throw new Error(serpEnabled() ? "Add at least one public URL." : "SerpApi key is not set yet. Paste 1–6 competitor URLs instead (or add rival firms in Settings).");
    const analyzed = await pool(urls, 3, (u) => analyzePage(u));
    results = analyzed.ok;
  }
  return { keyword, country, source, results, questions, related, bigBrands, checked_at: new Date().toISOString() };
}

/** 0-100 competition estimate from the report. */
export function competitionScore(r: CompetitorReport): number | undefined {
  if (r.source !== "serpapi") return undefined;
  const ok = r.results.filter((p) => !p.error);
  const avgWords = ok.length ? ok.reduce((s, p) => s + (p.words ?? 0), 0) / ok.length : 0;
  const schemaRich = ok.filter((p) => p.schema.length >= 2).length;
  return Math.max(0, Math.min(100, Math.round(r.bigBrands * 9 + (avgWords > 2500 ? 20 : avgWords > 1500 ? 12 : 5) + schemaRich * 4)));
}

/** Short text summary used in the AI brief prompt. */
export function competitorSummary(r: CompetitorReport | null | undefined): string {
  if (!r) return "No competitor data yet.";
  const lines = r.results
    .filter((p) => !p.error)
    .map((p) => `- ${p.position ? `#${p.position} ` : ""}${p.domain}: "${p.title}" (${p.words ?? "?"} words; sections: ${p.h2.slice(0, 8).join(" | ")}; schema: ${p.schema.join(", ") || "none"}; CTAs: ${p.ctas.join(", ") || "none"})`);
  return [
    `Competitors for "${r.keyword}" (${r.country}):`,
    ...lines,
    r.questions.length ? `People also ask: ${r.questions.join(" | ")}` : "",
    r.related.length ? `Related searches: ${r.related.join(" | ")}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}
