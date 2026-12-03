import "server-only";
import { SERVICES, getService, targetLabel } from "@/lib/taxonomy";
import { getAudience } from "@/lib/audiences";
import { getSetting, logEvent, setSetting, store } from "@/lib/db";
import { env } from "@/lib/env";
import { getUsage } from "@/lib/gemini";
import { getAuto, type AutoSettings } from "@/lib/settings";
import { similarity } from "@/lib/scoring";
import { siteIndex } from "@/lib/site";
import { serpEnabled, serpUsage } from "@/lib/sources/serpapi";
import { storedKeywords } from "@/lib/keywords";
import { applyBrief, applyCompetitors, applyDraft, applyRevision, AUTO_ACTOR, createPost } from "@/lib/posts";
import { notify, WRITERS } from "@/lib/notify";
import { HOT_THRESHOLD } from "@/lib/scan";
import type { KeywordRow, PostRow, TrendRow } from "@/lib/db/types";

/**
 * Auto-drafting, called after every 2-hour scan. Each call writes at most one draft: the best topic
 * across ALL services (fresh trends and the keyword bank), taken through the steps the plan marks
 * "done by the tool" (competitor check, SEO + AI brief, AI draft, quality gate, one AI revision).
 * Writers get an alert; a person edits, adds proof and sends it for approval. Nothing is published
 * without a person.
 *
 * Limits (Settings → Automation), so the free quotas last:
 * - planned drafts per day across all services (default 1, matching one post every 24 hours),
 *   written from the draft hour on (default 09:00 PKT),
 * - one extra draft a day for a hot trend, at any hour,
 * - minimum score, and Gemini calls always kept free for the team.
 * Services take turns: each recent auto-draft lowers that service's topics a little.
 */

export type AutoDraftResult = {
  /** Service slug of the drafted topic, or "all" when nothing was drafted. */
  service: string;
  name: string;
  status: "drafted" | "skipped" | "failed";
  reason: string;
  postId?: string;
  title?: string;
  quality?: number;
  passed?: boolean;
  at: string;
};

/** Calendar day in Pakistan (where the team works). */
function pkDay(d = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Karachi" }).format(d);
}

/** Hour of the day in Pakistan (0-23). */
function pkHour(d = new Date()): number {
  return Number(new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Karachi", hour: "numeric", hourCycle: "h23" }).format(d));
}

export const hourLabel = (h: number) => `${String(h).padStart(2, "0")}:00 PKT`;

async function aiCallsLeft(reserve: number): Promise<number> {
  const u = await getUsage();
  return env.geminiDailyLimit - u.write - reserve;
}

const globalLock = globalThis as unknown as { __autoDraftBusy?: boolean };

export function autoDraftRunning(): boolean {
  return !!globalLock.__autoDraftBusy;
}

type Candidate = { kind: "trend"; row: TrendRow; service: string; title: string; score: number } | { kind: "keyword"; row: KeywordRow; service: string; title: string; score: number };

const isHot = (c: Candidate) => c.kind === "trend" && c.row.score >= HOT_THRESHOLD && c.row.opportunity?.kind === "hot";

/** Points taken off a service's topics per auto-draft it got in the last 7 days, so services take turns. */
const TURN_PENALTY = 4;

async function record(r: AutoDraftResult): Promise<AutoDraftResult> {
  const last = await getSetting<Record<string, AutoDraftResult>>("autodraft:last", {});
  await setSetting("autodraft:last", { ...last, [r.service]: r, all: r });
  await logEvent(`autodraft.${r.status}`, { post_id: r.postId ?? null, note: `${r.name}: ${r.reason}` });
  return r;
}

/**
 * Writes the next draft if today's limits allow it. `anyHour` (the "Auto-draft now" button) skips the
 * wait for the draft hour but still respects the daily total.
 */
export async function autoDraftNext(trigger: string, opts: { anyHour?: boolean } = {}): Promise<AutoDraftResult> {
  const base = { service: "all", name: "All services", at: new Date().toISOString() };
  if (globalLock.__autoDraftBusy) return { ...base, status: "skipped", reason: "Auto-drafting is already running." };
  globalLock.__autoDraftBusy = true;
  let post: PostRow | null = null;
  let pickedName = base.name;
  let pickedService = base.service;
  try {
    const auto = await getAuto();
    if (!auto.enabled) return record({ ...base, status: "skipped", reason: "Auto-drafting is turned off in Settings → Automation." });
    if (!env.geminiKey) return record({ ...base, status: "skipped", reason: "No Gemini key yet." });

    const posts = await store().list<PostRow>("posts", { order: ["created_at", "desc"], limit: 500 });
    const today = pkDay();
    const todays = posts.filter((p) => p.auto && pkDay(new Date(p.created_at)) === today);
    const hotToday = todays.filter((p) => p.kind === "hot").length;
    const plannedToday = todays.length - hotToday;
    const plannedOpen = (opts.anyHour || pkHour() >= auto.draftHour) && plannedToday < auto.dailyTotal;
    const hotOpen = auto.hotExtra && hotToday < 1;
    if (!plannedOpen && !hotOpen) return record({ ...base, status: "skipped", reason: limitReason(auto, plannedToday, hotToday) });

    const left = await aiCallsLeft(auto.reserveCalls);
    if (left < 2) return record({ ...base, status: "skipped", reason: `Not enough AI writing calls left today (${auto.reserveCalls} are kept for the team). Tries again after the next scan.` });

    // Candidates from every service: fresh trends first, then the keyword bank (evergreen topics).
    const since = new Date(Date.now() - 3 * 86400000).toISOString();
    const trends = (await store().list<TrendRow>("trends", { eq: { status: "new" }, gte: ["created_at", since], order: ["score", "desc"], limit: 400 })).filter(
      (t) => !!t.match?.service && t.score >= auto.minScore && !(t.ai && !t.ai.fits),
    );
    const keywords = (await Promise.all(SERVICES.map((s) => storedKeywords(s.slug, null, undefined, 40)))).flat().filter((k) => k.score >= auto.minScore);
    const weekAgo = Date.now() - 7 * 86400000;
    const turns = new Map<string, number>();
    for (const p of posts) if (p.auto && Date.parse(p.created_at) >= weekAgo) turns.set(p.service, (turns.get(p.service) ?? 0) + 1);
    const penalty = (service: string) => TURN_PENALTY * (turns.get(service) ?? 0);
    const candidates: Candidate[] = [
      ...trends.map((row) => ({ kind: "trend" as const, row, service: row.match!.service, title: row.title, score: row.score - penalty(row.match!.service) })),
      ...keywords.map((row) => ({
        kind: "keyword" as const,
        row,
        service: row.service,
        title: row.keyword,
        score: row.score + (row.status === "target" ? 8 : 0) + (row.quickWin ? 5 : 0) - penalty(row.service),
      })),
    ]
      .filter((c) => plannedOpen || isHot(c))
      .sort((a, b) => b.score - a.score || (a.kind === "trend" ? -1 : 1));

    // Never write something the site or the app already has.
    const pages = await siteIndex().catch(() => []);
    const existing = [...posts.filter((p) => p.status !== "archived").flatMap((p) => [p.title, p.topic]), ...pages.filter((p) => p.type === "post").map((p) => p.title)].filter(
      (t): t is string => !!t,
    );
    const pick = candidates.find((c) => !existing.some((x) => similarity(x, c.title) >= 0.42));
    if (!pick) {
      const reason = plannedOpen ? `No new topic scored ${auto.minScore}+ that the site does not already cover.` : `No hot trend right now. ${limitReason(auto, plannedToday, hotToday)}`;
      return record({ ...base, status: "skipped", reason });
    }
    const slug = pick.service;
    const svc = getService(slug);
    if (!svc) return record({ ...base, status: "skipped", reason: `Unknown service on the best topic: ${slug}` });
    pickedService = slug;
    pickedName = svc.name;

    if (pick.kind === "trend") {
      const t = pick.row;
      post = await createPost(
        {
          service: slug,
          sub: t.match!.sub,
          audience: t.audience,
          topic: t.title,
          kind: t.opportunity?.kind ?? "planned",
          source: { type: t.source, label: t.sourceLabel, title: t.title, url: t.url, traffic: t.traffic, detected_at: t.created_at, related: t.related },
          opportunity: t.opportunity,
          trendId: t.id,
          auto: true,
          extraInstructions: t.ai?.angle ? `Suggested angle: ${t.ai.angle}` : undefined,
        },
        AUTO_ACTOR,
      );
      await store().update("trends", t.id, { status: "used", postId: post.id });
    } else {
      const k = pick.row;
      post = await createPost(
        {
          service: slug,
          sub: k.sub,
          audience: k.audience,
          topic: k.keyword,
          kind: "planned",
          source: { type: k.gsc ? "search-console" : "autocomplete", label: k.gsc ? "Search Console query" : "Keyword research", title: k.keyword, traffic: k.gsc?.impressions },
          opportunity: k.opportunity,
          auto: true,
        },
        AUTO_ACTOR,
      );
      await store().update("keywords", k.id, { status: "used", postIds: [...(k.postIds ?? []), post.id] });
    }

    // Competitor check: before the brief for keywords (the topic is the search), after it for news trends.
    const competitorsOk = async () => auto.competitorCheck && serpEnabled() && (await serpUsage().then((u) => u.used < u.limit * 0.5));
    if (pick.kind === "keyword" && (await competitorsOk())) post = await applyCompetitors(post, AUTO_ACTOR, []).catch(() => post!);
    post = await applyBrief(post, AUTO_ACTOR);
    if (pick.kind === "trend" && (await competitorsOk())) post = await applyCompetitors(post, AUTO_ACTOR, []).catch(() => post!);

    let { post: drafted, quality } = await applyDraft(post, AUTO_ACTOR);
    post = drafted;
    if (!quality.passed && auto.autoRevise && (await aiCallsLeft(auto.reserveCalls)) >= 1) {
      ({ post: drafted, quality } = await applyRevision(post, AUTO_ACTOR, "Fix every red item of the quality gate."));
      post = drafted;
    }

    const audience = getAudience(post.audience)!;
    await notify({
      type: "auto-draft",
      title: `New AI draft to edit: ${post.title ?? post.topic}`,
      body: `${targetLabel(post.service, post.sub_service)} · ${audience.name} · quality ${quality.score}/100${quality.passed ? "" : " (fix the red items)"}. Add proof, check facts, then send it for approval.`,
      link: `/posts/${post.id}#draft`,
      post_id: post.id,
      roles: WRITERS,
      tone: quality.passed ? "good" : "warn",
    });
    const source = pick.kind === "trend" ? (isHot(pick) ? "a hot trend" : "a live trend") : "the keyword bank";
    return record({ service: slug, name: svc.name, at: base.at, status: "drafted", reason: `${trigger}: drafted from ${source}`, postId: post.id, title: post.title ?? post.topic, quality: quality.score, passed: quality.passed });
  } catch (err) {
    const reason = err instanceof Error ? err.message : String(err);
    if (post) {
      await notify({
        type: "auto-draft",
        title: `Auto-draft stopped: ${post.title ?? post.topic}`,
        body: `${reason.slice(0, 200)} The post is saved; continue it by hand or try again later.`,
        link: `/posts/${post.id}`,
        post_id: post.id,
        roles: WRITERS,
        tone: "warn",
      });
    }
    return record({ service: pickedService, name: pickedName, at: base.at, status: "failed", reason: reason.slice(0, 300), postId: post?.id, title: post?.title ?? post?.topic });
  } finally {
    globalLock.__autoDraftBusy = false;
  }
}

function limitReason(auto: AutoSettings, plannedToday: number, hotToday: number): string {
  const planned =
    plannedToday >= auto.dailyTotal
      ? `Today's planned draft${auto.dailyTotal === 1 ? " is" : "s are"} done (${plannedToday}/${auto.dailyTotal}).`
      : `Planned drafts are written from ${hourLabel(auto.draftHour)}.`;
  const hot = !auto.hotExtra ? "" : hotToday >= 1 ? " The hot-trend extra is used too." : "";
  return planned + hot;
}

/** Drafts until today's limits are reached (max 3 in one go): "Auto-draft now" and manual scheduler runs. */
export async function autoDraftUntilDone(trigger: string, opts: { anyHour?: boolean } = {}): Promise<AutoDraftResult[]> {
  const out: AutoDraftResult[] = [];
  for (let i = 0; i < 3; i++) {
    const r = await autoDraftNext(trigger, opts);
    out.push(r);
    if (r.status !== "drafted") break;
  }
  return out;
}

export async function lastAutoDrafts(): Promise<Record<string, AutoDraftResult>> {
  return getSetting<Record<string, AutoDraftResult>>("autodraft:last", {});
}
