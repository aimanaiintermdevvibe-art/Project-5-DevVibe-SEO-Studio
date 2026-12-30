import "server-only";
import crypto from "node:crypto";
import * as cheerio from "cheerio";
import { cached, getSetting, newId, setSetting, store } from "@/lib/db";
import { fetchFeed, fetchJson, fetchText, pool, USER_AGENT } from "@/lib/sources/http";
import { googleSearch, serpEnabled, serpUsage } from "@/lib/sources/serpapi";
import { generateJson } from "@/lib/gemini";
import { caseStudyLine, getCompany, relevantCaseStudies } from "@/lib/settings";
import { getService, getSub, SERVICES, targetLabel, type Service, type SubService } from "@/lib/taxonomy";
import { matchText } from "@/lib/scoring";
import { linkCandidates, siteIndex, type LinkCandidate } from "@/lib/site";
import { isDevvibe, normUrl } from "@/lib/linkrules";
import { getPost } from "@/lib/posts";
import { notify } from "@/lib/notify";
import { addTask, backlinkOverview, domainOf, getCompetitors, importBacklinks, looksSpammy, OUR_DOMAIN, sameSite } from "@/lib/backlinks";
import type { HistoryItem, OutreachRow, OutreachStatus, PostRow, QuestionRow, QuestionSource, QuestionStatus, RepostPlatform, RepostRow } from "@/lib/db/types";

/**
 * Backlinks, part 2 (free, a person posts and sends everything):
 * 1. Q&A answers: questions on Stack Exchange and Hacker News (free APIs, every Monday) and on Reddit,
 *    Quora and forums (a Google search per click), each with an AI-drafted, genuinely helpful answer.
 * 2. Web 2.0 articles: a published post rewritten for Medium, LinkedIn, Dev.to or Hashnode, linking back.
 * 3. Outreach: pages that name DevVibe without a link, resource pages, and broken links on pages that
 *    link to competitors, each with an AI-drafted email.
 * Drafts use the quick Gemini models, so they never take the daily budget the blog drafts need.
 */

const AUTO = "SEO Studio (auto)";
const month = () => new Date().toISOString().slice(0, 7);
const nowIso = () => new Date().toISOString();
const hid = (s: string) => crypto.createHash("sha1").update(s).digest("hex").slice(0, 24);
const hist = (by: string, action: string, note?: string): HistoryItem => ({ at: nowIso(), by, action, ...(note ? { note } : {}) });
const decode = (html: string) => cheerio.load(html, null, false).root().text().replace(/\s+/g, " ").trim();
const enc = encodeURIComponent;
/** Identity of a page: unlike normUrl it keeps the query (news.ycombinator.com/item?id=… are different pages). */
const urlKey = (u: string) => u.split("#")[0].replace(/\/+$/, "").toLowerCase();
const SOCIAL = /(^|\.)(facebook\.com|twitter\.com|x\.com|linkedin\.com|instagram\.com|youtube\.com|youtu\.be|pinterest\.[a-z.]+|tiktok\.com|whatsapp\.com|t\.me|threads\.net|wa\.me)$/;
type Row = Record<string, unknown> & { id: string };

/* ------------------------------ Google searches (SerpApi, counted) ------------------------------ */

export const LINK_SEARCHES_PER_MONTH = 20;
/** Same reserve the AI answers check keeps for competitor research. */
const SERP_RESERVE = 25;

export type SearchRoom = { ok: boolean; used: number; limit: number; why?: string };

export async function linkSearchRoom(): Promise<SearchRoom> {
  const used = await getSetting<number>(`usage:serpapi-links:${month()}`, 0);
  const base = { used, limit: LINK_SEARCHES_PER_MONTH };
  if (!serpEnabled()) return { ...base, ok: false, why: "Google searches need the SerpApi key (SERPAPI_KEY)." };
  if (used >= LINK_SEARCHES_PER_MONTH) return { ...base, ok: false, why: `This month's ${LINK_SEARCHES_PER_MONTH} backlink searches are used. They reset on the 1st.` };
  const u = await serpUsage();
  if (u.used >= u.limit - SERP_RESERVE) return { ...base, ok: false, why: `SerpApi: ${u.used} of ${u.limit} searches are used this month, and the last ${SERP_RESERVE} are kept for competitor research.` };
  return { ...base, ok: true };
}

async function linkSearch(query: string, tbs?: string) {
  const room = await linkSearchRoom();
  if (!room.ok) throw new Error(room.why);
  const before = (await serpUsage()).used;
  const r = await googleSearch(query, "us", { tbs });
  // A repeated search within 7 days comes from the cache and costs nothing.
  if ((await serpUsage()).used > before) await setSetting(`usage:serpapi-links:${month()}`, room.used + 1);
  return r;
}

/* ================================ 1. Q&A answers ================================ */

const SE_LABEL: Record<string, string> = {
  stackoverflow: "Stack Overflow",
  ai: "AI Stack Exchange",
  datascience: "Data Science Stack Exchange",
  softwareengineering: "Software Engineering Stack Exchange",
  robotics: "Robotics Stack Exchange",
  iot: "IoT Stack Exchange",
  electronics: "Electrical Engineering Stack Exchange",
};
const SE_BY_SERVICE: Record<string, string[]> = {
  "ai-native-engineering": ["ai", "stackoverflow"],
  "product-engineering": ["softwareengineering", "stackoverflow"],
  "robotics-connected-systems": ["robotics", "iot"],
  "enterprise-systems-automation": ["softwareengineering", "stackoverflow"],
};
const SE_BY_SUB: Record<string, string[]> = {
  "predictive-ai": ["datascience", "stackoverflow"],
  "computer-vision": ["ai", "stackoverflow"],
  "custom-hardware-development": ["electronics"],
  "rf-microwave-engineering": ["electronics"],
  "industrial-iot": ["iot", "electronics"],
};

export const SOURCE_LABEL: Record<QuestionSource, string> = { stackexchange: "Stack Exchange", hackernews: "Hacker News", reddit: "Reddit", quora: "Quora", forum: "Forum" };
export const QUESTION_STATUSES: Record<QuestionStatus, string> = { new: "New", drafted: "Answer drafted", posted: "Posted", skipped: "Skipped" };
export const GOOGLE_WHERE = { community: "Reddit and Quora", forums: "Forums and communities" } as const;
export type GoogleWhere = keyof typeof GOOGLE_WHERE;

type Found = Pick<QuestionRow, "source" | "site" | "url" | "title"> &
  Partial<Pick<QuestionRow, "ref" | "excerpt" | "tags" | "asked_at" | "answers" | "views" | "score" | "answered">> & { service?: string };

/** How worth answering a question is (0-100): fit with our services, buyer intent, freshness, few answers. */
function rankQuestion(f: Found, m: NonNullable<ReturnType<typeof matchText>>): number {
  const age = f.asked_at ? (Date.now() - Date.parse(f.asked_at)) / 86400000 : 200;
  let r = (m.fit - 30) * 0.5;
  r += age <= 14 ? 20 : age <= 60 ? 14 : age <= 180 ? 8 : 3;
  r += Math.min(15, m.buyer.length * 6);
  if (f.answers !== undefined) r += f.answers === 0 ? 12 : f.answers <= 2 ? 6 : 0;
  if (f.answered) r -= 8;
  if (f.views) r += Math.min(10, Math.log10(f.views + 1) * 3);
  r -= (m.learner?.length ?? 0) * 8 + (m.softNoise?.length ?? 0) * 5;
  // Reddit and Quora are where buyers ask for advice (and Google shows those threads).
  r += { quora: 15, reddit: 15, forum: 8, stackexchange: 0, hackernews: 0 }[f.source];
  return Math.max(0, Math.min(100, Math.round(r)));
}

export async function listQuestions(): Promise<QuestionRow[]> {
  return store().list<QuestionRow>("links", { eq: { kind: "question" }, order: ["updated_at", "desc"], limit: 1000 });
}

export type FindResult = { found: number; added: number; kept: number; notes: string[] };

/** Saves questions that fit a service (new ones as "new"; known ones keep their status and draft). */
async function saveQuestions(found: Found[], by: string, notes: string[]): Promise<FindResult> {
  const existing = new Map((await listQuestions()).map((q) => [q.id, q]));
  const rows = new Map<string, QuestionRow>();
  const t = nowIso();
  for (const f of found) {
    const id = hid(`q|${urlKey(f.url)}`);
    if (rows.has(id)) continue;
    const m = matchText(`${f.title} ${f.excerpt ?? ""} ${(f.tags ?? []).join(" ")}`, f.service ? { service: f.service } : undefined);
    if (!m || m.noise.length) continue;
    const rank = rankQuestion(f, m);
    if (rank < 20) continue;
    const old = existing.get(id);
    rows.set(id, {
      ...(old ?? {}),
      id,
      kind: "question",
      target: OUR_DOMAIN,
      status: old?.status ?? "new",
      source: f.source,
      site: f.site,
      url: f.url,
      ref: f.ref ?? old?.ref,
      title: f.title.slice(0, 300),
      excerpt: f.excerpt?.slice(0, 400) ?? old?.excerpt,
      tags: f.tags ?? old?.tags,
      service: m.service,
      sub_service: m.sub,
      asked_at: f.asked_at ?? old?.asked_at,
      answers: f.answers ?? old?.answers,
      views: f.views ?? old?.views,
      score: f.score ?? old?.score,
      answered: f.answered ?? old?.answered,
      rank,
      found_at: old?.found_at ?? t,
      found_by: old?.found_by ?? by,
      created_at: old?.created_at ?? t,
      updated_at: t,
      history: old?.history ?? [hist(by, "Found", f.site)],
    });
  }
  if (rows.size) await store().upsertMany("links", [...rows.values()] as unknown as Row[]);
  // Old questions nobody picked up are cleared after 4 months (skipped ones after 2).
  const cutoff = (days: number) => new Date(Date.now() - days * 86400000).toISOString();
  for (const q of existing.values()) {
    if (rows.has(q.id)) continue;
    if ((q.status === "new" && q.found_at < cutoff(120)) || (q.status === "skipped" && q.updated_at < cutoff(60))) await store().remove("links", q.id);
  }
  return { found: found.length, added: [...rows.keys()].filter((id) => !existing.has(id)).length, kept: rows.size, notes };
}

type SeItem = { question_id: number; title: string; link: string; tags: string[]; answer_count: number; is_answered: boolean; accepted_answer_id?: number; view_count: number; score: number; creation_date: number };

/** Free: Stack Exchange (past year, still open) and Ask HN (past 2 weeks, still open for replies) for every sub-service. */
export async function findQuestionsFree(by = AUTO): Promise<FindResult> {
  const yearAgo = Math.floor(Date.now() / 1000) - 365 * 86400;
  const hnSince = Math.floor(Date.now() / 1000) - 14 * 86400;
  const jobs: { service: Service; sub: SubService; site?: string }[] = [];
  for (const service of SERVICES)
    for (const sub of service.subs) {
      for (const site of SE_BY_SUB[sub.slug] ?? SE_BY_SERVICE[service.slug] ?? ["stackoverflow"]) jobs.push({ service, sub, site });
      jobs.push({ service, sub });
    }
  const found: Found[] = [];
  const notes: string[] = [];
  let seStop = "";
  const res = await pool(jobs, 3, async (j) => {
    const term = j.sub.terms[0];
    if (!j.site) {
      const data = await cached(`qa:hn:${term}`, 12 * 60, () =>
        fetchJson<{ hits: { objectID: string; title?: string; story_text?: string; points?: number; num_comments?: number; created_at: string }[] }>(
          `https://hn.algolia.com/api/v1/search?query=${enc(term)}&tags=ask_hn&numericFilters=created_at_i>${hnSince}&hitsPerPage=5`,
        ),
      );
      // Only real questions ("Ask HN: …" or a question mark): the ask_hn tag also returns "Tell HN" posts.
      for (const h of data.hits)
        if (h.title && (/^ask hn/i.test(h.title) || h.title.includes("?")) && !/^tell hn/i.test(h.title))
          found.push({
            source: "hackernews",
            site: "Hacker News",
            url: `https://news.ycombinator.com/item?id=${h.objectID}`,
            ref: `hn:${h.objectID}`,
            title: h.title,
            excerpt: h.story_text ? decode(h.story_text).slice(0, 400) : undefined,
            asked_at: h.created_at,
            answers: h.num_comments ?? 0,
            score: h.points,
            service: j.service.slug,
          });
      return;
    }
    if (seStop) return;
    // Cached 12 hours: without a key Stack Exchange allows 300 requests a day per server.
    const data = await cached(`qa:se:${j.site}:${term}`, 12 * 60, () =>
      fetchJson<{ items?: SeItem[]; backoff?: number; quota_remaining?: number }>(
        `https://api.stackexchange.com/2.3/search/advanced?order=desc&sort=activity&title=${enc(term)}&site=${j.site}&fromdate=${yearAgo}&closed=False&pagesize=6`,
      ),
    ).catch((err) => {
      seStop = `Stack Exchange stopped answering (${err instanceof Error ? err.message : String(err)}); the rest is searched next time.`;
      throw err;
    });
    if (data.backoff || (data.quota_remaining ?? 100) < 10) seStop ||= "Stack Exchange asked us to slow down; the rest is searched next time.";
    for (const it of data.items ?? [])
      found.push({
        source: "stackexchange",
        site: SE_LABEL[j.site] ?? j.site,
        url: it.link,
        ref: `se:${j.site}:${it.question_id}`,
        title: decode(it.title),
        tags: it.tags.slice(0, 5),
        asked_at: new Date(it.creation_date * 1000).toISOString(),
        answers: it.answer_count,
        answered: !!it.accepted_answer_id,
        views: it.view_count,
        score: it.score,
        service: j.service.slug,
      });
  });
  if (seStop) notes.push(seStop);
  if (res.errors.length && !seStop) notes.push(`${res.errors.length} search(es) failed: ${res.errors[0].slice(0, 120)}`);
  return saveQuestions(found, by, notes);
}

/** "Mar 3, 2025" or "3 days ago" (Google's result date) → ISO date. */
function serpDate(d?: string): string | undefined {
  if (!d) return undefined;
  const rel = d.match(/(\d+)\s+(minute|hour|day|week|month|year)s?\s+ago/i);
  if (rel) {
    const unit = { minute: 6e4, hour: 36e5, day: 864e5, week: 6048e5, month: 2592e6, year: 31536e6 }[rel[2].toLowerCase() as "day"];
    return new Date(Date.now() - Number(rel[1]) * unit).toISOString();
  }
  const t = Date.parse(d);
  return Number.isFinite(t) ? new Date(t).toISOString() : undefined;
}

/** One Google search (counted): questions on Reddit and Quora, or on forums, for one sub-service (past year). */
export async function findQuestionsWithGoogle(serviceSlug: string, subSlug: string, where: GoogleWhere, by: string): Promise<FindResult & { query: string }> {
  const service = getService(serviceSlug);
  const sub = getSub(serviceSlug, subSlug);
  if (!service || !sub) throw new Error("Choose a sub-service.");
  const phrase = (sub.seeds[0] ?? sub.terms[0]).replace(/\s+(for|of|in|to|a|an)$/i, "");
  const query =
    where === "community"
      ? `(site:reddit.com OR site:quora.com) ${phrase}`
      : `"${sub.terms[0]}" (inurl:forum OR inurl:forums OR inurl:community OR inurl:discuss OR inurl:thread) -site:reddit.com -site:quora.com -site:${OUR_DOMAIN}`;
  const r = await linkSearch(query, "qdr:y");
  const found: Found[] = [];
  for (const o of r.organic) {
    const d = o.domain;
    let url = o.link.split("#")[0];
    let source: QuestionSource;
    let site: string;
    if (sameSite(d, "reddit.com")) {
      const m = new URL(url).pathname.match(/^\/r\/([^/]+)\/comments\//);
      if (!m || /official/i.test(m[1])) continue; // a company's own subreddit
      source = "reddit";
      site = `r/${m[1]}`;
    } else if (sameSite(d, "quora.com")) {
      if (d !== "quora.com") continue; // Spaces (x.quora.com) are posts, not questions
      const path = new URL(url).pathname;
      if (/^\/(profile|topic|search|spaces?|q)\b/.test(path) || path === "/") continue;
      url = url.replace(/\/answers?\/[^/?#]+.*$/, "");
      source = "quora";
      site = "Quora";
    } else {
      if (looksSpammy(d) || SOCIAL.test(d) || sameSite(d, OUR_DOMAIN)) continue;
      source = "forum";
      site = d;
    }
    const title = o.title
      .replace(/\s*[-|:]\s*Quora$/i, "")
      .replace(/\s*:\s*r\/\w+$/i, "")
      .replace(/\s*[-|]\s*Reddit$/i, "")
      .replace(/\s*\.\.\.$/, "…")
      .trim();
    found.push({ source, site, url, title, excerpt: o.snippet, asked_at: serpDate(o.date), service: service.slug });
  }
  return { ...(await saveQuestions(found, by, [])), query };
}

/** The question's full text where it can be read (Stack Exchange and HN APIs, or the forum page). */
async function questionBody(q: QuestionRow): Promise<string> {
  const [kind, a, b] = (q.ref ?? "").split(":");
  if (kind === "se" && a && b) {
    const data = await fetchJson<{ items?: { body?: string }[] }>(`https://api.stackexchange.com/2.3/questions/${b}?site=${a}&filter=withbody`);
    return decode(data.items?.[0]?.body ?? "").slice(0, 3000);
  }
  if (kind === "hn" && a) {
    const data = await fetchJson<{ text?: string }>(`https://hn.algolia.com/api/v1/items/${a}`);
    return decode(data.text ?? "").slice(0, 3000);
  }
  if (q.source === "forum") {
    const r = await fetchText(q.url, { timeoutMs: 15000, retry429: false, headers: { Accept: "text/html" } });
    if (r.status >= 400) return "";
    const $ = cheerio.load(r.text);
    $("script, style, noscript, nav, header, footer, aside, form").remove();
    return ($("article").first().text() || $("main").first().text() || $("body").text()).replace(/\s+/g, " ").trim().slice(0, 3000);
  }
  return ""; // Reddit and Quora block automatic reading: the title and Google's snippet are used.
}

/** Sites where links and self-promotion get answers removed: the draft carries no link and no company name. */
const NO_LINK: QuestionSource[] = ["stackexchange", "reddit", "hackernews"];

const PLATFORM_RULES: Record<QuestionSource, string> = {
  stackexchange:
    "Stack Exchange rules: answer the exact technical question (steps, code or configuration where it helps). Self-promotion gets answers deleted there: no links, and do not mention DevVibe or any company.",
  hackernews: "Hacker News readers dislike marketing: be concise, technical and candid about trade-offs. No links, and do not mention DevVibe or any company.",
  reddit:
    "Reddit: write like a practitioner replying in the thread, conversational and specific. Most subreddits remove self-promotion: no links, and do not name DevVibe (the poster's profile shows where they work). Experience can be mentioned as 'in projects I've worked on'.",
  quora: "Quora: start with a direct one-sentence answer, then explain. One link is fine if it truly helps, with a short disclosure that you work at DevVibe.",
  forum: "Forums: answer like a helpful member. One helpful link at most, with a short disclosure that you work at DevVibe, and only if forum rules allow links.",
};

const pageList = (cands: LinkCandidate[]) => cands.map((x) => `- ${x.url} | ${x.title} | ${x.why}`).join("\n");

/** Paragraphs and "- " points as text with blank lines (the quick models drop line breaks inside JSON text). */
function joinBlocks(parts: (string | string[] | undefined)[]): string {
  return parts
    .map((p) => (Array.isArray(p) ? p.map((x) => x.trim().replace(/^[-*•]\s*/, "")).filter(Boolean).map((x) => `- ${x}`).join("\n") : (p ?? "").trim()))
    .filter(Boolean)
    .join("\n\n");
}

/** One quick AI call: a genuinely helpful answer, with at most one link to one of our pages (none where links get removed). */
export async function draftAnswer(id: string, by: string): Promise<QuestionRow> {
  const q = await store().get<QuestionRow>("links", id);
  if (!q || q.kind !== "question") throw new Error("Question not found.");
  const service = getService(q.service);
  if (!service) throw new Error("This question's service no longer exists.");
  const sub = getSub(q.service, q.sub_service);
  const [body, pages, c] = await Promise.all([questionBody(q).catch(() => ""), siteIndex().catch(() => []), getCompany()]);
  const linking = !NO_LINK.includes(q.source);
  const cands = linking ? linkCandidates(pages, service, sub, q.title, 8).filter((x) => !/contact/i.test(x.url)) : [];
  const cases = relevantCaseStudies(c.caseStudyList, q.service, q.sub_service ?? null, 3);
  const s = { type: "string" };
  const list = { type: "array", items: s };
  const { data, model } = await generateJson<{ opening: string; points: string[]; paragraphs: string[]; link_url: string; link_reason: string; fit: number; notes: string }>({
    purpose: "fast",
    temperature: 0.5,
    schema: {
      type: "object",
      properties: { opening: s, points: list, paragraphs: list, link_url: s, link_reason: s, fit: { type: "number" }, notes: s },
      required: ["opening", "points", "paragraphs", "link_url", "link_reason", "fit", "notes"],
    },
    system: [
      `You draft answers that an engineer at ${c.companyName} (${c.summary}) will review and post on ${q.site} from their own account.`,
      "The answer must genuinely help the person who asked: answer the question first, with concrete steps, options and trade-offs from real practice.",
      "No sales pitch, no 'contact us', no 'we are the best'. Never invent numbers, clients, results or quotes. No headings, no emojis.",
      PLATFORM_RULES[q.source],
    ].join("\n"),
    prompt: [
      `QUESTION (${q.site}): ${q.title}`,
      body ? `DETAILS:\n${body.slice(0, 2500)}` : q.excerpt ? `SEARCH SNIPPET (the page itself could not be read; answer the title's question and do not assume other details):\n${q.excerpt}` : "",
      q.tags?.length ? `TAGS: ${q.tags.join(", ")}` : "",
      `OUR EXPERTISE: ${targetLabel(q.service, q.sub_service)}`,
      cases.length ? `OUR REAL PROJECTS (draw on one only if it truly helps, as experience, without selling):\n${cases.map(caseStudyLine).join("\n")}` : "",
      linking && cands.length ? `OUR PAGES (a link is optional; prefer a helpful article over a service page):\n${pageList(cands)}` : "Do not include any links or URLs.",
      "The whole answer is 120-280 words, written as:",
      "opening (1-2 sentences that answer directly); points (0-6 short steps or options, only if a list helps; each one sentence or two); paragraphs (1-3 short paragraphs after the points: trade-offs, a tip from practice, the closing thought).",
      linking ? "If you link, put the full URL in one of the paragraphs and end that paragraph with a short disclosure that you work at DevVibe." : "",
      `link_url (the URL from OUR PAGES you used, or empty); link_reason (why it helps this person, or empty);`,
      "fit (0-100: how well our expertise fits; under 40 means it is better to skip this question); notes (one or two short sentences: what to check or add before posting).",
    ]
      .filter(Boolean)
      .join("\n\n"),
  });
  let text = joinBlocks([data.opening, data.points, ...(data.paragraphs ?? [])]);
  const allowed = new Set(cands.map((x) => normUrl(x.url)));
  let link = data.link_url?.trim() || undefined;
  const extraNotes: string[] = [];
  if (link && !allowed.has(normUrl(link))) {
    text = text.split(link).join("");
    extraNotes.push("A link the AI added was removed.");
    link = undefined;
  }
  // Any other devvibe.com address in the text must be one of the allowed pages, too.
  for (const u of text.match(/https?:\/\/[^\s)]+/g) ?? []) if (isDevvibe(u) && !allowed.has(normUrl(u.replace(/[.,;]+$/, "")))) text = text.split(u).join("");
  if (link && !text.includes(link)) link = undefined;
  if (link && !/devvibe/i.test(text.replace(link, ""))) text += `\n\n(Disclosure: I work at ${c.companyName}.)`;
  if (!linking) extraNotes.push(`${q.site} removes self-promotion, so this answer has no link: it builds the name through your profile.`);
  const draft = { text, link_url: link, link_reason: link ? data.link_reason : undefined, fit: Math.round(data.fit), notes: [data.notes, ...extraNotes].filter(Boolean).join(" "), model, at: nowIso(), by };
  return store().update<QuestionRow>("links", id, { draft, status: q.status === "posted" ? "posted" : "drafted", history: [...q.history.slice(-30), hist(by, "Answer drafted", model)] });
}

/** The person posted the answer: tracked as a link when it carries one (checked every Monday). */
export async function markQuestionPosted(id: string, answerUrl: string, withLink: boolean, by: string): Promise<QuestionRow> {
  const q = await store().get<QuestionRow>("links", id);
  if (!q || q.kind !== "question") throw new Error("Question not found.");
  if (answerUrl && !/^https?:\/\//.test(answerUrl)) throw new Error("The answer link should start with https://");
  let task_id = q.task_id;
  if (withLink && !task_id) {
    const t = await addTask({ type: "qa", site: q.site, site_url: q.url, page_url: answerUrl || q.url, target_url: q.draft?.link_url, notes: `Answer to: ${q.title.slice(0, 200)}` }, by);
    task_id = t.id;
  }
  return store().update<QuestionRow>("links", id, { status: "posted", answer_url: answerUrl || undefined, task_id, history: [...q.history.slice(-30), hist(by, "Posted", withLink ? "with our link (in the tracker)" : "no link")] });
}

export async function setQuestionStatus(id: string, status: QuestionStatus, by: string): Promise<QuestionRow> {
  const q = await store().get<QuestionRow>("links", id);
  if (!q || q.kind !== "question") throw new Error("Question not found.");
  const next: QuestionStatus = status === "new" && q.draft ? "drafted" : status;
  return store().update<QuestionRow>("links", id, { status: next, history: [...q.history.slice(-30), hist(by, next === "skipped" ? "Skipped" : "Back on the list")] });
}

/* ================================ 2. Web 2.0 articles ================================ */

export const PLATFORMS: Record<RepostPlatform, { name: string; url: string; words: string; tags: number; canonical: string; style: string }> = {
  medium: {
    name: "Medium",
    url: "https://medium.com/new-story",
    words: "500-800",
    tags: 5,
    canonical: "Medium's Import tool (medium.com/p/import) sets the canonical link to devvibe.com: import the original link, then replace the text with this version.",
    style: "Medium readers like a clear story: a strong opening, a practical point of view, short sections with ## headings.",
  },
  linkedin: {
    name: "LinkedIn article",
    url: "https://www.linkedin.com/article/new/",
    words: "400-700",
    tags: 5,
    canonical: "LinkedIn has no canonical setting, so this version is written as a new, shorter piece that sends readers to the full post.",
    style: "LinkedIn: professional, first person plural (the company), short paragraphs, a takeaway for decision makers; tags are hashtags without the # sign.",
  },
  devto: {
    name: "Dev.to",
    url: "https://dev.to/new",
    words: "500-900",
    tags: 4,
    canonical: "Paste the version with front matter: its canonical_url points to the original, so Google credits devvibe.com.",
    style: "Dev.to readers are developers: practical, specific, steps or code where the original has them.",
  },
  hashnode: {
    name: "Hashnode",
    url: "https://hashnode.com/",
    words: "500-900",
    tags: 5,
    canonical: "In the draft settings, turn on “Are you republishing?” and paste the original link as the canonical URL.",
    style: "Hashnode readers are developers: practical, specific, steps or code where the original has them.",
  },
};

export type RepostSource = { key: string; title: string; url: string; from: "app" | "site"; date?: string };

/** Posts that can be republished: posts published from SEO Studio, then devvibe.com blog posts (newest first). */
export async function repostSources(): Promise<RepostSource[]> {
  const [posts, pages] = await Promise.all([
    store()
      .list<PostRow>("posts", { eq: { status: "published" }, order: ["updated_at", "desc"], limit: 50 })
      .catch(() => [] as PostRow[]),
    siteIndex().catch(() => []),
  ]);
  const app: RepostSource[] = posts.filter((p) => p.published_url).map((p) => ({ key: `post:${p.id}`, title: p.title ?? p.published_url!, url: p.published_url!, from: "app", date: p.published_at }));
  const seen = new Set(app.map((a) => normUrl(a.url)));
  const site: RepostSource[] = pages
    .filter((p) => p.type === "post" && !seen.has(normUrl(p.url)))
    .sort((a, b) => (b.lastmod ?? "").localeCompare(a.lastmod ?? ""))
    .slice(0, 80)
    .map((p) => ({ key: `url:${p.url}`, title: p.title, url: p.url, from: "site", date: p.lastmod }));
  return [...app, ...site];
}

/** The post's text as simple markdown (headings, paragraphs, list items) from its page on devvibe.com. */
async function readPostPage(url: string): Promise<{ title: string; text: string }> {
  const r = await fetchText(url, { timeoutMs: 20000, headers: { Accept: "text/html" } });
  if (r.status >= 400) throw new Error(`The post page answered ${r.status}.`);
  const $ = cheerio.load(r.text);
  const title = ($("h1").first().text() || $('meta[property="og:title"]').attr("content") || $("title").text()).replace(/\s+/g, " ").trim();
  const root = [".entry-content", "article .post-content", "article", "main"].map((sel) => $(sel).first()).find((el) => el.length && el.text().trim().length > 500) ?? $("body");
  root.find("script, style, noscript, nav, aside, form, figure, .sharedaddy, .share, .related, .comments").remove();
  const out: string[] = [];
  root.find("h2, h3, p, li").each((_, el) => {
    const t = $(el).text().replace(/\s+/g, " ").trim();
    if (!t || t.length < 3) return;
    const tag = String($(el).prop("tagName") ?? "").toLowerCase();
    out.push(tag === "h2" || tag === "h3" ? `## ${t}` : tag === "li" ? `- ${t}` : t);
  });
  return { title, text: out.join("\n\n").slice(0, 12000) };
}

const words = (t: string) => t.toLowerCase().replace(/[^a-z0-9\s]/g, " ").split(/\s+/).filter(Boolean);

/** Share (0-100) of the new text's 8-word runs that also appear in the original. */
function overlap(original: string, next: string): number {
  const grams = (w: string[]) => {
    const out = new Set<string>();
    for (let i = 0; i + 8 <= w.length; i++) out.add(w.slice(i, i + 8).join(" "));
    return out;
  };
  const a = grams(words(original));
  const b = grams(words(next));
  if (!b.size) return 0;
  let hit = 0;
  for (const g of b) if (a.has(g)) hit++;
  return Math.round((hit / b.size) * 100);
}

const MD_LINK = /\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g;

export async function listReposts(): Promise<RepostRow[]> {
  return store().list<RepostRow>("links", { eq: { kind: "repost" }, order: ["updated_at", "desc"], limit: 300 });
}

/** One quick AI call: a new piece for the platform (not a copy) that links back to the original post. */
export async function writeRepost(sourceKey: string, platform: RepostPlatform, by: string): Promise<RepostRow> {
  const spec = PLATFORMS[platform];
  if (!spec) throw new Error("Choose a platform.");
  let src: { title: string; url: string; text: string; postId?: string; service?: string; sub?: string | null };
  if (sourceKey.startsWith("post:")) {
    const post = await getPost(sourceKey.slice(5));
    if (!post?.published_url) throw new Error("That post has no published link yet.");
    const text = (post.draft_md ?? "").replace(/!\[[^\]]*\]\([^)]*\)/g, "").replace(/<!--[\s\S]*?-->/g, "").slice(0, 12000);
    src = { title: post.title ?? post.published_url, url: post.published_url, text, postId: post.id, service: post.service, sub: post.sub_service };
  } else if (sourceKey.startsWith("url:") && isDevvibe(sourceKey.slice(4))) {
    const url = sourceKey.slice(4);
    src = { url, ...(await readPostPage(url)) };
  } else throw new Error("Choose one of our published posts.");
  if (words(src.text).length < 200) throw new Error("Could not read enough of the post's text to rewrite it.");
  const guess = src.service ? null : matchText(`${src.title} ${src.text.slice(0, 4000)}`);
  // A service page is offered only when the post clearly belongs to that service (strong match).
  const m = src.service ? { service: src.service, sub: src.sub ?? null } : guess && guess.fit >= 70 && !guess.noise.length ? guess : null;
  const service = m ? getService(m.service) : undefined;
  const pages = await siteIndex().catch(() => []);
  const links: LinkCandidate[] = [{ url: src.url, title: src.title, why: "The original post (link it once in the body)" }];
  if (service) for (const x of linkCandidates(pages, service, getSub(service.slug, m?.sub), src.title, 3)) if (!/contact/i.test(x.url) && normUrl(x.url) !== normUrl(src.url)) links.push(x);
  const c = await getCompany();
  const s = { type: "string" };
  const list = { type: "array", items: s };
  const { data, model } = await generateJson<{ title: string; subtitle: string; intro: string[]; sections: { heading: string; paragraphs: string[]; points: string[] }[]; closing: string; tags: string[] }>({
    purpose: "fast",
    temperature: 0.6,
    schema: {
      type: "object",
      properties: {
        title: s,
        subtitle: s,
        intro: list,
        sections: { type: "array", items: { type: "object", properties: { heading: s, paragraphs: list, points: list }, required: ["heading", "paragraphs", "points"] } },
        closing: s,
        tags: list,
      },
      required: ["title", "subtitle", "intro", "sections", "closing", "tags"],
    },
    system: [
      `You adapt ${c.companyName}'s blog posts for ${spec.name}. Write a NEW piece, not a copy: a fresh title and opening, the key ideas condensed in your own words, and the most practical takeaway.`,
      "Never copy sentences or section headings from the original. Never invent numbers, clients, quotes or results: use only facts in the original.",
      `Markdown inside the text is limited to **bold** and [links](url). ${spec.style}`,
      `BRAND VOICE:\n${c.brandVoice}`,
    ].join("\n"),
    prompt: [
      `ORIGINAL POST: ${src.title}\nURL: ${src.url}`,
      `TEXT:\n${src.text}`,
      `LINKS YOU MAY USE (as [anchor](url), each at most once, no other links):\n${pageList(links)}`,
      `Write ${spec.words} words in total (count them: shorter is not acceptable) as: intro (2 paragraphs of 2-4 sentences); sections (3-4, each with your own heading, 2-3 paragraphs of 3-4 sentences, plus 0-5 points when a list helps); closing (one sentence pointing readers to the full post).`,
      "Link the original post once in the intro or a section with short, natural anchor text (2-6 words, not its full title).",
      `title: max 100 characters, different from the original. subtitle: one sentence, max 140 characters. tags: up to ${spec.tags}${platform === "devto" ? ", lowercase single words (letters and digits only)" : ", short topic tags"}.`,
    ].join("\n\n"),
  });
  const allowed = new Set(links.map((x) => normUrl(x.url)));
  const assembled = joinBlocks([
    ...(data.intro ?? []),
    ...(data.sections ?? []).flatMap((sec) => [`## ${sec.heading.replace(/^#+\s*/, "").trim()}`, ...(sec.paragraphs ?? []), sec.points ?? []]),
    data.closing,
  ]);
  // Only the allowed links, each once (a repeated link becomes plain text).
  const used = new Set<string>();
  let body = assembled.replace(MD_LINK, (all, text: string, url: string) => {
    const k = normUrl(url);
    if (!allowed.has(k) || used.has(k)) return text;
    used.add(k);
    return all;
  });
  if (!body.includes(src.url)) body += `\n\n*Originally published on [${c.companyName}](${src.url}).*`;
  const tags = (data.tags ?? [])
    .map((t) => (platform === "devto" ? t.toLowerCase().replace(/[^a-z0-9]/g, "") : t.replace(/^#/, "").trim()))
    .filter(Boolean)
    .slice(0, spec.tags);
  const t = nowIso();
  const row: RepostRow = {
    id: newId(),
    kind: "repost",
    target: OUR_DOMAIN,
    status: "draft",
    platform,
    source_url: src.url,
    source_title: src.title,
    post_id: src.postId,
    title: data.title.trim().slice(0, 140),
    subtitle: data.subtitle?.trim().slice(0, 200) || undefined,
    body,
    tags,
    overlap: overlap(src.text, body),
    model,
    created_by: by,
    created_at: t,
    updated_at: t,
    history: [hist(by, "Written", `${spec.name} · ${model}`)],
  };
  await store().insert("links", row as unknown as Row);
  return row;
}

/** Dev.to's editor reads this header: the canonical link credits the original post. */
export function devtoFrontMatter(r: RepostRow): string {
  return ["---", `title: ${JSON.stringify(r.title)}`, "published: false", r.tags.length ? `tags: ${r.tags.join(", ")}` : "", `canonical_url: ${r.source_url}`, r.subtitle ? `description: ${JSON.stringify(r.subtitle)}` : "", "---", "", r.body]
    .filter((l, i) => l !== "" || i > 5)
    .join("\n");
}

export async function markRepostPosted(id: string, pageUrl: string, by: string): Promise<RepostRow> {
  const r = await store().get<RepostRow>("links", id);
  if (!r || r.kind !== "repost") throw new Error("Article not found.");
  if (!/^https?:\/\//.test(pageUrl)) throw new Error("Paste the published article's link (https://…).");
  const spec = PLATFORMS[r.platform];
  const task = r.task_id ? null : await addTask({ type: "web2", site: spec.name, site_url: spec.url, page_url: pageUrl, target_url: r.source_url, notes: r.title }, by);
  return store().update<RepostRow>("links", id, { status: "posted", page_url: pageUrl, task_id: r.task_id ?? task?.id, history: [...r.history.slice(-30), hist(by, "Published", pageUrl)] });
}

export async function removeRepost(id: string): Promise<void> {
  const r = await store().get<RepostRow>("links", id);
  if (r?.kind === "repost") await store().remove("links", id);
}

/* ================================ 3. Outreach ================================ */

export const OUTREACH_TYPES: Record<OutreachRow["type"], string> = { mention: "Names DevVibe, no link", resource: "Resource page", broken: "Broken links" };
export const OUTREACH_STATUSES: Record<OutreachStatus, string> = { new: "New", drafted: "Email drafted", sent: "Sent", skipped: "Skipped" };

export async function listOutreach(): Promise<OutreachRow[]> {
  return store().list<OutreachRow>("links", { eq: { kind: "outreach" }, order: ["updated_at", "desc"], limit: 500 });
}

type PageInfo = {
  url: string;
  domain: string;
  title: string;
  mention?: string;
  linksToUs: boolean;
  external: { url: string; text: string }[];
  competitors: string[];
  emails: string[];
  contactUrl?: string;
  author?: string;
  text: string;
};

/** A page that answered with an error; 401/403/429/503 usually means the site blocks automatic visits. */
class PageError extends Error {
  constructor(
    message: string,
    public status: number,
  ) {
    super(message);
  }
  get blocked() {
    return [401, 403, 429, 503].includes(this.status);
  }
}

/** Reads a page: title, contact details, outbound links, competitors linked, and where it names the brand. */
async function analyzePage(url: string, opts: { brand?: string; competitors?: string[] } = {}): Promise<PageInfo> {
  const r = await fetchText(url, { timeoutMs: 15000, retry429: false, headers: { Accept: "text/html" } });
  if (r.status >= 400) throw new PageError(`${domainOf(url)} answered ${r.status}`, r.status);
  const type = r.headers.get("content-type") ?? "text/html";
  if (!/html/i.test(type)) throw new Error(`${domainOf(url)} is not a web page`);
  const $ = cheerio.load(r.text);
  const host = domainOf(r.finalUrl);
  const title = ($('meta[property="og:title"]').attr("content") || $("title").first().text() || $("h1").first().text()).replace(/\s+/g, " ").trim().slice(0, 200);
  const author = $('meta[name="author"]').attr("content")?.trim() || undefined;
  const emails = new Set<string>();
  const external: PageInfo["external"] = [];
  const seen = new Set<string>();
  const comp = new Set<string>();
  let contactUrl: string | undefined;
  let linksToUs = false;
  $("a[href]").each((_, el) => {
    const raw = ($(el).attr("href") ?? "").trim();
    if (/^mailto:/i.test(raw)) {
      const e = decodeURIComponent(raw.slice(7).split("?")[0]).trim().toLowerCase();
      if (/^[^@\s]+@[^@\s]+\.[a-z]{2,}$/.test(e) && !/example\.|sentry|wixpress/.test(e)) emails.add(e);
      return;
    }
    let abs: string;
    try {
      abs = new URL(raw, r.finalUrl).toString().split("#")[0];
    } catch {
      return;
    }
    if (!/^https?:/.test(abs)) return;
    const d = domainOf(abs);
    const text = $(el).text().replace(/\s+/g, " ").trim();
    if (sameSite(d, OUR_DOMAIN)) linksToUs = true;
    if (!contactUrl && sameSite(d, host) && /contact|write-for-us|get-in-touch/i.test(`${abs} ${text}`)) contactUrl = abs;
    for (const c of opts.competitors ?? []) if (sameSite(d, c)) comp.add(c);
    if (!d || sameSite(d, host) || SOCIAL.test(d) || seen.has(abs)) return;
    seen.add(abs);
    external.push({ url: abs, text: text.slice(0, 80) });
  });
  $("script, style, noscript, nav, header, footer").remove();
  const text = $("body").text().replace(/\s+/g, " ").trim();
  let mention: string | undefined;
  if (opts.brand) {
    const i = text.toLowerCase().indexOf(opts.brand.toLowerCase());
    if (i >= 0) mention = `${i > 160 ? "…" : ""}${text.slice(Math.max(0, i - 160), i + opts.brand.length + 160).trim()}…`;
  }
  return { url: r.finalUrl, domain: host, title, mention, linksToUs, external, competitors: [...comp], emails: [...emails].slice(0, 5), contactUrl, author, text };
}

/** "404", "410" or "site gone" for a dead link; null when it works or the site only blocks bots. */
async function deadLink(url: string): Promise<string | null> {
  const go = (method: "HEAD" | "GET") => fetch(url, { method, redirect: "follow", headers: { "User-Agent": USER_AGENT, Accept: "text/html,*/*" }, signal: AbortSignal.timeout(9000) });
  try {
    let res = await go("HEAD");
    if ([400, 403, 405, 501].includes(res.status)) {
      res = await go("GET");
      res.body?.cancel().catch(() => {});
    }
    return res.status === 404 || res.status === 410 ? String(res.status) : null;
  } catch (err) {
    const code = (err as { cause?: { code?: string } }).cause?.code;
    return code === "ENOTFOUND" ? "site gone" : null;
  }
}

async function brokenLinks(links: PageInfo["external"], deadline: number): Promise<NonNullable<OutreachRow["broken"]>> {
  const out: NonNullable<OutreachRow["broken"]> = [];
  await pool(links.slice(0, 30), 8, async (l) => {
    if (Date.now() > deadline) return;
    const status = await deadLink(l.url);
    if (status) out.push({ url: l.url, text: l.text || undefined, status });
  });
  return out.slice(0, 10);
}

type NewOutreach = Omit<OutreachRow, "id" | "kind" | "target" | "status" | "created_at" | "updated_at" | "history">;

/** Saves pages (one row per page: a known page keeps its status and draft, its findings are refreshed). */
async function saveOutreach(items: NewOutreach[], by: string): Promise<number> {
  if (!items.length) return 0;
  const existing = new Map((await listOutreach()).map((o) => [o.id, o]));
  const t = nowIso();
  const rows = new Map<string, OutreachRow>();
  for (const it of items) {
    const id = hid(`o|${urlKey(it.page_url)}`);
    const old = rows.get(id) ?? existing.get(id);
    rows.set(id, {
      ...(old ?? {}),
      ...it,
      type: old?.type === "mention" ? "mention" : it.type,
      unchecked: it.unchecked || undefined,
      our_url: old?.our_url ?? it.our_url,
      our_title: old?.our_title ?? it.our_title,
      id,
      kind: "outreach",
      target: OUR_DOMAIN,
      status: old?.status ?? "new",
      created_at: old?.created_at ?? t,
      updated_at: t,
      history: old?.history ?? [hist(by, "Found", it.found_via)],
    });
  }
  await store().upsertMany("links", [...rows.values()] as unknown as Row[]);
  return [...rows.keys()].filter((id) => !existing.has(id)).length;
}

/** The real article address behind a Google News link (Google's own page does this with a script). */
async function decodeGoogleNews(link?: string): Promise<string | null> {
  if (!link) return null;
  if (!/news\.google\.com/.test(link)) return link;
  const id = new URL(link).pathname.split("/").pop();
  if (!id) return null;
  const page = await fetchText(`https://news.google.com/articles/${id}`, { timeoutMs: 15000, headers: { "User-Agent": "Mozilla/5.0" } });
  const sg = page.text.match(/data-n-a-sg="([^"]+)"/)?.[1];
  const ts = page.text.match(/data-n-a-ts="([^"]+)"/)?.[1];
  if (!sg || !ts) return null;
  const inner = JSON.stringify(["garturlreq", [["X", "X", ["X", "X"], null, null, 1, 1, "US:en", null, 1, null, null, null, null, null, 0, 1], "X", "X", 1, [1, 1, 1], 1, 1, null, 0, 0, null, 0], id, Number(ts), sg]);
  const res = await fetch("https://news.google.com/_/DotsSplashUi/data/batchexecute", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded;charset=UTF-8", "User-Agent": "Mozilla/5.0" },
    body: `f.req=${enc(JSON.stringify([[["Fbv4je", inner, null, "generic"]]]))}`,
    signal: AbortSignal.timeout(15000),
  });
  const out = await res.text();
  const json = JSON.parse(out.split("\n\n")[1] ?? "null") as unknown[][] | null;
  const url = JSON.parse(String(json?.[0]?.[2] ?? "null"))?.[1];
  return typeof url === "string" && /^https?:\/\//.test(url) ? url : null;
}

export type MentionResult = { checked: number; unlinked: number; linked: number; notes: string[] };

/**
 * Pages that name DevVibe: free from Google News and Hacker News, plus one counted Google search when asked.
 * Pages that already link to us are added to our backlinks; the others are outreach (ask for the link).
 */
export async function findMentions(by: string, withGoogle: boolean): Promise<MentionResult> {
  const c = await getCompany();
  const brand = c.companyName || "DevVibe";
  const notes: string[] = [];
  /** Page → where it was found, and the title and text the source shows (used when the page itself blocks us). */
  const candidates = new Map<string, { via: string; title?: string; snippet?: string }>();
  try {
    const items = await fetchFeed(`https://news.google.com/rss/search?q=${enc(`"${brand}"`)}&hl=en-US&gl=US&ceid=US:en`);
    await pool(items.slice(0, 15), 3, async (it) => {
      const u = await decodeGoogleNews(it.link).catch(() => null);
      if (u) candidates.set(u, { via: "Google News", title: it.title });
    });
  } catch (err) {
    notes.push(`Google News: ${err instanceof Error ? err.message : String(err)}`);
  }
  try {
    const data = await fetchJson<{ hits: { objectID: string; url?: string; title?: string; story_text?: string; comment_text?: string; story_id?: number }[] }>(
      `https://hn.algolia.com/api/v1/search?query=${enc(brand)}&typoTolerance=false&hitsPerPage=20`,
    );
    for (const h of data.hits) {
      if (!`${h.title} ${h.url} ${h.story_text} ${h.comment_text}`.toLowerCase().includes(brand.toLowerCase())) continue;
      candidates.set(h.url && !isDevvibe(h.url) ? h.url : `https://news.ycombinator.com/item?id=${h.story_id ?? h.objectID}`, { via: "Hacker News", title: h.title });
    }
  } catch (err) {
    notes.push(`Hacker News: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (withGoogle) {
    const r = await linkSearch(`"${brand}" -site:${OUR_DOMAIN} -site:linkedin.com -site:facebook.com -site:instagram.com -site:x.com -site:twitter.com -site:youtube.com`);
    for (const o of r.organic) candidates.set(o.link, { via: "Google", title: o.title, snippet: o.snippet });
  }
  const tracked = new Set((await listOutreach()).filter((o) => o.status !== "new").map((o) => urlKey(o.page_url)));
  const urls = [...candidates.entries()].filter(([u]) => !isDevvibe(u) && !SOCIAL.test(domainOf(u)) && !tracked.has(urlKey(u))).slice(0, 25);
  const linked: string[] = [];
  const found: NewOutreach[] = [];
  let blocked = 0;
  const res = await pool(urls, 3, async ([url, { via, title, snippet }]) => {
    let info: PageInfo;
    try {
      info = await analyzePage(url, { brand });
    } catch (err) {
      if (!(err instanceof PageError && err.blocked)) throw err;
      // The site blocks automatic visits (e.g. Cloudflare): keep it for a person to open and check.
      blocked++;
      found.push({
        type: "mention",
        unchecked: true,
        page_url: url,
        domain: domainOf(url),
        title: title || domainOf(url),
        snippet: snippet || `${via} lists this page for “${brand}”. The site blocks automatic checks: open it to see whether we are named and linked.`,
        found_via: via,
        our_url: c.siteUrl || `https://${OUR_DOMAIN}/`,
        our_title: `${brand} home page`,
      });
      return;
    }
    if (!info.mention) return;
    if (info.linksToUs) {
      linked.push(info.url);
      return;
    }
    found.push({
      type: "mention",
      page_url: info.url,
      domain: info.domain,
      title: info.title || info.domain,
      snippet: info.mention,
      found_via: via,
      contact: { emails: info.emails, contact_url: info.contactUrl, author: info.author },
      outbound: info.external.length,
      our_url: c.siteUrl || `https://${OUR_DOMAIN}/`,
      our_title: `${brand} home page`,
    });
  });
  if (blocked) notes.push(`${blocked} site(s) block automatic checks: open those pages (marked “not checked”) to confirm.`);
  if (res.errors.length) notes.push(`${res.errors.length} page(s) could not be opened.`);
  if (linked.length) await importBacklinks(linked.join("\n"), OUR_DOMAIN, "Mention finder").catch(() => undefined);
  const unlinked = await saveOutreach(found, by);
  return { checked: urls.length, unlinked, linked: linked.length, notes };
}

/** The page of ours worth suggesting for a topic: a helpful article first, then the service page. */
function suggestPage(pages: Awaited<ReturnType<typeof siteIndex>>, service: Service | undefined, sub: SubService | undefined, topic: string): { url: string; title: string } {
  if (!service) return { url: `https://${OUR_DOMAIN}/`, title: "DevVibe home page" };
  const cands = linkCandidates(pages, service, sub, topic, 6).filter((x) => !/contact/i.test(x.url));
  const best = cands.find((x) => x.why === "Related article") ?? cands[0];
  return best ? { url: best.url, title: best.title } : { url: service.pageUrl, title: service.name };
}

export type OutreachFind = { checked: number; added: number; withBroken: number; notes: string[] };

/** One Google search (counted): resource pages for a sub-service, each checked for broken links and competitors. */
export async function findResourcePages(serviceSlug: string, subSlug: string, authorityOnly: boolean, by: string): Promise<OutreachFind & { query: string }> {
  const service = getService(serviceSlug);
  const sub = getSub(serviceSlug, subSlug);
  if (!service || !sub) throw new Error("Choose a sub-service.");
  const term = sub.terms[0];
  const query = `"${term}" (intitle:resources OR inurl:resources OR intitle:"useful links" OR intitle:"helpful resources")${authorityOnly ? " (site:.edu OR site:.gov OR site:.ac.uk OR site:.edu.au OR site:.gov.au)" : ""} -site:${OUR_DOMAIN}`;
  const r = await linkSearch(query);
  const [competitors, pages] = await Promise.all([getCompetitors(), siteIndex().catch(() => [])]);
  const ours = suggestPage(pages, service, sub, term);
  const deadline = Date.now() + 100_000;
  const list = r.organic.filter((o) => !looksSpammy(o.domain) && !SOCIAL.test(o.domain) && !sameSite(o.domain, OUR_DOMAIN)).slice(0, 8);
  const found: NewOutreach[] = [];
  const notes: string[] = [];
  const res = await pool(list, 3, async (o) => {
    const info = await analyzePage(o.link, { competitors });
    if (info.linksToUs) return;
    if (info.external.length < 5) return; // not a list of links
    const broken = Date.now() < deadline ? await brokenLinks(info.external, deadline) : [];
    found.push({
      type: broken.length ? "broken" : "resource",
      page_url: info.url,
      domain: info.domain,
      title: info.title || o.title,
      snippet: o.snippet,
      found_via: `Google: resource pages for “${term}”`,
      service: service.slug,
      sub_service: sub.slug,
      contact: { emails: info.emails, contact_url: info.contactUrl, author: info.author },
      broken,
      competitors: info.competitors,
      outbound: info.external.length,
      our_url: ours.url,
      our_title: ours.title,
    });
  });
  if (res.errors.length) notes.push(`${res.errors.length} page(s) could not be opened.`);
  if (!list.length) notes.push("Google found no resource pages for this topic.");
  const added = await saveOutreach(found, by);
  return { checked: list.length, added, withBroken: found.filter((f) => f.broken?.length).length, notes, query };
}

/** Free: pages that link to competitors (the link gap) checked for broken outbound links. */
export async function findBrokenOnGap(by: string): Promise<OutreachFind> {
  const [overview, competitors, pages] = await Promise.all([backlinkOverview(), getCompetitors(), siteIndex().catch(() => [])]);
  const known = new Set((await listOutreach()).map((o) => urlKey(o.page_url)));
  const gap = overview.gap.filter((g) => g.sample && !g.tracked && g.kind !== "qa" && g.kind !== "social" && !known.has(urlKey(g.sample))).slice(0, 12);
  if (!gap.length) throw new Error("No link-gap pages to check: import competitors' backlinks first (Overview tab), or every gap page was already checked.");
  const deadline = Date.now() + 110_000;
  const found: NewOutreach[] = [];
  const notes: string[] = [];
  const res = await pool(gap, 3, async (g) => {
    if (Date.now() > deadline) return;
    const info = await analyzePage(g.sample!, { competitors });
    const broken = await brokenLinks(info.external, deadline);
    if (!broken.length) return;
    const m = matchText(`${info.title} ${info.text.slice(0, 3000)}`);
    const service = m ? getService(m.service) : undefined;
    const ours = suggestPage(pages, service, m ? getSub(m.service, m.sub) : undefined, info.title);
    found.push({
      type: "broken",
      page_url: info.url,
      domain: info.domain,
      title: info.title || g.domain,
      found_via: `Link gap (links to ${g.competitors.join(", ")})`,
      service: m?.service,
      sub_service: m?.sub,
      contact: { emails: info.emails, contact_url: info.contactUrl, author: info.author },
      broken,
      competitors: info.competitors,
      outbound: info.external.length,
      our_url: ours.url,
      our_title: ours.title,
    });
  });
  if (res.errors.length) notes.push(`${res.errors.length} page(s) could not be opened.`);
  if (Date.now() > deadline) notes.push("Stopped after 2 minutes; run it again to check the rest.");
  const added = await saveOutreach(found, by);
  return { checked: gap.length, added, withBroken: found.length, notes };
}

/** One quick AI call: a short, specific email with one ask. The person sends it from their own inbox. */
export async function draftEmail(id: string, ourUrl: string | undefined, by: string): Promise<OutreachRow> {
  const o = await store().get<OutreachRow>("links", id);
  if (!o || o.kind !== "outreach") throw new Error("Page not found.");
  if (ourUrl && !isDevvibe(ourUrl)) throw new Error("Suggest one of our pages (https://devvibe.com/…).");
  const c = await getCompany();
  const target = ourUrl || o.our_url || c.siteUrl;
  const targetTitle = ourUrl && normUrl(ourUrl) !== normUrl(o.our_url ?? "") ? ourUrl : o.our_title;
  const ask = {
    mention: `The page names ${c.companyName} but does not link to it. Thank them briefly for the mention; the pitch asks whether they could link the name to ${target}.`,
    resource: `The page lists useful resources on this topic. The pitch suggests our page as an addition, with one sentence on what it gives their readers.`,
    broken: `The page has broken links. Tell them helpfully that some links on the page no longer work; the app inserts the exact list after your first paragraph, so refer to it as "the links below" and do not repeat the URLs. The pitch suggests our page as a replacement, but only if it covers the same topic as a broken link.`,
  }[o.type];
  const s = { type: "string" };
  const site = c.siteUrl.replace(/^https?:\/\//, "").replace(/\/$/, "");
  const { data, model } = await generateJson<{ subject: string; greeting: string; paragraphs: string[]; pitch: string; pitch_fits: boolean; closing: string }>({
    purpose: "fast",
    temperature: 0.5,
    schema: {
      type: "object",
      properties: { subject: s, greeting: s, paragraphs: { type: "array", items: s }, pitch: s, pitch_fits: { type: "boolean" }, closing: s },
      required: ["subject", "greeting", "paragraphs", "pitch", "pitch_fits", "closing"],
    },
    system: [
      `You write short, polite outreach emails for ${c.companyName} (${c.siteUrl}), a software company.`,
      "One clear ask, specific to the page. No flattery or clichés (no 'I hope this email finds you well', no 'I loved your amazing article'), no pressure, never offer payment or a link exchange.",
      `70-140 words in total, plain text: greeting (the author's first name if one is given, e.g. "Hi Sara,", otherwise "Hi there,"); paragraphs (1-2 short ones, without suggesting our page); pitch (1-2 sentences that suggest our page, with its URL); pitch_fits (true only if our page really fits this page's topic and readers); closing (e.g. "Thanks," or "Best,"). Do not sign: the sender's name is added afterwards.`,
    ].join("\n"),
    prompt: [
      `PAGE: ${o.title}\nURL: ${o.page_url}`,
      o.contact?.author ? `AUTHOR: ${o.contact.author}` : "",
      o.snippet ? `WHERE IT MENTIONS US / WHAT IT IS ABOUT: ${o.snippet}` : "",
      o.broken?.length ? `BROKEN LINKS ON THE PAGE (link text): ${o.broken.slice(0, 4).map((b) => `“${b.text || b.url}”`).join(", ")}` : "",
      `OUR PAGE TO SUGGEST: ${targetTitle ?? ""} ${target}`,
      `THE ASK: ${ask}`,
      "subject: max 60 characters, specific, no clickbait.",
    ]
      .filter(Boolean)
      .join("\n\n"),
  });
  const [first, ...rest] = data.paragraphs ?? [];
  // The broken links are listed by the app (exact URLs), never retyped by the AI.
  const brokenList = (o.broken ?? []).slice(0, 4).map((b) => `${b.url}${b.text ? ` (“${b.text}”)` : ""}: ${b.status === "site gone" ? "the site no longer exists" : `page not found (${b.status})`}`);
  // A mention is always about our link; otherwise the pitch only goes in when our page truly fits.
  const pitch = data.pitch?.trim() && (o.type === "mention" || data.pitch_fits) ? data.pitch.trim() : "";
  const body = joinBlocks([data.greeting, first, brokenList, ...rest, pitch, `${data.closing?.trim() || "Thanks,"}\n[Your name]\n${c.companyName} · ${site}`]);
  const draft = { subject: data.subject.trim().slice(0, 90), body, model, at: nowIso(), by };
  return store().update<OutreachRow>("links", id, {
    draft,
    our_url: target,
    our_title: targetTitle,
    status: o.status === "sent" ? "sent" : "drafted",
    history: [...o.history.slice(-30), hist(by, "Email drafted", model)],
  });
}

/** Sent: the page goes into the link tracker, so the Monday check notices when our link appears. */
export async function markOutreachSent(id: string, by: string): Promise<OutreachRow> {
  const o = await store().get<OutreachRow>("links", id);
  if (!o || o.kind !== "outreach") throw new Error("Page not found.");
  const task = o.task_id
    ? null
    : await addTask({ type: "outreach", site: o.domain, site_url: `https://${o.domain}/`, page_url: o.page_url, target_url: o.our_url, notes: `Email sent${o.draft ? `: ${o.draft.subject}` : ""}` }, by);
  return store().update<OutreachRow>("links", id, { status: "sent", task_id: o.task_id ?? task?.id, history: [...o.history.slice(-30), hist(by, "Email sent")] });
}

export async function setOutreachStatus(id: string, status: OutreachStatus, by: string): Promise<OutreachRow> {
  const o = await store().get<OutreachRow>("links", id);
  if (!o || o.kind !== "outreach") throw new Error("Page not found.");
  const next: OutreachStatus = status === "new" && o.draft ? "drafted" : status;
  return store().update<OutreachRow>("links", id, { status: next, history: [...o.history.slice(-30), hist(by, next === "skipped" ? "Skipped" : "Back on the list")] });
}

/* ================================ weekly ================================ */

/** Every Monday (free sources only): new questions to answer and pages that name DevVibe without a link. */
export async function runLinkBuildingWeekly(): Promise<{ questions: number; mentions: number; notes: string[] }> {
  const notes: string[] = [];
  const q = await findQuestionsFree(AUTO).catch((err) => {
    notes.push(`Questions: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  });
  const m = await findMentions(AUTO, false).catch((err) => {
    notes.push(`Mentions: ${err instanceof Error ? err.message : String(err)}`);
    return null;
  });
  notes.push(...(q?.notes ?? []), ...(m?.notes ?? []));
  const questions = q?.added ?? 0;
  const mentions = m?.unlinked ?? 0;
  if (questions || mentions) {
    await notify({
      type: "backlinks",
      title: [questions ? `${questions} new question(s) to answer` : "", mentions ? `${mentions} page(s) name DevVibe without a link` : ""].filter(Boolean).join(" · "),
      body: "Found by this week's backlink check. Draft an answer or an email with AI, then post or send it yourself.",
      link: questions ? "/backlinks/answers" : "/backlinks/outreach",
      tone: "info",
    });
  }
  return { questions, mentions, notes };
}
