import "server-only";
import { getSetting, logEvent, setSetting } from "@/lib/db";
import { env } from "@/lib/env";
import { assistantAnswer, generateJson } from "@/lib/gemini";
import { googleAiMode, safeDomain, serpEnabled, serpUsage } from "@/lib/sources/serpapi";
import { notify } from "@/lib/notify";

/**
 * AI answers check (weekly, after the analytics; or "Check now" on the AI answers page).
 * Asks the questions buyers ask and checks whether the answer names DevVibe or links to devvibe.com:
 * - Google AI Mode, through SerpApi (one search per question, cached 3 days),
 * - Gemini, with Google Search when the key allows it, otherwise from its own knowledge.
 * It also counts which companies the answers recommend instead and which sites they rely on:
 * being listed or mentioned on those sites is the usual way into AI answers.
 * ChatGPT and Perplexity are not checked: their APIs are paid.
 */

export type CiteEngine = "google-ai-mode" | "gemini";

export const ENGINE_LABEL: Record<CiteEngine, string> = { "google-ai-mode": "Google AI Mode", gemini: "Gemini" };

export type EngineAnswer = {
  engine: CiteEngine;
  ok: boolean;
  error?: string;
  /** DevVibe is named in the answer. */
  mentioned: boolean;
  /** A devvibe.com page is one of the answer's sources. */
  cited: boolean;
  citedUrls: string[];
  /** Companies the answer names as providers. */
  companies: string[];
  sources: { title: string; url: string; domain: string }[];
  /** The sentence naming DevVibe, or the start of the answer. */
  excerpt: string;
  /** The answer itself (shortened), to read on the page. */
  text: string;
  /** Gemini only: answered with live Google Search (false = from the model's own knowledge). */
  grounded?: boolean;
  model?: string;
};

export type CitationCheck = { question: string; country: string; answers: EngineAnswer[] };

export type EngineTotals = { asked: number; answered: number; mentioned: number; cited: number };

export type CitationSummary = {
  questions: number;
  /** Questions where at least one answer named DevVibe / linked to devvibe.com. */
  mentioned: number;
  cited: number;
  byEngine: Record<CiteEngine, EngineTotals>;
};

export type CitationRun = {
  id: string;
  created_at: string;
  trigger: string;
  ms: number;
  checks: CitationCheck[];
  summary: CitationSummary;
  topCompanies: { name: string; count: number }[];
  topSources: { domain: string; count: number }[];
  /** What changed since the previous check ("Gemini now names DevVibe for …"). */
  changes: string[];
  notes: string[];
};

export type CitationHistoryItem = Pick<CitationRun, "id" | "created_at" | "summary">;

/** Buyer questions for DevVibe's main services and audiences. Editable on the AI answers page. */
export const DEFAULT_QUESTIONS = [
  "Best AI agent development companies in the USA",
  "Which company can build a custom RAG chatbot on our company documents?",
  "Best generative AI development companies for startups",
  "Top MVP development companies for startups",
  "Best custom SaaS development company",
  "Best Industrial IoT software development companies for manufacturers",
  "Best workflow automation agencies for small and mid-size businesses",
  "Best software development companies in Pakistan for US clients",
];

export const MAX_QUESTIONS = 12;
const COUNTRY = "US";
/** SerpApi searches always left for competitor research in briefs. */
const SERP_RESERVE = 25;
const BRAND = /\bdev\s?vibe\b/i;
const isOwn = (domain: string) => /(^|\.)devvibe\.(com|au)$/i.test(domain);

const SYSTEM = [
  "You are a helpful AI assistant answering a business buyer's question.",
  "When the question asks for providers, recommend specific companies and say briefly why each fits.",
  "Keep the answer under 300 words.",
  "After the answer, add one last line that starts with 'COMPANIES:' and lists every company you recommended or named as a provider, separated by semicolons (or 'COMPANIES: none').",
].join(" ");

/* ------------------------------ questions ------------------------------ */

export async function getQuestions(): Promise<string[]> {
  const list = await getSetting<string[] | null>("citations:questions", null);
  return list?.length ? list : DEFAULT_QUESTIONS;
}

export async function saveQuestions(list: string[]): Promise<string[]> {
  const clean = [...new Set(list.map((q) => q.replace(/\s+/g, " ").trim().slice(0, 200)).filter(Boolean))].slice(0, MAX_QUESTIONS);
  await setSetting("citations:questions", clean.length ? clean : null);
  return clean.length ? clean : DEFAULT_QUESTIONS;
}

/* ------------------------------ helpers ------------------------------ */

function excerpt(text: string): string {
  const flat = text.replace(/\s+/g, " ").trim();
  const hit = flat.match(/[^.!?]*\bdev\s?vibe\b[^.!?]*[.!?]?/i);
  return (hit ? hit[0] : flat).trim().slice(0, 400);
}

/** Splits Gemini's "COMPANIES: a; b; c" line from the answer. */
function splitCompanies(text: string): { body: string; companies: string[] } {
  const lines = text.trim().split("\n");
  const idx = lines.findLastIndex((l) => /^[*_\s]*companies[*_\s]*:/i.test(l));
  if (idx < 0) return { body: text.trim(), companies: [] };
  const list = lines[idx].replace(/^[*_\s]*companies[*_\s]*:[*_\s]*/i, "").trim();
  const companies = /^none\.?$/i.test(list)
    ? []
    : list
        .split(/;/)
        .map((x) => x.replace(/^[*_\s]+|[*_.\s]+$/g, "").trim())
        .filter((x) => x && x.length <= 60);
  return { body: lines.filter((_, i) => i !== idx).join("\n").trim(), companies };
}

function failed(engine: CiteEngine, err: unknown): EngineAnswer {
  const error = (err instanceof Error ? err.message : String(err)).slice(0, 240);
  return { engine, ok: false, error, mentioned: false, cited: false, citedUrls: [], companies: [], sources: [], excerpt: "", text: "" };
}

async function askGoogle(question: string): Promise<EngineAnswer> {
  try {
    const r = await googleAiMode(question, COUNTRY);
    const sources = r.references.map((x) => ({ title: x.title || x.source || x.domain, url: x.link, domain: x.domain }));
    const citedUrls = sources.filter((x) => isOwn(x.domain)).map((x) => x.url);
    return {
      engine: "google-ai-mode",
      ok: true,
      mentioned: BRAND.test(r.text),
      cited: citedUrls.length > 0,
      citedUrls,
      companies: [], // filled by namedCompanies() for all answers at once
      sources: sources.slice(0, 20),
      excerpt: excerpt(r.text),
      text: r.text.slice(0, 4000),
    };
  } catch (err) {
    return failed("google-ai-mode", err);
  }
}

async function askGemini(question: string): Promise<EngineAnswer> {
  try {
    const r = await assistantAnswer(question, SYSTEM);
    const { body, companies } = splitCompanies(r.text);
    // Grounding source titles are usually the site's domain; the links are Google redirects.
    const sources = r.sources.map((s) => {
      const domain = /^[\w-]+(\.[\w-]+)+$/.test(s.title) ? s.title.replace(/^www\./, "").toLowerCase() : safeDomain(s.url);
      return { title: s.title || domain, url: s.url, domain };
    });
    const citedUrls = sources.filter((x) => isOwn(x.domain)).map((x) => x.url);
    return {
      engine: "gemini",
      ok: true,
      mentioned: BRAND.test(body) || companies.some((c) => BRAND.test(c)),
      cited: citedUrls.length > 0,
      citedUrls,
      companies: companies.slice(0, 20),
      sources: sources.slice(0, 20),
      excerpt: excerpt(body),
      text: body.slice(0, 4000),
      grounded: r.grounded,
      model: r.model,
    };
  } catch (err) {
    return failed("gemini", err);
  }
}

/**
 * Google AI Mode answers come as tables, nested lists or headings, so the company names are read by
 * Gemini: one call for all answers of a check.
 */
async function namedCompanies(texts: { index: number; text: string }[]): Promise<Map<number, string[]> | null> {
  if (!env.geminiKey || !texts.length) return null;
  try {
    const { data } = await generateJson<{ answers: { index: number; companies: string[] }[] }>({
      purpose: "cite",
      temperature: 0,
      schema: {
        type: "object",
        properties: {
          answers: {
            type: "array",
            items: { type: "object", properties: { index: { type: "integer" }, companies: { type: "array", items: { type: "string" } } }, required: ["index", "companies"] },
          },
        },
        required: ["answers"],
      },
      system:
        "You list the companies an AI search answer recommends. Only real companies, agencies, firms or products named as providers. Never section labels, criteria, features, countries or generic phrases. Use the short name only, in the order they appear.",
      prompt: `${texts.map((t) => `ANSWER ${t.index}:\n${t.text.slice(0, 3000)}`).join("\n\n")}\n\nReturn every answer index with its companies (an empty list if it names none).`,
    });
    return new Map(
      (data.answers ?? []).map((a) => [
        a.index,
        [...new Set((a.companies ?? []).map((c) => c.trim()).filter((c) => c && c.length <= 60))].slice(0, 20),
      ]),
    );
  } catch (err) {
    console.error("[citations] company names", err);
    return null;
  }
}

function top<T extends string>(lists: T[][], key: (x: T) => string, limit: number): { name: T; count: number }[] {
  const seen = new Map<string, { name: T; count: number }>();
  for (const list of lists) {
    for (const k of new Set(list.map(key))) {
      const first = list.find((x) => key(x) === k)!;
      const row = seen.get(k) ?? { name: first, count: 0 };
      row.count++;
      seen.set(k, row);
    }
  }
  return [...seen.values()].sort((a, b) => b.count - a.count || a.name.localeCompare(b.name)).slice(0, limit);
}

const companyKey = (name: string) =>
  name
    .toLowerCase()
    .replace(/[,.]?\s+(inc|llc|ltd|corp|co|gmbh|group)\.?$/, "")
    .replace(/[^a-z0-9]+/g, "");

/* ------------------------------ the check ------------------------------ */

const running = globalThis as unknown as { __citationsRunning?: boolean };

export function citationsRunning(): boolean {
  return !!running.__citationsRunning;
}

export async function runCitationCheck(trigger = "cron"): Promise<CitationRun> {
  if (running.__citationsRunning) throw new Error("The AI answers check is already running.");
  running.__citationsRunning = true;
  const started = Date.now();
  try {
    const questions = await getQuestions();
    const previous = await latestCitations();
    const notes: string[] = [];

    let serpRoom = 0;
    if (serpEnabled()) {
      const u = await serpUsage();
      serpRoom = Math.max(0, u.limit - SERP_RESERVE - u.used);
      if (serpRoom < questions.length)
        notes.push(
          `Google AI Mode was checked for ${serpRoom} of ${questions.length} questions: ${u.used} of ${u.limit} SerpApi searches are used this month and ${SERP_RESERVE} are kept for competitor research.`,
        );
    } else notes.push("Google AI Mode was skipped: add SERPAPI_KEY to check it.");
    const useGemini = !!env.geminiKey;
    if (!useGemini) notes.push("Gemini was skipped: add GEMINI_API_KEY to check it.");

    const checks: CitationCheck[] = [];
    let geminiStopped: string | undefined;
    for (const [i, question] of questions.entries()) {
      const [google, gemini] = await Promise.all([
        i < serpRoom ? askGoogle(question) : Promise.resolve(null),
        useGemini && !geminiStopped ? askGemini(question) : Promise.resolve(null),
      ]);
      if (gemini && !gemini.ok && /quota|budget|429/i.test(gemini.error ?? "")) geminiStopped = gemini.error;
      checks.push({ question, country: COUNTRY, answers: [google, gemini].filter((a): a is EngineAnswer => !!a) });
    }
    if (geminiStopped) notes.push(`Gemini stopped early: ${geminiStopped}`);

    const googleAnswers = checks.flatMap((c, index) => c.answers.filter((a) => a.engine === "google-ai-mode" && a.ok).map((a) => ({ index, a })));
    const names = geminiStopped ? null : await namedCompanies(googleAnswers.map(({ index, a }) => ({ index, text: a.text })));
    if (names) for (const { index, a } of googleAnswers) a.companies = names.get(index) ?? [];
    else if (googleAnswers.length) notes.push("Company names in the Google AI Mode answers could not be read this time (Gemini was not available).");
    for (const { a } of googleAnswers) if (!a.mentioned && a.companies.some((c) => BRAND.test(c))) a.mentioned = true;

    const answers = checks.flatMap((c) => c.answers);
    const geminiOk = answers.filter((a) => a.engine === "gemini" && a.ok);
    if (geminiOk.length && geminiOk.every((a) => !a.grounded))
      notes.push("Gemini answered from its own knowledge: Google Search grounding is not included in this key's free quota. It still shows whether the AI already knows DevVibe.");

    const engineTotals = (engine: CiteEngine): EngineTotals => {
      const list = answers.filter((a) => a.engine === engine);
      const ok = list.filter((a) => a.ok);
      return { asked: list.length, answered: ok.length, mentioned: ok.filter((a) => a.mentioned).length, cited: ok.filter((a) => a.cited).length };
    };
    const summary: CitationSummary = {
      questions: checks.length,
      mentioned: checks.filter((c) => c.answers.some((a) => a.mentioned || a.cited)).length,
      cited: checks.filter((c) => c.answers.some((a) => a.cited)).length,
      byEngine: { "google-ai-mode": engineTotals("google-ai-mode"), gemini: engineTotals("gemini") },
    };

    const okAnswers = answers.filter((a) => a.ok);
    const topCompanies = top(okAnswers.map((a) => a.companies), companyKey, 20);
    const topSources = top(
      okAnswers.map((a) => a.sources.map((s) => s.domain)),
      (d) => d,
      15,
    ).map((x) => ({ domain: x.name, count: x.count }));

    // What changed since the last check, per question and engine.
    const changes: string[] = [];
    for (const c of checks) {
      const before = previous?.checks.find((p) => p.question === c.question);
      for (const a of c.answers.filter((x) => x.ok)) {
        const b = before?.answers.find((x) => x.engine === a.engine && x.ok);
        if (!b) continue;
        const label = ENGINE_LABEL[a.engine];
        if (a.mentioned && !b.mentioned) changes.push(`${label} now names DevVibe for "${c.question}".`);
        if (!a.mentioned && b.mentioned) changes.push(`${label} no longer names DevVibe for "${c.question}".`);
        if (a.cited && !b.cited) changes.push(`${label} now links to devvibe.com for "${c.question}".`);
        if (!a.cited && b.cited) changes.push(`${label} no longer links to devvibe.com for "${c.question}".`);
      }
    }

    const now = new Date();
    const run: CitationRun = {
      id: now.toISOString(),
      created_at: now.toISOString(),
      trigger,
      ms: Date.now() - started,
      checks,
      summary,
      topCompanies,
      topSources,
      changes,
      notes,
    };
    await setSetting("citations:latest", run);
    const history = await citationHistory();
    await setSetting("citations:history", [{ id: run.id, created_at: run.created_at, summary }, ...history].slice(0, 26));

    const g = summary.byEngine["google-ai-mode"];
    const m = summary.byEngine.gemini;
    const others = topCompanies.filter((x) => !BRAND.test(x.name)).slice(0, 3);
    await notify({
      type: "ai-answers",
      title: summary.mentioned ? `AI answers: DevVibe appears in ${summary.mentioned} of ${summary.questions}` : `AI answers checked: DevVibe not named yet (${summary.questions} questions)`,
      body: [
        g.asked ? `Google AI Mode: named in ${g.mentioned}/${g.answered}, linked in ${g.cited}.` : "",
        m.asked ? `Gemini: named in ${m.mentioned}/${m.answered}.` : "",
        changes.slice(0, 2).join(" "),
        others.length ? `Most recommended instead: ${others.map((x) => x.name).join(", ")}.` : "",
      ]
        .filter(Boolean)
        .join(" "),
      link: "/ai-answers",
      tone: changes.some((c) => / now /.test(c)) ? "good" : "info",
    });
    await logEvent("citations", { note: `${summary.mentioned}/${summary.questions} questions name DevVibe`, meta: { trigger } });
    return run;
  } finally {
    running.__citationsRunning = false;
  }
}

export async function latestCitations(): Promise<CitationRun | null> {
  return getSetting<CitationRun | null>("citations:latest", null);
}

export async function citationHistory(): Promise<CitationHistoryItem[]> {
  return getSetting<CitationHistoryItem[]>("citations:history", []);
}
