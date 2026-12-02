import "server-only";
import { XMLParser } from "fast-xml-parser";

export const USER_AGENT = "Mozilla/5.0 (compatible; DevVibeSEOStudio/1.0; +https://devvibe.com)";

export class FetchError extends Error {
  constructor(message: string, public status?: number) {
    super(message);
  }
}

export async function fetchText(
  url: string,
  opts: { timeoutMs?: number; headers?: Record<string, string>; retry429?: boolean } = {},
): Promise<{ status: number; text: string; finalUrl: string; headers: Headers }> {
  const attempt = async () => {
    const res = await fetch(url, {
      headers: { "User-Agent": USER_AGENT, Accept: "*/*", "Accept-Language": "en", ...opts.headers },
      signal: AbortSignal.timeout(opts.timeoutMs ?? 15000),
      redirect: "follow",
      cache: "no-store",
    });
    return { status: res.status, text: await res.text(), finalUrl: res.url || url, headers: res.headers };
  };
  try {
    let r = await attempt();
    if (r.status === 429 && opts.retry429 !== false) {
      await new Promise((ok) => setTimeout(ok, 2500));
      r = await attempt();
    }
    return r;
  } catch (err) {
    throw new FetchError(`${new URL(url).hostname}: ${err instanceof Error ? err.message : String(err)}`);
  }
}

export async function fetchJson<T>(url: string, opts: { timeoutMs?: number; headers?: Record<string, string> } = {}): Promise<T> {
  const r = await fetchText(url, { ...opts, headers: { Accept: "application/json", ...opts.headers } });
  if (r.status >= 400) throw new FetchError(`${new URL(url).hostname} answered ${r.status}`, r.status);
  return JSON.parse(r.text) as T;
}

const xml = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: "@_", textNodeName: "#text", processEntities: true, htmlEntities: true });

export type FeedItem = { title: string; link?: string; date?: string; summary?: string; raw: Record<string, unknown> };

function text(v: unknown): string {
  if (v == null) return "";
  if (typeof v === "string" || typeof v === "number") return String(v);
  if (Array.isArray(v)) return text(v[0]);
  if (typeof v === "object") {
    const o = v as Record<string, unknown>;
    if ("#text" in o) return text(o["#text"]);
    if ("@_href" in o) return text(o["@_href"]);
  }
  return "";
}

export function stripHtml(s: string): string {
  return s
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/g, " ")
    .replace(/&amp;/g, "&")
    .replace(/&#8217;|&rsquo;/g, "'")
    .replace(/&quot;/g, '"')
    .replace(/\s+/g, " ")
    .trim();
}

/** Parses RSS 2.0 and Atom feeds into a flat list. */
export function parseFeed(body: string): FeedItem[] {
  const doc = xml.parse(body) as Record<string, unknown>;
  const rss = doc.rss as { channel?: { item?: unknown } } | undefined;
  const atom = doc.feed as { entry?: unknown } | undefined;
  const rawItems = rss?.channel?.item ?? atom?.entry ?? [];
  const list = (Array.isArray(rawItems) ? rawItems : [rawItems]) as Record<string, unknown>[];
  return list.map((it) => {
    let link = text(it.link);
    if (Array.isArray(it.link)) {
      const alt = (it.link as Record<string, unknown>[]).find((l) => l["@_rel"] === "alternate" || !l["@_rel"]);
      link = text(alt?.["@_href"] ?? it.link[0]);
    }
    return {
      title: stripHtml(text(it.title)),
      link: link || undefined,
      date: text(it.pubDate ?? it.published ?? it.updated ?? it["dc:date"]) || undefined,
      summary: stripHtml(text(it.description ?? it.summary ?? it.content)).slice(0, 400) || undefined,
      raw: it,
    };
  });
}

export async function fetchFeed(url: string, timeoutMs = 15000): Promise<FeedItem[]> {
  const r = await fetchText(url, { timeoutMs, headers: { Accept: "application/rss+xml, application/atom+xml, application/xml, text/xml" } });
  if (r.status >= 400) throw new FetchError(`${new URL(url).hostname} answered ${r.status}`, r.status);
  if (!/<(rss|feed)[\s>]/i.test(r.text.slice(0, 2000))) throw new FetchError(`${new URL(url).hostname} did not return a feed`);
  return parseFeed(r.text);
}

/** Runs async jobs with a small concurrency limit and collects results/errors. */
export async function pool<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<{ ok: R[]; errors: string[] }> {
  const ok: R[] = [];
  const errors: string[] = [];
  let i = 0;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (i < items.length) {
      const item = items[i++];
      try {
        ok.push(await fn(item));
      } catch (err) {
        errors.push(err instanceof Error ? err.message : String(err));
      }
    }
  });
  await Promise.all(workers);
  return { ok, errors };
}

export function hoursSince(date?: string, now = Date.now()): number | undefined {
  if (!date) return undefined;
  const t = new Date(date).getTime();
  if (Number.isNaN(t)) return undefined;
  return Math.max(0, (now - t) / 3600000);
}
