import "server-only";
import { getSetting, setSetting } from "@/lib/db";
import type { LearnedSignal } from "@/lib/scoring";
import type { SourceType } from "@/lib/db/types";

/**
 * What the app has learned from its own results. Rebuilt every week by lib/analytics.ts from:
 * - Search Console clicks, impressions and positions of every blog (tool-made and older site posts),
 * - leads logged by the team (with budget range),
 * - human decisions (approved, changes requested, archived, dismissed trends),
 * - what people changed in the AI drafts before approval.
 * It is used by the opportunity score ("Track record" and "Lead value") and by the AI writer ("lessons").
 */

export type LearnedStat = {
  key: string;
  label: string;
  /** Posts made in the app for this target, and what people decided. */
  posts: number;
  approved: number;
  changes: number;
  archived: number;
  /** Published blogs (tool-made and site posts) about this target. */
  blogs: number;
  clicks: number;
  impressions: number;
  position: number | null;
  leads: number;
  /** 0-100 average value of the leads' budget ranges. */
  leadValue: number | null;
  index: number;
  confidence: number;
  note: string;
};

export type SourceStat = { posts: number; approved: number; published: number; archived: number; dismissed: number; index: number; confidence: number };

export type Learning = {
  updated_at: string | null;
  week?: string;
  /** Keyed "service/sub" and "service". */
  targets: Record<string, LearnedStat>;
  sources: Record<string, SourceStat>;
  /** Writing lessons from approver notes, human edits and the best/worst posts (AI summary, weekly). */
  lessons: string[];
  topicInsights: string[];
  lessonsModel?: string;
  lessonsAt?: string;
  /** Lessons written by the team in Settings; always used. */
  manualLessons: string;
};

export const EMPTY_LEARNING: Learning = { updated_at: null, targets: {}, sources: {}, lessons: [], topicInsights: [], manualLessons: "" };

export async function getLearning(): Promise<Learning> {
  return { ...EMPTY_LEARNING, ...(await getSetting<Partial<Learning>>("learning", {})) };
}

export async function saveLearning(l: Learning) {
  await setSetting("learning", l);
}

/** The learned signal for a target (sub-service first, then the whole service), nudged by the source's record. */
export function learnedFor(l: Learning | null | undefined, service: string, sub: string | null | undefined, source?: SourceType): LearnedSignal | null {
  if (!l) return null;
  const stat = (sub ? l.targets[`${service}/${sub}`] : undefined) ?? l.targets[service];
  const src = source ? l.sources[source] : undefined;
  const hasStat = !!stat && stat.confidence > 0;
  const hasSrc = !!src && src.confidence > 0;
  if (!hasStat && !hasSrc) return null;
  const index = hasStat && hasSrc ? stat!.index * 0.75 + src!.index * 0.25 : hasStat ? stat!.index : src!.index;
  const confidence = hasStat ? stat!.confidence : src!.confidence * 0.5;
  const note = hasStat ? stat!.note : `${src!.approved}/${src!.posts} posts from this source approved`;
  return {
    index: Math.round(index),
    confidence,
    note,
    leadValue: stat?.leadValue ?? null,
    leadConfidence: stat ? Math.min(1, stat.leads / 5) : 0,
  };
}

/** Lessons block for AI prompts. */
export function lessonsText(l: Learning): string {
  const lines = [
    ...l.manualLessons
      .split("\n")
      .map((x) => x.replace(/^[-*•]\s*/, "").trim())
      .filter(Boolean),
    ...l.lessons,
  ];
  if (!lines.length) return "";
  return `LESSONS FROM PAST POSTS (learned from approvals, edits and results; follow them):\n${lines.map((x) => `- ${x}`).join("\n")}`;
}

/* ------------------------------ index math ------------------------------ */

const clamp = (n: number) => Math.max(0, Math.min(100, Math.round(n)));

/**
 * 0-100 track record. Each part only counts when there is data for it:
 * - results: clicks per published blog in 28 days (log scale) with a bonus for page-1 positions,
 * - leads: how many and how valuable,
 * - acceptance: share of posts people approved instead of sending back or archiving.
 */
export function targetIndex(
  s: Omit<LearnedStat, "index" | "confidence" | "note">,
  opts: { measured: boolean; leadsTracked: boolean },
): { index: number; confidence: number; note: string } {
  const parts: { v: number; w: number }[] = [];
  // Missing data is not bad data: results only count when Search Console is connected,
  // and "no leads" only counts once the team has started logging leads.
  if (opts.measured && s.blogs > 0) {
    const perBlog = s.clicks / s.blogs;
    const pos = s.position ?? 50;
    parts.push({ v: clamp(20 * Math.log2(1 + perBlog) + (pos <= 10 ? 12 : pos <= 20 ? 6 : 0)), w: 0.45 });
  }
  if (s.leads > 0 || (opts.leadsTracked && s.blogs >= 3)) {
    const v = s.leads ? 45 + 18 * Math.log2(1 + s.leads) + ((s.leadValue ?? 50) - 50) * 0.4 : 20;
    parts.push({ v: clamp(v), w: 0.35 });
  }
  const decided = s.approved + s.changes + s.archived;
  if (decided > 0) parts.push({ v: clamp((100 * s.approved) / decided), w: 0.2 });
  const w = parts.reduce((a, p) => a + p.w, 0);
  const index = w ? clamp(parts.reduce((a, p) => a + p.v * p.w, 0) / w) : 50;
  const confidence = Math.min(1, ((opts.measured ? s.blogs : 0) + s.leads * 2 + decided * 0.5) / 8);
  const note = [
    s.blogs && opts.measured ? `${s.blogs} blog${s.blogs > 1 ? "s" : ""}, ${s.clicks} clicks/28d${s.position ? `, avg position ${s.position.toFixed(1)}` : ""}` : "",
    s.leads ? `${s.leads} lead${s.leads > 1 ? "s" : ""}` : "",
    decided ? `${s.approved}/${decided} approved` : "",
  ]
    .filter(Boolean)
    .join(" · ");
  return { index, confidence: Math.round(confidence * 100) / 100, note: note || "No results yet" };
}

export function sourceIndex(s: Omit<SourceStat, "index" | "confidence">): { index: number; confidence: number } {
  const decided = s.approved + s.archived + s.dismissed;
  if (!decided) return { index: 50, confidence: 0 };
  // `approved` already includes published posts.
  return { index: clamp((100 * s.approved) / decided), confidence: Math.min(1, decided / 10) };
}
