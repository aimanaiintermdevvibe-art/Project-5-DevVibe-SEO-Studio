import "server-only";
import { env } from "@/lib/env";
import type { Audience } from "@/lib/audiences";
import type { SourceType } from "@/lib/db/types";
import { fetchFeed, fetchJson, fetchText, FetchError, parseFeed, stripHtml } from "./http";

/** A raw signal from any free source, before scoring. */
export type RawTrend = {
  title: string;
  source: SourceType;
  sourceLabel: string;
  url?: string;
  country?: string;
  traffic?: number;
  publishedAt?: string;
  summary?: string;
  related?: string[];
};

function parseTraffic(v: string): number | undefined {
  const m = v.replace(/,/g, "").match(/([\d.]+)\s*([KkMm])?/);
  if (!m) return undefined;
  const n = parseFloat(m[1]);
  return Math.round(m[2] ? n * (m[2].toLowerCase() === "m" ? 1_000_000 : 1_000) : n);
}

/* 1. Google Trends "Trending now" (free RSS, per country). */
export async function googleTrends(country: string): Promise<RawTrend[]> {
  const r = await fetchText(`https://trends.google.com/trending/rss?geo=${country}`);
  if (r.status >= 400) throw new FetchError(`Google Trends ${country} answered ${r.status}`, r.status);
  return parseFeed(r.text).map((it) => {
    const raw = it.raw as Record<string, unknown>;
    const news = raw["ht:news_item"];
    const newsList = (Array.isArray(news) ? news : news ? [news] : []) as Record<string, unknown>[];
    return {
      title: it.title,
      source: "google-trends" as const,
      sourceLabel: `Google Trends ${country}`,
      url: (newsList[0]?.["ht:news_item_url"] as string) || `https://trends.google.com/trending?geo=${country}`,
      country,
      traffic: parseTraffic(String(raw["ht:approx_traffic"] ?? "")),
      publishedAt: it.date,
      related: newsList.map((n) => stripHtml(String(n["ht:news_item_title"] ?? ""))).filter(Boolean).slice(0, 4),
    };
  });
}

/* 2. Google News search (free RSS, English edition per audience). */
export async function googleNews(query: string, audience: Audience, window = "2d"): Promise<RawTrend[]> {
  const { hl, gl, ceid } = audience.news;
  const url = `https://news.google.com/rss/search?q=${encodeURIComponent(`${query} when:${window}`)}&hl=${hl}&gl=${gl}&ceid=${ceid}`;
  const items = await fetchFeed(url);
  return items.slice(0, 25).map((it) => {
    const raw = it.raw as Record<string, unknown>;
    const src = raw.source as Record<string, unknown> | string | undefined;
    const publisher = typeof src === "object" ? String(src?.["#text"] ?? "") : String(src ?? "");
    return {
      title: it.title.replace(new RegExp(`\\s+-\\s+${publisher.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}$`), ""),
      source: "google-news" as const,
      sourceLabel: publisher ? `Google News · ${publisher}` : "Google News",
      url: it.link,
      country: gl,
      publishedAt: it.date,
    };
  });
}

/* 3. Hacker News (Algolia API): front page + recent popular stories for a query. */
export async function hackerNews(query?: string): Promise<RawTrend[]> {
  const since = Math.floor(Date.now() / 1000) - 2 * 86400;
  const url = query
    ? `https://hn.algolia.com/api/v1/search?query=${encodeURIComponent(query)}&tags=story&numericFilters=created_at_i>${since},points>40&hitsPerPage=20`
    : `https://hn.algolia.com/api/v1/search?tags=front_page&hitsPerPage=40`;
  const data = await fetchJson<{ hits: { title: string; url?: string; objectID: string; points: number; num_comments: number; created_at: string }[] }>(url);
  return data.hits
    .filter((h) => h.title)
    .map((h) => ({
      title: h.title,
      source: "hacker-news" as const,
      sourceLabel: `Hacker News · ${h.points} points`,
      url: h.url || `https://news.ycombinator.com/item?id=${h.objectID}`,
      traffic: h.points * 20 + h.num_comments * 10,
      publishedAt: h.created_at,
    }));
}

/* 4. GitHub: fast-rising new repositories in DevVibe's areas. */
export async function githubRising(topic: string): Promise<RawTrend[]> {
  const since = new Date(Date.now() - 7 * 86400000).toISOString().slice(0, 10);
  const q = encodeURIComponent(`topic:${topic} created:>${since} stars:>30`);
  const headers: Record<string, string> = { Accept: "application/vnd.github+json" };
  if (env.githubToken) headers.Authorization = `Bearer ${env.githubToken}`;
  const data = await fetchJson<{ items: { full_name: string; description: string | null; html_url: string; stargazers_count: number; created_at: string }[] }>(
    `https://api.github.com/search/repositories?q=${q}&sort=stars&order=desc&per_page=8`,
    { headers },
  );
  return data.items.map((r) => ({
    title: `${r.full_name}: ${r.description ?? ""}`.slice(0, 180),
    source: "github" as const,
    sourceLabel: `GitHub · ${r.stargazers_count}★ this week`,
    url: r.html_url,
    traffic: r.stargazers_count * 10,
    publishedAt: r.created_at,
    summary: r.description ?? undefined,
  }));
}

/* 5. Reddit: top posts of the day in buyer and builder communities.
   Reddit now blocks anonymous requests, so this uses Reddit's free app-only OAuth
   (create a "script" app at https://www.reddit.com/prefs/apps) and is skipped without keys. */
export const SUBREDDITS = ["LocalLLaMA", "MachineLearning", "artificial", "SaaS", "startups", "IOT", "robotics", "PLC", "ERP", "devops", "CTO", "automation"];
const REDDIT_UA = "server:project-5-devvibe-seo-studio:1.0 (by DevVibe)";

export function redditEnabled() {
  return !!(env.redditClientId && env.redditClientSecret);
}

const redditToken = globalThis as unknown as { __redditToken?: { value: string; until: number } };

async function redditAuth(): Promise<string> {
  const hit = redditToken.__redditToken;
  if (hit && hit.until > Date.now()) return hit.value;
  const basic = Buffer.from(env.redditClientId + ":" + env.redditClientSecret).toString("base64");
  const res = await fetch("https://www.reddit.com/api/v1/access_token", {
    method: "POST",
    headers: { Authorization: "Basic " + basic, "Content-Type": "application/x-www-form-urlencoded", "User-Agent": REDDIT_UA },
    body: "grant_type=client_credentials",
    signal: AbortSignal.timeout(15000),
  });
  if (!res.ok) throw new FetchError("Reddit login answered " + res.status, res.status);
  const data = (await res.json()) as { access_token: string; expires_in: number };
  redditToken.__redditToken = { value: data.access_token, until: Date.now() + (data.expires_in - 60) * 1000 };
  return data.access_token;
}

export async function redditTop(): Promise<RawTrend[]> {
  const token = await redditAuth();
  const data = await fetchJson<{ data: { children: { data: { title: string; permalink: string; ups: number; num_comments: number; created_utc: number; subreddit: string; selftext?: string } }[] } }>(
    "https://oauth.reddit.com/r/" + SUBREDDITS.join("+") + "/top?t=day&limit=60",
    { headers: { Authorization: "Bearer " + token, "User-Agent": REDDIT_UA } },
  );
  return data.data.children.map(({ data: p }) => ({
    title: p.title,
    source: "reddit" as const,
    sourceLabel: "Reddit r/" + p.subreddit + " · " + p.ups + " upvotes",
    url: "https://www.reddit.com" + p.permalink,
    traffic: p.ups * 5 + p.num_comments * 5,
    publishedAt: new Date(p.created_utc * 1000).toISOString(),
    summary: p.selftext?.slice(0, 300),
  }));
}

/* 6. Release blogs and industry news (free RSS). Checked working on 2026-12-01. */
export const TECH_FEEDS: { label: string; url: string }[] = [
  { label: "OpenAI News", url: "https://openai.com/news/rss.xml" },
  { label: "Google AI Blog", url: "https://blog.google/technology/ai/rss/" },
  { label: "Google Developers", url: "https://developers.googleblog.com/feeds/posts/default" },
  { label: "Hugging Face", url: "https://huggingface.co/blog/feed.xml" },
  { label: "NVIDIA Blog", url: "https://blogs.nvidia.com/feed/" },
  { label: "AWS Machine Learning", url: "https://aws.amazon.com/blogs/machine-learning/feed/" },
  { label: "Microsoft Azure", url: "https://azure.microsoft.com/en-us/blog/feed/" },
  { label: "GitHub Blog", url: "https://github.blog/feed/" },
  { label: "TechCrunch AI", url: "https://techcrunch.com/category/artificial-intelligence/feed/" },
  { label: "The Verge AI", url: "https://www.theverge.com/rss/ai-artificial-intelligence/index.xml" },
  { label: "InfoQ", url: "https://www.infoq.com/feed" },
  { label: "SAP News", url: "https://news.sap.com/feed/" },
  { label: "CIO Dive", url: "https://www.ciodive.com/feeds/news/" },
  { label: "Manufacturing Dive", url: "https://www.manufacturingdive.com/feeds/news/" },
  { label: "IIoT World", url: "https://www.iiot-world.com/feed/" },
  { label: "IoT Analytics", url: "https://iot-analytics.com/feed/" },
  { label: "The Robot Report", url: "https://www.therobotreport.com/feed/" },
];

export async function techFeed(feed: { label: string; url: string }, maxAgeHours = 48): Promise<RawTrend[]> {
  const items = await fetchFeed(feed.url, 20000);
  const cutoff = Date.now() - maxAgeHours * 3600000;
  return items
    .filter((it) => !it.date || new Date(it.date).getTime() >= cutoff)
    .slice(0, 20)
    .map((it) => ({
      title: it.title,
      source: "tech-feed" as const,
      sourceLabel: feed.label,
      url: it.link,
      publishedAt: it.date,
      summary: it.summary,
    }));
}

/* 7. Google Autocomplete: what people actually type, per country (keyword ideas). */
export async function autocomplete(query: string, country: string): Promise<string[]> {
  const url = `https://suggestqueries.google.com/complete/search?client=firefox&hl=en&gl=${country.toLowerCase()}&q=${encodeURIComponent(query)}`;
  const r = await fetchText(url, { timeoutMs: 10000 });
  if (r.status >= 400) throw new FetchError(`Autocomplete answered ${r.status}`, r.status);
  const data = JSON.parse(r.text) as [string, string[]];
  return Array.isArray(data[1]) ? data[1] : [];
}
