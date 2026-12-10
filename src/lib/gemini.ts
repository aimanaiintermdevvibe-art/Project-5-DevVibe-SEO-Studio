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

/** write = briefs and drafts, fast = quick trend checks, cite = the weekly AI answers check, image = blog image plans and relevance checks. */
export type Purpose = "write" | "fast" | "cite" | "image" | "import";

const globalCache = globalThis as unknown as {
  __geminiModels?: { at: number; write: string[]; fast: string[]; lite: string[]; all: string[] };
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
  const fast = unique([env.geminiFastModel, ...lite.slice(0, 2), ...[...aliases].reverse(), ...flash.slice(0, 1)]);
  // Flash-Lite only (images): never the Flash models that write the drafts. The newest Flash-Lite is the
  // drafts' last fallback when Flash is busy, so images try the second-newest first. Only the two newest:
  // older ones are still listed by Google but refuse new users (404).
  const liteOnly = unique([
    env.geminiFastModel && /lite/i.test(env.geminiFastModel) ? env.geminiFastModel : undefined,
    ...lite.slice(1, 2),
    ...lite.slice(0, 1),
    ...aliases.filter((a) => a.includes("lite")),
  ]);
  const result = { at: Date.now(), write, fast, lite: liteOnly, all };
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

type Usage = { write: number; fast: number; cite?: number; image?: number; import?: number; byModel: Record<string, number> };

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

/**
 * Time limits per call. Without one, a request to a busy model can hang for up to 10 minutes (Google's
 * own limit), which blocks the scheduler. A call that runs out of time moves on to the next model.
 */
const WRITE_TIMEOUT_MS = 150_000;
const QUICK_TIMEOUT_MS = 90_000;

const isTimeout = (err: unknown) => err instanceof Error && (err.name === "AbortError" || err.name === "TimeoutError" || /aborted|timed? ?out/i.test(err.message));

/** Models that just failed (quota, overload, timeout) are skipped for a while so later calls go straight to one that works. */
const cooling = globalThis as unknown as { __geminiCooldown?: Record<string, number> };

function coolDown(model: string, minutes: number) {
  (cooling.__geminiCooldown ??= {})[model] = Date.now() + minutes * 60000;
}

function readyFirst(models: string[]): string[] {
  const until = cooling.__geminiCooldown ?? {};
  const now = Date.now();
  // Models still cooling down go last instead of being dropped, so a call never has nothing to try.
  return [...models.filter((m) => !(until[m] > now)), ...models.filter((m) => until[m] > now)];
}

/** Decides what to do after a failed call: retry the same model, move to the next one, or give up. */
function nextStep(err: unknown, model: string, attempt: number): "retry" | "next" | "stop" {
  if (isTimeout(err)) {
    coolDown(model, 15);
    return "next";
  }
  if (err instanceof ApiError) {
    // Temporary server problems on Google's side (overloaded, deadline expired): retry once, then the next model.
    if (err.status === 503 || err.status === 500 || err.status === 502 || err.status === 504) {
      if (attempt === 0) return "retry";
      coolDown(model, 5);
      return "next";
    }
    if (err.status === 429) {
      coolDown(model, 15);
      return "next";
    }
    if (err.status === 404 || (err.status === 400 && /not (found|supported)/i.test(err.message))) {
      coolDown(model, 360);
      return "next";
    }
  }
  return "stop";
}

function friendly(err: unknown): AiError {
  if (err instanceof AiError) return err;
  if (isTimeout(err)) return new AiError("Gemini did not answer in time (Google's servers are busy). Try again in a few minutes.");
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
  /** Pictures sent with the prompt (e.g. candidate photos to check for relevance). */
  images?: { mimeType: string; data: string }[];
}): Promise<{ data: T; model: string }> {
  if (opts.purpose === "write" && opts.enforceBudget !== false) {
    const usage = await getUsage();
    if (usage.write >= env.geminiDailyLimit) {
      throw new AiError(
        `Today's AI writing budget (${env.geminiDailyLimit} calls) is used. It resets at midnight Pacific time (13:00 PKT). If your AI Studio quota is higher, raise GEMINI_DAILY_LIMIT.`,
      );
    }
  }
  // Checked before every image call, so a running image job cannot go past the daily cap.
  if (opts.purpose === "image" && ((await getUsage()).image ?? 0) >= env.geminiImageChecksPerDay) {
    throw new AiError(`Today's image-check limit (${env.geminiImageChecksPerDay} calls) is used. It resets at 13:00 PKT; the next run fills the empty image spots.`);
  }
  const ai = client();
  const { write, fast, lite } = await discoverModels();
  // Drafts first: images use only the Flash-Lite models, so they never use up the Flash models that write drafts.
  // A case study import (rare, by hand) may use any Flash model.
  const wide = opts.purpose === "import";
  const pool = opts.purpose === "write" ? write : opts.purpose === "image" ? (lite.length ? lite : fast) : wide ? [...new Set([...fast, ...write])] : fast;
  const candidates = readyFirst(pool).slice(0, wide ? 6 : 4);
  if (!candidates.length) throw new AiError("No Gemini Flash model is available for this API key.");

  let lastError: unknown;
  for (const model of candidates) {
    for (let attempt = 0; attempt < 2; attempt++) {
      try {
        const res = await ai.models.generateContent({
          model,
          contents: opts.images?.length
            ? [{ role: "user", parts: [...opts.images.map((img) => ({ inlineData: img })), { text: opts.prompt }] }]
            : opts.prompt,
          config: {
            systemInstruction: opts.system,
            responseMimeType: "application/json",
            responseJsonSchema: opts.schema,
            temperature: opts.temperature ?? 0.6,
            httpOptions: { timeout: opts.purpose === "write" ? WRITE_TIMEOUT_MS : QUICK_TIMEOUT_MS },
          },
        });
        await recordUsage(opts.purpose, model);
        const text = res.text ?? "";
        if (!text) throw new AiError("Gemini returned an empty answer (it may have been blocked). Try rewording the topic.");
        return { data: parseJson<T>(text), model };
      } catch (err) {
        lastError = err;
        const step = nextStep(err, model, attempt);
        if (step === "retry") {
          await new Promise((r) => setTimeout(r, 2500));
          continue; // same model once more
        }
        if (step === "next") break;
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
  const candidates = readyFirst(fast).slice(0, 3);
  if (!candidates.length) throw new AiError("No Gemini Flash model is available for this API key.");
  const groundingBlocked = () => !!groundingState.__geminiNoGroundingAt && Date.now() - groundingState.__geminiNoGroundingAt < 24 * 3600000;

  let lastError: unknown;
  for (const model of candidates) {
    let grounded = !groundingBlocked();
    let retried = 0;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        const res = await ai.models.generateContent({
          model,
          contents: question,
          config: {
            systemInstruction: system,
            temperature: 0.3,
            httpOptions: { timeout: QUICK_TIMEOUT_MS },
            ...(grounded ? { tools: [{ googleSearch: {} }] } : {}),
          },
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
        }
        const step = nextStep(err, model, retried);
        if (step === "retry") {
          retried++;
          await new Promise((r) => setTimeout(r, 2500));
          continue;
        }
        if (step === "next") break;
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
