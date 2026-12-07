import { countMarkers, headings, mdLinks, paragraphs, plainText, slugify, wordCount } from "@/lib/markdown";
import { normalize, similarity } from "@/lib/scoring";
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
};

function check(id: string, label: string, status: QualityCheck["status"], detail: string, blocking = status === "fail"): QualityCheck {
  return { id, label, status, detail, blocking: status === "fail" && blocking };
}

/** Automatic quality gate. Blocking failures must be fixed before the post can go for approval. */
export function runQuality(post: Pick<PostRow, "title" | "meta_title" | "meta_description" | "slug" | "primary_keyword" | "draft_md" | "images">, ctx: QualityContext): QualityReport {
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
  const internal = links.filter((l) => /^https?:\/\/(www\.)?devvibe\.com/.test(l.url));
  checks.push(
    internal.length === 0
      ? check("internal-links", "Internal links", "fail", "No links to devvibe.com. Add the service page and 2+ related pages.")
      : internal.length < 3
        ? check("internal-links", "Internal links", "warn", `${internal.length} internal link(s). Aim for 3–6.`)
        : check("internal-links", "Internal links", "pass", `${internal.length} internal links.`),
  );
  const external = links.filter((l) => !/devvibe\.com/.test(l.url));
  checks.push(external.length ? check("sources", "Sources cited", "pass", `${external.length} external source link(s).`) : check("sources", "Sources cited", "warn", "No external sources. Cite 1–3 trusted sources for facts and numbers."));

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

  // Images: a featured image and about one in-body image per 400 words, all with alt text (a warning, never blocking).
  const imgs = post.images?.items ?? [];
  const expected = Math.max(2, Math.min(5, Math.round(words / 400)));
  const featured = imgs.some((i) => i.role === "featured" && i.status === "ready");
  const inlineReady = imgs.filter((i) => i.role === "inline" && i.status === "ready").length;
  const noAlt = imgs.filter((i) => i.status === "ready" && !i.alt?.trim()).length;
  checks.push(
    !imgs.length
      ? check("images", "Images", "warn", `No images yet. Use “Find images” to add a featured image and ${expected} in the body.`)
      : !featured || inlineReady < expected - 1 || noAlt
        ? check("images", "Images", "warn", `${featured ? "Featured image set" : "No featured image yet"}; ${inlineReady} of ${expected} body images${noAlt ? `; ${noAlt} without alt text` : ""}. Add the missing ones in the Images section.`)
        : check("images", "Images", "pass", `Featured image + ${inlineReady} body images, all with alt text.`),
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
