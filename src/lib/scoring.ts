import crypto from "node:crypto";
import { BUYER_TERMS, LEARNER_TERMS, NOISE_TERMS, SERVICES, SOFT_NOISE_TERMS, type Service, type SubService } from "@/lib/taxonomy";
import { inFocus, TIER_LABEL, TIER_WEIGHT, type Audience } from "@/lib/audiences";
import type { Match, Opportunity, ScorePart, SourceType } from "@/lib/db/types";

/* ------------------------------ text matching ------------------------------ */

function escape(s: string) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

const regexCache = new Map<string, RegExp>();
function termRegex(term: string): RegExp {
  let r = regexCache.get(term);
  if (!r) {
    r = new RegExp(`(?<![a-z0-9'’])${escape(term.toLowerCase())}(?![a-z0-9'’])`);
    regexCache.set(term, r);
  }
  return r;
}

/** Stock tickers, option symbols and finance publishers: market news, not buyer searches. */
const NOISE_PATTERNS: { re: RegExp; label: string }[] = [
  { re: /\b[A-Z]{1,5}\d{6}[CP]\d{8}\b/, label: "option symbol" },
  { re: /\((?:NASDAQ|NYSE|LSE|ASX|TSX|NSE|PSX)?:?\s?[A-Z]{1,5}\)/, label: "stock ticker" },
  { re: /\b(?:NASDAQ|NYSE|LSE|ASX):\s?[A-Z]{1,5}\b/, label: "stock ticker" },
  { re: /yahoo finance|marketbeat|seeking alpha|zacks|motley fool|benzinga|tipranks|investing\.com|simply wall st|gurufocus/i, label: "finance site" },
];

export function normalize(text: string): string {
  return text.toLowerCase().replace(/[’‘]/g, "'").replace(/\s+/g, " ");
}

function found(text: string, terms: string[] = []): string[] {
  return terms.filter((t) => termRegex(t).test(text));
}

function subFit(text: string, sub: SubService): { fit: number; matched: string[] } {
  const strong = found(text, sub.terms);
  const weak = found(text, sub.weak).filter((w) => !strong.some((s) => s.includes(w)));
  let fit = 0;
  if (strong.length) fit = 55 + (strong.length - 1) * 15 + weak.length * 8;
  else if (weak.length >= 2) fit = 30 + (weak.length - 2) * 8;
  return { fit: Math.min(100, fit), matched: [...strong, ...weak] };
}

/** Best DevVibe service/sub-service for a piece of text, or null when nothing fits. */
export function matchText(text: string, restrict?: { service?: string; sub?: string | null }): Match | null {
  const t = normalize(text);
  let best: { service: Service; sub: SubService; fit: number; matched: string[] } | null = null;
  for (const service of SERVICES) {
    if (restrict?.service && service.slug !== restrict.service) continue;
    for (const sub of service.subs) {
      if (restrict?.sub && sub.slug !== restrict.sub) continue;
      const r = subFit(t, sub);
      if (!r.fit) continue;
      if (!best || r.fit > best.fit || (r.fit === best.fit && sub.leadValue > best.sub.leadValue)) best = { service, sub, ...r };
    }
  }
  if (!best) return null;
  const noise = [...found(t, NOISE_TERMS), ...NOISE_PATTERNS.filter((p) => p.re.test(text)).map((p) => p.label)];
  const softNoise = found(t, SOFT_NOISE_TERMS);
  return {
    service: best.service.slug,
    sub: best.sub.slug,
    fit: Math.max(0, best.fit - noise.length * 25 - softNoise.length * 10),
    matched: best.matched,
    buyer: found(t, BUYER_TERMS),
    noise,
    softNoise,
    learner: found(t, LEARNER_TERMS),
  };
}

/* ------------------------------ opportunity score ------------------------------ */

export type ScoreInput = {
  title: string;
  source: SourceType;
  sourceLabel?: string;
  traffic?: number;
  publishedAt?: string;
  match: Match;
  audience: Audience;
  ai?: { fits: boolean; buyerFit: number } | null;
  /** 0-100, from competitor analysis when known. */
  competition?: number;
  /** How many other stories in the same scan cover the same thing. */
  buzz?: number;
  /** Position in Google Autocomplete (0 = first suggestion = most searched). */
  rank?: number;
  /** What the weekly analytics learned about this service/sub-service and source (see lib/learning.ts). */
  learned?: LearnedSignal | null;
  now?: number;
};

/**
 * Learned from past results. `index` is 0-100 (50 = average); `confidence` 0-1 grows with data.
 * With no data the signal is absent and the score is exactly the original six parts.
 */
export type LearnedSignal = { index: number; confidence: number; note: string; leadValue?: number | null; leadConfidence?: number };

const clamp = (n: number) => Math.max(0, Math.min(100, Math.round(n)));

function demandScore(i: ScoreInput): { value: number; note: string } {
  const buzz = i.buzz ?? 0;
  switch (i.source) {
    case "google-trends": {
      const t = i.traffic ?? 100;
      return { value: clamp(20 + 15 * Math.log10(Math.max(t, 10)) + buzz * 3), note: `~${t.toLocaleString("en-US")}+ searches` };
    }
    case "hacker-news":
    case "reddit":
    case "github": {
      const t = i.traffic ?? 200;
      return { value: clamp(10 + 15 * Math.log10(Math.max(t, 10)) + buzz * 4), note: i.sourceLabel ?? "community buzz" };
    }
    case "google-news":
    case "tech-feed":
      return {
        value: clamp(30 + Math.min(55, buzz * 9) + (i.source === "tech-feed" ? 8 : 0)),
        note: buzz ? `${buzz} related ${buzz === 1 ? "story" : "stories"} right now` : i.source === "tech-feed" ? "Official release or industry news" : "Single news story",
      };
    case "autocomplete": {
      const rank = i.rank ?? 5;
      return { value: clamp(76 - rank * 3), note: `Google suggests it #${rank + 1} as people type` };
    }
    case "search-console": {
      const t = i.traffic ?? 10;
      return { value: clamp(30 + 18 * Math.log10(Math.max(t, 1))), note: `${t.toLocaleString("en-US")} impressions for devvibe.com (Search Console, 28 days)` };
    }
    case "seo-file":
      return { value: 58, note: "From the old SEO file (it helped the site rank before)" };
    default:
      return { value: 50, note: "Chosen by the team" };
  }
}

function freshnessScore(i: ScoreInput, now: number): { value: number; note: string } {
  if (EVERGREEN.has(i.source) || !i.publishedAt) return { value: 60, note: "Evergreen topic" };
  const h = (now - new Date(i.publishedAt).getTime()) / 3600000;
  if (Number.isNaN(h)) return { value: 60, note: "Evergreen topic" };
  const value = h < 6 ? 100 : h < 24 ? 85 : h < 48 ? 65 : h < 96 ? 45 : 25;
  return { value, note: h < 1 ? "Less than an hour old" : `${Math.round(h)}h old` };
}

const EVERGREEN = new Set<SourceType>(["autocomplete", "manual", "search-console", "seo-file"]);

export function scoreOpportunity(i: ScoreInput): Opportunity {
  const now = i.now ?? Date.now();
  const svc = SERVICES.find((s) => s.slug === i.match.service);
  const sub = svc?.subs.find((s) => s.slug === i.match.sub);
  const demand = demandScore(i);
  const fresh = freshnessScore(i, now);

  let fit = i.match.fit;
  if (i.ai) fit = i.ai.fits ? Math.round((fit + i.ai.buyerFit) / 2) : Math.min(fit, 20);

  const leadBase = sub ? ({ 1: 50, 2: 72, 3: 90 } as const)[sub.leadValue] : 60;
  let lead = clamp(leadBase + Math.min(15, i.match.buyer.length * 5) - i.match.noise.length * 15 - (i.match.softNoise?.length ?? 0) * 5 - (i.match.learner?.length ?? 0) * 18);
  // Real leads (tagged with budget ranges) gradually replace the guessed lead value.
  const lc = Math.min(0.6, i.learned?.leadConfidence ?? 0);
  if (lc > 0 && typeof i.learned?.leadValue === "number") lead = clamp(lead * (1 - lc) + i.learned.leadValue * lc);

  const ease = i.competition === undefined ? 50 : clamp(100 - i.competition);
  const focus = inFocus(i.audience, i.match.sub, i.match.service);
  const aud = focus ? TIER_WEIGHT[i.audience.tier] : 35;

  const base: ScorePart[] = [
    { key: "demand", label: "Demand", value: demand.value, weight: 0.2, note: demand.note },
    { key: "freshness", label: "Freshness", value: fresh.value, weight: 0.15, note: fresh.note },
    { key: "fit", label: "Service fit", value: fit, weight: 0.25, note: i.match.matched.slice(0, 4).join(", ") || "weak match" },
    {
      key: "lead",
      label: "Lead value",
      value: lead,
      weight: 0.2,
      note: lc > 0 ? `Learned from real leads (${Math.round(lc * 100)}% weight)` : i.match.buyer.length ? `Buyer words: ${i.match.buyer.slice(0, 3).join(", ")}` : sub ? `${sub.name} leads` : "",
    },
    { key: "ease", label: "Ease of ranking", value: ease, weight: 0.1, note: i.competition === undefined ? "Unknown until competitors are checked" : `${i.competition}/100 competition` },
    { key: "audience", label: "Audience", value: aud, weight: 0.1, note: focus ? `${TIER_LABEL[i.audience.tier]} audience` : i.audience.focus?.note ?? "Outside focus" },
  ];
  // Track record: up to 15% of the score, only as much as the app has evidence for.
  const tw = i.learned ? Math.round(0.15 * Math.max(0, Math.min(1, i.learned.confidence)) * 1000) / 1000 : 0;
  const parts: ScorePart[] = base.map((p) => ({ ...p, weight: Math.round(p.weight * (1 - tw) * 1000) / 1000 }));
  if (tw > 0) parts.push({ key: "track", label: "Track record", value: clamp(i.learned!.index), weight: tw, note: i.learned!.note });
  const score = clamp(parts.reduce((s, p) => s + p.value * p.weight, 0));
  // Hot = fresh AND real demand (search traffic, community points or several stories at once).
  const kind: "hot" | "planned" = !EVERGREEN.has(i.source) && fresh.value >= 65 && demand.value >= 60 ? "hot" : "planned";

  const reasons = [
    sub ? `Fits ${svc!.name} › ${sub.name}${i.match.matched.length ? ` (${i.match.matched.slice(0, 3).join(", ")})` : ""}` : "",
    demand.note,
    fresh.value >= 65 ? `Fresh: ${fresh.note}` : "",
    i.match.buyer.length ? `Buyer intent: ${i.match.buyer.slice(0, 3).join(", ")}` : "",
    i.match.noise.length ? `Looks consumer/finance news: ${i.match.noise.join(", ")}` : "",
    i.match.softNoise?.length ? `Funding/deal news: ${i.match.softNoise.join(", ")}` : "",
    i.match.learner?.length ? `Learner intent, not a buyer: ${i.match.learner.join(", ")}` : "",
    !focus ? (i.audience.focus?.note ?? "Outside audience focus") : "",
    tw > 0 ? `Track record: ${i.learned!.note}` : "",
  ].filter(Boolean);

  return { score, parts, kind, reasons };
}

export function fingerprint(title: string, audience: string): string {
  const norm = normalize(title).replace(/[^a-z0-9 ]/g, "").replace(/\s+/g, " ").trim().slice(0, 140);
  return crypto.createHash("sha1").update(`${audience}|${norm}`).digest("hex").slice(0, 24);
}

/** Token similarity (0-1) used for duplicate checks. */
const STOP = new Set("a an and are as at be by for from how in into is it of on or our the to vs what when why with your you 2024 2025 2026 2027 guide best top".split(" "));
export function tokens(text: string): Set<string> {
  return new Set(
    normalize(text)
      .replace(/[^a-z0-9 ]/g, " ")
      .split(" ")
      .filter((w) => w.length > 2 && !STOP.has(w))
      .map((w) => w.replace(/(ies|es|s)$/, "")),
  );
}

export function similarity(a: string, b: string): number {
  const x = tokens(a);
  const y = tokens(b);
  if (!x.size || !y.size) return 0;
  let inter = 0;
  for (const t of x) if (y.has(t)) inter++;
  return inter / (x.size + y.size - inter);
}

/** For each title, how many other titles in the list are about the same thing. */
export function buzzCounts(titles: string[]): number[] {
  const sets = titles.map((x) => tokens(x));
  return sets.map((a, i) => {
    let n = 0;
    for (let j = 0; j < sets.length; j++) {
      if (i === j || !a.size) continue;
      const b = sets[j];
      let inter = 0;
      for (const w of a) if (b.has(w)) inter++;
      if (inter >= 2 && inter / (a.size + b.size - inter) >= 0.22) n++;
    }
    return n;
  });
}
