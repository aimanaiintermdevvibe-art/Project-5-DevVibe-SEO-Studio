import "server-only";
import { getSetting, setSetting } from "@/lib/db";
import { getService, getSub } from "@/lib/taxonomy";

/**
 * Company details the posts need to convert readers.
 * Empty strings are placeholders. Items marked `fromWebsite` were taken from devvibe.com
 * and should be confirmed by the company.
 *
 * What the company agreed to provide:
 * - the old JSON SEO file (reused for structured data and keywords),
 * - case studies (industry, country, problem, solution, results, naming permission),
 * - contact details (no special offers: every post ends with a contact step instead),
 * - budget ranges instead of an "ideal client" (clients range from individuals to industrial companies).
 * Target keywords are NOT provided: the app researches them itself (see lib/keywords.ts).
 */

export type CaseStudy = {
  id: string;
  title: string;
  /** Client name. Only shown in posts when `canName` is true. */
  client: string;
  canName: boolean;
  industry: string;
  country: string;
  /** Service and sub-service slugs ("" = any). */
  service: string;
  sub: string;
  problem: string;
  solution: string;
  /** Results in numbers, e.g. "Downtime down 23% in 6 months". */
  results: string;
  url: string;
};

export type CompanySettings = {
  companyName: string;
  siteUrl: string;
  blogUrl: string;
  summary: string;
  contactUrl: string;
  email: string;
  phone: string;
  whatsapp: string;
  bookingUrl: string;
  caseStudyList: CaseStudy[];
  /** Value ranges the company uses for clients (instead of an ideal-client profile). */
  budgetRanges: string[];
  rivals: string;
  /** Raw text of the old JSON SEO file the company provides. */
  oldSchema: string;
  oldSchemaName: string;
  brandVoice: string;
  sameAs: string;
  fromWebsite: string[];
};

/** Exactly the ranges the company gave. Editable in Settings (e.g. if they mean thousands). */
export const DEFAULT_BUDGET_RANGES = ["$0–5", "$5–10", "$10–50", "$50–100", "$100+"];

export const DEFAULT_BRAND_VOICE = `Learned from the stronger DevVibe blogs (AI agent company guide, smart manufacturing software, vibe coding to production, MVP cost guide, workflow automation).

Voice
- Practical and consultative. Speak to the reader as "you" (a founder, CTO, operations or IT leader).
- Start from the business problem, then explain the technology. No hype, no buzzword chains.
- Plain English, short paragraphs (2-4 sentences), concrete examples, numbered factors or steps.
- Technical depth where it earns trust: name real standards and tools (e.g. ISA-95, OPC UA, MQTT, IEC 62443, RAG, MCP), explain them in one line.
- Honest trade-offs: build vs buy, cost drivers, common mistakes, when NOT to do something.

Structure that works on the site
- H1 with the main keyword, plus the year or region when it matters ("in 2026", "for US startups").
- A short "Quick answer" right after the intro (40-60 words) so search engines and AI assistants can quote it.
- "What is X?" definition, an "X vs Y" comparison, numbered factors/steps, "Common mistakes", a "How DevVibe helps" section with a real project, a short conclusion and 4-5 FAQs.
- Region framing for the audience ("U.S. businesses", "UK manufacturers").

Calls to action
- Soft and specific: "Talk to our team", "Discuss your project with DevVibe". One mid-article CTA and one at the end. No discounts or offers.

Avoid
- Generic AI phrasing ("in today's fast-paced world", "delve", "game-changer", "unlock the power").
- Off-topic posts that don't lead to a DevVibe service.
- Made-up statistics. Use real numbers from DevVibe projects or cite a source.`;

export const DEFAULT_COMPANY: CompanySettings = {
  companyName: "DevVibe",
  siteUrl: "https://devvibe.com",
  blogUrl: "https://devvibe.com/insights/blogs/",
  summary:
    "DevVibe is a software engineering company (HQ Multan, Pakistan; offices in Melbourne and a US virtual office in Dallas) building AI, product, robotics/IoT and enterprise systems for individuals, startups and enterprises.",
  contactUrl: "https://devvibe.com/contact-us/",
  email: "connect@devvibe.com",
  phone: "+61 421 702 706",
  whatsapp: "",
  bookingUrl: "",
  caseStudyList: [],
  budgetRanges: DEFAULT_BUDGET_RANGES,
  rivals: "",
  oldSchema: "",
  oldSchemaName: "",
  brandVoice: DEFAULT_BRAND_VOICE,
  sameAs: "https://www.linkedin.com/company/dev-vibe/\nhttps://www.instagram.com/devvibe.official/\nhttps://www.facebook.com/people/DevVibe/61560808348816/",
  fromWebsite: ["contactUrl", "email", "phone", "summary", "sameAs"],
};

/** Old saves used "Title | URL | Result" lines; turn them into structured case studies. */
function legacyCaseStudies(text: string): CaseStudy[] {
  return text
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .map((line, i) => {
      const [title = "", url = "", results = ""] = line.split("|").map((p) => p.trim());
      return { id: `legacy-${i}`, title, client: "", canName: false, industry: "", country: "", service: "", sub: "", problem: "", solution: "", results, url };
    })
    .filter((c) => c.title);
}

export async function getCompany(): Promise<CompanySettings> {
  const saved = await getSetting<Partial<CompanySettings> & { caseStudies?: string }>("company", {});
  const list = Array.isArray(saved.caseStudyList) ? saved.caseStudyList : saved.caseStudies ? legacyCaseStudies(saved.caseStudies) : [];
  const ranges = Array.isArray(saved.budgetRanges) && saved.budgetRanges.length ? saved.budgetRanges : DEFAULT_BUDGET_RANGES;
  return {
    ...DEFAULT_COMPANY,
    ...saved,
    caseStudyList: list,
    budgetRanges: ranges,
    fromWebsite: (saved.fromWebsite ?? DEFAULT_COMPANY.fromWebsite).filter((k) => !k.startsWith("offers.")),
  };
}

export async function saveCompany(next: CompanySettings) {
  await setSetting("company", next);
}

/** Case studies that fit a post best: same sub-service first, then same service, then the rest. */
export function relevantCaseStudies(list: CaseStudy[], service: string, sub: string | null, limit = 6): CaseStudy[] {
  const rank = (c: CaseStudy) => (sub && c.sub === sub ? 0 : c.service === service && !c.sub ? 1 : c.service === service ? 2 : !c.service ? 3 : 4);
  return [...list].sort((a, b) => rank(a) - rank(b)).filter((c) => rank(c) < 4 || list.length <= limit).slice(0, limit);
}

/** How a case study may be described in a post (respects naming permission). */
export function caseStudyLine(c: CaseStudy): string {
  const who = c.canName && c.client ? c.client : `a ${c.industry || "client"}${c.country ? ` in ${c.country}` : ""} (client name is confidential: do not name them)`;
  const target = c.service ? ` [${getSub(c.service, c.sub)?.name ?? getService(c.service)?.name ?? c.service}]` : "";
  return [
    `- ${c.title}${target}. Client: ${who}.`,
    c.problem ? `Problem: ${c.problem}.` : "",
    c.solution ? `Solution: ${c.solution}.` : "",
    c.results ? `Results: ${c.results}.` : "",
    c.url ? `Link: ${c.url}` : "",
  ]
    .filter(Boolean)
    .join(" ");
}

/* ------------------------------ automation ------------------------------ */

/** Auto-drafting after the 2-hour scans: how far the app may take a topic on its own. */
export type AutoSettings = {
  /** Write a brief and an AI draft for the best topics. */
  enabled: boolean;
  /** Planned drafts per day across all services (Pakistan calendar day): the best topics win. */
  dailyTotal: number;
  /** Hour (Pakistan time, 0-23) from which the day's planned drafts are written. */
  draftHour: number;
  /** One extra draft a day for a hot trend, at any hour (hot posts publish right after approval). */
  hotExtra: boolean;
  /** Only topics with at least this opportunity score are drafted. */
  minScore: number;
  /** If the draft fails the quality gate, let the AI revise it once. */
  autoRevise: boolean;
  /** Gemini writing calls kept free every day for the team's own work. */
  reserveCalls: number;
  /** Check who ranks (SerpApi) before the brief while under 50% of the monthly searches. */
  competitorCheck: boolean;
};

/**
 * 1 planned draft a day (one post every 24 hours) + 1 for a hot trend = at most 2 drafts, about 4-6 of
 * the 20 free Gemini writing calls, and 2 SerpApi searches.
 */
export const DEFAULT_AUTO: AutoSettings = { enabled: true, dailyTotal: 1, draftHour: 9, hotExtra: true, minScore: 55, autoRevise: true, reserveCalls: 6, competitorCheck: true };

export async function getAuto(): Promise<AutoSettings> {
  // Settings saved before the daily total existed still carry "perServicePerDay"; it is ignored.
  const { perServicePerDay: _old, ...saved } = await getSetting<Partial<AutoSettings> & { perServicePerDay?: number }>("auto", {});
  return { ...DEFAULT_AUTO, ...saved };
}

export async function saveAuto(next: AutoSettings) {
  await setSetting("auto", next);
}

/* ------------------------------ readiness ------------------------------ */

export type ReadinessItem = { key: string; label: string; ok: boolean; fromWebsite?: boolean; required: boolean; why: string };

export function readiness(c: CompanySettings): { items: ReadinessItem[]; ready: boolean; missing: number } {
  const items: ReadinessItem[] = [
    { key: "contactUrl", label: "Contact form link", ok: !!c.contactUrl, fromWebsite: c.fromWebsite.includes("contactUrl"), required: true, why: "Every post ends with a clear next step to reach the team." },
    { key: "quickContact", label: "WhatsApp number or booking link", ok: !!(c.whatsapp || c.bookingUrl), required: true, why: "A faster next step than a form converts more readers." },
    {
      key: "caseStudies",
      label: "Case studies (at least one)",
      ok: c.caseStudyList.length > 0,
      required: true,
      why: "Real results build trust and turn readers into clients. The company will send them.",
    },
    { key: "budgetRanges", label: "Client budget ranges", ok: c.budgetRanges.length > 0, required: true, why: "Tags leads by value so the app learns which posts bring bigger clients." },
    { key: "oldSchema", label: "Old JSON SEO file (optional)", ok: !!c.oldSchema, required: false, why: "Reuses what already helped the site rank: structured data IDs and keywords." },
    { key: "rivals", label: "Rival firms (optional)", ok: !!c.rivals, required: false, why: "The app also finds competitors from search results." },
  ];
  const missing = items.filter((i) => i.required && !i.ok).length;
  return { items, ready: missing === 0, missing };
}

/** 0-100 value of a budget range by its position (the first range is the smallest). */
export function rangeValue(ranges: string[], range: string | undefined): number | null {
  if (!range) return null;
  const i = ranges.indexOf(range);
  if (i < 0) return null;
  return ranges.length === 1 ? 60 : Math.round(20 + (80 * i) / (ranges.length - 1));
}
