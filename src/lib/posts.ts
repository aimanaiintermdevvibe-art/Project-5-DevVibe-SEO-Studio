import "server-only";
import { getAudience, type AudienceId } from "@/lib/audiences";
import { SERVICES, getService, getSub } from "@/lib/taxonomy";
import { newId, store } from "@/lib/db";
import { getCompany } from "@/lib/settings";
import { linkCandidates, siteIndex } from "@/lib/site";
import { enforceLinks, wikipediaArticle } from "@/lib/links";
import { normUrl } from "@/lib/linkrules";
import { markTableFigures, runQuality } from "@/lib/quality";
import { autocomplete } from "@/lib/sources";
import { pool } from "@/lib/sources/http";
import { generateBrief, generateDraft, reviseDraft } from "@/lib/writer";
import { competitionScore, competitorReport } from "@/lib/competitors";
import { slugify } from "@/lib/markdown";
import { getLearning } from "@/lib/learning";
import { upsertKeywords, markKeywordUsed } from "@/lib/keywords";
import { runProofing } from "@/lib/proofing";
import type { HistoryItem, Opportunity, PostRow, PostStatus, QualityReport, SourceType } from "@/lib/db/types";

export const STATUS_LABEL: Record<PostStatus, string> = {
  brief: "Brief",
  draft: "Draft",
  in_review: "Waiting for approval",
  changes_requested: "Changes requested",
  approved: "Approved",
  published: "Published",
  archived: "Archived",
};

export const STEPS = [
  { key: "brief", label: "Brief" },
  { key: "draft", label: "AI draft" },
  { key: "quality", label: "Quality gate" },
  { key: "edit", label: "Human edit" },
  { key: "approval", label: "Approval" },
  { key: "publish", label: "Publish" },
] as const;

/** Who did something: a signed-in person, or the automatic 12-hour loop. */
export type Actor = { id: string | null; name: string };
export const AUTO_ACTOR: Actor = { id: null, name: "SEO Studio (auto)" };

export function stepIndex(p: PostRow): number {
  if (p.status === "published") return 6;
  if (p.status === "approved") return 5;
  if (p.status === "in_review") return 4;
  if (p.draft_md) return p.quality?.passed ? 3 : 2;
  if (p.brief) return 1;
  return 0;
}

export function historyItem(user: { name: string }, action: string, note?: string): HistoryItem {
  return { at: new Date().toISOString(), by: user.name, action, ...(note ? { note } : {}) };
}

export async function getPost(id: string): Promise<PostRow | null> {
  return store().get<PostRow>("posts", id);
}

export async function savePost(id: string, patch: Partial<PostRow>): Promise<PostRow> {
  return store().update<PostRow>("posts", id, patch as Record<string, unknown>);
}

/** Keyword ideas people type, for the topic and the target, in the audience's main country. */
async function keywordIdeas(topic: string, serviceSlug: string, subSlug: string | null, audienceId: AudienceId): Promise<string[]> {
  const country = getAudience(audienceId)?.countries[0].code ?? "US";
  const sub = getSub(serviceSlug, subSlug);
  const service = getService(serviceSlug);
  const short = topic.split(/[:\-–|]/)[0].trim().split(/\s+/).slice(0, 5).join(" ");
  const queries = [short, ...(sub?.seeds.slice(0, 2) ?? service?.subs.slice(0, 2).map((s) => s.seeds[0]) ?? [])];
  const res = await pool(queries, 3, (q) => autocomplete(q, country));
  return [...new Set(res.ok.flat())].slice(0, 30);
}

export async function createPost(
  input: {
    service: string;
    sub: string | null;
    audience: AudienceId;
    topic: string;
    kind: "hot" | "planned";
    source?: { type: SourceType; label: string; title: string; url?: string; traffic?: number; detected_at?: string; related?: string[] } | null;
    opportunity?: Opportunity | null;
    trendId?: string | null;
    keywordIdeas?: string[];
    auto?: boolean;
    refreshOf?: string | null;
    extraInstructions?: string;
  },
  actor: Actor,
): Promise<PostRow> {
  const ideas = input.keywordIdeas?.length ? input.keywordIdeas : await keywordIdeas(input.topic, input.service, input.sub, input.audience).catch(() => []);
  const post: PostRow = {
    id: newId(),
    status: "brief",
    service: input.service,
    sub_service: input.sub,
    audience: input.audience,
    created_by: actor.id,
    created_at: new Date().toISOString(),
    updated_at: new Date().toISOString(),
    kind: input.kind,
    topic: input.topic,
    source: input.source ?? null,
    trend_id: input.trendId ?? null,
    opportunity: input.opportunity ?? null,
    keyword_ideas: ideas,
    extra_instructions: input.extraInstructions,
    auto: input.auto || undefined,
    refresh_of: input.refreshOf ?? null,
    history: [historyItem(actor, input.refreshOf ? "Refresh started" : "Created", input.source ? `From ${input.source.label}` : input.refreshOf ? input.refreshOf : "Own topic")],
  };
  return store().insert<PostRow>("posts", post as unknown as Record<string, unknown> & { id: string });
}

/** Runs the quality gate with duplicate checks against the site and other posts in the app. */
export async function checkQuality(post: PostRow): Promise<QualityReport> {
  const [company, pages, posts] = await Promise.all([getCompany(), siteIndex().catch(() => []), store().list<PostRow>("posts", { limit: 500 })]);
  const refreshed = post.refresh_of?.replace(/\/$/, "");
  const others = [
    ...posts.filter((p) => p.id !== post.id && p.status !== "archived" && p.title).map((p) => ({ title: p.title!, url: `/posts/${p.id}` })),
    // A refresh is allowed to look like the page it refreshes.
    ...pages.filter((p) => (p.type === "post" || p.type === "service") && p.url.replace(/\/$/, "") !== refreshed).map((p) => ({ title: p.title, url: p.url })),
  ];
  return runQuality(post, { others, contactUrl: company.contactUrl, known: knownFigures(company) });
}

/** Figures the company itself gave (budget ranges, case study results): tables may use them without a source. */
function knownFigures(company: Awaited<ReturnType<typeof getCompany>>): string[] {
  return [...company.budgetRanges, ...company.caseStudyList.map((c) => c.results)].filter(Boolean);
}

/**
 * The AI's markdown made to follow the rules the app enforces itself: links (at least 3 related internal
 * pages, at least one authority source, nothing to software companies or tech sites, no invented URLs or
 * images; lib/links.ts) and a [[VERIFY]] note under each table whose figures have no source.
 */
export async function finishDraftText(md: string, post: PostRow): Promise<{ md: string; changes: string[] }> {
  const [company, pages] = await Promise.all([getCompany(), siteIndex().catch(() => [])]);
  const service = getService(post.service)!;
  const sub = getSub(post.service, post.sub_service);
  const titleOf = new Map(pages.map((p) => [normUrl(p.url), p.title]));
  const planned = (post.brief?.internal_links ?? []).map((l) => ({ url: l.url, title: titleOf.get(normUrl(l.url)) ?? l.anchor, anchor: l.anchor }));
  const site = linkCandidates(pages, service, sub, post.topic).map((c) => ({ url: c.url, title: c.title }));
  const { md: linked, changes } = await enforceLinks(md, {
    pages: new Set([...pages.map((p) => p.url), ...SERVICES.map((s) => s.pageUrl)].map(normUrl)),
    candidates: [...planned, ...site],
    contactUrls: [company.contactUrl, company.bookingUrl].filter(Boolean),
    wikiTerms: [post.brief?.wikipedia_topic, ...(sub?.terms.slice(0, 3) ?? []), sub?.name, post.primary_keyword, service.name].filter((t): t is string => !!t),
    sources: post.brief?.sources,
    avoid: [post.primary_keyword ?? ""],
  });
  const final = markTableFigures(linked, knownFigures(company));
  if (final !== linked) changes.push("[[VERIFY]] note added under a table with unsourced figures");
  return { md: final, changes };
}

/** Grammar + originality checks of the current draft, then the quality gate (which reads their results). */
export async function proofAndCheck(post: PostRow): Promise<{ post: PostRow; quality: QualityReport }> {
  const proofing = await runProofing(post).catch((err) => {
    console.error("[proofing]", err);
    return null;
  });
  const next = proofing ? await savePost(post.id, { proofing }) : post;
  const quality = await checkQuality(next);
  return { post: await savePost(post.id, { quality }), quality };
}

export function canEdit(p: PostRow): boolean {
  return p.status === "brief" || p.status === "draft" || p.status === "changes_requested";
}

/* ---------------- pipeline steps (shared by people's buttons and the automatic loop) ---------------- */

export async function applyBrief(post: PostRow, actor: Actor): Promise<PostRow> {
  const brief = await generateBrief(post);
  // The Wikipedia article the AI named is checked (free API), so the writer gets a source that exists.
  const sub = getSub(post.service, post.sub_service);
  const wiki = await wikipediaArticle([brief.wikipedia_topic, ...(sub?.terms.slice(0, 2) ?? []), brief.primary_keyword].filter((t): t is string => !!t)).catch(() => null);
  if (wiki) brief.sources = [{ title: wiki.title, url: wiki.url }];
  const title = brief.title_options[0] ?? post.topic;
  const next = await savePost(post.id, {
    brief,
    title,
    primary_keyword: brief.primary_keyword,
    slug: slugify(brief.slug || title),
    meta_title: brief.meta_title,
    meta_description: brief.meta_description,
    budget_range: brief.budget_range,
    history: [...post.history, historyItem(actor, "Brief generated", brief.model)],
  });
  await markKeywordUsed(brief.primary_keyword, post.audience, post.service, post.sub_service, post.id, await getLearning());
  return next;
}

export async function applyDraft(post: PostRow, actor: Actor): Promise<{ post: PostRow; quality: QualityReport; model: string }> {
  const draft = await generateDraft(post);
  const finished = await finishDraftText(draft.markdown, post);
  draft.markdown = finished.md;
  const next = await savePost(post.id, {
    status: "draft",
    title: draft.title || post.title,
    meta_title: draft.meta_title,
    meta_description: draft.meta_description,
    slug: slugify(draft.slug || post.slug || draft.title),
    excerpt: draft.excerpt,
    draft_md: draft.markdown,
    ai_draft_md: draft.markdown,
    draft_model: draft.model,
    linkedin_post: draft.linkedin_post,
    facts_checked: false,
    history: [
      ...post.history,
      historyItem(actor, "AI draft written", draft.model),
      ...(finished.changes.length ? [historyItem(actor, "Links checked", finished.changes.join("; ").slice(0, 300))] : []),
    ],
  });
  return { ...(await proofAndCheck(next)), model: draft.model };
}

export async function applyRevision(post: PostRow, actor: Actor, note: string): Promise<{ post: PostRow; quality: QualityReport; model: string }> {
  if (!post.draft_md) throw new Error("Write the draft first.");
  const report = post.quality ?? (await checkQuality(post));
  const out = await reviseDraft(post, report, note);
  const finished = await finishDraftText(out.markdown, post);
  out.markdown = finished.md;
  const next = await savePost(post.id, {
    draft_md: out.markdown,
    // An automatic revision is still "what the AI wrote"; only people's edits count as human changes.
    ...(actor.id === null ? { ai_draft_md: out.markdown } : {}),
    meta_title: out.meta_title || post.meta_title,
    meta_description: out.meta_description || post.meta_description,
    history: [
      ...post.history,
      historyItem(actor, "AI revision", out.model),
      ...(finished.changes.length ? [historyItem(actor, "Links checked", finished.changes.join("; ").slice(0, 300))] : []),
    ],
  });
  return { ...(await proofAndCheck(next)), model: out.model };
}

export async function applyCompetitors(post: PostRow, actor: Actor, urls: string[]): Promise<PostRow> {
  const keyword = post.primary_keyword || post.brief?.primary_keyword || post.topic;
  const country = getAudience(post.audience)!.countries[0].code;
  const report = await competitorReport(keyword, country, urls);
  const competition = competitionScore(report);
  let opportunity = post.opportunity;
  if (competition !== undefined && opportunity) {
    opportunity = {
      ...opportunity,
      parts: opportunity.parts.map((p) => (p.key === "ease" ? { ...p, value: 100 - competition, note: `${competition}/100 competition (${report.bigBrands} big brands in top 10)` } : p)),
    };
    opportunity.score = Math.round(opportunity.parts.reduce((sum, p) => sum + p.value * p.weight, 0));
  }
  // Google's related searches go into the keyword bank.
  if (report.related.length) {
    await upsertKeywords(
      report.related.map((k) => ({ keyword: k, audience: post.audience, source: "serp" as const, service: post.service, sub: post.sub_service })),
      await getLearning(),
    ).catch(() => null);
  }
  return savePost(post.id, { competitors: report, opportunity, history: [...post.history, historyItem(actor, "Competitors analysed", `${report.results.length} pages`)] });
}
