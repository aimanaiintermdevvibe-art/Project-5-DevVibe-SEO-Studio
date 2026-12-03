import "server-only";
import { ApiError, GoogleGenAI } from "@google/genai";
import { env } from "@/lib/env";
import { getSetting, setSetting } from "@/lib/db";

/**
 * Gemini (free AI Studio key).
 * - Picks the newest Flash model for writing and the newest Flash-Lite for quick checks,
 *   because free models and their quotas change often. Set GEMINI_MODEL / GEMINI_FAST_MODEL to force one.
 * - Falls back to the next model when one is out of free quota (429) or not available (404).
 * - Counts calls per day (quota resets at midnight Pacific = 13:00 PKT in winter, 12:00 in summer).
 */

/** write = briefs and drafts, fast = quick trend checks, cite = the weekly AI answers check. */
export type Purpose = "write" | "fast" | "cite";

const globalCache = globalThis as unknown as {
  __geminiModels?: { at: number; write: string[]; fast: string[]; all: string[] };
};

function client(): GoogleGenAI {
  const apiKey = env.geminiKey;
  if (!apiKey) throw new Error("GEMINI_API_KEY is missing. Paste your free AI Studio key into .env.local and restart the app.");
  return new GoogleGenAI({ apiKey });
}

const EXCLUDE = /(image|tts|audio|live|robotics|embedding|computer|thinking|vision|native|exp-\d)/i;
const FLASH = /^gemini-(\d+(?:\.\d+)?)-flash(-lite)?(?:-(preview|exp)(?:-[\w-]+)?|-\d{3})?$/;

function rank(names: string[], lite: boolean): string[] {
  return names
    .map((n) => ({ n, m: n.match(FLASH) }))
    .filter((x): x is { n: string; m: RegExpMatchArray } => !!x.m && !EXCLUDE.test(x.n) && !!x.m[2] === lite)
    .sort((a, b) => {
      const va = parseFloat(a.m[1]);
      const vb = parseFloat(b.m[1]);
      if (va !== vb) return vb - va;
      const pa = a.m[3] ? 1 : 0;
      const pb = b.m[3] ? 1 : 0;
      if (pa !== pb) return pa - pb;
      return a.n.localeCompare(b.n);
    })
    .map((x) => x.n);
}

export async function discoverModels(force = false) {
  const hit = globalCache.__geminiModels;
  if (!force && hit && Date.now() - hit.at < 6 * 3600000) return hit;
  const all: string[] = [];
  const pager = await client().models.list({ config: { pageSize: 100 } });
  for await (const m of pager) {
    if (!m.name) continue;
    const actions = m.supportedActions ?? [];
    if (actions.length && !actions.includes("generateContent")) continue;
    all.push(m.name.replace(/^models\//, ""));
  }
  const flash = rank(all, false);
  const lite = rank(all, true);
  const aliases = ["gemini-flash-latest", "gemini-flash-lite-latest"].filter((a) => all.includes(a));
  const write = unique([env.geminiModel, ...flash.slice(0, 3), ...aliases, ...lite.slice(0, 1)]);
  const fast = unique([env.geminiFastModel, ...lite.slice(0, 2), ...aliases.reverse(), ...flash.slice(0, 1)]);
  const result = { at: Date.now(), write, fast, all };
  globalCache.__geminiModels = result;
  return result;
}

function unique(list: (string | undefined)[]): string[] {
  return [...new Set(list.filter((x): x is string => !!x))];
}

/* ------------------------------ usage counter ------------------------------ */

export function quotaDay(now = new Date()): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles" }).format(now);
}

type Usage = { write: number; fast: number; cite?: number; byModel: Record<string, number> };

export async function getUsage(day = quotaDay()): Promise<Usage> {
  return getSetting<Usage>(`usage:gemini:${day}`, { write: 0, fast: 0, byModel: {} });
}

async function recordUsage(purpose: Purpose, model: string) {
  const day = quotaDay();
  const u = await getUsage(day);
  u[purpose] = (u[purpose] ?? 0) + 1;
  u.byModel[model] = (u.byModel[model] ?? 0) + 1;
  await setSetting(`usage:gemini:${day}`, u);
}

/* ------------------------------ generation ------------------------------ */

export type JsonSchema = Record<string, unknown>;

export class AiError extends Error {}

function friendly(err: unknown): AiError {
  if (err instanceof AiError) return err;
  if (err instanceof ApiError) {
    if (err.status === 429)
      return new AiError("Gemini free quota is used up for now (too many requests today or this minute). Try again in a minute, or tomorrow after 13:00 PKT when the daily quota resets.");
    if (err.status === 400 && /api key/i.test(err.message)) return new AiError("The Gemini API key is not valid. Check GEMINI_API_KEY in .env.local.");
    if (err.status === 403) return new AiError("Gemini refused the request (403). Check that the API key belongs to an AI Studio project with the Gemini API enabled.");
    return new AiError(`Gemini error ${err.status}: ${err.message.slice(0, 300)}`);
  }
  return new AiError(err instanceof Error ? err.message : String(err));
}

export function parseJson<T>(text: string): T {
  const clean = text.trim().replace(/^```(?:json)?\s*/i, "").replace(/```\s*$/, "");
  try {
    return JSON.parse(clean) as T;
  } catch {
    const start = clean.search(/[[{]/);
    const end = Math.max(clean.lastIndexOf("}"), clean.lastIndexOf("]"));
    if (start >= 0 && end > start) return JSON.parse(clean.slice(start, end + 1)) as T;
    throw new AiError("Gemini returned text that is not valid JSON. Please try again.");
  }
}

export async function generateJson<T>(opts: {
  purpose: Purpose;
  system: string;
  prompt: string;
  schema: JsonSchema;
  temperature?: number;
  enforceBudget?: boolean;
}): Promise<{ data: T; model: string }> {
  if (opts.purpose === "write" && opts.enforceBudget !== false) {
    const usage = await getUsage();
    if (usage.write >= env.geminiDailyLimit) {
      throw new AiError(
        `Today's AI writing budget (${env.geminiDailyLimit} calls) is used. It resets at midnight Pacific time (13:00 PKT). If your AI Studio quota is higher, raise GEMINI_DAILY_LIMIT.`,
      );
    }
  }
  const ai = client();
  const { write, fast } = await discoverModels();
  const candidates = (opts.purpose === "write" ? write : fast).slice(0, 4);
  if (!candidates.length) throw new AiError("No Gemini Flash model is available for this API key.");

  let lastError: unknown;
  for (const model of candidates) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await ai.models.generateContent({
          model,
          contents: opts.prompt,
          config: {
            systemInstruction: opts.system,
            responseMimeType: "application/json",
            responseJsonSchema: opts.schema,
            temperature: opts.temperature ?? 0.6,
          },
        });
        await recordUsage(opts.purpose, model);
        const text = res.text ?? "";
        if (!text) throw new AiError("Gemini returned an empty answer (it may have been blocked). Try rewording the topic.");
        return { data: parseJson<T>(text), model };
      } catch (err) {
        lastError = err;
        if (err instanceof ApiError) {
          if (err.status === 503 || err.status === 500) {
            await new Promise((r) => setTimeout(r, 2500));
            continue; // retry same model once
          }
          if (err.status === 429 || err.status === 404 || (err.status === 400 && /not (found|supported)/i.test(err.message))) break; // next model
        }
        throw friendly(err);
      }
    }
  }
  throw friendly(lastError);
}

/* ------------------------------ assistant answers ------------------------------ */

const groundingState = globalThis as unknown as { __geminiNoGroundingAt?: number };

export type AssistantAnswer = { text: string; sources: { title: string; url: string }[]; grounded: boolean; model: string };

/**
 * Answers a question the way an AI assistant would (for the AI answers check). Uses Google Search
 * grounding when the key allows it; the free AI Studio tier usually refuses it (429), so the app then
 * answers from the model's own knowledge and tries grounding again a day later.
 */
export async function assistantAnswer(question: string, system: string): Promise<AssistantAnswer> {
  const ai = client();
  const { fast } = await discoverModels();
  const candidates = fast.slice(0, 3);
  if (!candidates.length) throw new AiError("No Gemini Flash model is available for this API key.");
  const groundingBlocked = () => !!groundingState.__geminiNoGroundingAt && Date.now() - groundingState.__geminiNoGroundingAt < 24 * 3600000;

  let lastError: unknown;
  for (const model of candidates) {
    let grounded = !groundingBlocked();
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await ai.models.generateContent({
          model,
          contents: question,
          config: { systemInstruction: system, temperature: 0.3, ...(grounded ? { tools: [{ googleSearch: {} }] } : {}) },
        });
        await recordUsage("cite", model);
        const text = res.text ?? "";
        if (!text) throw new AiError("Gemini returned an empty answer.");
        const chunks = res.candidates?.[0]?.groundingMetadata?.groundingChunks ?? [];
        const sources = chunks.flatMap((c) => (c.web?.uri ? [{ title: c.web.title ?? "", url: c.web.uri }] : []));
        return { text, sources, grounded, model };
      } catch (err) {
        lastError = err;
        if (err instanceof ApiError) {
          if (grounded && (err.status === 429 || err.status === 403 || (err.status === 400 && /search|tool|ground/i.test(err.message)))) {
            // Search grounding is not part of this key's free quota: answer without it.
            groundingState.__geminiNoGroundingAt = Date.now();
            grounded = false;
            continue;
          }
          if (err.status === 503 || err.status === 500) {
            await new Promise((r) => setTimeout(r, 2500));
            continue;
          }
          if (err.status === 429 || err.status === 404 || (err.status === 400 && /not (found|supported)/i.test(err.message))) break; // next model
        }
        throw friendly(err);
      }
    }
  }
  throw friendly(lastError);
}

export async function geminiStatus() {
  if (!env.geminiKey) return { ok: false as const, message: "No API key yet." };
  try {
    const models = await discoverModels(true);
    return { ok: true as const, write: models.write, fast: models.fast, usage: await getUsage() };
  } catch (err) {
    return { ok: false as const, message: friendly(err).message };
  }
}
