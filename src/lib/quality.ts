import { countMarkers, headings, mdLinks, paragraphs, plainText, slugify, wordCount } from "@/lib/markdown";
import { normalize, similarity } from "@/lib/scoring";
import { altHasKeyword } from "@/lib/alt";
import { linkStats } from "@/lib/linkrules";
import type { PostRow, QualityCheck, QualityReport } from "@/lib/db/types";

/** Phrases that make text read as generic AI output. */
export const CLICHES = [
  "in today's fast-paced", "in today's digital", "ever-evolving", "ever-changing landscape", "delve", "game-changer", "game changer",
  "unlock the power", "unlock the potential", "harness the power", "revolutionize", "revolutionise", "in the realm of", "navigate the complexities",
  "it's important to note", "it is important to note", "a testament to", "seamlessly", "cutting-edge", "embark on", "look no further",
  "elevate your", "supercharge", "paradigm shift", "tapestry", "in conclusion,", "at the end of the day", "the world of",
];

export type QualityContext = {
  /** Titles of other posts in the app and pages on devvibe.com, for duplicate checks. */
  others: { title: string; url?: string }[];
  contactUrl: string;
  /** The company's own figures (budget ranges, case study results): no source needed for these in tables. */
  known?: string[];
};

/** Short fingerprint of the draft text (FNV-1a), to tell whether the grammar and originality checks are still current. */
export function draftHash(md: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < md.length; i++) {
    h ^= md.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return `${(h >>> 0).toString(16)}-${md.length}`;
}

/** Markdown tables in the draft, and how many have rows whose cell count differs from the header (they display badly). */
export function tableStats(md: string): { count: number; broken: number } {
  const cells = (l: string) => l.trim().replace(/^\|/, "").replace(/\|$/, "").split("|").length;
  const sep = /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?$/;
  const lines = (md ?? "").split(/\r?\n/);
  let count = 0;
  let broken = 0;
  for (let i = 1; i < lines.length; i++) {
    if (!sep.test(lines[i].trim()) || !lines[i - 1].includes("|")) continue;
    count++;
    const width = cells(lines[i - 1]);
    let bad = cells(lines[i]) !== width;
    for (let j = i + 1; j < lines.length && lines[j].trim().startsWith("|"); j++) if (cells(lines[j]) !== width) bad = true;
    if (bad) broken++;
  }
  return { count, broken };
}

/* ---------- figures in tables (prices, percentages, multipliers, durations, counts) ---------- */

const FIGURE = new RegExp(
  [
    "[$€£₹]\\s?\\d[\\d.,]*\\s?[kKmMbB]?",
    "\\d[\\d.,]*\\s?%",
    "\\b\\d+(?:\\.\\d+)?\\s?[x×](?![a-z])",
    "\\b\\d+(?:[.,]\\d+)?(?:\\s?(?:-|–|to)\\s?\\d+(?:[.,]\\d+)?)?\\s?(?:ms|milliseconds?|seconds?|secs?|minutes?|mins?|hours?|hrs?|days?|weeks?|months?|years?|yrs?|k|m|bn|million|billion|users|devices|requests|transactions|employees|clients|projects|engineers)\\b",
    "\\bsub-\\d+",
  ].join("|"),
  "gi",
);

/** Figures in one table cell; numbering ("1. Scoping"), years and names with numbers (IEC 62443, SOC 2, GPT-4o) are not figures. */
function cellFigures(cell: string): string[] {
  const text = cell
    .replace(/^\s*\d+[.)]\s*/, "")
    .replace(/\b100\s?%/g, " ") // "100% cloud uptime" means "fully", not a statistic
    .replace(/\b(19|20)\d\d\b/g, " ")
    .replace(/\b[A-Z][A-Za-z]*[\s-]?\d+[A-Za-z0-9.]*\b/g, " ");
  return [...text.matchAll(FIGURE)].map((m) => m[0].replace(/\s+/g, " ").trim());
}

const plain = (s: string) => s.toLowerCase().replace(/[^a-z0-9$€£₹%.]+/g, "");

/**
 * Tables whose figures have no source: no [[VERIFY]] marker or external link in the table, the sentence
 * before it or the lines right after it. `known` = text the company gave (budget ranges, case study
 * results): figures found there are the company's own data and need no source.
 */
export function unsourcedTableFigures(md: string, known: string[] = []): { header: string; figures: string[]; end: number }[] {
  const lines = (md ?? "").split("\n");
  const knownText = plain(known.join(" "));
  const sep = /^\|?\s*:?-{3,}:?\s*(\|\s*:?-{3,}:?\s*)*\|?$/;
  const sourced = (s: string) => /\[\[VERIFY/i.test(s) || /\]\(https?:\/\/(?!(www\.)?devvibe\.com)[^)]+\)/i.test(s);
  const out: { header: string; figures: string[]; end: number }[] = [];
  for (let i = 1; i < lines.length; i++) {
    if (!sep.test(lines[i].trim()) || !lines[i - 1].includes("|")) continue;
    let end = i;
    while (end + 1 < lines.length && lines[end + 1].trim().startsWith("|")) end++;
    const rows = lines.slice(i + 1, end + 1);
    const figures = [...new Set(rows.flatMap((r) => r.split("|").flatMap(cellFigures)))].filter((f) => !knownText.includes(plain(f)));
    // The lead-in sentence (up to 3 lines above the header, past blank lines), the table, and the 3 lines after it.
    const around = [...lines.slice(Math.max(0, i - 4), i - 1), ...lines.slice(i - 1, end + 1), ...lines.slice(end + 1, end + 4)].join("\n");
    if (figures.length && !sourced(around)) out.push({ header: lines[i - 1].replace(/\|/g, " ").replace(/\s+/g, " ").trim(), figures, end });
    i = end;
  }
  return out;
}

/** After the AI writes, a [[VERIFY]] marker goes under each table with unsourced figures, so a person checks them before approval. */
export function markTableFigures(md: string, known: string[] = []): string {
  const issues = unsourcedTableFigures(md, known);
  if (!issues.length) return md;
  const lines = md.split("\n");
  for (const t of [...issues].sort((a, b) => b.end - a.end)) {
    lines.splice(t.end + 1, 0, "", `[[VERIFY: the figures in the table above (${t.figures.slice(0, 4).join(", ")}${t.figures.length > 4 ? ", …" : ""}): add a source, or compare in words]]`);
  }
  return lines.join("\n");
}

function check(id: string, label: string, status: QualityCheck["status"], detail: string, blocking = status === "fail"): QualityCheck {
  return { id, label, status, detail, blocking: status === "fail" && blocking };
}

/** Automatic quality gate. Blocking failures must be fixed before the post can go for approval. */
export function runQuality(post: Pick<PostRow, "title" | "meta_title" | "meta_description" | "slug" | "primary_keyword" | "draft_md" | "images" | "proofing">, ctx: QualityContext): QualityReport {
  const md = post.draft_md ?? "";
  const text = plainText(md);
  const lower = normalize(text);
  const words = wordCount(md);
  const kw = normalize(post.primary_keyword ?? "").trim();
  const checks: QualityCheck[] = [];

  // Length
  checks.push(
    words < 900
      ? check("length", "Length", "fail", `${words} words. Aim for 1,500–2,500 so the topic is covered properly.`)
      : words < 1300
        ? check("length", "Length", "warn", `${words} words. A bit short for a buyer guide; 1,500+ is better.`)
        : words > 3800
          ? check("length", "Length", "warn", `${words} words. Long; make sure every section earns its place.`)
          : check("length", "Length", "pass", `${words} words.`),
  );

  // Title and meta
  const title = post.title ?? "";
  checks.push(!title ? check("title", "Title", "fail", "Missing title.") : title.length > 70 ? check("title", "Title", "warn", `${title.length} characters; may be cut in results.`) : check("title", "Title", "pass", `${title.length} characters.`));
  const mt = post.meta_title ?? "";
  checks.push(!mt ? check("meta-title", "SEO title", "fail", "Missing SEO title.") : mt.length > 60 ? check("meta-title", "SEO title", "warn", `${mt.length} characters (keep it under 60).`) : check("meta-title", "SEO title", "pass", `${mt.length} characters.`));
  const md2 = post.meta_description ?? "";
  checks.push(
    !md2
      ? check("meta-desc", "Meta description", "fail", "Missing meta description.")
      : md2.length < 110 || md2.length > 160
        ? check("meta-desc", "Meta description", "warn", `${md2.length} characters (best 120–160, with a reason to click).`)
        : check("meta-desc", "Meta description", "pass", `${md2.length} characters.`),
  );

  // Primary keyword placement
  if (!kw) checks.push(check("keyword", "Main keyword", "fail", "No main keyword set in the brief."));
  else {
    const first100 = normalize(text.split(" ").slice(0, 110).join(" "));
    const h2s = headings(md).filter((h) => h.level === 2).map((h) => normalize(h.text));
    const missing = [
      normalize(title).includes(kw) ? "" : "title",
      first100.includes(kw) ? "" : "first 100 words",
      h2s.some((h) => h.includes(kw) || kw.split(" ").every((w) => h.includes(w))) ? "" : "a subheading",
      normalize(md2).includes(kw) ? "" : "meta description",
      (post.slug ?? "").includes(slugify(kw).split("-").slice(0, 3).join("-")) ? "" : "URL slug",
    ].filter(Boolean);
    checks.push(
      missing.includes("title")
        ? check("keyword", "Main keyword placement", "fail", `"${post.primary_keyword}" is not in the title.`)
        : missing.length
          ? check("keyword", "Main keyword placement", "warn", `Add "${post.primary_keyword}" to: ${missing.join(", ")}.`)
          : check("keyword", "Main keyword placement", "pass", "In title, intro, a subheading, meta description and slug."),
    );
    // Stuffing
    const occurrences = kw ? lower.split(kw).length - 1 : 0;
    const density = words ? (occurrences * kw.split(" ").length * 100) / words : 0;
    checks.push(
      density > 3
        ? check("stuffing", "No keyword stuffing", "fail", `Main keyword is ${density.toFixed(1)}% of the text (${occurrences} times). Use synonyms; keep it under 2%.`)
        : density > 2
          ? check("stuffing", "No keyword stuffing", "warn", `${density.toFixed(1)}% density (${occurrences} times). Under 2% reads more naturally.`)
          : check("stuffing", "No keyword stuffing", "pass", `${occurrences} uses (${density.toFixed(1)}%).`),
    );
  }

  // Structure
  const hs = headings(md);
  const h2count = hs.filter((h) => h.level === 2).length;
  const h1count = hs.filter((h) => h.level === 1).length;
  checks.push(
    h2count < 4
      ? check("structure", "Headings", "fail", `${h2count} H2 sections. Use at least 4 clear sections so readers and AI tools can scan it.`)
      : h1count
        ? check("structure", "Headings", "warn", "Remove the H1 from the body; WordPress uses the post title as H1.")
        : check("structure", "Headings", "pass", `${h2count} sections.`),
  );

  // Answer-first intro (good for AI Overviews and assistants)
  const hasQuick = /quick answer|in short|tl;dr|short answer/i.test(md.slice(0, 2500));
  checks.push(hasQuick ? check("answer", "Quick answer near the top", "pass", "Gives search engines and AI tools a quotable answer.") : check("answer", "Quick answer near the top", "warn", "Add a 40–60 word 'Quick answer' after the intro."));

  // FAQ
  checks.push(/^#{2,3}\s+(faqs?|frequently asked questions)/im.test(md) ? check("faq", "FAQ section", "pass", "Present.") : check("faq", "FAQ section", "warn", "Add 4–5 real buyer questions at the end."));

  // Links
  const links = mdLinks(md);
  // Related DevVibe pages (service page, articles, projects); the contact and home pages do not count (lib/linkrules.ts).
  const ls = linkStats(md, [ctx.contactUrl]);
  checks.push(
    ls.related === 0
      ? check("internal-links", "Internal links", "fail", "No links to related DevVibe pages. Add the service page and 2+ related articles or projects (the contact page does not count).")
      : ls.related < 3
        ? check("internal-links", "Internal links", "warn", `${ls.related} related internal page(s) linked. Link at least 3 (service page, related articles or projects); the contact page does not count.`)
        : check("internal-links", "Internal links", "pass", `${ls.related} related DevVibe pages linked.`),
  );
  // External sources: authority sites only (government, universities, Wikipedia, intergovernmental and standards bodies).
  checks.push(
    ls.other.length
      ? check("sources", "Authority source", "warn", `Links to ${ls.other.slice(0, 3).join(", ")}: not authority sites. Use government, university or Wikipedia pages instead; never software companies or tech sites.`)
      : ls.authority.length
        ? check("sources", "Authority source", "pass", `Authority source(s): ${ls.authority.slice(0, 3).join(", ")}.`)
        : check("sources", "Authority source", "warn", "No authority source yet. Link a government, university or Wikipedia page that backs a key fact."),
  );

  // Conversion
  const contactHost = ctx.contactUrl.replace(/\/$/, "");
  const hasCta = links.some((l) => l.url.replace(/\/$/, "").startsWith(contactHost) || /contact|book|whatsapp|wa\.me/i.test(l.url));
  checks.push(hasCta ? check("cta", "Call to action", "pass", "Links to a contact route.") : check("cta", "Call to action", "fail", "No call to action. Add a clear next step with a contact link (mid-article and at the end)."));

  // Proof and fact markers
  const markers = countMarkers(md);
  checks.push(
    markers.proof
      ? check("proof", "DevVibe proof added", "warn", `${markers.proof} [[PROOF]] spot(s) to fill with a real project, number or quote (needed before approval).`)
      : check("proof", "DevVibe proof added", "pass", "No open proof spots."),
  );
  checks.push(
    markers.verify
      ? check("facts", "Facts checked", "warn", `${markers.verify} [[VERIFY]] claim(s) to check against a source (needed before approval).`)
      : check("facts", "Facts checked", "pass", "No open fact checks."),
  );

  // Duplicates
  const scored = ctx.others
    .map((o) => ({ ...o, sim: Math.max(similarity(o.title, title), kw ? similarity(o.title, post.primary_keyword ?? "") : 0) }))
    .sort((a, b) => b.sim - a.sim);
  const top = scored[0];
  checks.push(
    top && top.sim >= 0.6
      ? check("duplicate", "Not a duplicate", "fail", `Very close to "${top.title}". Choose a new angle, or refresh that page instead.`)
      : top && top.sim >= 0.42
        ? check("duplicate", "Not a duplicate", "warn", `Similar to "${top.title}". Make the angle clearly different and link to it.`)
        : check("duplicate", "Not a duplicate", "pass", "No close match on the site or in the app."),
  );

  // Generic AI phrasing
  const found = CLICHES.filter((c) => lower.includes(c));
  checks.push(
    found.length >= 6
      ? check("cliches", "Sounds human", "fail", `Generic phrases: ${found.slice(0, 6).join(", ")}.`)
      : found.length >= 2
        ? check("cliches", "Sounds human", "warn", `Rewrite: ${found.join(", ")}.`)
        : check("cliches", "Sounds human", "pass", found.length ? `One generic phrase: ${found[0]}.` : "No generic AI phrases found."),
  );

  // Readability
  const sentences = text.split(/[.!?]+\s/).filter((s) => s.trim().split(" ").length > 2);
  const avg = sentences.length ? Math.round(words / sentences.length) : 0;
  const longParas = paragraphs(md).filter((p) => p.split(/\s+/).length > 110).length;
  checks.push(
    avg > 26 || longParas > 2
      ? check("readability", "Easy to read", "warn", `Average sentence ${avg} words; ${longParas} very long paragraph(s). Shorter is easier to scan.`)
      : check("readability", "Easy to read", "pass", `Average sentence ${avg} words.`),
  );

  // Tables: comparisons, costs, timelines and features read faster as a table (a warning, never blocking).
  const tables = tableStats(md);
  const unsourced = unsourcedTableFigures(md, ctx.known);
  checks.push(
    tables.broken
      ? check("tables", "Tables", "warn", `${tables.broken} table(s) have rows with a different number of cells than the header. Fix them so they display correctly.`)
      : unsourced.length
        ? check(
            "tables",
            "Tables",
            "warn",
            `${unsourced.length} table(s) have figures without a source (${unsourced
              .flatMap((t) => t.figures)
              .slice(0, 4)
              .join(", ")}). Check them, then add a source or a [[VERIFY]] note, or compare in words.`,
          )
      : tables.count
        ? check("tables", "Tables", "pass", `${tables.count} table(s).`)
        : words >= 1200
          ? check("tables", "Tables", "warn", "No table yet. Add one where the post compares options, costs, timelines or features: it helps readers scan and can show up in search snippets.")
          : check("tables", "Tables", "pass", "Short post; no table needed."),
  );

  // Images: a featured image and about one in-body image per 400 words, all with alt text (a warning, never blocking).
  const imgs = post.images?.items ?? [];
  const expected = Math.max(2, Math.min(5, Math.round(words / 400)));
  const featured = imgs.some((i) => i.role === "featured" && i.status === "ready");
  const inlineReady = imgs.filter((i) => i.role === "inline" && i.status === "ready").length;
  const noAlt = imgs.filter((i) => i.status === "ready" && !i.alt?.trim()).length;
  // Alt keywords: the featured image carries the focus keyword, every body image its section's keyword (lib/alt.ts).
  const featuredImg = imgs.find((i) => i.role === "featured" && i.status === "ready");
  const featuredNoKw = !!featuredImg && !altHasKeyword(featuredImg.alt, post.primary_keyword ?? "");
  const inlineNoKw = imgs.filter((i) => i.role === "inline" && i.status === "ready" && i.keyword && !altHasKeyword(i.alt, i.keyword)).length;
  const altNote = [featuredNoKw ? "the featured image's alt text misses the focus keyword" : "", inlineNoKw ? `${inlineNoKw} body image alt text(s) miss their section keyword` : ""].filter(Boolean).join("; ");
  checks.push(
    !imgs.length
      ? check("images", "Images", "warn", `No images yet. Use “Find images” to add a featured image and ${expected} in the body.`)
      : !featured || inlineReady < expected - 1 || noAlt || altNote
        ? check(
            "images",
            "Images",
            "warn",
            `${featured ? "Featured image set" : "No featured image yet"}; ${inlineReady} of ${expected} body images${noAlt ? `; ${noAlt} without alt text` : ""}${altNote ? `; ${altNote} (use “Add keywords to alt texts”)` : ""}. Fix it in the Images section.`,
          )
        : check("images", "Images", "pass", `Featured image + ${inlineReady} body images; every alt text carries its keyword.`),
  );

  // Grammar and originality (results of lib/proofing.ts, which runs after every AI draft, revision and save)
  const pf = post.proofing;
  const fresh = !!pf && pf.hash === draftHash(md);
  const notRun = "Not checked yet. Use “Check grammar and originality” below.";
  const changed = "The draft changed since the last check. Check again below.";
  const g = pf?.grammar;
  checks.push(
    !g
      ? check("grammar", "Grammar and spelling", "warn", notRun)
      : !fresh
        ? check("grammar", "Grammar and spelling", "warn", changed)
        : g.error
          ? check("grammar", "Grammar and spelling", "warn", `The grammar check could not run (${g.error}). Try again in a few minutes.`)
          : g.total === 0
            ? check("grammar", "Grammar and spelling", "pass", "No grammar or spelling mistakes found.")
            : g.total <= 3
              ? check("grammar", "Grammar and spelling", "pass", `${g.total} small issue(s) to look at in the list below.`)
              : check("grammar", "Grammar and spelling", "warn", `${g.total} grammar, spelling or style issues. Fix them in the list below (one click where a fix is suggested).`),
  );
  const o = pf?.originality;
  const topMatch = o?.matches[0];
  // Sentences shared with other websites (competitors, our live site) always need a rewrite; overlap with
  // other drafts in the app only matters when there is a lot of it.
  const outside = (o?.matches ?? []).filter((m) => m.kind !== "post");
  const web = pf?.web && pf.web.hash === pf.hash && fresh ? pf.web.matches : [];
  const label = "Original text (no plagiarism)";
  checks.push(
    !o
      ? check("original", label, "warn", notRun)
      : !fresh
        ? check("original", label, "warn", changed)
        : o.error && !o.sources
          ? check("original", label, "warn", `The originality check could not run (${o.error}).`)
          : o.percent >= 15
            ? check("original", label, "fail", `${o.percent}% of the text matches other pages (most: ${topMatch?.title ?? "a page"}). Rewrite those passages in your own words.`)
            : web.length
              ? check("original", label, "warn", `${web.length} sentence(s) found word for word on ${[...new Set(web.map((w) => w.domain))].join(", ")}. Rewrite them.`)
              : outside.length
                ? check("original", label, "warn", `Sentences also on ${outside.map((m) => m.title).slice(0, 3).join(", ")} (${o.percent}% of the text). Rewrite the matching sentences listed below.`)
                : o.percent >= 3
                  ? check("original", label, "warn", `${o.percent}% of the text matches other drafts in the app (most: ${topMatch?.title ?? "a draft"}). Make it clearly different.`)
                  : check("original", label, "pass", `${o.percent}% overlap with ${o.sources} page(s): top competitors, our site and other posts.`),
  );

  // Leftovers
  const leftovers = /(\[insert|lorem ipsum|\bTODO\b|\bTBD\b|xx%|\[company name\])/i.exec(md);
  checks.push(leftovers ? check("leftovers", "No placeholders left", "fail", `Found "${leftovers[0]}".`) : check("leftovers", "No placeholders left", "pass", "Clean."));

  const weights = { pass: 1, warn: 0.5, fail: 0 } as const;
  const score = Math.round((checks.reduce((s, c) => s + weights[c.status], 0) / checks.length) * 100);
  return {
    checks,
    score,
    passed: !checks.some((c) => c.blocking),
    words,
    proofMarkers: markers.proof,
    verifyMarkers: markers.verify,
    checked_at: new Date().toISOString(),
  };
}
