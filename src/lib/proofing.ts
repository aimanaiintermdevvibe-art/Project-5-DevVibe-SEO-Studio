import "server-only";
import * as cheerio from "cheerio";
import { cached, store } from "@/lib/db";
import { fetchText, pool, USER_AGENT } from "@/lib/sources/http";
import { googleSearch, serpEnabled, serpUsage } from "@/lib/sources/serpapi";
import { isSafePublicUrl } from "@/lib/competitors";
import { siteIndex } from "@/lib/site";
import { similarity } from "@/lib/scoring";
import { getAudience } from "@/lib/audiences";
import { getCompany } from "@/lib/settings";
import { SERVICES } from "@/lib/taxonomy";
import { MARKER_RE } from "@/lib/markdown";
import { draftHash } from "@/lib/quality";
import type { GrammarIssue, OriginalityMatch, PostRow, Proofing } from "@/lib/db/types";

/**
 * Free proofreading of a draft, run after every AI draft, AI revision and save:
 * - Grammar and spelling: LanguageTool's free public API (no key; about 20 checks a minute).
 * - Originality: the draft's sentences are compared, 8 words at a time, with the top-ranking competitor
 *   pages, our most similar blog posts on devvibe.com and the most similar posts in the app. Pages are
 *   fetched for free and cached for a week. This covers the likely sources of copying, not the whole web.
 * - On demand: 3 exact sentences are searched on Google (SerpApi), for a check against the wider web.
 */

/* ------------------------------ the draft as plain text ------------------------------ */

function clean(s: string): string {
  return s
    // "claim. [[VERIFY: …]]." must not become "claim.."
    .replace(/([.!?])\s*\[\[(?:PROOF|VERIFY)[^\]]*\]\]\s*[.!?]?/g, "$1")
    .replace(MARKER_RE, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(/`([^`]*)`/g, "$1")
    .replace(/(\*\*|__)(.+?)\1/g, "$2")
    .replace(/(^|[\s(])[*_]([^*_\n]+)[*_](?=[\s).,:;!?]|$)/g, "$1$2")
    .replace(/<[^>]+>/g, " ")
    .replace(/\s+/g, " ")
    .replace(/\s+([.,;:!?])/g, "$1")
    .trim();
}

/** The readable text of the draft: one entry per paragraph, heading or list item. Tables and code are left out. */
export function draftBlocks(md: string): string[] {
  const out: string[] = [];
  let inCode = false;
  let para: string[] = [];
  const flush = () => {
    if (para.length) out.push(clean(para.join(" ")));
    para = [];
  };
  for (const raw of (md ?? "").split(/\r?\n/)) {
    if (/^\s*```/.test(raw)) {
      flush();
      inCode = !inCode;
      continue;
    }
    if (inCode) continue;
    const line = raw.trim();
    if (!line) {
      flush();
      continue;
    }
    if (/^\|.*\|$/.test(line) || /^[-:| ]{3,}$/.test(line)) {
      flush();
      continue;
    }
    if (/^#{1,6}\s/.test(line) || /^([-*+]|\d+[.)])\s/.test(line)) {
      flush();
      out.push(clean(line.replace(/^#{1,6}\s+/, "").replace(/^([-*+]|\d+[.)])\s+/, "")));
      continue;
    }
    para.push(line.replace(/^>\s?/, ""));
  }
  flush();
  return out.filter((b) => b.length > 1);
}

/* ------------------------------ grammar (LanguageTool) ------------------------------ */

const LT_URL = "https://api.languagetool.org/v2/check";
const CHUNK = 15000;
const MAX_ISSUES = 80;

type LtMatch = {
  message: string;
  offset: number;
  length: number;
  replacements: { value: string }[];
  rule: { id: string; category: { id: string; name: string } };
};

const CATEGORY: Record<string, string> = {
  TYPOS: "Spelling",
  GRAMMAR: "Grammar",
  PUNCTUATION: "Punctuation",
  CONFUSED_WORDS: "Word choice",
  COLLOCATIONS: "Word choice",
  CASING: "Capitals",
  STYLE: "Style",
  REDUNDANCY: "Style",
  PLAIN_ENGLISH: "Style",
  SEMANTICS: "Meaning",
};

async function languageTool(text: string, language: string): Promise<LtMatch[]> {
  const res = await fetch(LT_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", Accept: "application/json", "User-Agent": USER_AGENT },
    // Typography (curly quotes, dashes) is left to WordPress. EN_UPPER_CASE_NGRAM flags acronym
    // expansions such as "Integration Platform as a Service", which are right in B2B tech posts.
    body: new URLSearchParams({ text, language, disabledCategories: "TYPOGRAPHY", disabledRules: "EN_UPPER_CASE_NGRAM" }),
    signal: AbortSignal.timeout(45000),
  });
  if (res.status === 429) throw new Error("LanguageTool is busy (free limit of about 20 checks a minute)");
  if (!res.ok) throw new Error(`LanguageTool answered ${res.status}`);
  return ((await res.json()) as { matches?: LtMatch[] }).matches ?? [];
}

/** Words that are right even if a dictionary does not know them: our services, keywords and company name. */
async function knownWords(post: PostRow): Promise<Set<string>> {
  const company = await getCompany().catch(() => null);
  const list = [
    company?.companyName ?? "DevVibe",
    post.primary_keyword ?? "",
    ...(post.brief?.secondary_keywords ?? []),
    ...(post.keyword_ideas ?? []),
    ...SERVICES.flatMap((s) => [s.name, ...s.subs.flatMap((x) => [x.name, ...x.terms, ...x.seeds])]),
  ];
  return new Set(list.join(" ").toLowerCase().split(/[^a-z0-9']+/).filter((w) => w.length > 1));
}

/** Spelling hits that are really names, acronyms or tech terms (LangChain, IIoT, GPT-4o, Copilot…). */
function falseSpelling(m: LtMatch, word: string, text: string, known: Set<string>): boolean {
  if (m.rule.category.id !== "TYPOS") return false;
  const w = word.trim();
  if (!w || /\d/.test(w) || /[A-Z].*[A-Z]/.test(w) || /[a-z][A-Z]/.test(w) || /[-_./@]/.test(w)) return true;
  if (known.has(w.toLowerCase())) return true;
  if (!/^[A-Z]/.test(w)) return false;
  // A capitalised word in the middle of a sentence (Redis, Boomi, Workato), or used twice or more, is a name.
  const prev = text.slice(0, m.offset).trimEnd();
  return (!!prev && !/[.!?:\n]$/.test(prev)) || text.split(w).length - 1 >= 2;
}

/** The sentence around a mistake (at most ~140 characters on each side). */
function around(text: string, start: number, length: number): { context: string; at: number } {
  const head = text.slice(0, start);
  const cut = Math.max(head.lastIndexOf("\n"), head.lastIndexOf(". "), head.lastIndexOf("? "), head.lastIndexOf("! "));
  let a = cut < 0 ? 0 : cut + (text[cut] === "\n" ? 1 : 2);
  if (start - a > 140) a = start - 140;
  const end = /[.!?](\s|$)|\n/.exec(text.slice(start + length));
  let b = end ? start + length + end.index + 1 : text.length;
  if (b - (start + length) > 140) b = start + length + 140;
  return { context: text.slice(a, b), at: start - a };
}

/** Text around the mistake that appears exactly once in the markdown, so a fix can be applied safely. */
function anchorFor(md: string, text: string, start: number, length: number): GrammarIssue["anchor"] {
  const err = text.slice(start, start + length);
  for (const w of [24, 14, 8, 4]) {
    let before = text.slice(Math.max(0, start - w), start);
    let after = text.slice(start + length, start + length + w);
    before = before.slice(before.lastIndexOf("\n") + 1);
    after = after.split("\n")[0];
    const needle = before + err + after;
    if (needle.trim().length < 6) continue;
    const first = md.indexOf(needle);
    if (first >= 0 && md.indexOf(needle, first + 1) < 0) return { text: needle, start: before.length, length };
  }
  return undefined;
}

export const ignoreKey = (i: Pick<GrammarIssue, "rule" | "context" | "start" | "length">) => `${i.rule}:${i.context.slice(i.start, i.start + i.length).toLowerCase()}`;

async function grammarCheck(post: PostRow, ignored: string[]): Promise<NonNullable<Proofing["grammar"]>> {
  const md = post.draft_md ?? "";
  const language = getAudience(post.audience)?.spelling === "US English" ? "en-US" : "en-GB";
  const known = await knownWords(post);
  const chunks: string[] = [];
  let cur = "";
  for (const b of draftBlocks(md)) {
    if (cur && cur.length + b.length + 2 > CHUNK) {
      chunks.push(cur);
      cur = "";
    }
    cur += (cur ? "\n\n" : "") + b;
  }
  if (cur) chunks.push(cur);
  const issues: GrammarIssue[] = [];
  for (const [ci, text] of chunks.slice(0, 4).entries()) {
    for (const m of await languageTool(text, language)) {
      const word = text.slice(m.offset, m.offset + m.length);
      if (falseSpelling(m, word, text, known)) continue;
      const { context, at } = around(text, m.offset, m.length);
      const issue: GrammarIssue = {
        id: `g${ci}-${m.offset}`,
        message: m.message,
        category: CATEGORY[m.rule.category.id] ?? m.rule.category.name,
        rule: m.rule.id,
        context,
        start: at,
        length: m.length,
        replacements: m.replacements
          .map((r) => r.value)
          .filter((v) => v !== word)
          .slice(0, 3),
        anchor: anchorFor(md, text, m.offset, m.length),
      };
      if (!ignored.includes(ignoreKey(issue))) issues.push(issue);
    }
  }
  return { language, issues: issues.slice(0, MAX_ISSUES), total: issues.length };
}

/** Applies one suggestion to the markdown, or null when the text around it is no longer unique. */
export function applyFix(md: string, anchor: NonNullable<GrammarIssue["anchor"]>, replacement: string): string | null {
  const first = md.indexOf(anchor.text);
  if (first < 0 || md.indexOf(anchor.text, first + 1) >= 0) return null;
  const fixed = anchor.text.slice(0, anchor.start) + replacement + anchor.text.slice(anchor.start + anchor.length);
  return md.slice(0, first) + fixed + md.slice(first + anchor.text.length);
}

/* ------------------------------ originality ------------------------------ */

const N = 8;

function words(s: string): string[] {
  return s
    .toLowerCase()
    .replace(/[’']/g, "")
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

function shingles(ws: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i + N <= ws.length; i++) out.push(ws.slice(i, i + N).join(" "));
  return out;
}

type Sentence = { text: string; words: number; sh: string[] };

function sentences(md: string): Sentence[] {
  return draftBlocks(md)
    .flatMap((b) => b.split(/(?<=[.!?])\s+/))
    .map((text) => {
      const ws = words(text);
      return { text, words: ws.length, sh: shingles(ws) };
    })
    .filter((s) => s.sh.length > 0);
}

/** The main text of a public page (menus, headers and footers removed), cached for a week. */
async function pageText(url: string): Promise<string> {
  return cached(`pagetext:${url}`, 7 * 24 * 60, async () => {
    const r = await fetchText(url, { timeoutMs: 15000, retry429: false, headers: { Accept: "text/html" } });
    if (r.status >= 400) throw new Error(`${url} answered ${r.status}`);
    const $ = cheerio.load(r.text);
    $("script, style, noscript, svg, nav, header, footer, aside, form, iframe").remove();
    // The biggest content block (a page can have small <article> cards); the whole body if none holds most of the text.
    const body = $("body");
    const bodyLen = body.text().length;
    const best = $("article, main, [role=main], .entry-content, .post-content")
      .toArray()
      .map((el) => ({ el, len: $(el).text().length }))
      .sort((a, b) => b.len - a.len)[0];
    const main = best && best.len >= bodyLen * 0.3 ? $(best.el) : body;
    main.find("h1, h2, h3, h4, h5, h6, p, li, tr, blockquote, div").each((_, el) => {
      $(el).append(" ");
    });
    return main.text().replace(/\s+/g, " ").trim().slice(0, 80000);
  });
}

type Source = { title: string; url?: string; kind: OriginalityMatch["kind"]; text: string };

async function sourcesFor(post: PostRow): Promise<{ list: Source[]; failed: number }> {
  const name = post.title ?? post.topic;
  const kw = post.primary_keyword ?? "";
  const close = (title: string, keyword?: string | null) => Math.max(similarity(title, name), kw ? similarity(title, kw) : 0, kw && keyword ? similarity(keyword, kw) : 0);
  const refreshed = post.refresh_of?.replace(/\/$/, "");

  const competitors = (post.competitors?.results ?? [])
    .filter((p) => !p.error && isSafePublicUrl(p.url))
    .slice(0, 6)
    .map((p) => ({ title: p.domain || p.title, url: p.url, kind: "competitor" as const }));
  // A refresh may look like the page it refreshes.
  const site = (await siteIndex().catch(() => []))
    .filter((p) => p.type === "post" && p.url.replace(/\/$/, "") !== refreshed)
    .map((p) => ({ p, sim: close(p.title) }))
    .filter((x) => x.sim >= 0.15)
    .sort((a, b) => b.sim - a.sim)
    .slice(0, 3)
    .map(({ p }) => ({ title: p.title, url: p.url, kind: "site" as const }));
  const fetched = await pool([...competitors, ...site], 3, async (s) => ({ ...s, text: await pageText(s.url) }));

  const posts = (await store().list<PostRow>("posts", { order: ["created_at", "desc"], limit: 300 }))
    .filter((p) => p.id !== post.id && p.status !== "archived" && p.draft_md)
    .map((p) => ({ p, sim: close(p.title ?? p.topic, p.primary_keyword) }))
    .sort((a, b) => b.sim - a.sim)
    .slice(0, 8)
    .map(({ p }) => ({ title: p.title ?? p.topic, url: `/posts/${p.id}`, kind: "post" as const, text: draftBlocks(p.draft_md ?? "").join(" ") }));

  return { list: [...fetched.ok, ...posts], failed: fetched.errors.length };
}

async function originalityCheck(post: PostRow): Promise<NonNullable<Proofing["originality"]>> {
  const sents = sentences(post.draft_md ?? "");
  const total = sents.reduce((s, x) => s + x.words, 0);
  const { list, failed } = await sourcesFor(post);
  const hitAny = new Set<number>();
  const matches: OriginalityMatch[] = [];
  for (const src of list) {
    const set = new Set(shingles(words(src.text)));
    if (!set.size) continue;
    let w = 0;
    const examples: string[] = [];
    sents.forEach((s, i) => {
      // A sentence counts as copied when at least half of its 8-word runs are on the other page.
      if (s.sh.filter((x) => set.has(x)).length / s.sh.length < 0.5) return;
      w += s.words;
      hitAny.add(i);
      if (examples.length < 3) examples.push(s.text.slice(0, 200));
    });
    if (w) matches.push({ title: src.title, url: src.url, kind: src.kind, percent: total ? Math.round((w / total) * 100) : 0, examples });
  }
  matches.sort((a, b) => b.percent - a.percent);
  const copied = [...hitAny].reduce((s, i) => s + sents[i].words, 0);
  return {
    percent: total ? Math.round((copied / total) * 100) : 0,
    sources: list.length,
    matches: matches.slice(0, 6),
    ...(failed ? { error: `${failed} page(s) could not be read` } : {}),
  };
}

/* ------------------------------ run ------------------------------ */

const msg = (err: unknown) => (err instanceof Error ? err.message : String(err)).slice(0, 160);

/** Grammar + originality for the post's current draft. Never throws: a failed part carries its error. */
export async function runProofing(post: PostRow): Promise<Proofing> {
  const md = post.draft_md ?? "";
  const hash = draftHash(md);
  const ignored = post.proofing?.ignored ?? [];
  const language = getAudience(post.audience)?.spelling === "US English" ? "en-US" : "en-GB";
  const [grammar, originality] = await Promise.all([
    grammarCheck(post, ignored).catch((err) => ({ language, issues: [], total: 0, error: msg(err) })),
    originalityCheck(post).catch((err) => ({ percent: 0, sources: 0, matches: [], error: msg(err) })),
  ]);
  const web = post.proofing?.web?.hash === hash ? post.proofing.web : undefined;
  return { at: new Date().toISOString(), hash, grammar, originality, ...(web ? { web } : {}), ...(ignored.length ? { ignored } : {}) };
}

/* ------------------------------ on demand: exact sentences on Google ------------------------------ */

export const WEB_SEARCHES = 3;
const SERP_RESERVE = 25;

/** Can the web check run now? (SerpApi key, and searches left after the reserve for competitor research.) */
export async function webCheckRoom(): Promise<{ ok: boolean; left: number; why?: string }> {
  if (!serpEnabled()) return { ok: false, left: 0, why: "Needs the SerpApi key." };
  const u = await serpUsage();
  const left = Math.max(0, u.limit - SERP_RESERVE - u.used);
  return left >= WEB_SEARCHES ? { ok: true, left } : { ok: false, left, why: `Not enough SerpApi searches left this month (${u.used} of ${u.limit} used; ${SERP_RESERVE} are kept for competitor research).` };
}

export async function webCheck(post: PostRow): Promise<NonNullable<Proofing["web"]>> {
  const room = await webCheckRoom();
  if (!room.ok) throw new Error(room.why);
  const md = post.draft_md ?? "";
  const pick = sentences(md).filter((s) => s.words >= 14 && !/devvibe/i.test(s.text) && !/\?\s*$/.test(s.text));
  if (!pick.length) throw new Error("The draft has no long sentences to search for.");
  // One from the start, one from the middle and one from the end of the post.
  const chosen = pick.length <= WEB_SEARCHES ? pick : [0.15, 0.5, 0.85].map((f) => pick[Math.floor(pick.length * f)]);
  const country = getAudience(post.audience)?.countries[0].code ?? "US";
  const searched: string[] = [];
  const matches: NonNullable<Proofing["web"]>["matches"] = [];
  for (const s of chosen) {
    const phrase = s.text
      .replace(/[“”"]/g, "")
      .split(/\s+/)
      .slice(0, 14)
      .join(" ")
      .replace(/[.,;:!?]+$/, "");
    searched.push(phrase);
    const run = new Set(shingles(words(phrase)));
    const r = await googleSearch(`"${phrase}"`, country);
    // Google drops the quotes when nothing matches exactly, so a hit only counts if its snippet shows the words.
    for (const o of r.organic) {
      if (o.domain.endsWith("devvibe.com")) continue;
      if (!shingles(words(o.snippet ?? "")).some((x) => run.has(x))) continue;
      matches.push({ sentence: phrase, url: o.link, title: o.title, domain: o.domain });
      if (matches.filter((m) => m.sentence === phrase).length >= 2) break;
    }
  }
  return { at: new Date().toISOString(), hash: draftHash(md), searched, matches };
}
