import "server-only";
import * as cheerio from "cheerio";
import { getAudience, TIER_LABEL } from "@/lib/audiences";
import { getService, getSub } from "@/lib/taxonomy";
import { generateJson, type JsonSchema } from "@/lib/gemini";
import { caseStudyLine, getCompany, relevantCaseStudies, type CompanySettings } from "@/lib/settings";
import { getLearning, lessonsText } from "@/lib/learning";
import { storedKeywords } from "@/lib/keywords";
import { linkCandidates, publicProjects, siteIndex, type SitePage } from "@/lib/site";
import { competitorSummary } from "@/lib/competitors";
import { CLICHES, draftHash } from "@/lib/quality";
import { fetchText } from "@/lib/sources/http";
import type { Brief, PostRow, QualityReport } from "@/lib/db/types";

const str = { type: "string" } as const;
const strArr = { type: "array", items: str } as const;

const BRIEF_SCHEMA: JsonSchema = {
  type: "object",
  properties: {
    title_options: strArr,
    primary_keyword: str,
    secondary_keywords: strArr,
    search_intent: { type: "string", enum: ["informational", "commercial", "transactional", "navigational"] },
    reader: str,
    angle: str,
    evergreen_angle: str,
    quick_answer: str,
    outline: { type: "array", items: { type: "object", properties: { h2: str, notes: str, h3: strArr }, required: ["h2", "notes", "h3"] } },
    faqs: { type: "array", items: { type: "object", properties: { q: str, hint: str }, required: ["q", "hint"] } },
    internal_links: { type: "array", items: { type: "object", properties: { url: str, anchor: str, where: str }, required: ["url", "anchor", "where"] } },
    cta: { type: "object", properties: { offer: str, placement: str }, required: ["offer", "placement"] },
    proof_needed: strArr,
    facts_to_verify: strArr,
    tables: { type: "array", items: { type: "object", properties: { section: str, purpose: str, columns: strArr }, required: ["section", "purpose", "columns"] } },
    wikipedia_topic: str,
    slug: str,
    meta_title: str,
    meta_description: str,
    budget_range: str,
  },
  required: [
    "title_options", "primary_keyword", "secondary_keywords", "search_intent", "reader", "angle", "evergreen_angle", "quick_answer",
    "outline", "faqs", "internal_links", "cta", "proof_needed", "facts_to_verify", "tables", "wikipedia_topic", "slug", "meta_title", "meta_description", "budget_range",
  ],
};

const DRAFT_SCHEMA: JsonSchema = {
  type: "object",
  properties: { title: str, meta_title: str, meta_description: str, slug: str, excerpt: str, markdown: str, linkedin_post: str },
  required: ["title", "meta_title", "meta_description", "slug", "excerpt", "markdown", "linkedin_post"],
};

type Ctx = {
  company: CompanySettings;
  pages: SitePage[];
  serviceName: string;
  subName?: string;
  targetDesc: string;
  audienceDesc: string;
  spelling: string;
  reader: string;
  ranges: string[];
  cta: string;
  contactUrl: string;
  quickContact: string;
  links: string;
  proof: string;
  hasCases: boolean;
  lessons: string;
  knownKeywords: string;
  today: string;
};

async function context(post: PostRow): Promise<Ctx> {
  const company = await getCompany();
  const pages = await siteIndex().catch(() => [] as SitePage[]);
  const service = getService(post.service)!;
  const sub = getSub(post.service, post.sub_service);
  const audience = getAudience(post.audience)!;
  const links = linkCandidates(pages, service, sub, post.topic);
  const cases = relevantCaseStudies(company.caseStudyList, service.slug, post.sub_service);
  const projects = publicProjects(pages).slice(0, 25);
  const learning = await getLearning();
  const bank = await storedKeywords(service.slug, post.sub_service, post.audience, 12).catch(() => []);
  const range = post.budget_range || post.brief?.budget_range;
  const focusNote = audience.focus && !audience.focus.subs.includes(post.sub_service ?? "") ? ` Note: ${audience.focus.note} Give the post an industrial/manufacturing angle where it is honest to do so.` : "";
  return {
    company,
    pages,
    serviceName: service.name,
    subName: sub?.name,
    targetDesc: sub ? `${service.name} › ${sub.name} (service: ${service.summary})` : `${service.name} (${service.summary}). Sub-services: ${service.subs.map((s) => s.name).join(", ")}`,
    audienceDesc: `${audience.name} (${TIER_LABEL[audience.tier]} audience; countries: ${audience.countries.map((c) => c.name).join(", ")}).${focusNote}`,
    spelling: audience.spelling,
    reader: [
      `${company.companyName} serves everyone from individuals and small teams to industrial enterprises; there is no single ideal client.`,
      `Client budget ranges: ${company.budgetRanges.join(", ")}.`,
      range && range !== "Any"
        ? `This post is for readers in the ${range} range: match the depth, examples, cost talk and next step to that budget.`
        : "Pick the budget range that fits the topic and write for that reader.",
    ].join(" "),
    ranges: company.budgetRanges,
    cta: "No special offers or discounts. End with a clear next step: talk to the team through the contact page (and WhatsApp or the booking link when given).",
    contactUrl: company.contactUrl,
    quickContact: [company.bookingUrl && `Booking link: ${company.bookingUrl}`, company.whatsapp && `WhatsApp: ${company.whatsapp}`].filter(Boolean).join("; ") || "none yet",
    links: links.map((l) => `- ${l.url} | ${l.title} | ${l.why}`).join("\n"),
    hasCases: cases.length > 0,
    lessons: lessonsText(learning),
    knownKeywords: bank.length
      ? bank
          .map((k) => `- ${k.keyword}${k.gsc ? ` (already ${k.gsc.impressions} impressions, position ${k.gsc.position.toFixed(0)})` : ""}${k.quickWin ? " [quick win]" : ""}`)
          .join("\n")
      : "",
    proof: [
      cases.length
        ? `Case studies provided by the company (use them as proof; respect the naming rule):\n${cases.map(caseStudyLine).join("\n")}`
        : "No case studies from the company yet.",
      projects.length ? `Public DevVibe projects (may be linked as proof, but do not invent numbers about them):\n${projects.map((p) => `- ${p.url} | ${p.title}`).join("\n")}` : "",
    ]
      .filter(Boolean)
      .join("\n\n"),
    today: new Date().toISOString().slice(0, 10),
  };
}

function sourceDesc(post: PostRow): string {
  if (!post.source) return "Chosen by the team (no trend source).";
  const s = post.source;
  return [`${s.label}: "${s.title}"`, s.url ? `URL: ${s.url}` : "", s.related?.length ? `Related headlines: ${s.related.join(" | ")}` : "", s.detected_at ? `Detected: ${s.detected_at}` : ""].filter(Boolean).join("\n");
}

/* ------------------------------ brief ------------------------------ */

export async function generateBrief(post: PostRow): Promise<Brief> {
  const c = await context(post);
  const { data, model } = await generateJson<Brief>({
    purpose: "write",
    temperature: 0.5,
    schema: BRIEF_SCHEMA,
    system: `You are a senior B2B SEO and content strategist for ${c.company.companyName}, a software engineering company. Your briefs produce posts that rank AND turn readers into clients. You never invent facts, statistics or client results.`,
    prompt: `Today is ${c.today}. Build a content brief.

COMPANY: ${c.company.summary}
TARGET (step 1, chosen by the team): ${c.targetDesc}
AUDIENCE: ${c.audienceDesc}
READER: ${c.reader}
TOPIC / TREND: ${post.topic}
WHERE IT CAME FROM:
${sourceDesc(post)}
${post.opportunity ? `WHY IT WAS PICKED: ${post.opportunity.reasons.join("; ")}` : ""}
KEYWORD IDEAS PEOPLE TYPE (Google Autocomplete): ${post.keyword_ideas.slice(0, 25).join(" | ") || "none"}
${c.knownKeywords ? `KEYWORDS THE APP RESEARCHED FOR THIS SERVICE (best first; prefer ones with impressions or quick wins):\n${c.knownKeywords}` : ""}
${post.refresh_of ? `THIS IS A REFRESH of the existing page ${post.refresh_of}: keep its URL and what already ranks, improve and update the rest.` : ""}
${competitorSummary(post.competitors)}
CALL TO ACTION: ${c.cta}
CONTACT PAGE: ${c.contactUrl}. Quick contact: ${c.quickContact}
INTERNAL LINKS YOU MAY USE (only these):
${c.links}
PROOF AVAILABLE:
${c.proof}
${post.extra_instructions ? `EXTRA INSTRUCTIONS FROM THE TEAM: ${post.extra_instructions}` : ""}
${c.lessons}

Rules:
- Connect the topic to the target service honestly. The post must lead a buyer toward DevVibe's ${c.subName ?? c.serviceName} work.
- primary_keyword: a phrase buyers really search (prefer the keyword ideas), 2-6 words, lowercase.
- 3 title_options, each with the primary keyword near the start, under 65 characters, specific (numbers, year or region when useful).
- evergreen_angle: how the post stays useful after the trend fades.
- quick_answer: 40-60 words that directly answer the main question (for search snippets and AI assistants).
- outline: 6-9 H2 sections in a logical buyer journey (problem → options → how to decide → how DevVibe helps → mistakes → FAQs). Cover what competitors cover and add what they miss.
- faqs: 4-5 real buyer questions (use "people also ask" when given).
- internal_links: 4-7 from the list, with natural anchor text and where to place them: the service page, at least 2 more related articles or projects, and the contact page.
- wikipedia_topic: the exact title of the English Wikipedia article that best explains the post's core concept (e.g. "Industrial internet of things", "Enterprise application integration", "Intelligent agent"). A concept, never a company or product.
- proof_needed: where a real DevVibe result, number or quote should appear (name the matching case study when one fits).
- cta.offer: the next step in plain words (no discounts or invented offers).
- budget_range: one of ${[...c.ranges, "Any"].map((r) => `"${r}"`).join(", ")}: the client budget this reader most likely has.
- facts_to_verify: any claim that needs a source.
- tables: 1-3 tables, only where the content is really tabular and a table reads faster than text: options compared side by side, cost or budget ranges, timelines or phases, features by option, or a checklist with criteria. section = the outline H2 it belongs under (never the quick answer or the FAQs); purpose = what it shows in one line; columns = 2-4 short column headings (the first names the rows). Plan different sections for different tables. Return an empty list if nothing in the post is tabular.
- meta_title under 60 characters; meta_description 120-155 characters with a reason to click; slug short, lowercase, hyphens, contains the keyword.
- Use ${c.spelling}.`,
  });
  const budget_range = c.ranges.includes(data.budget_range ?? "") ? data.budget_range : "Any";
  const tables = (data.tables ?? [])
    .map((t) => ({ section: String(t.section ?? "").trim(), purpose: String(t.purpose ?? "").trim(), columns: (t.columns ?? []).map((x) => String(x).trim()).filter(Boolean).slice(0, 4) }))
    .filter((t) => t.section && t.columns.length >= 2)
    .slice(0, 3);
  return { ...data, tables, budget_range, model, generated_at: new Date().toISOString() };
}

/* ------------------------------ draft ------------------------------ */

function rules(c: Ctx, post: PostRow): string {
  return `Writing rules:
- ${c.spelling}. Address the reader as "you". Short paragraphs (2-4 sentences). Concrete examples over general claims.
- Do NOT include an H1; the title is separate. Use ## for sections and ### for sub-points.
- Start with a 2-3 sentence intro, then a "## Quick answer" section of 40-60 words.
- Use the primary keyword "${post.primary_keyword ?? post.brief?.primary_keyword}" in the first 100 words, in one H2 and naturally 3-6 times in total. Use synonyms and the secondary keywords instead of repeating it.
- Internal links: at least 3 links to related DevVibe pages (the service page early, plus related articles or projects), spread through the body with natural anchor text, and the contact page in the CTAs. Use ONLY URLs from the internal links list; never invent a DevVibe URL.
- External links: at least 1, only to authority sources: government sites, universities, Wikipedia, intergovernmental bodies (UN, OECD, World Bank, EU, WHO, ITU) or international standards bodies (ISO, IEC, IEEE). Never link to software companies, vendors, SaaS products, cloud providers, consultancies, analysts, agencies, or tech news and blog sites. Use only pages you are sure exist; the authority source given above is checked and safe to use.
- No images or image markdown (![...](...)) in the text: the app adds checked images afterwards.
- Two CTAs: one mid-article (short blockquote-style paragraph) and one at the end, linking to ${c.contactUrl}${c.quickContact !== "none yet" ? ` (you may also mention: ${c.quickContact})` : ""}. ${c.cta}
- ${
    c.hasCases
      ? "Use the company's case studies as proof where they fit: their problem, solution and numbers, exactly as given. A case study without results is proof of the work only: never add numbers to it. Name the client only when allowed; otherwise describe them (e.g. \"a logistics company in Texas\"). Where proof is needed and no case study fits, write [[PROOF: what to add]] (1-2 at most)."
      : "Where a real DevVibe result, number, client quote or project detail belongs, write [[PROOF: what to add]]. Add 2-3 of these."
  } Never invent client names or results.
- For any statistic or claim that needs a source, write it with [[VERIFY: claim and suggested source]] right after it, unless an authority source link backs it.
- End with "## FAQs" containing 4-5 questions as ### headings with 2-4 sentence answers.
- ${
    post.brief?.tables?.length
      ? `Tables: add each planned table (TABLES TO INCLUDE) as a markdown table in its section.`
      : `Tables: where a section compares options, costs, timelines, features or criteria, show it as a markdown table (1-3 in the post, in different sections).`
  } Each table: one sentence before it saying what it shows, a header row, 3-6 rows, 2-4 columns, short cells (max 8 words), the first column names the rows. Never invent numbers in a table (prices, percentages, durations, counts): use figures only from the brief, the case studies or a cited source (add [[VERIFY]] after the table if needed); otherwise compare in words (e.g. "Higher", "Faster", "Weeks, not months", "Built in"). No tables in the quick answer or the FAQs.
- No ASCII-art diagrams or text drawings in code blocks: describe processes in words, numbered steps or a table. The app adds real images and diagrams afterwards.
- Length: 1,600-2,300 words.
- Never use these phrases: ${CLICHES.slice(0, 20).join("; ")}.
- No fluff, no hype, no emojis.`;
}

export type DraftResult = { title: string; meta_title: string; meta_description: string; slug: string; excerpt: string; markdown: string; linkedin_post: string; model: string };

export async function generateDraft(post: PostRow): Promise<DraftResult> {
  if (!post.brief) throw new Error("Generate the brief first.");
  const c = await context(post);
  const b = post.brief;
  const { data, model } = await generateJson<Omit<DraftResult, "model">>({
    purpose: "write",
    temperature: 0.7,
    schema: DRAFT_SCHEMA,
    system: `You write blog posts for ${c.company.companyName}'s website. Follow the brand voice exactly.\n\nBRAND VOICE:\n${c.company.brandVoice}`,
    prompt: `Today is ${c.today}. Write the full blog post from this brief.

TITLE: ${post.title ?? b.title_options[0]}
PRIMARY KEYWORD: ${post.primary_keyword ?? b.primary_keyword}
SECONDARY KEYWORDS: ${b.secondary_keywords.join(", ")}
SEARCH INTENT: ${b.search_intent}
READER: ${b.reader}
WHO WE SERVE: ${c.reader}
AUDIENCE: ${c.audienceDesc}
ANGLE: ${b.angle}
EVERGREEN ANGLE: ${b.evergreen_angle}
QUICK ANSWER (use or improve): ${b.quick_answer}
OUTLINE:
${b.outline.map((o) => `## ${o.h2}\n   notes: ${o.notes}${o.h3.length ? `\n   ### ${o.h3.join("\n   ### ")}` : ""}`).join("\n")}
FAQS: ${b.faqs.map((f) => `${f.q} (${f.hint})`).join(" | ")}
INTERNAL LINKS (url | anchor | where):
${b.internal_links.map((l) => `- ${l.url} | ${l.anchor} | ${l.where}`).join("\n")}
ALLOWED INTERNAL LINKS (full list):
${c.links}
CALL TO ACTION: ${b.cta.offer || c.cta}
PROOF AVAILABLE:
${c.proof}
PROOF NEEDED: ${b.proof_needed.join(" | ")}
FACTS TO VERIFY: ${b.facts_to_verify.join(" | ")}
${b.tables?.length ? `TABLES TO INCLUDE (section | what it shows | columns):\n${b.tables.map((t) => `- ${t.section} | ${t.purpose} | ${t.columns.join(", ")}`).join("\n")}` : ""}
${b.sources?.length ? `AUTHORITY SOURCE (checked; link it where the concept is first explained):\n${b.sources.map((s) => `- [${s.title}](${s.url})`).join("\n")}` : ""}
TOPIC CONTEXT: ${post.topic}
${sourceDesc(post)}
${post.extra_instructions ? `EXTRA INSTRUCTIONS FROM THE TEAM: ${post.extra_instructions}` : ""}
${post.refresh_of ? `THIS IS A REFRESH of ${post.refresh_of}: it will replace that page's text at the same URL.` : ""}
${c.lessons}

${rules(c, post)}

Also return: meta_title (<60 chars), meta_description (120-155 chars), slug, excerpt (1-2 sentences), and linkedin_post (80-150 words for the company page: a hook line, 2-3 short insights, a question, no hashtag spam, max 3 hashtags, no link placeholder).`,
  });
  return { ...data, model };
}

/* ------------------------------ revise ------------------------------ */

export async function reviseDraft(post: PostRow, report: QualityReport, note: string): Promise<{ markdown: string; meta_title: string; meta_description: string; model: string }> {
  const c = await context(post);
  const issues = report.checks.filter((x) => x.status !== "pass" && !["proof", "facts"].includes(x.id)).map((x) => `- ${x.label}: ${x.detail}`);
  // The exact sentences behind the grammar and originality checks (only if they were run on this draft).
  const pf = post.proofing?.hash === draftHash(post.draft_md ?? "") ? post.proofing : null;
  const copied = (pf?.originality?.matches ?? []).flatMap((m) => m.examples.map((e) => `- "${e}" (also on ${m.title})`)).slice(0, 8);
  const grammar = (pf?.grammar?.issues ?? []).slice(0, 12).map((i) => `- "${i.context.slice(i.start, i.start + i.length)}" in "${i.context.trim().slice(0, 160)}": ${i.message}${i.replacements[0] ? ` (suggestion: ${i.replacements[0]})` : ""}`);
  const details = [
    copied.length ? `SENTENCES ALSO FOUND ON OTHER PAGES (rewrite each one in your own words, keep the meaning):\n${copied.join("\n")}` : "",
    grammar.length ? `GRAMMAR AND SPELLING TO FIX (ignore any that are product or company names):\n${grammar.join("\n")}` : "",
  ]
    .filter(Boolean)
    .join("\n\n");
  const { data, model } = await generateJson<{ markdown: string; meta_title: string; meta_description: string }>({
    purpose: "write",
    temperature: 0.5,
    schema: { type: "object", properties: { markdown: str, meta_title: str, meta_description: str }, required: ["markdown", "meta_title", "meta_description"] },
    system: `You edit blog posts for ${c.company.companyName}. Keep the meaning, facts, links and [[PROOF]]/[[VERIFY]] markers. Follow the brand voice.\n\nBRAND VOICE:\n${c.company.brandVoice}`,
    prompt: `Fix these quality issues:\n${issues.join("\n") || "- General polish"}\n${details ? `\n${details}\n` : ""}${note ? `\nEditor's note: ${note}` : ""}\n\nCurrent SEO title: ${post.meta_title}\nCurrent meta description: ${post.meta_description}\nPrimary keyword: ${post.primary_keyword}\n\nALLOWED INTERNAL LINKS:\n${c.links}\n\nPROOF AVAILABLE:\n${c.proof}\n\n${c.lessons}\n\n${rules(c, post)}\n\nPOST (markdown):\n${post.draft_md}`,
  });
  return { ...data, model };
}

/* ------------------------------ brand voice ------------------------------ */

export const VOICE_SAMPLE_URLS = [
  "https://devvibe.com/how-to-choose-ai-agent-development-company/",
  "https://devvibe.com/smart-manufacturing-software/",
  "https://devvibe.com/vibe-coding-to-production/",
  "https://devvibe.com/mvp-development-company-cost-in-the-usa-in-2026/",
  "https://devvibe.com/workflow-automation-software/",
];

/** Re-reads good blog posts from devvibe.com and writes a fresh brand voice guide (1 AI call). */
export async function learnBrandVoice(urls: string[]): Promise<string> {
  const samples: string[] = [];
  for (const url of urls.slice(0, 5)) {
    try {
      const r = await fetchText(url, { timeoutMs: 20000 });
      if (r.status >= 400) continue;
      const $ = cheerio.load(r.text);
      $("script, style, nav, footer, header, noscript, aside").remove();
      const body = ($(".post-content").first().text() || $(".entry-content").first().text() || $("article").first().text() || $("main").text()).replace(/\s+/g, " ").trim();
      samples.push(`SOURCE ${url}\nTITLE: ${$("title").text().trim()}\n${body.split(" ").slice(0, 900).join(" ")}`);
    } catch {
      /* skip */
    }
  }
  if (!samples.length) throw new Error("Could not read any of the blog URLs.");
  const { data } = await generateJson<{ guide: string }>({
    purpose: "write",
    temperature: 0.3,
    schema: { type: "object", properties: { guide: str }, required: ["guide"] },
    system: "You are a brand editor. You describe a company's writing voice so another writer can copy it.",
    prompt: `Read these posts from the company's blog and write a brand voice guide (250-400 words) with sections: Voice, Structure that works, Calls to action, Avoid. Be specific and practical. Keep what works; list weaknesses under Avoid.\n\n${samples.join("\n\n---\n\n")}`,
  });
  return data.guide;
}
