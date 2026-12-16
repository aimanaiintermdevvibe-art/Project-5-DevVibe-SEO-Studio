import "server-only";
import { cached } from "@/lib/db";
import { USER_AGENT } from "@/lib/sources/http";
import { draftLinks, hostOf, isAuthority, isDevvibe, isRelatedInternal, linkStats, normUrl } from "@/lib/linkrules";

/**
 * Makes a draft's links follow the rules in lib/linkrules.ts, after every AI draft and revision (free:
 * no AI calls, only page checks and Wikipedia's free API):
 * 1. Images the AI wrote into the text are removed (the app adds checked, relevant images itself).
 * 2. Links to DevVibe pages that do not exist are removed (the text stays).
 * 3. External links that are not authority sources (software companies, vendors, consultancies, tech
 *    news) are removed, and so are dead ones. If the sentence had a figure, a [[VERIFY]] note asks for a
 *    proper source.
 * 4. If no authority source is left, a matching Wikipedia article is linked.
 * 5. If fewer than 3 related internal pages are linked, planned ones are added: on their anchor text where
 *    it appears, otherwise in a short "Related reading" line before the FAQs.
 */

export type Source = { title: string; url: string };
export type LinkContext = {
  /** Every DevVibe page that exists (normalised URLs). */
  pages: Set<string>;
  /** Related pages to add if needed, best first (planned in the brief, then the site's best matches). */
  candidates: { url: string; title: string; anchor?: string }[];
  contactUrls: string[];
  /** Topics to look up on Wikipedia if the post has no authority source. */
  wikiTerms: string[];
  /** Authority sources already verified for this post (from the brief). */
  sources?: Source[];
  /** Phrases an external link must not sit inside (the post's focus keyword). */
  avoid?: string[];
};

/* ------------------------------ does the page exist? ------------------------------ */

/**
 * 404/410, server errors and unknown hosts count as broken; sites that block bots (401/403/429) and slow
 * answers count as existing. A working link is remembered for a week; a broken one is checked again next time.
 */
export async function urlExists(url: string): Promise<boolean> {
  try {
    return await cached(`urlok:${url}`, 7 * 24 * 60, async () => {
      const go = (method: "HEAD" | "GET") =>
        fetch(url, { method, redirect: "follow", headers: { "User-Agent": USER_AGENT, Accept: "text/html,*/*" }, signal: AbortSignal.timeout(12000) });
      let res: Response;
      try {
        res = await go("HEAD");
        if ([400, 405, 501].includes(res.status)) res = await go("GET");
      } catch (err) {
        if (/timeout|aborted/i.test(String(err))) return true;
        throw err;
      }
      if ([401, 403, 429].includes(res.status) || res.status < 400) return true;
      throw new Error(`answered ${res.status}`);
    });
  } catch {
    return false;
  }
}

/* ------------------------------ Wikipedia (free API) ------------------------------ */

type WikiSummary = { type?: string; title?: string; content_urls?: { desktop?: { page?: string } } };

async function wikiJson<T>(url: string): Promise<T | null> {
  const res = await fetch(url, { headers: { "User-Agent": USER_AGENT, Accept: "application/json" }, signal: AbortSignal.timeout(10000) });
  return res.ok ? ((await res.json()) as T) : null;
}

/** A real article (not a disambiguation page) for this exact title, following redirects. */
async function wikiArticle(title: string): Promise<Source | null> {
  const d = await wikiJson<WikiSummary>(`https://en.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.trim().replace(/\s+/g, "_"))}?redirect=true`);
  return d?.type === "standard" && d.content_urls?.desktop?.page ? { title: d.title ?? title, url: d.content_urls.desktop.page } : null;
}

/** The commercial words of a keyword are dropped before searching ("iot development company in india" → "iot development"). */
function topicOf(term: string): string {
  return term
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/\(([^)]*)\)/g, " $1 ")
    .replace(/\b(19|20)\d\d\b/g, " ")
    .replace(/\b(best|top|hire|hiring|cost|costs|pricing|price|guide|services?|company|companies|agency|agencies|firm|firms|partner|solutions?|for business(es)?|near me)\b/g, " ")
    .replace(/\b(in|for)\s+(the\s+)?(usa|us|uk|india|pakistan|europe|australia|uae|dubai|canada|germany)\b/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** The first term with a matching Wikipedia article: by exact title first, then by Wikipedia's own search. */
export async function wikipediaArticle(terms: string[]): Promise<(Source & { term: string }) | null> {
  const seen = new Set<string>();
  for (const raw of terms) {
    const term = topicOf(raw);
    if (!term || term.split(" ").length > 6 || seen.has(term)) continue;
    seen.add(term);
    try {
      const hit = await cached(`wiki:${term}`, 30 * 24 * 60, async () => {
        const exact = await wikiArticle(term);
        if (exact) return exact;
        const found = await wikiJson<[string, string[]]>(`https://en.wikipedia.org/w/api.php?action=opensearch&search=${encodeURIComponent(term)}&limit=1&namespace=0&format=json`);
        const title = found?.[1]?.[0];
        const article = title ? await wikiArticle(title) : null;
        if (!article) throw new Error("no article");
        return article;
      });
      return { ...hit, term };
    } catch {
      /* next term */
    }
    if (seen.size >= 6) break;
  }
  return null;
}

/* ------------------------------ editing the markdown ------------------------------ */

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Links the first mention of `phrase` in body text: not in headings, the quick answer, tables, quotes,
 * existing links or markers, and not inside bold text or the `avoid` phrases (the post's focus keyword,
 * which should not point to another site).
 */
function linkFirstMention(md: string, phrase: string, url: string, avoid: string[] = []): string | null {
  const p = phrase.replace(/\s+/g, " ").trim();
  if (p.length < 3) return null;
  const re = new RegExp(`\\b${escapeRe(p).replace(/ /g, "\\s+")}\\b`, "i");
  const lines = md.split("\n");
  let inQuick = false;
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    if (/^#{1,6}\s/.test(line)) {
      inQuick = /quick answer/i.test(line);
      continue;
    }
    if (inQuick || /^\s*(\||>|```)/.test(line) || !line.trim()) continue;
    const blocked = [/!?\[[^\]]*\]\([^)]*\)|\[\[[^\]]*\]\]|\*\*[^*]+\*\*/g, ...avoid.filter((a) => a.trim().length > 2).map((a) => new RegExp(escapeRe(a.trim()).replace(/\s+/g, "\\s+"), "gi"))];
    const taken = blocked.flatMap((b) => [...line.matchAll(b)].map((m) => [m.index ?? 0, (m.index ?? 0) + m[0].length]));
    const all = [...line.matchAll(new RegExp(re.source, "gi"))];
    const m = all.find((x) => !taken.some(([a, b]) => (x.index ?? 0) < b && (x.index ?? 0) + x[0].length > a));
    if (!m) continue;
    const at = m.index ?? 0;
    lines[i] = `${line.slice(0, at)}[${m[0]}](${url})${line.slice(at + m[0].length)}`;
    return lines.join("\n");
  }
  return null;
}

/** Puts a paragraph just before the FAQs (or at the end). */
function beforeFaqs(md: string, paragraph: string): string {
  const m = /^##\s+(faqs?|frequently asked questions)\b/im.exec(md);
  if (!m) return `${md.trimEnd()}\n\n${paragraph}\n`;
  return `${md.slice(0, m.index).trimEnd()}\n\n${paragraph}\n\n${md.slice(m.index)}`;
}

/** The sentence a link sits in, link text included, to see whether it carries a figure (years do not count). */
function hasFigureAround(md: string, index: number, length: number, linkText: string): boolean {
  const start = Math.max(md.lastIndexOf(". ", index), md.lastIndexOf("\n", index)) + 1;
  const endDot = md.indexOf(". ", index + length);
  const endLine = md.indexOf("\n", index + length);
  const end = Math.min(endDot < 0 ? md.length : endDot, endLine < 0 ? md.length : endLine);
  const sentence = (md.slice(start, index) + linkText + md.slice(index + length, end)).replace(/\b(19|20)\d\d\b/g, "");
  return /\d/.test(sentence);
}

export async function enforceLinks(original: string, ctx: LinkContext): Promise<{ md: string; changes: string[] }> {
  const changes: string[] = [];
  const path = (u: string) => u.replace(/^https?:\/\/(www\.)?devvibe\.com/i, "") || "/";

  // 1. Images the AI wrote itself (unchecked photos, invented file addresses).
  let md = original.replace(/^[ \t]*!\[[^\]]*\]\([^)]*\)[ \t]*\r?\n?/gm, "").replace(/!\[[^\]]*\]\([^)]*\)/g, "");
  const removedImages = (original.match(/!\[[^\]]*\]\([^)]*\)/g) ?? []).length;
  if (removedImages) changes.push(`${removedImages} image(s) written into the text removed (the app adds checked images)`);

  // 2-3. Links that break the rules, edited from the end so positions stay right.
  // Without the site's page list (sitemap not reachable), internal links are left as they are.
  const siteKnown = ctx.pages.size >= 10;
  const edits: { index: number; length: number; text: string }[] = [];
  for (const l of draftLinks(md)) {
    if (isDevvibe(l.url)) {
      if (!siteKnown) continue;
      const u = normUrl(l.url);
      const exists = ctx.pages.has(u) || /^https?:\/\/(www\.)?devvibe\.com$/i.test(u) || ctx.contactUrls.some((c) => normUrl(c) === u);
      if (!exists) {
        edits.push({ index: l.index, length: l.length, text: l.text });
        changes.push(`link to a DevVibe page that does not exist removed (${path(l.url)})`);
      }
      continue;
    }
    const host = hostOf(l.url);
    const figure = hasFigureAround(md, l.index, l.length, l.text);
    if (!isAuthority(l.url)) {
      edits.push({ index: l.index, length: l.length, text: `${l.text}${figure ? ` [[VERIFY: find a government, university or Wikipedia source for this (the link to ${host} was removed: not an authority site)]]` : ""}` });
      changes.push(`link to ${host} removed (not an authority site)`);
    } else if (!(await urlExists(l.url))) {
      edits.push({ index: l.index, length: l.length, text: `${l.text}${figure ? ` [[VERIFY: the source link to ${host} was broken; add a working government, university or Wikipedia source]]` : ""}` });
      changes.push(`broken link to ${host} removed`);
    }
  }
  for (const e of edits.sort((a, b) => b.index - a.index)) md = md.slice(0, e.index) + e.text + md.slice(e.index + e.length);

  // 4. At least one authority source.
  if (!linkStats(md, ctx.contactUrls).authority.length) {
    const verified = (ctx.sources ?? []).find((s) => isAuthority(s.url));
    const wiki = verified ? { ...verified, term: verified.title } : await wikipediaArticle(ctx.wikiTerms);
    if (wiki) {
      md =
        linkFirstMention(md, wiki.title, wiki.url, ctx.avoid) ??
        linkFirstMention(md, wiki.term, wiki.url, ctx.avoid) ??
        beforeFaqs(md, `For background, see [${wiki.title}](${wiki.url}) on Wikipedia.`);
      changes.push(`authority source added: ${wiki.title} (Wikipedia)`);
    }
  }

  // 5. At least 3 related internal pages.
  let related = linkStats(md, ctx.contactUrls).related;
  if (related < 3) {
    const linked = new Set(draftLinks(md).map((l) => normUrl(l.url)));
    const extra: { url: string; title: string }[] = [];
    for (const c of ctx.candidates) {
      if (related >= 3) break;
      const u = normUrl(c.url);
      if (linked.has(u) || !isRelatedInternal(c.url, ctx.contactUrls) || (siteKnown && !ctx.pages.has(u))) continue;
      const inText = c.anchor ? linkFirstMention(md, c.anchor, c.url) : null;
      if (inText) md = inText;
      else extra.push(c);
      linked.add(u);
      related++;
    }
    if (extra.length) md = beforeFaqs(md, `**Related reading:** ${extra.map((e) => `[${e.title}](${e.url})`).join(" · ")}`);
    const added = related - linkStats(original, ctx.contactUrls).related;
    if (added > 0) changes.push(`${added} related internal link(s) added`);
  }
  return { md, changes };
}
