"use server";

import { redirect } from "next/navigation";
import { refresh } from "next/cache";
import { after } from "next/server";
import { can, endSession, ensureDemoUsers, findUserByEmail, hashPassword, requireUser, startSession, verifyPassword } from "@/lib/auth";
import { logEvent, newId, store } from "@/lib/db";
import { AUDIENCES, audienceForCountry, getAudience, nextSlot, slotLabel, type AudienceId } from "@/lib/audiences";
import { getService, getSub, SERVICES, targetLabel } from "@/lib/taxonomy";
import { applyBrief, applyCompetitors, applyDraft, applyRevision, canEdit, checkQuality, createPost, finishDraftText, getPost, historyItem, proofAndCheck, savePost } from "@/lib/posts";
import { applyFix, ignoreKey, webCheck } from "@/lib/proofing";
import { draftHash } from "@/lib/quality";
import { learnBrandVoice, VOICE_SAMPLE_URLS } from "@/lib/writer";
import { matchText, scoreOpportunity } from "@/lib/scoring";
import { notify, APPROVERS } from "@/lib/notify";
import { runScan, scanRunning } from "@/lib/scan";
import { runCrawl } from "@/lib/crawler";
import { autoDraftAll, autoDraftRunning } from "@/lib/autodraft";
import { analyticsRunning, normUrl, runWeeklyAnalytics } from "@/lib/analytics";
import { citationsRunning, MAX_QUESTIONS, runCitationCheck, saveQuestions } from "@/lib/citations";
import { getCompany, getAuto, readiness, saveAuto, saveCompany, type AutoSettings, type CaseStudy, type CompanySettings } from "@/lib/settings";
import { getLearning, learnedFor, saveLearning } from "@/lib/learning";
import { upsertKeywords } from "@/lib/keywords";
import { parseSeoFile } from "@/lib/seofile";
import { gscStatus } from "@/lib/gsc";
import { slugify } from "@/lib/markdown";
import { applyImages, keywordAlts, swapImage } from "@/lib/images";
import { retargetFeaturedAlt } from "@/lib/alt";
import { caseStudiesFromHtml, unzipHtml, type HtmlFile } from "@/lib/caseimport";
import { geminiStatus } from "@/lib/gemini";
import { env } from "@/lib/env";
import type { ActionState } from "@/components/ActionForm";
import type { KeywordRow, LeadChannel, LeadRow, LinkTaskStatus, LinkTaskType, Opportunity, PostImages, PostRow, Role, SafeUser, SourceType, TrendRow, UserRow } from "@/lib/db/types";
import {
  addTask,
  checkAllTasks,
  DIRECTORIES,
  domainOf,
  importBacklinks,
  OUR_DOMAIN,
  removeTask,
  saveCompetitors,
  TASK_STATUSES,
  TASK_TYPES,
  updateTask,
  writeProfileKit,
} from "@/lib/backlinks";
import {
  draftAnswer,
  draftEmail,
  findBrokenOnGap,
  findMentions,
  findQuestionsFree,
  findQuestionsWithGoogle,
  findResourcePages,
  GOOGLE_WHERE,
  markOutreachSent,
  markQuestionPosted,
  markRepostPosted,
  OUTREACH_STATUSES,
  PLATFORMS,
  QUESTION_STATUSES,
  removeRepost,
  setOutreachStatus,
  setQuestionStatus,
  writeRepost,
} from "@/lib/linkbuilding";

const s = (fd: FormData, k: string) => String(fd.get(k) ?? "").trim();

function errorText(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

/** Runs an action body and turns thrown errors into a message for the form. */
async function attempt(fn: () => Promise<string | void>): Promise<ActionState> {
  try {
    const ok = await fn();
    refresh();
    return { ok: ok || "Done." };
  } catch (err) {
    console.error("[action]", err);
    return { error: errorText(err) };
  }
}

async function loadEditable(postId: string): Promise<PostRow> {
  const post = await getPost(postId);
  if (!post) throw new Error("Post not found.");
  if (!canEdit(post)) throw new Error("This post is locked while it is waiting for approval or after approval.");
  return post;
}

/** Runs slow work after the response, and alerts the person who started it if it fails. */
function inBackground(user: SafeUser, label: string, fn: () => Promise<unknown>) {
  after(async () => {
    try {
      await fn();
    } catch (err) {
      console.error(`[background] ${label}`, err);
      await notify({ type: "system", title: `${label} failed`, body: errorText(err).slice(0, 300), users: [user.id], tone: "warn" });
    }
  });
}

/* ================================ auth ================================ */

export async function loginAction(_: ActionState, fd: FormData): Promise<ActionState> {
  const email = s(fd, "email").toLowerCase();
  const password = s(fd, "password");
  try {
    const seeded = await ensureDemoUsers();
    if (seeded.reason) return { error: `${seeded.reason}. Add it, restart the app and try again.` };
    const user = await findUserByEmail(email);
    if (!user || !verifyPassword(password, user.password_hash)) {
      await new Promise((r) => setTimeout(r, 600));
      return { error: "Wrong email or password." };
    }
    await startSession(user.id);
    await logEvent("login", { user_id: user.id });
  } catch (err) {
    return { error: errorText(err) };
  }
  redirect("/");
}

export async function logoutAction() {
  await endSession();
  redirect("/login");
}

/* ================================ posts ================================ */

export async function createPostAction(_: ActionState, fd: FormData): Promise<ActionState> {
  let id = "";
  try {
    const user = await requireUser();
    const service = s(fd, "service");
    const sub = s(fd, "sub") || null;
    const audience = s(fd, "audience") as AudienceId;
    const topic = s(fd, "topic");
    if (!getService(service)) throw new Error("Choose a service first.");
    if (sub && !getSub(service, sub)) throw new Error("Unknown sub-service.");
    const aud = getAudience(audience);
    if (!aud) throw new Error("Choose an audience.");
    if (topic.length < 4) throw new Error("Write a topic (at least a few words).");

    let opportunity: Opportunity | null = null;
    let source: PostRow["source"] = null;
    const sourceType = (s(fd, "sourceType") || "manual") as SourceType;
    try {
      opportunity = fd.get("opportunity") ? (JSON.parse(s(fd, "opportunity")) as Opportunity) : null;
    } catch {
      opportunity = null;
    }
    if (sourceType !== "manual") {
      source = {
        type: sourceType,
        label: s(fd, "sourceLabel") || sourceType,
        title: topic,
        url: s(fd, "sourceUrl") || undefined,
        detected_at: s(fd, "publishedAt") || new Date().toISOString(),
        related: s(fd, "related") ? s(fd, "related").split(" | ") : undefined,
      };
    }
    if (!opportunity) {
      opportunity = scoreOpportunity({
        title: topic,
        source: sourceType,
        match: { service, sub, fit: 60, matched: [], buyer: [], noise: [] },
        audience: aud,
        learned: learnedFor(await getLearning(), service, sub, sourceType),
      });
    }
    const trendId = s(fd, "trendId") || null;
    const post = await createPost(
      { service, sub, audience, topic, kind: opportunity.kind, source, opportunity, trendId, keywordIdeas: s(fd, "keywordIdeas") ? s(fd, "keywordIdeas").split(" | ") : undefined },
      user,
    );
    if (trendId)
      await store()
        .update("trends", trendId, { status: "used", postId: post.id })
        .catch(() => null);
    const keywordId = s(fd, "keywordId");
    if (keywordId) {
      const k = await store().get<KeywordRow>("keywords", keywordId);
      if (k) await store().update("keywords", k.id, { status: "used", postIds: [...(k.postIds ?? []), post.id] });
    }
    await logEvent("post.created", { post_id: post.id, user_id: user.id, note: topic });
    id = post.id;
  } catch (err) {
    return { error: errorText(err) };
  }
  redirect(`/posts/${id}`);
}

export async function createFromTrendAction(_: ActionState, fd: FormData): Promise<ActionState> {
  let id = "";
  try {
    const user = await requireUser();
    const trend = await store().get<TrendRow>("trends", s(fd, "trendId"));
    if (!trend || !trend.match) throw new Error("Trend not found.");
    const audience = (s(fd, "audience") || trend.audience) as AudienceId;
    const aud = getAudience(audience)!;
    const opportunity = scoreOpportunity({
      ...trend,
      match: trend.match,
      audience: aud,
      ai: trend.ai ? { fits: trend.ai.fits, buyerFit: trend.ai.buyerFit } : null,
      learned: learnedFor(await getLearning(), trend.match.service, trend.match.sub, trend.source),
    });
    const post = await createPost(
      {
        service: trend.match.service,
        sub: trend.match.sub,
        audience,
        topic: trend.title,
        kind: opportunity.kind,
        source: { type: trend.source, label: trend.sourceLabel, title: trend.title, url: trend.url, traffic: trend.traffic, detected_at: trend.created_at, related: trend.related },
        opportunity,
        trendId: trend.id,
        extraInstructions: trend.ai?.angle ? `Suggested angle: ${trend.ai.angle}` : undefined,
      },
      user,
    );
    await store().update("trends", trend.id, { status: "used", postId: post.id });
    await logEvent("post.created", { post_id: post.id, user_id: user.id, note: trend.title });
    id = post.id;
  } catch (err) {
    return { error: errorText(err) };
  }
  redirect(`/posts/${id}`);
}

export async function dismissTrendAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return attempt(async () => {
    const user = await requireUser();
    await store().update("trends", s(fd, "trendId"), { status: "dismissed", skipReason: `Dismissed: ${s(fd, "reason") || "not a fit"}` });
    await logEvent("trend.dismissed", { user_id: user.id });
    return "Dismissed.";
  });
}

export async function generateBriefAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return attempt(async () => {
    const user = await requireUser();
    const post = await applyBrief(await loadEditable(s(fd, "postId")), user);
    return `Brief ready (${post.brief?.model}). Check the title and keyword, then write the draft.`;
  });
}

/** Manual path (no AI key, or quota used up): a blank brief the writer fills in. */
export async function manualBriefAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return attempt(async () => {
    const user = await requireUser();
    const post = await loadEditable(s(fd, "postId"));
    const keyword = (post.keyword_ideas[0] ?? post.topic).toLowerCase().slice(0, 80);
    const service = getService(post.service)!;
    const brief = {
      title_options: [post.topic],
      primary_keyword: keyword,
      secondary_keywords: post.keyword_ideas.slice(1, 6),
      search_intent: "commercial",
      reader: "Individuals, founders, CTOs and operations leaders",
      angle: "",
      evergreen_angle: "",
      quick_answer: "",
      outline: [],
      faqs: [],
      internal_links: [{ url: service.pageUrl, anchor: service.name, where: "Intro" }],
      cta: { offer: "Discuss your project with DevVibe", placement: "Mid-article and end" },
      proof_needed: [],
      facts_to_verify: [],
      slug: slugify(keyword),
      meta_title: post.topic.slice(0, 60),
      meta_description: "",
      budget_range: "Any",
      model: "written by hand",
      generated_at: new Date().toISOString(),
    };
    await savePost(post.id, {
      brief,
      title: post.topic,
      primary_keyword: keyword,
      slug: slugify(keyword),
      meta_title: brief.meta_title,
      history: [...post.history, historyItem(user, "Brief started by hand")],
    });
    return "Blank brief created. Set the keyword, title and meta fields.";
  });
}

/** Manual path: a draft skeleton in the DevVibe structure. */
export async function manualDraftAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return attempt(async () => {
    const user = await requireUser();
    const post = await loadEditable(s(fd, "postId"));
    if (!post.brief) throw new Error("Create the brief first.");
    const company = await getCompany();
    const service = getService(post.service)!;
    const kw = post.primary_keyword ?? post.topic;
    const skeleton = [
      `Intro (2-3 sentences): the business problem behind "${kw}". Link the [${service.name}](${service.pageUrl}) page.`,
      "",
      "## Quick answer",
      "",
      "40-60 words that answer the main question directly.",
      "",
      `## What is ${kw}?`,
      "",
      "",
      "## Options and how they compare",
      "",
      "",
      "## How to decide: 5 factors",
      "",
      "",
      `## How DevVibe helps with ${kw}`,
      "",
      "[[PROOF: a matching case study from Settings: problem, solution and results in numbers]]",
      "",
      `> Discuss your project with DevVibe. [Talk to our team](${company.contactUrl}).`,
      "",
      "## Common mistakes to avoid",
      "",
      "",
      "## Conclusion",
      "",
      `[Contact DevVibe](${company.contactUrl}) to plan your next step.`,
      "",
      "## FAQs",
      "",
      "### Question 1?",
      "",
      "### Question 2?",
      "",
      "### Question 3?",
      "",
      "### Question 4?",
      "",
    ].join("\n");
    const next = await savePost(post.id, { status: "draft", draft_md: skeleton, draft_model: "written by hand", history: [...post.history, historyItem(user, "Draft started by hand")] });
    await savePost(post.id, { quality: await checkQuality(next) });
    return "Skeleton ready. Write the post in the editor.";
  });
}

export async function saveBriefAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return attempt(async () => {
    const user = await requireUser();
    const post = await loadEditable(s(fd, "postId"));
    if (!post.brief) throw new Error("Generate the brief first.");
    const secondary = s(fd, "secondary")
      .split(",")
      .map((x) => x.trim())
      .filter(Boolean);
    const company = await getCompany();
    const range = s(fd, "budget_range");
    const patch: Partial<PostRow> = {
      title: s(fd, "title") || post.title,
      primary_keyword: s(fd, "primary_keyword").toLowerCase() || post.primary_keyword,
      slug: slugify(s(fd, "slug") || post.slug || ""),
      meta_title: s(fd, "meta_title"),
      meta_description: s(fd, "meta_description"),
      extra_instructions: s(fd, "extra_instructions"),
      budget_range: [...company.budgetRanges, "Any"].includes(range) ? range : post.budget_range,
      brief: { ...post.brief, secondary_keywords: secondary, angle: s(fd, "angle") || post.brief.angle },
      history: [...post.history, historyItem(user, "Brief edited")],
    };
    const next = await savePost(post.id, patch);
    if (next.draft_md) await savePost(post.id, { quality: await checkQuality(next) });
    return "Brief saved.";
  });
}

export async function competitorsAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return attempt(async () => {
    const user = await requireUser();
    const post = await loadEditable(s(fd, "postId"));
    const company = await getCompany();
    let urls = s(fd, "urls")
      .split(/\s+/)
      .filter((u) => /^https?:\/\//.test(u));
    if (!urls.length && !env.serpApiKey) urls = company.rivals.split(/\s+/).filter((u) => /^https?:\/\//.test(u));
    const next = await applyCompetitors(post, user, urls);
    const r = next.competitors!;
    return `Analysed ${r.results.length} competitor pages${r.source === "serpapi" ? " from Google results" : ""}.`;
  });
}

export async function generateDraftAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return attempt(async () => {
    const user = await requireUser();
    const { post, quality, model } = await applyDraft(await loadEditable(s(fd, "postId")), user);
    imagesInBackground(user, post.id);
    return `Draft ready (${model}). Quality score ${quality.score}/100${quality.passed ? "" : " (fix the red items)"}. Images are being chosen in the background (about a minute).`;
  });
}

/* ================================ images ================================ */

/** Finds the post's images after the response and alerts the person when they are ready. */
function imagesInBackground(user: SafeUser, postId: string) {
  inBackground(user, "Finding images", async () => {
    const post = await getPost(postId);
    if (!post?.draft_md) return;
    const r = await applyImages(post, user);
    await notify({
      type: "auto-draft",
      title: `Images ready: ${post.title ?? post.topic}`,
      body: `${r.ready} image(s) added${r.missing ? `, ${r.missing} left for you (nothing relevant was found)` : ""}. Check them in the Images section.`,
      link: `/posts/${post.id}#images`,
      post_id: post.id,
      users: [user.id],
      tone: r.missing ? "info" : "good",
    });
  });
}

async function updateImages(postId: string, user: SafeUser, action: string, fn: (images: PostImages) => PostImages): Promise<PostRow> {
  const post = await loadEditable(postId);
  if (!post.images) throw new Error("No images yet. Use “Find images” first.");
  const next = await savePost(post.id, { images: fn(post.images), history: [...post.history.slice(-60), historyItem(user, action)] });
  return savePost(post.id, { quality: await checkQuality(next) });
}

/** Adds the focus keyword to the featured image's alt text and each section's keyword to the others (no AI). */
export async function altKeywordsAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return attempt(async () => {
    const user = await requireUser();
    const post = await loadEditable(s(fd, "postId"));
    const r = keywordAlts(post);
    if (!r) throw new Error("No images yet. Use “Find images” first.");
    const next = await savePost(post.id, { images: r.images, history: [...post.history.slice(-60), historyItem(user, "Alt texts", `${r.changed} updated with keywords`)] });
    await savePost(post.id, { quality: await checkQuality(next) });
    return r.changed ? `${r.changed} alt text(s) now carry their keyword.` : "Every alt text already carries its keyword.";
  });
}

export async function findImagesAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return attempt(async () => {
    const user = await requireUser();
    const r = await applyImages(await loadEditable(s(fd, "postId")), user);
    return `${r.ready} relevant image(s) added${r.missing ? `; ${r.missing} spot(s) left for you because nothing clearly matched` : ""}.`;
  });
}

export async function saveImageAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return attempt(async () => {
    const user = await requireUser();
    const id = s(fd, "imageId");
    const alt = s(fd, "alt").slice(0, 125);
    if (!alt) throw new Error("Alt text is required (it describes the image for screen readers and Google).");
    await updateImages(s(fd, "postId"), user, "Image text edited", (im) => ({
      ...im,
      items: im.items.map((i) => (i.id === id ? { ...i, alt, caption: s(fd, "caption").slice(0, 120) || undefined, filename: slugify(s(fd, "filename") || i.filename) || i.filename } : i)),
    }));
    return "Saved.";
  });
}

export async function swapImageAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return attempt(async () => {
    const user = await requireUser();
    const post = await loadEditable(s(fd, "postId"));
    if (!post.images) throw new Error("No images yet. Use “Find images” first.");
    const swapped = await swapImage(post, s(fd, "imageId"));
    await updateImages(post.id, user, "Image swapped", () => swapped);
    return "Swapped to the next photo that passed the relevance check.";
  });
}

export async function removeImageAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return attempt(async () => {
    const user = await requireUser();
    const id = s(fd, "imageId");
    await updateImages(s(fd, "postId"), user, "Image removed", (im) => ({
      ...im,
      items: im.items.map((i) => (i.id === id ? { ...i, status: "missing", src: undefined, thumb: undefined, credit: undefined, score: undefined, why: `Removed by ${user.name}.` } : i)),
    }));
    return "Removed. The spot stays as a reminder; add your own image or use “Find images” again.";
  });
}

export async function ownImageAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return attempt(async () => {
    const user = await requireUser();
    const id = s(fd, "imageId");
    const url = s(fd, "url");
    if (!/^https:\/\/\S+$/i.test(url)) throw new Error("Paste an https:// link to the image (for example from the WordPress media library).");
    await updateImages(s(fd, "postId"), user, "Own image added", (im) => ({
      ...im,
      items: im.items.map((i) => (i.id === id ? { ...i, status: "ready", src: url, thumb: url, width: undefined, height: undefined, credit: undefined, score: undefined, alternatives: [], why: `Added by ${user.name}.` } : i)),
    }));
    return "Image added.";
  });
}

export async function saveDraftAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return attempt(async () => {
    const user = await requireUser();
    const post = await loadEditable(s(fd, "postId"));
    const md = String(fd.get("draft_md") ?? "");
    if (md.length > 200_000) throw new Error("The post is too long.");
    const next = await savePost(post.id, { draft_md: md, status: post.status === "brief" ? "draft" : post.status, history: [...post.history.slice(-60), historyItem(user, "Draft edited")] });
    const { quality } = await proofAndCheck(next);
    return `Saved. Quality ${quality.score}/100 · ${quality.proofMarkers} proof and ${quality.verifyMarkers} fact markers left.`;
  });
}

/** Applies the link rules to the current draft (no AI): 3+ related internal pages, an authority source, nothing to software companies or tech sites. */
export async function fixLinksAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return attempt(async () => {
    const user = await requireUser();
    const post = await loadEditable(s(fd, "postId"));
    if (!post.draft_md) throw new Error("Write the draft first.");
    const { md, changes } = await finishDraftText(post.draft_md, post);
    if (md === post.draft_md) return "Links already follow the rules: 3+ related DevVibe pages and an authority source.";
    const next = await savePost(post.id, { draft_md: md, history: [...post.history.slice(-60), historyItem(user, "Links checked", changes.join("; ").slice(0, 300))] });
    await proofAndCheck(next);
    return `Done: ${changes.join("; ")}.`;
  });
}

/* ================================ grammar and originality ================================ */

function proofSummary(p: PostRow): string {
  const g = p.proofing?.grammar;
  const o = p.proofing?.originality;
  return [
    g ? (g.error ? `Grammar check could not run (${g.error}).` : `${g.total} grammar/spelling issue(s).`) : "",
    o ? (o.error && !o.sources ? `Originality check could not run (${o.error}).` : `${o.percent}% of the text matches ${o.sources} other page(s).`) : "",
  ]
    .filter(Boolean)
    .join(" ");
}

export async function proofreadAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return attempt(async () => {
    await requireUser();
    const post = await loadEditable(s(fd, "postId"));
    if (!post.draft_md) throw new Error("Write the draft first.");
    const { post: next } = await proofAndCheck(post);
    return `Checked. ${proofSummary(next)}`;
  });
}

export async function grammarFixAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return attempt(async () => {
    const user = await requireUser();
    const post = await loadEditable(s(fd, "postId"));
    const pf = post.proofing;
    const issue = pf?.grammar?.issues.find((i) => i.id === s(fd, "issueId"));
    if (!pf?.grammar || !issue) throw new Error("This issue is no longer in the list. Check again.");
    const value = String(fd.get("value") ?? "");
    if (!issue.anchor || !issue.replacements.includes(value)) throw new Error("This fix can't be applied automatically. Change it in the draft.");
    const md = post.draft_md ?? "";
    if (pf.hash !== draftHash(md)) throw new Error("The draft changed since the check. Click “Check again” first.");
    const fixed = applyFix(md, issue.anchor, value);
    if (fixed === null) throw new Error("That text is no longer in the draft. Click “Check again”.");
    const issues = pf.grammar.issues.filter((i) => i.id !== issue.id);
    const next = await savePost(post.id, {
      draft_md: fixed,
      proofing: { ...pf, hash: draftHash(fixed), grammar: { ...pf.grammar, issues, total: Math.max(0, pf.grammar.total - 1) } },
      history: [...post.history.slice(-60), historyItem(user, "Grammar fix", `"${issue.context.slice(issue.start, issue.start + issue.length)}" → "${value}"`)],
    });
    await savePost(post.id, { quality: await checkQuality(next) });
    return `Fixed: “${value}”.`;
  });
}

export async function grammarIgnoreAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return attempt(async () => {
    await requireUser();
    const post = await loadEditable(s(fd, "postId"));
    const pf = post.proofing;
    const issue = pf?.grammar?.issues.find((i) => i.id === s(fd, "issueId"));
    if (!pf?.grammar || !issue) throw new Error("This issue is no longer in the list.");
    const next = await savePost(post.id, {
      proofing: {
        ...pf,
        grammar: { ...pf.grammar, issues: pf.grammar.issues.filter((i) => i.id !== issue.id), total: Math.max(0, pf.grammar.total - 1) },
        ignored: [...new Set([...(pf.ignored ?? []), ignoreKey(issue)])].slice(-300),
      },
    });
    await savePost(post.id, { quality: await checkQuality(next) });
    return "Ignored. It won't come back on the next check.";
  });
}

export async function webCheckAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return attempt(async () => {
    await requireUser();
    const post = await loadEditable(s(fd, "postId"));
    if (!post.draft_md) throw new Error("Write the draft first.");
    const web = await webCheck(post);
    const pf = post.proofing?.hash === web.hash ? post.proofing : (await proofAndCheck(post)).post.proofing;
    const next = await savePost(post.id, { proofing: { ...(pf ?? { at: web.at, hash: web.hash }), web } });
    await savePost(post.id, { quality: await checkQuality(next) });
    return web.matches.length
      ? `${web.matches.length} match(es) found on other sites for ${web.searched.length} searched sentence(s). Rewrite them.`
      : `None of the ${web.searched.length} searched sentences were found on other sites.`;
  });
}

export async function saveSeoAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return attempt(async () => {
    const user = await requireUser();
    const post = await loadEditable(s(fd, "postId"));
    const keyword = s(fd, "primary_keyword").toLowerCase() || post.primary_keyword;
    const next = await savePost(post.id, {
      title: s(fd, "title") || post.title,
      meta_title: s(fd, "meta_title"),
      meta_description: s(fd, "meta_description"),
      slug: slugify(s(fd, "slug")),
      primary_keyword: keyword,
      linkedin_post: s(fd, "linkedin_post"),
      // The featured image's alt text always carries the focus keyword, so it follows a new keyword.
      ...(post.images && keyword && keyword !== post.primary_keyword ? { images: retargetFeaturedAlt(post.images, post.primary_keyword, keyword) } : {}),
      history: [...post.history, historyItem(user, "SEO fields edited")],
    });
    if (next.draft_md) await savePost(post.id, { quality: await checkQuality(next) });
    return "Saved.";
  });
}

export async function reviseAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return attempt(async () => {
    const user = await requireUser();
    const { quality, model } = await applyRevision(await loadEditable(s(fd, "postId")), user, s(fd, "note"));
    return `Revised (${model}). Quality ${quality.score}/100.`;
  });
}

export async function submitForApprovalAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return attempt(async () => {
    const user = await requireUser();
    const post = await loadEditable(s(fd, "postId"));
    if (!post.draft_md) throw new Error("There is no draft yet.");
    const quality = await checkQuality(post);
    if (!quality.passed) throw new Error("The quality gate has red items. Fix them first.");
    if (quality.proofMarkers) throw new Error(`Add DevVibe proof in ${quality.proofMarkers} [[PROOF]] spot(s) (or remove them) before approval.`);
    if (quality.verifyMarkers) throw new Error(`Check ${quality.verifyMarkers} [[VERIFY]] claim(s) and remove the markers before approval.`);
    if (fd.get("facts_checked") !== "on") throw new Error("Confirm that a person has checked the facts, numbers and links.");
    const audience = getAudience(post.audience)!;
    const slot = post.kind === "hot" ? null : nextSlot(audience, new Date());
    await savePost(post.id, {
      status: "in_review",
      quality,
      facts_checked: true,
      review: { submitted_by: user.name, submitted_by_id: user.id, submitted_at: new Date().toISOString() },
      history: [...post.history, historyItem(user, "Sent for approval")],
    });
    await notify({
      type: "approval",
      title: `Approval needed: ${post.title ?? post.topic}`,
      body: `${targetLabel(post.service, post.sub_service)} · ${audience.name} · quality ${quality.score}/100 · sent by ${user.name}. ${
        post.kind === "hot" ? "Hot trend: publish right after approval." : `Planned: ${slot ? slotLabel(audience, slot) : "next audience slot"}.`
      }`,
      link: `/posts/${post.id}#approval`,
      post_id: post.id,
      roles: APPROVERS,
      tone: post.kind === "hot" ? "hot" : "warn",
    });
    await logEvent("post.submitted", { post_id: post.id, user_id: user.id });
    return "Sent for approval. Approvers see an alert in the app right away.";
  });
}

export async function decideAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return attempt(async () => {
    const user = await requireUser(["approver", "admin"]);
    const post = await getPost(s(fd, "postId"));
    if (!post) throw new Error("Post not found.");
    if (post.status !== "in_review") throw new Error("This post is not waiting for approval.");
    const decision = s(fd, "decision") === "approve" ? "approved" : "changes_requested";
    const note = s(fd, "note");
    if (decision === "changes_requested" && !note) throw new Error("Write what should change.");
    const audience = getAudience(post.audience)!;
    const now = new Date();
    const slotAt = post.kind === "hot" ? now : nextSlot(audience, now);
    const slot =
      post.kind === "hot" ? { at: now.toISOString(), label: "Right away (hot trend)", mode: "now" as const } : { at: slotAt.toISOString(), label: slotLabel(audience, slotAt), mode: "slot" as const };
    await savePost(post.id, {
      status: decision,
      review: { ...(post.review ?? {}), decided_by: user.name, decided_at: now.toISOString(), decision, note },
      slot: decision === "approved" ? slot : post.slot,
      history: [...post.history, historyItem(user, decision === "approved" ? "Approved" : "Changes requested", note)],
    });
    const approved = decision === "approved";
    await notify({
      type: "decision",
      title: `${approved ? "Approved" : "Changes requested"}: ${post.title ?? post.topic}`,
      body: approved ? `${user.name} approved it. Publish: ${slot.label}.` : `${user.name}: ${note}`,
      link: `/posts/${post.id}${approved ? "#publish" : "#draft"}`,
      post_id: post.id,
      roles: approved ? ["admin"] : undefined,
      users: [post.review?.submitted_by_id, post.created_by],
      tone: approved ? "good" : "warn",
    });
    await logEvent(`post.${decision}`, { post_id: post.id, user_id: user.id, note });
    return approved ? `Approved. Publish: ${slot.label}.` : "Sent back to the writer.";
  });
}

export async function markPublishedAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return attempt(async () => {
    const user = await requireUser();
    const post = await getPost(s(fd, "postId"));
    if (!post || post.status !== "approved") throw new Error("Only approved posts can be marked as published.");
    const ready = readiness(await getCompany());
    if (!ready.ready) throw new Error(`Publishing is blocked until the company details are filled in Settings (${ready.missing} missing).`);
    const url = s(fd, "url");
    if (!/^https:\/\/(www\.)?devvibe\.com\/.+/.test(url)) throw new Error("Paste the live devvibe.com URL of the post.");
    await savePost(post.id, { status: "published", published_url: url, published_at: new Date().toISOString(), history: [...post.history, historyItem(user, "Published", url)] });
    await logEvent("post.published", { post_id: post.id, user_id: user.id, note: url });
    return "Marked as published. It is now in the blog library and the weekly analytics. Request indexing in Search Console and share it on LinkedIn in the audience's busy hours.";
  });
}

export async function reopenAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return attempt(async () => {
    const user = await requireUser();
    const post = await getPost(s(fd, "postId"));
    if (!post) throw new Error("Post not found.");
    if (post.status === "published") throw new Error("Published posts can't be reopened here.");
    if (post.status === "in_review" && !can(user, "approve") && post.created_by !== user.id && post.review?.submitted_by_id !== user.id)
      throw new Error("Only the writer or an approver can pull it back.");
    await savePost(post.id, { status: post.draft_md ? "draft" : "brief", history: [...post.history, historyItem(user, "Reopened for editing")] });
    return "Reopened for editing.";
  });
}

export async function archiveAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return attempt(async () => {
    const user = await requireUser();
    const post = await getPost(s(fd, "postId"));
    if (!post) throw new Error("Post not found.");
    await savePost(post.id, { status: "archived", history: [...post.history, historyItem(user, "Archived")] });
    await logEvent("post.archived", { post_id: post.id, user_id: user.id });
    return "Archived.";
  });
}

/** Starts a refresh of an existing blog (from the weekly analytics). */
export async function refreshBlogAction(_: ActionState, fd: FormData): Promise<ActionState> {
  let id = "";
  try {
    const user = await requireUser();
    const url = s(fd, "url");
    if (!/^https:\/\/(www\.)?devvibe\.com\/.+/.test(url)) throw new Error("Only devvibe.com blogs can be refreshed.");
    const posts = await store().list<PostRow>("posts", { limit: 500 });
    const open = posts.find((p) => p.refresh_of && normUrl(p.refresh_of) === normUrl(url) && !["published", "archived"].includes(p.status));
    if (open) {
      id = open.id;
    } else {
      const title = s(fd, "title") || url;
      const original = posts.find((p) => p.published_url && normUrl(p.published_url) === normUrl(url));
      const m = original ? null : matchText(`${title} ${url.replace(/[-/]/g, " ")}`);
      const service = original?.service ?? m?.service ?? SERVICES[0].slug;
      const sub = original?.sub_service ?? m?.sub ?? null;
      const queries = s(fd, "queries")
        .split("|")
        .map((x) => x.trim())
        .filter(Boolean);
      const post = await createPost(
        {
          service,
          sub,
          audience: original?.audience ?? "us",
          topic: title,
          kind: "planned",
          source: null,
          keywordIdeas: queries.length ? queries : undefined,
          refreshOf: url,
          extraInstructions: [
            `Refresh of ${url}. Keep the URL.`,
            s(fd, "why"),
            queries.length ? `It already gets searches for: ${queries.join(", ")}. Answer these better and use them in headings.` : "",
          ]
            .filter(Boolean)
            .join(" "),
        },
        user,
      );
      if (original?.slug) await savePost(post.id, { slug: original.slug });
      await logEvent("post.created", { post_id: post.id, user_id: user.id, note: `Refresh of ${url}` });
      id = post.id;
    }
  } catch (err) {
    return { error: errorText(err) };
  }
  redirect(`/posts/${id}`);
}

/* ================================ keywords ================================ */

export async function keywordStatusAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return attempt(async () => {
    await requireUser();
    const status = s(fd, "status") as KeywordRow["status"];
    if (!["new", "target", "ignored"].includes(status)) throw new Error("Unknown status.");
    const k = await store().get<KeywordRow>("keywords", s(fd, "keywordId"));
    if (!k) throw new Error("Keyword not found.");
    await store().update("keywords", k.id, { status });
    return status === "target" ? "Marked as a target: the 12-hour loop drafts targets first." : status === "ignored" ? "Ignored." : "Back in the list.";
  });
}

export async function startFromKeywordAction(_: ActionState, fd: FormData): Promise<ActionState> {
  let id = "";
  try {
    const user = await requireUser();
    const k = await store().get<KeywordRow>("keywords", s(fd, "keywordId"));
    if (!k) throw new Error("Keyword not found.");
    const post = await createPost(
      {
        service: k.service,
        sub: k.sub,
        audience: k.audience,
        topic: k.keyword,
        kind: "planned",
        source: { type: k.gsc ? "search-console" : "autocomplete", label: k.gsc ? "Search Console query" : "Keyword research", title: k.keyword, traffic: k.gsc?.impressions },
        opportunity: k.opportunity,
      },
      user,
    );
    await store().update("keywords", k.id, { status: "used", postIds: [...(k.postIds ?? []), post.id] });
    await logEvent("post.created", { post_id: post.id, user_id: user.id, note: k.keyword });
    id = post.id;
  } catch (err) {
    return { error: errorText(err) };
  }
  redirect(`/posts/${id}`);
}

/* ================================ leads ================================ */

const CHANNELS: LeadChannel[] = ["contact-form", "whatsapp", "booking", "email", "phone", "other"];

export async function logLeadAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return attempt(async () => {
    const user = await requireUser();
    const company = await getCompany();
    const range = s(fd, "range");
    if (!company.budgetRanges.includes(range)) throw new Error("Choose the budget range.");
    const channel = (CHANNELS.includes(s(fd, "channel") as LeadChannel) ? s(fd, "channel") : "other") as LeadChannel;
    const country = s(fd, "country").toUpperCase().slice(0, 2);
    const from = s(fd, "from"); // "post:<id>" or a URL
    let post: PostRow | null = null;
    let url = "";
    if (from.startsWith("post:")) post = await getPost(from.slice(5));
    else if (/^https?:\/\//.test(from)) url = from;
    else if (s(fd, "url")) url = s(fd, "url");
    if (url && !/^https?:\/\/(www\.)?devvibe\.com\//.test(url)) throw new Error("The page should be a devvibe.com URL.");
    const title = post ? (post.title ?? post.topic) : s(fd, "title") || url;
    const m = !post && (title || url) ? matchText(`${title} ${url.replace(/[-/]/g, " ")}`) : null;
    const service = s(fd, "service") || post?.service || (m && m.fit >= 40 ? m.service : undefined);
    const lead: LeadRow = {
      id: newId(),
      created_at: s(fd, "date") ? new Date(`${s(fd, "date")}T12:00:00Z`).toISOString() : new Date().toISOString(),
      post_id: post?.id ?? null,
      url: post?.published_url ?? (url || undefined),
      title: title || undefined,
      service: service && getService(service) ? service : undefined,
      sub: post?.sub_service ?? (m && m.service === service ? m.sub : null),
      country: country || undefined,
      audience: country ? (audienceForCountry(country)?.id ?? "other") : post?.audience,
      range,
      channel,
      note: s(fd, "note").slice(0, 500) || undefined,
      created_by: user.id,
      created_by_name: user.name,
    };
    await store().insert("leads", lead as unknown as Record<string, unknown> & { id: string });
    await logEvent("lead.logged", { post_id: lead.post_id, user_id: user.id, note: `${range} via ${channel}` });
    return "Lead saved. The weekly analytics will use it to learn which posts bring clients.";
  });
}

export async function deleteLeadAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return attempt(async () => {
    await requireUser(["admin"]);
    await store().remove("leads", s(fd, "leadId"));
    return "Lead deleted.";
  });
}

/* ================================ jobs ================================ */

export async function scanNowAction(_: ActionState): Promise<ActionState> {
  return attempt(async () => {
    const user = await requireUser();
    if (scanRunning()) throw new Error("A scan is already running. You will get an alert when it finishes.");
    inBackground(user, "Trend scan", async () => {
      const st = await runScan("manual");
      await notify({
        type: "scan",
        title: "Trend scan finished",
        body: `${st.seen} items read across ${st.services?.length ?? 0} services: ${st.matched} new matches, ${st.hot} hot, ${st.skipped} skipped. ${(st.services ?? []).reduce((a, x) => a + x.keywords.added, 0)} new keywords.`,
        link: "/trends",
        users: [user.id],
        tone: "good",
      });
    });
    return "Scanning every service in the background (2–4 minutes). You will get an alert here when it is done.";
  });
}

export async function autoDraftNowAction(_: ActionState): Promise<ActionState> {
  return attempt(async () => {
    const user = await requireUser(["admin"]);
    if (autoDraftRunning()) throw new Error("Auto-drafting is already running.");
    const auto = await getAuto();
    if (!auto.enabled) throw new Error("Auto-drafting is turned off. Turn it on in Settings → Automation.");
    inBackground(user, "Auto-draft", async () => {
      const results = await autoDraftAll("manual run");
      const drafted = results.filter((r) => r.status === "drafted").length;
      await notify({
        type: "auto-draft",
        title: `Auto-draft finished: ${drafted} new draft${drafted === 1 ? "" : "s"}`,
        body: results.map((r) => `${r.name}: ${r.status === "drafted" ? `drafted "${r.title}"` : r.reason}`).join("\n"),
        link: "/posts",
        users: [user.id],
        tone: drafted ? "good" : "info",
      });
    });
    return "Drafting the best topic of each service in the background (a few minutes per service). Alerts will appear as drafts are ready.";
  });
}

export async function crawlNowAction(_: ActionState): Promise<ActionState> {
  return attempt(async () => {
    await requireUser();
    const r = await runCrawl();
    return `Checked ${r.summary.checked} pages in ${Math.round(r.ms / 1000)}s.`;
  });
}

export async function analyticsNowAction(_: ActionState): Promise<ActionState> {
  return attempt(async () => {
    const user = await requireUser(["admin", "approver"]);
    if (analyticsRunning()) throw new Error("The weekly analytics are already running.");
    inBackground(user, "Weekly analytics", () => runWeeklyAnalytics("manual"));
    return "Building the weekly analytics in the background (about a minute). You will get an alert when it is ready.";
  });
}

export async function citationsNowAction(_: ActionState): Promise<ActionState> {
  return attempt(async () => {
    const user = await requireUser(["admin", "approver"]);
    if (citationsRunning()) throw new Error("The AI answers check is already running.");
    inBackground(user, "AI answers check", () => runCitationCheck("manual"));
    return "Asking Google AI Mode and Gemini in the background (2–3 minutes). You will get an alert when it is done.";
  });
}

export async function saveCitationQuestionsAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return attempt(async () => {
    await requireUser(["admin"]);
    const lines = s(fd, "questions").split(/\r?\n/);
    const saved = await saveQuestions(lines);
    const extra = lines.filter((l) => l.trim()).length > MAX_QUESTIONS ? ` Only the first ${MAX_QUESTIONS} are kept (each uses a SerpApi search every week).` : "";
    return `Saved ${saved.length} question(s). The next check uses them.${extra}`;
  });
}

/* ================================ settings ================================ */

export async function saveCompanyAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return attempt(async () => {
    await requireUser(["admin"]);
    const current = await getCompany();
    const next: CompanySettings = { ...current };
    const fields = ["summary", "contactUrl", "email", "phone", "whatsapp", "bookingUrl", "rivals", "brandVoice", "sameAs"] as const;
    const changed: string[] = [];
    for (const f of fields) {
      if (!fd.has(f)) continue;
      const v = s(fd, f);
      if (v !== current[f]) changed.push(f);
      next[f] = v;
    }
    if (fd.has("budgetRanges")) {
      const ranges = s(fd, "budgetRanges")
        .split("\n")
        .map((x) => x.trim())
        .filter(Boolean)
        .slice(0, 12);
      if (!ranges.length) throw new Error("Keep at least one budget range.");
      next.budgetRanges = ranges;
    }
    // Anything edited by the team is no longer "from website".
    next.fromWebsite = current.fromWebsite.filter((k) => !changed.includes(k) && fd.get(`confirm.${k}`) !== "on");
    await saveCompany(next);
    const r = readiness(next);
    return r.ready ? "Saved. All company details are in place; publishing is unlocked." : `Saved. ${r.missing} required item(s) still missing.`;
  });
}

const blankCase = (): CaseStudy => ({ id: newId(), title: "", client: "", canName: false, industry: "", country: "", service: "", sub: "", problem: "", solution: "", results: "", url: "" });

export async function saveCaseStudyAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return attempt(async () => {
    await requireUser(["admin"]);
    const company = await getCompany();
    const id = s(fd, "id");
    const existing = company.caseStudyList.find((c) => c.id === id);
    const [service, sub] = s(fd, "target").split("/");
    const item: CaseStudy = {
      ...(existing ?? blankCase()),
      title: s(fd, "title"),
      client: s(fd, "client"),
      canName: fd.get("canName") === "on",
      industry: s(fd, "industry"),
      country: s(fd, "country"),
      service: getService(service) ? service : "",
      sub: getSub(service, sub) ? sub : "",
      problem: s(fd, "problem"),
      solution: s(fd, "solution"),
      results: s(fd, "results"),
      url: s(fd, "url"),
    };
    if (!item.title) throw new Error("Give the case study a title.");
    if (item.canName && !item.client) throw new Error("Add the client's name, or untick “We may name the client in posts”.");
    if (item.url && !/^https?:\/\//.test(item.url)) throw new Error("The link should start with https://");
    const list = existing ? company.caseStudyList.map((c) => (c.id === item.id ? item : c)) : [...company.caseStudyList, item];
    await saveCompany({ ...company, caseStudyList: list });
    return existing ? "Case study updated." : `Case study added (${list.length} in total). New drafts will use it as proof.`;
  });
}

export async function deleteCaseStudyAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return attempt(async () => {
    await requireUser(["admin"]);
    const company = await getCompany();
    await saveCompany({ ...company, caseStudyList: company.caseStudyList.filter((c) => c.id !== s(fd, "id")) });
    return "Case study deleted.";
  });
}

/** Imports several case studies at once from JSON (an array of objects with the same field names). */
export async function importCaseStudiesAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return attempt(async () => {
    await requireUser(["admin"]);
    const file = fd.get("file");
    const text = file instanceof File && file.size ? await file.text() : s(fd, "json");
    if (!text) throw new Error("Choose a JSON file or paste JSON.");
    let data: unknown;
    try {
      data = JSON.parse(text);
    } catch {
      throw new Error("That is not valid JSON.");
    }
    const list = (Array.isArray(data) ? data : [data]) as Record<string, unknown>[];
    const str = (o: Record<string, unknown>, ...keys: string[]) => {
      for (const k of keys) if (typeof o[k] === "string" || typeof o[k] === "number") return String(o[k]).trim();
      return "";
    };
    const items: CaseStudy[] = list
      .filter((o) => o && typeof o === "object")
      .map((o) => {
        const guess = matchText(`${str(o, "title", "name")} ${str(o, "service")} ${str(o, "solution")}`);
        return {
          ...blankCase(),
          title: str(o, "title", "name", "project"),
          client: str(o, "client", "client_name", "company"),
          canName: o.canName === true || o.can_name === true || /^(yes|true)$/i.test(str(o, "canName", "can_name", "name_allowed")),
          industry: str(o, "industry", "client_industry"),
          country: str(o, "country", "region"),
          service: guess?.service ?? "",
          sub: guess?.sub ?? "",
          problem: str(o, "problem", "challenge"),
          solution: str(o, "solution", "approach"),
          results: str(o, "results", "result", "outcome", "results_in_numbers"),
          url: str(o, "url", "link"),
        };
      })
      .filter((c) => c.title);
    if (!items.length) throw new Error("No case studies found. Each item needs at least a title.");
    const company = await getCompany();
    await saveCompany({ ...company, caseStudyList: [...company.caseStudyList, ...items] });
    return `Imported ${items.length} case stud${items.length === 1 ? "y" : "ies"}. Check the service each one is linked to.`;
  });
}

export async function importCaseStudiesHtmlAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return attempt(async () => {
    await requireUser(["admin"]);
    const uploads = fd.getAll("files").filter((f): f is File => f instanceof File && f.size > 0);
    if (!uploads.length) throw new Error("Choose a ZIP file or one or more HTML files.");
    if (uploads.reduce((a, f) => a + f.size, 0) > 9.5 * 1024 * 1024) throw new Error("The upload is over 9.5 MB. Split the ZIP into smaller parts.");
    const files: HtmlFile[] = [];
    for (const f of uploads) {
      if (/\.zip$/i.test(f.name) || f.type.includes("zip")) files.push(...unzipHtml(Buffer.from(await f.arrayBuffer())));
      else if (/\.html?$/i.test(f.name) || f.type === "text/html") files.push({ name: f.name, html: await f.text() });
    }
    if (!files.length) throw new Error("No HTML files found. Upload .html files or a ZIP that contains them.");
    const company = await getCompany();
    const { added, skipped } = await caseStudiesFromHtml(files, company.caseStudyList);
    if (added.length) await saveCompany({ ...company, caseStudyList: [...company.caseStudyList, ...added] });
    const noResults = added.filter((c) => !c.results).length;
    return [
      `Imported ${added.length} case stud${added.length === 1 ? "y" : "ies"} from ${files.length} file(s).`,
      skipped.length ? `Skipped ${skipped.length}: ${skipped.map((x) => `${x.file} (${x.reason})`).join("; ")}.` : "",
      added.length ? "Check each one below: tick “can name the client” only where the company allows it, and check the service." : "",
      noResults ? `${noResults} have no results in numbers yet; add them if the company has them.` : "",
    ]
      .filter(Boolean)
      .join(" ");
  });
}

export async function saveSeoFileAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return attempt(async () => {
    await requireUser(["admin"]);
    const file = fd.get("file");
    let raw = s(fd, "oldSchema");
    let name = "pasted text";
    if (file instanceof File && file.size) {
      if (file.size > 3_000_000) throw new Error("The file is larger than 3 MB.");
      raw = await file.text();
      name = file.name;
    }
    const company = await getCompany();
    if (!raw) {
      await saveCompany({ ...company, oldSchema: "", oldSchemaName: "" });
      return "Old SEO file removed.";
    }
    const parsed = parseSeoFile(raw);
    if (!parsed.ok) throw new Error(parsed.error ?? "Could not read the file.");
    await saveCompany({ ...company, oldSchema: raw, oldSchemaName: name });
    let added = 0;
    if (parsed.keywords.length) {
      const learning = await getLearning();
      const inputs = AUDIENCES.filter((a) => a.tier === "primary").flatMap((a) => parsed.keywords.map((k) => ({ keyword: k, audience: a.id, source: "seo-file" as const })));
      added = (await upsertKeywords(inputs, learning)).added;
    }
    const services = Object.keys(parsed.serviceIds).length;
    return `Saved ${name}: ${Object.values(parsed.types).reduce((a, b) => a + b, 0)} schema nodes${parsed.orgId ? ", organization @id found" : ""}${services ? `, ${services} service @id(s) reused` : ""}, ${parsed.keywords.length} keywords (${added} new service-fit keywords added to the bank).`;
  });
}

export async function saveAutoAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return attempt(async () => {
    await requireUser(["admin"]);
    const num = (k: string, min: number, max: number, fallback: number) => {
      const n = Number(s(fd, k));
      return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : fallback;
    };
    const current = await getAuto();
    const next: AutoSettings = {
      enabled: fd.get("enabled") === "on",
      perServicePerDay: num("perServicePerDay", 0, 3, current.perServicePerDay),
      minScore: num("minScore", 30, 95, current.minScore),
      autoRevise: fd.get("autoRevise") === "on",
      reserveCalls: num("reserveCalls", 0, 50, current.reserveCalls),
      competitorCheck: fd.get("competitorCheck") === "on",
    };
    await saveAuto(next);
    const perDay = next.enabled ? SERVICES.length * next.perServicePerDay : 0;
    return next.enabled
      ? `Saved. Up to ${perDay} automatic draft(s) a day (about ${perDay * (next.autoRevise ? 3 : 2)} AI calls at most), keeping ${next.reserveCalls} calls for the team.`
      : "Saved. Auto-drafting is off; the 12-hour loop still finds trends and keywords.";
  });
}

export async function saveLessonsAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return attempt(async () => {
    await requireUser(["admin"]);
    const learning = await getLearning();
    const keep = fd.getAll("keep").map(String);
    await saveLearning({
      ...learning,
      manualLessons: s(fd, "manualLessons").slice(0, 4000),
      lessons: fd.has("learnedShown") ? learning.lessons.filter((_l, i) => keep.includes(String(i))) : learning.lessons,
    });
    return "Lessons saved. The AI writer follows them from the next brief or draft.";
  });
}

export async function learnVoiceAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return attempt(async () => {
    await requireUser(["admin"]);
    const urls = s(fd, "urls")
      .split(/\s+/)
      .filter((u) => /^https:\/\/(www\.)?devvibe\.com\//.test(u));
    const guide = await learnBrandVoice(urls.length ? urls : VOICE_SAMPLE_URLS);
    const company = await getCompany();
    await saveCompany({ ...company, brandVoice: guide });
    return "Brand voice updated from the blog.";
  });
}

export async function testAlertAction(_: ActionState): Promise<ActionState> {
  const user = await requireUser(["admin"]);
  await notify({ type: "system", title: "Test alert", body: "In-app alerts work. Approval requests, hot trends and new drafts appear like this.", users: [user.id], tone: "good" });
  return { ok: "Test alert sent. It pops up within 30 seconds." };
}

export async function testSearchConsoleAction(_: ActionState): Promise<ActionState> {
  await requireUser(["admin"]);
  const st = await gscStatus();
  return st.ok ? { ok: st.message } : { error: st.message };
}

export async function testGeminiAction(_: ActionState): Promise<ActionState> {
  await requireUser(["admin"]);
  const st = await geminiStatus();
  if (!st.ok) return { error: st.message };
  return { ok: `Connected. Writing model: ${st.write[0] ?? "none"} · Quick-check model: ${st.fast[0] ?? "none"} · Calls today: ${st.usage.write} writing, ${st.usage.fast} quick.` };
}

/* ================================ users ================================ */

const ROLES: Role[] = ["admin", "approver", "writer"];

export async function addUserAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return attempt(async () => {
    await requireUser(["admin"]);
    const email = s(fd, "email").toLowerCase();
    const name = s(fd, "name");
    const role = s(fd, "role") as Role;
    const password = s(fd, "password");
    if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) throw new Error("Enter a valid email.");
    if (!name) throw new Error("Enter a name.");
    if (!ROLES.includes(role)) throw new Error("Choose a role.");
    if (password.length < 10) throw new Error("Use a password of at least 10 characters.");
    if (await findUserByEmail(email)) throw new Error("That email already has an account.");
    await store().insert("users", { id: newId(), email, name, role, title: s(fd, "title"), password_hash: hashPassword(password) });
    return `Account created for ${name}.`;
  });
}

export async function updateUserAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return attempt(async () => {
    const me = await requireUser(["admin"]);
    const id = s(fd, "userId");
    const target = await store().get<UserRow>("users", id);
    if (!target) throw new Error("User not found.");
    const op = s(fd, "op");
    if (op === "delete") {
      if (id === me.id) throw new Error("You can't delete your own account.");
      await store().remove("users", id);
      return `Deleted ${target.name}.`;
    }
    const patch: Partial<UserRow> = {};
    const role = s(fd, "role") as Role;
    if (role && ROLES.includes(role)) {
      if (id === me.id && role !== "admin") throw new Error("You can't remove your own admin role.");
      patch.role = role;
    }
    const password = s(fd, "password");
    if (password) {
      if (password.length < 10) throw new Error("Use a password of at least 10 characters.");
      patch.password_hash = hashPassword(password);
    }
    await store().update("users", id, patch);
    return `Updated ${target.name}.`;
  });
}

export async function updateProfileAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return attempt(async () => {
    const me = await requireUser();
    const patch: Partial<UserRow> = { name: s(fd, "name") || me.name, title: s(fd, "title") };
    const current = s(fd, "current");
    const next = s(fd, "password");
    if (next) {
      const row = await store().get<UserRow>("users", me.id);
      if (!row || !verifyPassword(current, row.password_hash)) throw new Error("Current password is wrong.");
      if (next.length < 10) throw new Error("Use a new password of at least 10 characters.");
      patch.password_hash = hashPassword(next);
    }
    await store().update("users", me.id, patch);
    return "Profile saved.";
  });
}

/* ================================ backlinks ================================ */

/** Supabase answers this when the new "links" table has not been created yet. */
function linksTableHint(err: unknown): never {
  const msg = err instanceof Error ? err.message : String(err);
  // Only Supabase's own "no such table" errors: our messages also mention links.
  if (/public\.links|relation "?(public\.)?links"? does not exist|table '?(public\.)?links'?|schema cache/i.test(msg)) throw new Error("The backlinks table is missing: run supabase/schema.sql once more in Supabase (SQL Editor → paste → Run). It only adds what is missing.");
  throw err;
}

export async function importBacklinksAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return attempt(async () => {
    await requireUser();
    const file = fd.get("file");
    let text = s(fd, "list");
    if (file instanceof File && file.size) {
      if (file.size > 5 * 1024 * 1024) throw new Error("The file is over 5 MB.");
      text = await file.text();
    }
    if (!text) throw new Error("Upload the tool's CSV export, or paste its list of linking pages.");
    const target = s(fd, "target") === "__ours" ? OUR_DOMAIN : s(fd, "target");
    const r = await importBacklinks(text, target, s(fd, "tool") || "Pasted list").catch(linksTableHint);
    return `Imported ${r.found} backlink(s) from ${r.domains} site(s) for ${domainOf(target)}: ${r.added} new, ${r.updated} updated.`;
  });
}

export async function saveCompetitorsAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return attempt(async () => {
    await requireUser(["admin", "approver"]);
    const list = await saveCompetitors(s(fd, "competitors").split(/[\n,]+/));
    return list.length ? `Saved ${list.length} competitor(s): ${list.join(", ")}.` : "No competitors saved. Add their website addresses, one per line.";
  });
}

export async function addLinkTaskAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return attempt(async () => {
    const user = await requireUser();
    const dir = DIRECTORIES.find((d) => d.id === s(fd, "directory"));
    const type = (s(fd, "type") || (dir ? "directory" : "other")) as LinkTaskType;
    if (!(type in TASK_TYPES)) throw new Error("Choose a link type.");
    const t = await addTask(
      {
        type,
        site: dir?.name ?? s(fd, "site"),
        site_url: dir?.url ?? (s(fd, "site_url") || undefined),
        page_url: s(fd, "page_url") || undefined,
        target_url: s(fd, "target_url") || undefined,
        notes: s(fd, "notes") || dir?.note,
        directory_id: dir?.id,
      },
      user.name,
    ).catch(linksTableHint);
    return t.status === "live" ? `Added: ${t.site}. ${t.check_note ?? ""}` : `Added to the tracker: ${t.site}.${t.check_note ? ` ${t.check_note}` : ""}`;
  });
}

export async function updateLinkTaskAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return attempt(async () => {
    const user = await requireUser();
    const status = s(fd, "status") as LinkTaskStatus;
    const t = await updateTask(
      s(fd, "id"),
      {
        ...(status && status in TASK_STATUSES ? { status } : {}),
        ...(fd.has("page_url") ? { page_url: s(fd, "page_url") } : {}),
        ...(fd.has("notes") ? { notes: s(fd, "notes") } : {}),
      },
      user.name,
    );
    return `Saved: ${t.site} is ${TASK_STATUSES[t.status].toLowerCase()}.${t.check_note && t.last_checked ? ` ${t.check_note}` : ""}`;
  });
}

export async function removeLinkTaskAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return attempt(async () => {
    await requireUser();
    await removeTask(s(fd, "id"));
    return "Removed from the tracker.";
  });
}

export async function checkLinksNowAction(_: ActionState): Promise<ActionState> {
  return attempt(async () => {
    await requireUser();
    const r = await checkAllTasks().catch(linksTableHint);
    return r.checked ? `Checked ${r.checked} link(s): ${r.live} live${r.lost ? `, ${r.lost} lost` : ""}.` : "Nothing to check yet: add the page link of a posted item first.";
  });
}

export async function writeProfileKitAction(_: ActionState): Promise<ActionState> {
  return attempt(async () => {
    await requireUser(["admin", "approver"]);
    const kit = await writeProfileKit();
    return `Profile text written (${kit.model}). Copy it into each directory.`;
  });
}

/* ======================= backlinks part 2: Q&A answers, Web 2.0 articles, outreach ======================= */

const pick = <T extends string>(value: string, allowed: Record<T, unknown>): T => {
  if (!(value in allowed)) throw new Error("Choose one of the options.");
  return value as T;
};

/** "service|sub" from a sub-service select. */
function subTarget(fd: FormData): { service: string; sub: string } {
  const [service, sub] = s(fd, "target").split("|");
  if (!service || !sub) throw new Error("Choose a sub-service.");
  return { service, sub };
}

const findNote = (r: { found: number; added: number; kept: number; notes: string[] }) =>
  `${r.added} new question(s) worth answering (${r.kept} match our services out of ${r.found} found).${r.notes.length ? ` ${r.notes.join(" ")}` : ""}`;

export async function findQuestionsFreeAction(_: ActionState): Promise<ActionState> {
  return attempt(async () => {
    const user = await requireUser();
    return findNote(await findQuestionsFree(user.name).catch(linksTableHint));
  });
}

export async function findQuestionsGoogleAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return attempt(async () => {
    const user = await requireUser();
    const { service, sub } = subTarget(fd);
    const where = pick(s(fd, "where"), GOOGLE_WHERE);
    return `Google (${GOOGLE_WHERE[where]}): ${findNote(await findQuestionsWithGoogle(service, sub, where, user.name).catch(linksTableHint))}`;
  });
}

export async function draftAnswerAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return attempt(async () => {
    const user = await requireUser();
    const q = await draftAnswer(s(fd, "id"), user.name);
    return `Answer drafted (${q.draft?.model}). Read it, make it yours, then post it from your own account.`;
  });
}

export async function markQuestionPostedAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return attempt(async () => {
    const user = await requireUser();
    const withLink = fd.get("with_link") === "on";
    await markQuestionPosted(s(fd, "id"), s(fd, "answer_url"), withLink, user.name);
    return withLink ? "Marked as posted and added to the link tracker (checked every Monday)." : "Marked as posted.";
  });
}

export async function setQuestionStatusAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return attempt(async () => {
    const user = await requireUser();
    const q = await setQuestionStatus(s(fd, "id"), pick(s(fd, "status"), QUESTION_STATUSES), user.name);
    return q.status === "skipped" ? "Skipped." : "Back on the list.";
  });
}

export async function writeRepostAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return attempt(async () => {
    const user = await requireUser();
    const platform = pick(s(fd, "platform"), PLATFORMS);
    const r = await writeRepost(s(fd, "source"), platform, user.name).catch(linksTableHint);
    return `${PLATFORMS[platform].name} version written (${r.model})${r.overlap >= 25 ? `, but ${r.overlap}% of it repeats the original word for word: write it again or edit it before publishing` : ""}.`;
  });
}

export async function markRepostPostedAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return attempt(async () => {
    const user = await requireUser();
    await markRepostPosted(s(fd, "id"), s(fd, "page_url"), user.name);
    return "Marked as published and added to the link tracker.";
  });
}

export async function removeRepostAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return attempt(async () => {
    await requireUser();
    await removeRepost(s(fd, "id"));
    return "Removed.";
  });
}

export async function findMentionsAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return attempt(async () => {
    const user = await requireUser();
    const r = await findMentions(user.name, fd.get("google") === "on").catch(linksTableHint);
    return `Checked ${r.checked} page(s): ${r.unlinked} new page(s) name DevVibe without a link${r.linked ? `, ${r.linked} already link to us (added to our backlinks)` : ""}.${r.notes.length ? ` ${r.notes.join(" ")}` : ""}`;
  });
}

export async function findResourcePagesAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return attempt(async () => {
    const user = await requireUser();
    const { service, sub } = subTarget(fd);
    const r = await findResourcePages(service, sub, fd.get("authority") === "on", user.name).catch(linksTableHint);
    return `Checked ${r.checked} page(s): ${r.added} new resource page(s), ${r.withBroken} with broken links.${r.notes.length ? ` ${r.notes.join(" ")}` : ""}`;
  });
}

export async function findBrokenOnGapAction(_: ActionState): Promise<ActionState> {
  return attempt(async () => {
    const user = await requireUser();
    const r = await findBrokenOnGap(user.name).catch(linksTableHint);
    return `Checked ${r.checked} link-gap page(s): ${r.withBroken} have broken links (${r.added} new).${r.notes.length ? ` ${r.notes.join(" ")}` : ""}`;
  });
}

export async function draftEmailAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return attempt(async () => {
    const user = await requireUser();
    const o = await draftEmail(s(fd, "id"), s(fd, "our_url") || undefined, user.name);
    return `Email drafted (${o.draft?.model}). Check it, then send it from your own email.`;
  });
}

export async function markOutreachSentAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return attempt(async () => {
    const user = await requireUser();
    await markOutreachSent(s(fd, "id"), user.name);
    return "Marked as sent. The page is in the link tracker: the Monday check notices when our link appears.";
  });
}

export async function setOutreachStatusAction(_: ActionState, fd: FormData): Promise<ActionState> {
  return attempt(async () => {
    const user = await requireUser();
    const o = await setOutreachStatus(s(fd, "id"), pick(s(fd, "status"), OUTREACH_STATUSES), user.name);
    return o.status === "skipped" ? "Skipped." : "Back on the list.";
  });
}
