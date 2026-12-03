import "server-only";
import { getAudience, type AudienceId } from "@/lib/audiences";
import { getService, getSub } from "@/lib/taxonomy";
import { cached, store } from "@/lib/db";
import { buzzCounts, matchText, scoreOpportunity, normalize } from "@/lib/scoring";
import { autocomplete, googleNews, hackerNews, type RawTrend } from "@/lib/sources";
import { getLearning, learnedFor, type Learning } from "@/lib/learning";
import { storedKeywords } from "@/lib/keywords";
import { pool } from "@/lib/sources/http";
import type { Match, Opportunity, SourceType, TrendRow } from "@/lib/db/types";

export type Candidate = {
  key: string;
  title: string;
  source: SourceType;
  sourceLabel: string;
  url?: string;
  publishedAt?: string;
  traffic?: number;
  related?: string[];
  match: Match;
  opportunity: Opportunity;
  trendId?: string;
  keywordId?: string;
  angle?: string;
};

export type OpportunityResult = { trends: Candidate[]; keywords: Candidate[]; errors: string[]; at: string };

/**
 * Step 3 of the flow: live topics for the chosen service/sub-service and audience.
 * Combines the 12-hour scan, a fresh news/community search, Google Autocomplete keyword ideas
 * and the keyword bank the app builds itself.
 * Cached for 30 minutes so reopening the page costs nothing.
 */
export async function findOpportunities(serviceSlug: string, subSlug: string | null, audienceId: AudienceId, refresh = false): Promise<OpportunityResult> {
  const key = `opp:${serviceSlug}:${subSlug ?? "-"}:${audienceId}`;
  if (refresh) await store().remove("cache", key);
  const learning = await getLearning();
  const result = await cached(key, 30, () => build(serviceSlug, subSlug, audienceId, learning));
  // Stored trends and keywords can change status at any time, so always re-read them.
  result.trends = mergeStored(result.trends, await storedTrends(serviceSlug, subSlug, audienceId, learning));
  result.keywords = mergeStored(result.keywords, await bankKeywords(serviceSlug, subSlug, audienceId));
  return result;
}

async function bankKeywords(serviceSlug: string, subSlug: string | null, audienceId: AudienceId): Promise<Candidate[]> {
  const rows = await storedKeywords(serviceSlug, subSlug, audienceId, 25);
  return rows.map((k) => ({
    key: `bank:${k.id}`,
    title: k.keyword,
    source: k.gsc ? ("search-console" as const) : k.sources.includes("seo-file") && k.rank === undefined ? ("seo-file" as const) : ("autocomplete" as const),
    sourceLabel: [k.status === "target" ? "Target keyword" : "Keyword bank", k.gsc ? `${k.gsc.impressions} impressions, position ${k.gsc.position}` : "", k.quickWin ? "quick win" : ""].filter(Boolean).join(" · "),
    traffic: k.gsc?.impressions,
    match: k.match,
    opportunity: k.opportunity,
    keywordId: k.id,
  }));
}

async function storedTrends(serviceSlug: string, subSlug: string | null, audienceId: AudienceId, learning: Learning): Promise<Candidate[]> {
  const since = new Date(Date.now() - 4 * 86400000).toISOString();
  const rows = await store().list<TrendRow>("trends", { in: ["audience", [audienceId, "us"]], gte: ["created_at", since], order: ["score", "desc"], limit: 400 });
  const audience = getAudience(audienceId)!;
  return rows
    .filter((r) => r.status === "new" && r.match && r.match.service === serviceSlug && (!subSlug || r.match.sub === subSlug))
    .filter((r) => r.audience === audienceId || !r.country) // global items (HN, GitHub, feeds) are useful for every audience
    .map((r) => ({
      key: `trend:${r.id}`,
      title: r.title,
      source: r.source,
      sourceLabel: r.sourceLabel,
      url: r.url,
      publishedAt: r.publishedAt,
      traffic: r.traffic,
      related: r.related,
      match: r.match!,
      opportunity: scoreOpportunity({ ...r, match: r.match!, audience, ai: r.ai ? { fits: r.ai.fits, buyerFit: r.ai.buyerFit } : null, learned: learnedFor(learning, r.match!.service, r.match!.sub, r.source) }),
      trendId: r.id,
      angle: r.ai?.angle,
    }));
}

function mergeStored(live: Candidate[], stored: Candidate[]): Candidate[] {
  const seen = new Set(stored.map((c) => normalize(c.title)));
  return [...stored, ...live.filter((c) => !seen.has(normalize(c.title)))].sort((a, b) => b.opportunity.score - a.opportunity.score).slice(0, 25);
}

async function build(serviceSlug: string, subSlug: string | null, audienceId: AudienceId, learning: Learning): Promise<OpportunityResult> {
  const service = getService(serviceSlug);
  const audience = getAudience(audienceId);
  if (!service || !audience) throw new Error("Unknown service or audience");
  const sub = subSlug ? getSub(serviceSlug, subSlug) : undefined;
  const restrict = { service: serviceSlug, sub: subSlug };
  const errors: string[] = [];
  const country = audience.countries[0].code;

  /* Live news + community for this exact selection. */
  const terms = sub ? sub.terms.slice(0, 5) : service.subs.map((s) => s.terms[0]);
  const query = terms.map((t) => `"${t}"`).join(" OR ");
  const live: RawTrend[] = [];
  const jobs: (() => Promise<RawTrend[]>)[] = [() => googleNews(query, audience, "7d"), () => hackerNews(sub ? sub.terms[0] : terms[0])];
  const res = await pool(jobs, 2, (j) => j());
  res.ok.forEach((r) => live.push(...r));
  errors.push(...res.errors);

  const trends: Candidate[] = [];
  const seenTitles = new Set<string>();
  const buzz = buzzCounts(live.map((l) => l.title));
  for (const [idx, it] of live.entries()) {
    const t = normalize(it.title);
    if (seenTitles.has(t)) continue;
    seenTitles.add(t);
    const match = matchText(`${it.title} ${it.summary ?? ""}`, restrict);
    if (!match || match.fit < 45) continue;
    trends.push({ key: `live:${t.slice(0, 80)}`, ...it, match, opportunity: scoreOpportunity({ ...it, match, audience, buzz: buzz[idx], learned: learnedFor(learning, match.service, match.sub, it.source) }) });
  }

  /* Keyword ideas from Google Autocomplete in the audience's main country. */
  const seeds = sub ? sub.seeds : service.subs.map((s) => s.seeds[0]);
  const queries = [...seeds, ...seeds.slice(0, 2).map((s) => `${s} vs`), ...seeds.slice(0, 2).map((s) => `how to ${s.split(" ").slice(0, 3).join(" ")}`)].slice(0, 9);
  const ac = await pool(queries, 3, async (q) => ({ q, list: await autocomplete(q, country) }));
  errors.push(...ac.errors);
  const ideas = new Map<string, { text: string; rank: number }>();
  for (const { list } of ac.ok)
    list.forEach((s, rank) => {
      const key = normalize(s);
      const prev = ideas.get(key);
      if (!prev || rank < prev.rank) ideas.set(key, { text: s, rank });
    });

  const keywords: Candidate[] = [];
  for (const [norm, { text: idea, rank }] of ideas) {
    const match = matchText(idea, restrict) ?? (sub ? { service: serviceSlug, sub: subSlug, fit: 50, matched: [], buyer: [], noise: [] } : null);
    if (!match || match.noise.length) continue;
    const opportunity = scoreOpportunity({ title: idea, source: "autocomplete", rank, match: { ...match, fit: Math.max(match.fit, 55) }, audience, learned: learnedFor(learning, match.service, match.sub, "autocomplete") });
    keywords.push({ key: `kw:${norm}`, title: idea, source: "autocomplete", sourceLabel: `Google Autocomplete ${country}`, match, opportunity });
  }
  keywords.sort((a, b) => b.opportunity.score - a.opportunity.score);
  trends.sort((a, b) => b.opportunity.score - a.opportunity.score);

  return { trends: trends.slice(0, 20), keywords: keywords.slice(0, 25), errors: errors.map((e) => e.slice(0, 160)), at: new Date().toISOString() };
}
