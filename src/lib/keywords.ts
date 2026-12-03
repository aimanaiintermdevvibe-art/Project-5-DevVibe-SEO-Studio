import "server-only";
import crypto from "node:crypto";
import { AUDIENCES, getAudience, inFocus, type AudienceId } from "@/lib/audiences";
import type { Service } from "@/lib/taxonomy";
import { store } from "@/lib/db";
import { matchText, normalize, scoreOpportunity } from "@/lib/scoring";
import { learnedFor, type Learning } from "@/lib/learning";
import { autocomplete } from "@/lib/sources";
import { pool } from "@/lib/sources/http";
import type { KeywordRow, KeywordSource, Match, SourceType } from "@/lib/db/types";

/**
 * Keyword bank. The company has no target keywords (earlier blogs brought no clients), so the app
 * builds and ranks the list itself:
 * - every 12 hours (full scans), for every service and sub-service: Google Autocomplete in each audience's country,
 * - weekly: queries people already find devvibe.com with (Search Console), with "quick wins" flagged,
 * - once: keywords from the company's old SEO file,
 * - when competitors are checked: Google's related searches.
 * Each keyword gets the same opportunity score as trends, including what the app has learned.
 */

export type KeywordInput = {
  keyword: string;
  audience: AudienceId;
  source: KeywordSource;
  rank?: number;
  gsc?: KeywordRow["gsc"];
  /** The service/sub-service whose seed found it (narrows matching). */
  service?: string;
  sub?: string | null;
};

export function keywordId(keyword: string, audience: string): string {
  const norm = normalize(keyword).replace(/[^a-z0-9 ]/g, " ").replace(/\s+/g, " ").trim();
  return crypto.createHash("sha1").update(`${audience}|${norm}`).digest("hex").slice(0, 24);
}

/**
 * Autocomplete often suggests local searches ("... company in chennai", "... near me") from markets
 * DevVibe does not serve. Places inside DevVibe's audiences (US, Europe, Australia, Middle East,
 * Pakistan) are kept: "hire developers in pakistan" is a real buyer search for US clients.
 */
const OUTSIDE_PLACES = [
  "india", "chennai", "bangalore", "bengaluru", "hyderabad", "pune", "mumbai", "delhi", "noida", "gurgaon", "gurugram", "kolkata", "ahmedabad",
  "kerala", "kochi", "coimbatore", "jaipur", "chandigarh", "indore", "nigeria", "lagos", "kenya", "nairobi", "philippines", "manila", "indonesia",
  "jakarta", "bangladesh", "dhaka", "sri lanka", "nepal", "vietnam", "egypt", "cairo", "ghana", "south africa",
];
const OUTSIDE_RE = new RegExp(`\\b(?:${OUTSIDE_PLACES.join("|")})\\b|\\bnear me\\b`);

export function localIntent(keyword: string): boolean {
  return OUTSIDE_RE.test(keyword.toLowerCase());
}

function strongestSource(sources: KeywordSource[], gsc?: KeywordRow["gsc"], rank?: number): SourceType {
  if (gsc && gsc.impressions > 0) return "search-console";
  if (rank !== undefined) return "autocomplete";
  if (sources.includes("seo-file")) return "seo-file";
  if (sources.includes("serp")) return "autocomplete";
  return "manual";
}

function matchKeyword(text: string, service?: string, sub?: string | null): Match | null {
  if (service) {
    const m = matchText(text, { service, sub: sub ?? null });
    if (m) return { ...m, fit: Math.max(m.fit, 55) };
    // Found by this sub-service's own seed: it fits even without a strong term.
    if (sub) return { service, sub, fit: 50, matched: [], buyer: [], noise: [] };
  }
  return matchText(text);
}

function scoreRow(row: Pick<KeywordRow, "keyword" | "audience" | "sources" | "rank" | "gsc" | "match">, learning: Learning | null) {
  const audience = getAudience(row.audience)!;
  const source = strongestSource(row.sources, row.gsc, row.rank);
  const pos = row.gsc?.position;
  return scoreOpportunity({
    title: row.keyword,
    source,
    rank: row.rank ?? (row.sources.includes("serp") ? 5 : undefined),
    traffic: row.gsc?.impressions,
    match: row.match,
    audience,
    // Already ranking on page 1-2 means it is easier to push up.
    competition: pos !== undefined && pos <= 20 ? Math.round(pos * 2) : undefined,
    learned: learnedFor(learning, row.match.service, row.match.sub, source),
  });
}

/** Adds or refreshes keywords. Existing rows keep their status (target, used, ignored). */
export async function upsertKeywords(inputs: KeywordInput[], learning: Learning | null): Promise<{ added: number; updated: number }> {
  const s = store();
  const now = new Date().toISOString();
  const grouped = new Map<string, KeywordInput[]>();
  for (const k of inputs) {
    const text = k.keyword.toLowerCase().replace(/\s+/g, " ").trim();
    if (text.length < 3 || text.length > 90) continue;
    // Real searches from devvibe.com visitors (Search Console) are always kept.
    if (k.source !== "search-console" && localIntent(text)) continue;
    const id = keywordId(text, k.audience);
    grouped.set(id, [...(grouped.get(id) ?? []), { ...k, keyword: text }]);
  }
  const ids = [...grouped.keys()];
  const existing = new Map<string, KeywordRow>();
  for (let i = 0; i < ids.length; i += 150) {
    for (const r of await s.list<KeywordRow>("keywords", { in: ["id", ids.slice(i, i + 150)] })) existing.set(r.id, r);
  }

  let added = 0;
  let updated = 0;
  const rows: KeywordRow[] = [];
  for (const [id, list] of grouped) {
    const prev = existing.get(id);
    const first = list[0];
    const sources = [...new Set([...(prev?.sources ?? []), ...list.map((x) => x.source)])];
    const ranks = [prev?.rank, ...list.map((x) => x.rank)].filter((r): r is number => typeof r === "number");
    const gsc = list.find((x) => x.gsc)?.gsc ?? prev?.gsc;
    const match = prev?.match ?? matchKeyword(first.keyword, first.service, first.sub);
    if (!match || match.noise.length) continue;
    const base = { keyword: prev?.keyword ?? first.keyword, audience: first.audience, sources, rank: ranks.length ? Math.min(...ranks) : undefined, gsc, match };
    const opportunity = scoreRow(base, learning);
    rows.push({
      id,
      ...base,
      status: prev?.status ?? "new",
      service: match.service,
      sub: match.sub,
      score: opportunity.score,
      opportunity,
      quickWin: !!gsc && gsc.position >= 8 && gsc.position <= 20 && gsc.impressions >= 20,
      postIds: prev?.postIds,
      created_at: prev?.created_at ?? now,
      updated_at: now,
      seenCount: (prev?.seenCount ?? 0) + 1,
      lastSeen: now,
    });
    if (prev) updated++;
    else added++;
  }
  await s.upsertMany("keywords", rows as unknown as (Record<string, unknown> & { id: string })[]);
  return { added, updated };
}

/** Re-scores stored keywords after the weekly learning update (keeps the list honest). */
export async function rescoreKeywords(learning: Learning): Promise<number> {
  const rows = await store().list<KeywordRow>("keywords", { order: ["score", "desc"], limit: 2000 });
  const next = rows.filter((r) => r.status !== "ignored").map((r) => {
    const opportunity = scoreRow(r, learning);
    return { ...r, opportunity, score: opportunity.score };
  });
  await store().upsertMany("keywords", next as unknown as (Record<string, unknown> & { id: string })[]);
  return next.length;
}

/**
 * One service's keyword research for the full scan (every 12 hours): Google Autocomplete for every sub-service,
 * in every audience's main country (Pakistan only for its focus topics). The seed rotates each run.
 */
export async function researchKeywords(service: Service, run: number, learning: Learning | null): Promise<{ added: number; updated: number; queries: number; errors: string[] }> {
  type Q = { q: string; country: string; audience: AudienceId; sub: string };
  const queries: Q[] = [];
  service.subs.forEach((sub, i) => {
    const seed = sub.seeds[(run + i) % sub.seeds.length];
    for (const a of AUDIENCES) {
      if (a.focus && !inFocus(a, sub.slug, service.slug)) continue;
      queries.push({ q: seed, country: a.countries[0].code, audience: a.id, sub: sub.slug });
    }
  });
  const res = await pool(queries, 4, async (q) => ({ q, list: await autocomplete(q.q, q.country) }));
  const inputs: KeywordInput[] = res.ok.flatMap(({ q, list }) =>
    list.slice(0, 10).map((keyword, rank) => ({ keyword, audience: q.audience, source: "autocomplete" as const, rank, service: service.slug, sub: q.sub })),
  );
  const counts = await upsertKeywords(inputs, learning);
  return { ...counts, queries: queries.length, errors: [...new Set(res.errors.map((e) => e.slice(0, 120)))].slice(0, 5) };
}

/** Best stored keywords for a selection (used on the "new post" page and by auto-drafting). */
export async function storedKeywords(service: string, sub: string | null, audience?: AudienceId, limit = 40): Promise<KeywordRow[]> {
  const rows = await store().list<KeywordRow>("keywords", { eq: { service }, order: ["score", "desc"], limit: 600 });
  return rows
    .filter((r) => r.status !== "ignored" && r.status !== "used" && (!sub || r.sub === sub) && (!audience || r.audience === audience))
    .sort((a, b) => Number(b.status === "target") - Number(a.status === "target") || Number(!!b.quickWin) - Number(!!a.quickWin) || b.score - a.score)
    .slice(0, limit);
}

/** Marks the keyword a post targets as used (adds it to the bank if it was not there). */
export async function markKeywordUsed(keyword: string | undefined, audience: AudienceId, service: string, sub: string | null, postId: string, learning: Learning | null) {
  if (!keyword) return;
  try {
    const id = keywordId(keyword, audience);
    let row = await store().get<KeywordRow>("keywords", id);
    if (!row) {
      await upsertKeywords([{ keyword, audience, source: "brief", service, sub }], learning);
      row = await store().get<KeywordRow>("keywords", id);
    }
    if (row) await store().update("keywords", id, { status: "used", postIds: [...new Set([...(row.postIds ?? []), postId])] });
  } catch (err) {
    console.error("[keywords] markKeywordUsed", err);
  }
}

/** Drops keywords nobody used that have not been seen for 45 days. */
export async function pruneKeywords(): Promise<number> {
  const cutoff = new Date(Date.now() - 45 * 86400000).toISOString();
  const rows = await store().list<KeywordRow>("keywords", { eq: { status: "new" }, order: ["score", "asc"], limit: 1000 });
  let removed = 0;
  for (const r of rows.filter((x) => x.lastSeen < cutoff).slice(0, 300)) {
    await store().remove("keywords", r.id);
    removed++;
  }
  return removed;
}
