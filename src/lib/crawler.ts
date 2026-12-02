import "server-only";
import * as cheerio from "cheerio";
import { logEvent, newId, setSetting, store } from "@/lib/db";
import { fetchText, pool } from "@/lib/sources/http";
import { readSitemaps, SITE_URL, type SitePage } from "@/lib/site";
import { matchText } from "@/lib/scoring";
import { SERVICES, targetLabel } from "@/lib/taxonomy";
import { getCompany } from "@/lib/settings";

/** Read-only health check of devvibe.com. Uses public pages only; no website access needed. */

export type PageReport = {
  url: string;
  type: SitePage["type"];
  status: number;
  title: string;
  description: string;
  h1: number;
  canonical?: string;
  noindex: boolean;
  words: number;
  schema: string[];
  imagesNoAlt: number;
  internalLinks: number;
  lastmod?: string;
  topic?: string;
  issues: string[];
};

export type BotCheck = { bot: string; robots: "allowed" | "blocked" | "partly blocked"; status?: number; note?: string };

export type CrawlReport = {
  id: string;
  created_at: string;
  ms: number;
  robotsTxt: { status: number; sitemaps: string[]; raw: string };
  bots: BotCheck[];
  llms: { status: number; links: number; duplicates: number; issues: string[] };
  sitemaps: { total: number; byType: Record<string, number>; sameLastmodShare: number; sameLastmodDate?: string };
  pages: PageReport[];
  summary: { checked: number; withIssues: number; offTopic: number; missingDescription: number; noSchema: number; errors: number };
  llmsTxt: string;
};

const BOTS: { name: string; ua: string }[] = [
  { name: "GPTBot", ua: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; GPTBot/1.2; +https://openai.com/gptbot)" },
  { name: "OAI-SearchBot", ua: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; OAI-SearchBot/1.0; +https://openai.com/searchbot)" },
  { name: "ClaudeBot", ua: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; ClaudeBot/1.0; +claudebot@anthropic.com)" },
  { name: "PerplexityBot", ua: "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko; compatible; PerplexityBot/1.0; +https://perplexity.ai/perplexitybot)" },
  { name: "Google-Extended", ua: "" },
  { name: "Applebot-Extended", ua: "" },
  { name: "CCBot", ua: "CCBot/2.0 (https://commoncrawl.org/faq/)" },
];

function robotsRule(robots: string, bot: string): BotCheck["robots"] {
  const groups: { agents: string[]; rules: string[] }[] = [];
  let current: { agents: string[]; rules: string[] } | null = null;
  for (const raw of robots.split(/\r?\n/)) {
    const line = raw.replace(/#.*/, "").trim();
    const m = line.match(/^([\w-]+)\s*:\s*(.*)$/);
    if (!m) continue;
    const key = m[1].toLowerCase();
    if (key === "user-agent") {
      if (!current || current.rules.length) groups.push((current = { agents: [], rules: [] }));
      current.agents.push(m[2].trim().toLowerCase());
    } else if (current && (key === "disallow" || key === "allow")) current.rules.push(`${key}:${m[2].trim()}`);
  }
  const group = groups.find((g) => g.agents.includes(bot.toLowerCase())) ?? groups.find((g) => g.agents.includes("*"));
  if (!group) return "allowed";
  if (group.rules.includes("disallow:/")) return "blocked";
  const contentBlocks = group.rules.filter((r) => r.startsWith("disallow:") && r !== "disallow:" && !/wp-admin|login|admin|\?s=|\/search|cart|checkout|account/i.test(r));
  return contentBlocks.length ? "partly blocked" : "allowed";
}

async function checkPage(p: SitePage): Promise<PageReport> {
  const report: PageReport = { url: p.url, type: p.type, status: 0, title: "", description: "", h1: 0, noindex: false, words: 0, schema: [], imagesNoAlt: 0, internalLinks: 0, lastmod: p.lastmod, issues: [] };
  try {
    const r = await fetchText(p.url, { timeoutMs: 20000, headers: { Accept: "text/html" } });
    report.status = r.status;
    if (r.status >= 400) {
      report.issues.push(`Returns ${r.status}`);
      return report;
    }
    const $ = cheerio.load(r.text);
    report.title = $("title").first().text().trim();
    report.description = $('meta[name="description"]').attr("content")?.trim() ?? "";
    report.canonical = $('link[rel="canonical"]').attr("href");
    report.noindex = /noindex/i.test($('meta[name="robots"]').attr("content") ?? "");
    report.h1 = $("h1").length;
    const types = new Set<string>();
    $('script[type="application/ld+json"]').each((_, el) => {
      try {
        const walk = (n: unknown): void => {
          if (Array.isArray(n)) return n.forEach(walk);
          if (n && typeof n === "object") {
            const o = n as Record<string, unknown>;
            if (typeof o["@type"] === "string") types.add(o["@type"]);
            if (o["@graph"]) walk(o["@graph"]);
          }
        };
        walk(JSON.parse($(el).text()));
      } catch {
        report.issues.push("Broken JSON-LD block");
      }
    });
    report.schema = [...types];
    $("script, style, nav, footer, header, noscript").remove();
    const root = $(".post-content").first().length ? $(".post-content").first() : $(".entry-content").first().length ? $(".entry-content").first() : $("article").first().length ? $("article").first() : $("main").length ? $("main").first() : $("body");
    report.imagesNoAlt = root.find("img").filter((_, el) => !($(el).attr("alt") ?? "").trim()).length;
    const fileAlts = root.find("img").filter((_, el) => /\.(png|jpe?g|webp|gif)$|^[\w-]+-\d+$/i.test(($(el).attr("alt") ?? "").trim())).length;
    report.internalLinks = root.find('a[href^="https://devvibe.com"], a[href^="/"]').length;
    report.words = root.text().replace(/\s+/g, " ").trim().split(" ").length;

    if (!report.title) report.issues.push("Missing title");
    else if (report.title.length > 65) report.issues.push(`Title ${report.title.length} chars (may be cut)`);
    if (!report.description) report.issues.push("Missing meta description");
    else if (report.description.length < 90) report.issues.push(`Short meta description (${report.description.length} chars)`);
    if (report.h1 !== 1) report.issues.push(`${report.h1} H1 tags`);
    if (report.noindex) report.issues.push("Set to noindex");
    if (report.canonical && report.canonical.replace(/\/$/, "") !== p.url.replace(/\/$/, "")) report.issues.push(`Canonical points elsewhere: ${report.canonical}`);
    if (!report.schema.length) report.issues.push("No structured data");
    if (p.type === "post" && !report.schema.some((t) => /Article|BlogPosting/.test(t))) report.issues.push("No Article/BlogPosting schema");
    if (report.imagesNoAlt > 0) report.issues.push(`${report.imagesNoAlt} content image(s) without alt text`);
    if (fileAlts > 0) report.issues.push(`${fileAlts} image alt text(s) are just file names`);
    if (p.type === "post" && report.internalLinks < 2) report.issues.push(`Only ${report.internalLinks} internal link(s) in the article`);
    if (p.type === "post") {
      const m = matchText(`${report.title} ${report.description} ${p.url.replace(/[-/]/g, " ")}`);
      if (!m || m.fit < 40) report.issues.push("Off-topic: does not lead to a DevVibe service (refresh, redirect or noindex)");
      else report.topic = targetLabel(m.service, m.sub);
      if (report.words < 700) report.issues.push(`Thin content (${report.words} words)`);
    }
  } catch (err) {
    report.issues.push(err instanceof Error ? err.message.slice(0, 120) : "Fetch failed");
  }
  return report;
}

function buildLlmsTxt(summary: string, contactUrl: string, email: string, pages: PageReport[]): string {
  const desc = (p: PageReport) => (p.description ? `: ${p.description}` : "");
  const projects = pages.filter((p) => p.type === "project" && p.status === 200 && !p.url.endsWith("/projects/"));
  const posts = pages.filter((p) => p.type === "post" && p.status === 200 && !p.noindex && !p.issues.some((i) => i.startsWith("Off-topic")));
  const clean = (t: string) => t.replace(/\s*[|–-]\s*DevVibe.*$/i, "").trim();
  return [
    "# DevVibe",
    "",
    `> ${summary}`,
    "",
    `Contact: ${email} · ${contactUrl}`,
    "",
    "## Services",
    ...SERVICES.map((s) => `- [${s.name}](${s.pageUrl}): ${s.subs.map((x) => x.name).join(", ")}.`),
    "",
    "## Projects",
    ...projects.map((p) => `- [${clean(p.title)}](${p.url})${desc(p)}`),
    "",
    "## Insights",
    ...posts.map((p) => `- [${clean(p.title)}](${p.url})${desc(p)}`),
    "",
    "## Company",
    `- [About us](${SITE_URL}/about-us/)`,
    `- [Engagement models](${SITE_URL}/engagement-models/)`,
    `- [Industries](${SITE_URL}/industries/)`,
    `- [Portfolio](${SITE_URL}/portfolio/)`,
    `- [Contact](${contactUrl})`,
    "",
  ].join("\n");
}

const globalCrawl = globalThis as unknown as { __crawlRunning?: boolean };

export async function runCrawl(limit = 80): Promise<CrawlReport> {
  if (globalCrawl.__crawlRunning) throw new Error("A site check is already running.");
  globalCrawl.__crawlRunning = true;
  const started = Date.now();
  try {
    const company = await getCompany();
    const robots = await fetchText(`${SITE_URL}/robots.txt`).catch(() => ({ status: 0, text: "" }));
    const robotsTxt = { status: robots.status, sitemaps: [...robots.text.matchAll(/^sitemap:\s*(\S+)/gim)].map((m) => m[1]), raw: robots.text.slice(0, 4000) };

    const bots: BotCheck[] = [];
    for (const b of BOTS) {
      const rule = robots.status === 200 ? robotsRule(robots.text, b.name) : "allowed";
      let status: number | undefined;
      if (b.ua) {
        try {
          status = (await fetchText(`${SITE_URL}/`, { headers: { "User-Agent": b.ua }, retry429: false, timeoutMs: 15000 })).status;
        } catch {
          status = 0;
        }
      }
      bots.push({
        bot: b.name,
        robots: rule,
        status,
        note:
          status === 429 ? "Rate-limited (429). Ask hosting to allow verified AI crawlers." : status === 403 ? "Blocked (403) for this user agent; real bots from verified IPs may still pass." : !b.ua ? "Robots.txt token only (no crawler)." : undefined,
      });
    }

    const llmsRes = await fetchText(`${SITE_URL}/llms.txt`).catch(() => ({ status: 0, text: "" }));
    const llmsLinks = [...llmsRes.text.matchAll(/\]\((https?:[^)]+)\)/g)].map((m) => m[1].replace(/\/$/, ""));
    const llmsIssues: string[] = [];
    if (llmsRes.status !== 200) llmsIssues.push("No llms.txt file");
    const dupes = llmsLinks.length - new Set(llmsLinks).size;
    if (dupes) llmsIssues.push(`${dupes} duplicate link(s)`);
    if (/no description|summary of|lorem|placeholder/i.test(llmsRes.text)) llmsIssues.push("Contains placeholder summaries");

    const maps = await readSitemaps();
    const all = maps.flatMap((m) => m.pages);
    const byType: Record<string, number> = {};
    const lastmods: Record<string, number> = {};
    for (const p of all) {
      byType[p.type] = (byType[p.type] ?? 0) + 1;
      if (p.lastmod) lastmods[p.lastmod.slice(0, 10)] = (lastmods[p.lastmod.slice(0, 10)] ?? 0) + 1;
    }
    const top = Object.entries(lastmods).sort((a, b) => b[1] - a[1])[0];
    const sameShare = top && all.length ? Math.round((top[1] / all.length) * 100) : 0;

    const order: SitePage["type"][] = ["service", "page", "post", "project"];
    const queue = [...all].sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type)).slice(0, limit);
    const checked = await pool(queue, 3, async (p) => {
      const r = await checkPage(p);
      await new Promise((ok) => setTimeout(ok, 250));
      return r;
    });
    const pages = checked.ok.sort((a, b) => order.indexOf(a.type) - order.indexOf(b.type) || a.url.localeCompare(b.url));
    for (const p of pages) {
      const inLlms = llmsLinks.includes(p.url.replace(/\/$/, ""));
      if (p.issues.some((i) => i.startsWith("Off-topic")) && inLlms) llmsIssues.push(`Lists an off-topic post: ${p.url}`);
    }

    const report: CrawlReport = {
      id: newId(),
      created_at: new Date().toISOString(),
      ms: Date.now() - started,
      robotsTxt,
      bots,
      llms: { status: llmsRes.status, links: llmsLinks.length, duplicates: dupes, issues: llmsIssues },
      sitemaps: { total: all.length, byType, sameLastmodShare: sameShare, sameLastmodDate: top?.[0] },
      pages,
      summary: {
        checked: pages.length,
        withIssues: pages.filter((p) => p.issues.length).length,
        offTopic: pages.filter((p) => p.issues.some((i) => i.startsWith("Off-topic"))).length,
        missingDescription: pages.filter((p) => !p.description).length,
        noSchema: pages.filter((p) => !p.schema.length).length,
        errors: pages.filter((p) => p.status >= 400 || p.status === 0).length,
      },
      llmsTxt: buildLlmsTxt(company.summary, company.contactUrl, company.email, pages),
    };
    await store().insert("crawls", report as unknown as Record<string, unknown> & { id: string });
    const titles: Record<string, string> = {};
    for (const p of pages) if (p.title) titles[p.url] = p.title.replace(/\s*[|–-]\s*DevVibe.*$/i, "").trim();
    await setSetting("site:titles", titles);
    await logEvent("crawl", { note: `${report.summary.checked} pages, ${report.summary.withIssues} with issues` });
    // keep only the last 8 reports
    const old = await store().list<{ id: string }>("crawls", { order: ["created_at", "desc"] });
    for (const r of old.slice(8)) await store().remove("crawls", r.id);
    return report;
  } finally {
    globalCrawl.__crawlRunning = false;
  }
}

export async function latestCrawl(): Promise<CrawlReport | null> {
  const rows = await store().list<CrawlReport>("crawls", { order: ["created_at", "desc"], limit: 1 });
  return rows[0] ?? null;
}
