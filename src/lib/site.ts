import "server-only";
import { cached, getSetting } from "@/lib/db";
import { fetchText } from "@/lib/sources/http";
import { similarity, normalize } from "@/lib/scoring";
import type { Service, SubService } from "@/lib/taxonomy";

/** Public pages of devvibe.com, read from its sitemaps (no website access needed). */
export type SitePage = { url: string; type: "post" | "page" | "service" | "project"; title: string; lastmod?: string };

export const SITE_URL = "https://devvibe.com";
export const SITEMAP_INDEX = `${SITE_URL}/sitemap_index.xml`;

function typeFor(sitemap: string): SitePage["type"] {
  if (sitemap.includes("post-sitemap")) return "post";
  if (sitemap.includes("service")) return "service";
  if (sitemap.includes("project")) return "project";
  return "page";
}

export function titleFromUrl(url: string): string {
  const slug = url.replace(/\/$/, "").split("/").pop() ?? url;
  if (!slug || slug.includes("devvibe.com")) return "DevVibe home";
  return slug
    .split("-")
    .map((w) => (w.length > 2 ? w[0].toUpperCase() + w.slice(1) : w))
    .join(" ");
}

export async function readSitemaps(): Promise<{ sitemap: string; pages: SitePage[] }[]> {
  const index = await fetchText(SITEMAP_INDEX, { timeoutMs: 20000 });
  if (index.status >= 400) throw new Error(`Sitemap index answered ${index.status}`);
  const maps = [...index.text.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].trim());
  const out: { sitemap: string; pages: SitePage[] }[] = [];
  for (const sitemap of maps) {
    const r = await fetchText(sitemap, { timeoutMs: 20000 });
    if (r.status >= 400) continue;
    const pages: SitePage[] = [];
    for (const block of r.text.matchAll(/<url>([\s\S]*?)<\/url>/g)) {
      const loc = block[1].match(/<loc>([^<]+)<\/loc>/)?.[1]?.trim();
      if (!loc || /\.(png|jpe?g|webp|gif|svg|pdf)$/i.test(loc)) continue;
      const lastmod = block[1].match(/<lastmod>([^<]+)<\/lastmod>/)?.[1]?.trim();
      pages.push({ url: loc, type: typeFor(sitemap), title: titleFromUrl(loc), lastmod });
    }
    out.push({ sitemap, pages });
  }
  return out;
}

/** All public pages, refreshed once a day. Real titles come from the latest site crawl when available. */
export async function siteIndex(): Promise<SitePage[]> {
  const pages = await cached("site:index", 24 * 60, async () => (await readSitemaps()).flatMap((s) => s.pages));
  const titles = await getSetting<Record<string, string>>("site:titles", {});
  return pages.map((p) => ({ ...p, title: titles[p.url] ?? p.title }));
}

export type LinkCandidate = { url: string; title: string; why: string };

/** Internal links worth adding to a post about this service/sub-service and topic. */
export function linkCandidates(pages: SitePage[], service: Service, sub: SubService | undefined, topic: string, limit = 12): LinkCandidate[] {
  const out = new Map<string, LinkCandidate>();
  const add = (url: string, title: string, why: string) => {
    if (!out.has(url)) out.set(url, { url, title, why });
  };
  const byUrl = new Map(pages.map((p) => [p.url, p]));
  add(service.pageUrl, byUrl.get(service.pageUrl)?.title ?? `${service.name} service page`, "Service page (money page)");
  for (const link of sub?.links ?? []) add(link, byUrl.get(link)?.title ?? titleFromUrl(link), "Related page for this sub-service");

  const terms = [...(sub?.terms ?? service.subs.flatMap((s) => s.terms.slice(0, 4)))].map((t) => t.toLowerCase());
  const scored = pages
    .filter((p) => p.type !== "page" || /services|industries|engagement|portfolio/.test(p.url))
    .map((p) => {
      const text = normalize(`${p.title} ${p.url.replace(/[-/]/g, " ")}`);
      const termHits = terms.filter((t) => text.includes(t)).length;
      const score = termHits * 0.4 + similarity(p.title, topic) + (p.type === "project" ? 0.05 : 0);
      return { p, score };
    })
    .filter((x) => x.score > 0.15)
    .sort((a, b) => b.score - a.score);
  for (const { p } of scored) {
    if (out.size >= limit) break;
    add(p.url, p.title, p.type === "project" ? "DevVibe project (proof)" : p.type === "post" ? "Related article" : "Related page");
  }
  add(`${SITE_URL}/contact-us/`, "Contact DevVibe", "Call to action");
  return [...out.values()].slice(0, limit + 1);
}

export function publicProjects(pages: SitePage[]): SitePage[] {
  return pages.filter((p) => p.type === "project" && !p.url.endsWith("/projects/"));
}
