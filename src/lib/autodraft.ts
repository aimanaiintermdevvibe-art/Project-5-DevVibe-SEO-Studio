import "server-only";
import { SERVICES, getService, targetLabel } from "@/lib/taxonomy";
import { getAudience } from "@/lib/audiences";
import { getSetting, logEvent, setSetting, store } from "@/lib/db";
import { env } from "@/lib/env";
import { getUsage } from "@/lib/gemini";
import { getAuto } from "@/lib/settings";
import { similarity } from "@/lib/scoring";
import { siteIndex } from "@/lib/site";
import { serpEnabled, serpUsage } from "@/lib/sources/serpapi";
import { storedKeywords } from "@/lib/keywords";
import { applyBrief, applyCompetitors, applyDraft, applyRevision, AUTO_ACTOR, createPost } from "@/lib/posts";
import { fillImages, needsImages } from "@/lib/images";
import { notify, WRITERS } from "@/lib/notify";
import { HOT_THRESHOLD } from "@/lib/scan";
import type { KeywordRow, PostRow, TrendRow } from "@/lib/db/types";

/**
 * Second half of the 12-hour loop: for each service, the tool takes its best new topic through
 * the steps the plan marks "done by the tool" (competitor check, SEO + AI brief, AI draft, quality gate,
 * one AI revision), saves the blog, and alerts the writers in the app. A person then edits, adds proof
 * and sends it for approval. Nothing is published without a person.
 *
 * Safety limits (Settings → Automation): max drafts per service per day, minimum score, and a number of
 * Gemini calls always kept free for the team.
 */

export type AutoDraftResult = {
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

async function aiCallsLeft(reserve: number): Promise<number> {
  const u = await getUsage();
  return env.geminiDailyLimit - u.write - reserve;
}

const globalLocks = globalThis as unknown as { __autoDraftLocks?: Set<string> };
const locks = (globalLocks.__autoDraftLocks ??= new Set<string>());

export function autoDraftRunning(): boolean {
  return locks.size > 0;
}

type Candidate = { kind: "trend"; row: TrendRow; title: string; score: number } | { kind: "keyword"; row: KeywordRow; title: string; score: number };

async function record(r: AutoDraftResult): Promise<AutoDraftResult> {
  const last = await getSetting<Record<string, AutoDraftResult>>("autodraft:last", {});
  await setSetting("autodraft:last", { ...last, [r.service]: r });
  await logEvent(`autodraft.${r.status}`, { post_id: r.postId ?? null, note: `${r.name}: ${r.reason}` });
  return r;
}

export async function autoDraftService(slug: string, trigger: string): Promise<AutoDraftResult> {
  const svc = getService(slug);
  if (!svc) throw new Error(`Unknown service: ${slug}`);
  const base = { service: slug, name: svc.name, at: new Date().toISOString() };
  if (locks.has(slug)) return { ...base, status: "skipped", reason: "Already running for this service." };
  locks.add(slug);
  let post: PostRow | null = null;
  try {
    const auto = await getAuto();
    if (!auto.enabled) return record({ ...base, status: "skipped", reason: "Auto-drafting is turned off in Settings → Automation." });
    if (!env.geminiKey) return record({ ...base, status: "skipped", reason: "No Gemini key yet." });
    const left = await aiCallsLeft(auto.reserveCalls);
    if (left < 2) {
      return record({ ...base, status: "skipped", reason: `Not enough AI writing calls left today (${auto.reserveCalls} are kept for the team). Tries again next run.` });
    }

    const posts = await store().list<PostRow>("posts", { order: ["created_at", "desc"], limit: 500 });
    const today = pkDay();
    const todays = posts.filter((p) => p.auto && p.service === slug && pkDay(new Date(p.created_at)) === today).length;

    // Candidates: fresh trends first, then the keyword bank (evergreen topics the app researched).
    const since = new Date(Date.now() - 3 * 86400000).toISOString();
    const trends = (await store().list<TrendRow>("trends", { eq: { status: "new" }, gte: ["created_at", since], order: ["score", "desc"], limit: 400 })).filter(
      (t) => t.match?.service === slug && t.score >= auto.minScore && !(t.ai && !t.ai.fits),
    );
    const keywords = (await storedKeywords(slug, null, undefined, 60)).filter((k) => k.score >= auto.minScore);
    const candidates: Candidate[] = [
      ...trends.map((row) => ({ kind: "trend" as const, row, title: row.title, score: row.score })),
      ...keywords.map((row) => ({ kind: "keyword" as const, row, title: row.keyword, score: row.score + (row.status === "target" ? 8 : 0) + (row.quickWin ? 5 : 0) })),
    ].sort((a, b) => b.score - a.score || (a.kind === "trend" ? -1 : 1));

    // Never write something the site or the app already has.
    const pages = await siteIndex().catch(() => []);
    const existing = [...posts.filter((p) => p.status !== "archived").flatMap((p) => [p.title, p.topic]), ...pages.filter((p) => p.type === "post").map((p) => p.title)].filter(
      (t): t is string => !!t,
    );
    const pick = candidates.find((c) => !existing.some((x) => similarity(x, c.title) >= 0.42));
    if (!pick) return record({ ...base, status: "skipped", reason: `No new topic scored ${auto.minScore}+ that the site does not already cover.` });

    const hot = pick.kind === "trend" && pick.row.score >= HOT_THRESHOLD && pick.row.opportunity?.kind === "hot";
    const cap = auto.perServicePerDay + (hot ? 1 : 0);
    if (todays >= cap) return record({ ...base, status: "skipped", reason: `Already drafted ${todays} post(s) for this service today (limit ${auto.perServicePerDay}${hot ? " + 1 for a hot trend" : ""}).` });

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

    // Drafts first: images are added after every service's draft of this run (autoImagesService),
    // so image work never takes AI calls a later draft needs.
    const imagesNote = " Images are added after this run's drafts.";

    const audience = getAudience(post.audience)!;
    await notify({
      type: "auto-draft",
      title: `New AI draft to edit: ${post.title ?? post.topic}`,
      body: `${targetLabel(post.service, post.sub_service)} · ${audience.name} · quality ${quality.score}/100${quality.passed ? "" : " (fix the red items)"}.${imagesNote} Add proof, check facts, then send it for approval.`,
      link: `/posts/${post.id}#draft`,
      post_id: post.id,
      roles: WRITERS,
      tone: quality.passed ? "good" : "warn",
    });
    return record({ ...base, status: "drafted", reason: `${trigger}: drafted from ${pick.kind === "trend" ? "a live trend" : "the keyword bank"}`, postId: post.id, title: post.title ?? post.topic, quality: quality.score, passed: quality.passed });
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
    return record({ ...base, status: "failed", reason: reason.slice(0, 300), postId: post?.id, title: post?.title ?? post?.topic });
  } finally {
    locks.delete(slug);
  }
}

/** The whole loop, one service after another, then the images (used by "Auto-draft now" and the manual scheduler run). */
export async function autoDraftAll(trigger: string): Promise<AutoDraftResult[]> {
  const out: AutoDraftResult[] = [];
  for (const s of SERVICES) out.push(await autoDraftService(s.slug, trigger));
  for (const s of SERVICES) await autoImagesService(s.slug);
  return out;
}

export type AutoImagesResult = { service: string; posts: { id: string; title: string; ready: number; missing: number; filled: number; error?: string }[] };

/**
 * After the drafts: images for this service's recent drafts that have none yet, or whose spots were left
 * empty by a limit or a busy model. Recent = the last 36 hours (this run and the next two), so old drafts
 * do not use up the image checks.
 */
export async function autoImagesService(slug: string, maxPosts = 2, hours = 36): Promise<AutoImagesResult> {
  const since = Date.now() - hours * 3600000;
  const posts = (await store().list<PostRow>("posts", { order: ["created_at", "desc"], limit: 200 }))
    .filter((p) => p.service === slug && p.status === "draft" && Date.parse(p.created_at) >= since && needsImages(p))
    .slice(0, maxPosts);
  const out: AutoImagesResult = { service: slug, posts: [] };
  for (const p of posts) {
    const title = p.title ?? p.topic;
    try {
      const r = await fillImages(p, AUTO_ACTOR);
      out.posts.push({ id: p.id, title, ready: r.ready, missing: r.missing, filled: r.filled });
    } catch (err) {
      out.posts.push({ id: p.id, title, ready: 0, missing: 0, filled: 0, error: err instanceof Error ? err.message.slice(0, 200) : String(err) });
      // The daily image limit is shared: once it is used, the other posts wait for the next run.
      if (/limit/i.test(String(err))) break;
    }
  }
  return out;
}

export async function lastAutoDrafts(): Promise<Record<string, AutoDraftResult>> {
  return getSetting<Record<string, AutoDraftResult>>("autodraft:last", {});
}
