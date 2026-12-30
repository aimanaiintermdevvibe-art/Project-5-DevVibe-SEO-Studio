import "server-only";
import crypto from "node:crypto";
import * as cheerio from "cheerio";
import { getSetting, newId, setSetting, store } from "@/lib/db";
import { fetchText, pool } from "@/lib/sources/http";
import { generateJson } from "@/lib/gemini";
import { getCompany } from "@/lib/settings";
import { SERVICES } from "@/lib/taxonomy";
import { isAuthority } from "@/lib/linkrules";
import type { BacklinkRow, HistoryItem, LinkRel, LinkTaskRow, LinkTaskStatus, LinkTaskType } from "@/lib/db/types";

/**
 * Backlinks, part 1 (free, a person in the loop for every link):
 * 1. Backlink checker: lists exported from free tools (Google Search Console, Bing Webmaster Tools,
 *    Ahrefs' free checker, Moz) are imported for devvibe.com and up to 5 competitors.
 * 2. Link gap: sites that link to competitors but not to us, spam filtered out, best first.
 * 3. Directories and profiles: a checklist of real listings, with AI-written profile text to paste.
 * 4. Link tracker: planned → posted → live, the page checked every week (link still there? dofollow?).
 * No bots, no automatic posting, no PBNs: Google treats those as link spam.
 */

export const OUR_DOMAIN = "devvibe.com";
export const MAX_COMPETITORS = 5;

/* ------------------------------ domains ------------------------------ */

/** "https://www.Example.com/page" or "example.com" → "example.com" (empty if not a domain). */
export function domainOf(input: string): string {
  const raw = (input ?? "").trim().toLowerCase();
  if (!raw) return "";
  try {
    const host = new URL(/^[a-z]+:\/\//.test(raw) ? raw : `https://${raw}`).hostname;
    return /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host) ? host.replace(/^www\./, "") : "";
  } catch {
    return "";
  }
}

export const sameSite = (domain: string, target: string) => domain === target || domain.endsWith(`.${target}`);

export async function getCompetitors(): Promise<string[]> {
  return getSetting<string[]>("backlinks:competitors", []);
}

export async function saveCompetitors(list: string[]): Promise<string[]> {
  const clean = [...new Set(list.map(domainOf).filter((d) => d && !sameSite(d, OUR_DOMAIN)))].slice(0, MAX_COMPETITORS);
  await setSetting("backlinks:competitors", clean);
  return clean;
}

/* ------------------------------ import ------------------------------ */

/** A small CSV/TSV reader (quotes, commas, tabs or semicolons): copied web tables are tab-separated. */
function parseTable(text: string): string[][] {
  const first = text.split(/\r?\n/, 1)[0] ?? "";
  const delim = [",", "\t", ";"].sort((a, b) => first.split(b).length - first.split(a).length)[0];
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = "";
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        cell += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else cell += ch;
    } else if (ch === '"' && !cell) quoted = true;
    else if (ch === delim) {
      row.push(cell.trim());
      cell = "";
    } else if (ch === "\n" || ch === "\r") {
      if (ch === "\r" && text[i + 1] === "\n") i++;
      row.push(cell.trim());
      if (row.some(Boolean)) rows.push(row);
      row = [];
      cell = "";
    } else cell += ch;
  }
  row.push(cell.trim());
  if (row.some(Boolean)) rows.push(row);
  return rows;
}

/** Column names the free tools use, by meaning (lower case, letters and digits only). */
const COLS = {
  source: ["referringpageurl", "referringpage", "sourceurl", "source", "linkingpage", "urlfrom", "fromurl", "backlinkurl", "backlink", "pageurl", "url", "sourcepage", "referrer"],
  domain: ["site", "referringdomain", "domain", "linkingsite", "sourcedomain", "rootdomain", "referringsite", "linkingdomain"],
  target: ["targeturl", "targetpage", "urlto", "tourl", "target", "linkurl", "destination"],
  anchor: ["anchor", "anchortext", "linktext", "anchorandtargeturl"],
  rel: ["linktype", "rel", "nofollow", "follow", "type", "attributes"],
  authority: ["dr", "domainrating", "da", "domainauthority", "authorityscore", "as", "ascore", "sourcedr", "trustflow"],
  seen: ["firstseen", "lastseen", "lastcrawled", "date", "discovered", "found"],
};

const key = (h: string) => h.toLowerCase().replace(/[^a-z0-9]/g, "");

function relOf(text: string | undefined): LinkRel | undefined {
  const t = (text ?? "").toLowerCase();
  if (!t) return undefined;
  if (/sponsored/.test(t)) return "sponsored";
  if (/ugc/.test(t)) return "ugc";
  if (/no\s?follow|^nf$|^false$/.test(t)) return "nofollow";
  if (/do\s?follow|^follow$|^true$|^df$/.test(t)) return "dofollow";
  return undefined;
}

type Parsed = { source_domain: string; source_url?: string; target_url?: string; anchor?: string; rel?: LinkRel; authority?: number; seen?: string };

const URL_RE = /https?:\/\/[^\s"'<>|,;]+/gi;
const DOMAIN_LINE = /^(?:www\.)?[a-z0-9-]+(?:\.[a-z0-9-]+)+\/?$/i;

/** Rows from a tool's export (by column names), or, for pasted text, every linking URL or domain found. */
export function parseBacklinks(text: string, target: string): Parsed[] {
  const table = parseTable(text);
  const header = (table[0] ?? []).map(key);
  const col = (names: string[]) => header.findIndex((h) => names.includes(h));
  const ci = { source: col(COLS.source), domain: col(COLS.domain), target: col(COLS.target), anchor: col(COLS.anchor), rel: col(COLS.rel), authority: col(COLS.authority), seen: col(COLS.seen) };
  const out: Parsed[] = [];
  if (table.length > 1 && (ci.source >= 0 || ci.domain >= 0)) {
    for (const r of table.slice(1)) {
      const src = ci.source >= 0 ? (r[ci.source] ?? "").match(URL_RE)?.[0] : undefined;
      const dom = domainOf(src ?? (ci.domain >= 0 ? r[ci.domain] : "") ?? "");
      if (!dom || sameSite(dom, target)) continue;
      const tgt = ci.target >= 0 ? r[ci.target]?.match(URL_RE)?.[0] : undefined;
      const auth = ci.authority >= 0 ? Number.parseFloat(r[ci.authority]) : NaN;
      out.push({
        source_domain: dom,
        source_url: src,
        target_url: tgt,
        anchor: ci.anchor >= 0 ? r[ci.anchor]?.replace(URL_RE, "").trim().slice(0, 140) || undefined : undefined,
        rel: ci.rel >= 0 ? relOf(r[ci.rel]) : undefined,
        authority: Number.isFinite(auth) ? Math.round(auth) : undefined,
        seen: ci.seen >= 0 ? r[ci.seen] || undefined : undefined,
      });
    }
    return out;
  }
  // Pasted text (e.g. Ahrefs' free checker table): per line, the first URL not on the target site is the
  // linking page, a URL on the target site is where it points; a line with only a domain is a linking site.
  for (const line of text.split(/\r?\n/)) {
    const urls = line.match(URL_RE) ?? [];
    const src = urls.find((u) => !sameSite(domainOf(u), target));
    const tgt = urls.find((u) => sameSite(domainOf(u), target));
    if (src) out.push({ source_domain: domainOf(src), source_url: src.replace(/[).\]]+$/, ""), target_url: tgt, rel: relOf(/nofollow/i.test(line) ? "nofollow" : "") });
    else if (DOMAIN_LINE.test(line.trim()) && !sameSite(domainOf(line), target)) out.push({ source_domain: domainOf(line) });
  }
  return out.filter((p) => p.source_domain);
}

const idFor = (target: string, p: Parsed) => crypto.createHash("sha1").update(`${target}|${(p.source_url ?? p.source_domain).toLowerCase()}`).digest("hex").slice(0, 24);

export type ImportResult = { found: number; added: number; updated: number; domains: number };

/** Saves the parsed backlinks for one target (ours or a competitor's); re-importing updates them, it never duplicates. */
export async function importBacklinks(text: string, targetInput: string, tool: string): Promise<ImportResult> {
  const target = domainOf(targetInput);
  if (!target) throw new Error("Choose which site these backlinks point to.");
  const parsed = parseBacklinks(text, target).slice(0, 2000);
  if (!parsed.length) throw new Error("No linking pages or sites found. Upload the tool's CSV export, or paste its list of linking pages.");
  const existing = new Map((await store().list<BacklinkRow>("links", { eq: { kind: "backlink", target }, limit: 1000 })).map((r) => [r.id, r]));
  const now = new Date().toISOString();
  const rows = new Map<string, BacklinkRow>();
  for (const p of parsed) {
    const id = idFor(target, p);
    const old = rows.get(id) ?? existing.get(id);
    rows.set(id, {
      id,
      kind: "backlink",
      target,
      status: "live",
      source_domain: p.source_domain,
      source_url: p.source_url ?? old?.source_url,
      target_url: p.target_url ?? old?.target_url,
      anchor: p.anchor ?? old?.anchor,
      rel: p.rel ?? old?.rel,
      authority: p.authority ?? old?.authority,
      tool,
      first_seen: old?.first_seen ?? now,
      last_seen: now,
      created_at: old?.created_at ?? now,
      updated_at: now,
    });
  }
  await store().upsertMany("links", [...rows.values()] as unknown as (Record<string, unknown> & { id: string })[]);
  const added = [...rows.keys()].filter((id) => !existing.has(id)).length;
  return { found: parsed.length, added, updated: rows.size - added, domains: new Set([...rows.values()].map((r) => r.source_domain)).size };
}

/* ------------------------------ what kind of site, and is it spam? ------------------------------ */

export type SiteKind = "authority" | "directory" | "qa" | "social" | "web2" | "site";

const KINDS: [SiteKind, RegExp][] = [
  ["directory", /(^|\.)(clutch\.co|goodfirms\.co|designrush\.com|themanifest\.com|upcity\.com|sortlist\.[a-z.]+|techbehemoths\.com|topdevelopers\.co|itfirms\.co|crunchbase\.com|g2\.com|capterra\.[a-z.]+|trustpilot\.com|yelp\.[a-z.]+|manta\.com|yellowpages\.[a-z.]+|truelocal\.com\.au|hotfrog\.[a-z.]+|f6s\.com|wellfound\.com|producthunt\.com|bbb\.org)$/],
  ["qa", /(^|\.)(quora\.com|reddit\.com|stackoverflow\.com|stackexchange\.com|superuser\.com|serverfault\.com)$|^(community|forum|forums|support|discuss|answers)\./],
  ["social", /(^|\.)(linkedin\.com|facebook\.com|x\.com|twitter\.com|instagram\.com|pinterest\.[a-z.]+|youtube\.com|tiktok\.com|threads\.net)$/],
  ["web2", /(^|\.)(medium\.com|dev\.to|hashnode\.(com|dev)|substack\.com|wordpress\.com|blogspot\.com|tumblr\.com|wixsite\.com|weebly\.com|github\.io|notion\.site|hubpages\.com)$/],
];

export function siteKind(domain: string): SiteKind {
  if (isAuthority(`https://${domain}/`)) return "authority";
  return KINDS.find(([, re]) => re.test(domain))?.[0] ?? "site";
}

/** Link farms, casinos, pharmacy and throwaway domains: never worth a link (they can hurt). */
export function looksSpammy(domain: string): boolean {
  const tld = domain.split(".").pop() ?? "";
  if (["xyz", "top", "click", "loan", "work", "gq", "ml", "cf", "tk", "ga", "buzz", "rest", "cyou", "icu", "mom", "bar", "cam", "monster", "quest", "sbs", "cfd"].includes(tld)) return true;
  if ((domain.match(/-/g) ?? []).length >= 3 || (domain.match(/\d/g) ?? []).length >= 4) return true;
  return /(casino|poker|betting|porn|xxx|sex|viagra|cialis|pharma|payday|escort|backlinks?|linkfarm|seo-?links?|buy-?links|free-?links|rank-?boost)/.test(domain);
}

/* ------------------------------ overview and link gap ------------------------------ */

export type DomainInfo = { domain: string; links: number; sample?: string; anchor?: string; authority?: number; dofollow?: boolean; kind: SiteKind; spam: boolean; lastSeen: string };
export type GapItem = DomainInfo & { competitors: string[]; tracked: boolean };

function byDomain(rows: BacklinkRow[]): DomainInfo[] {
  const m = new Map<string, DomainInfo>();
  for (const r of rows) {
    const d = m.get(r.source_domain) ?? { domain: r.source_domain, links: 0, kind: siteKind(r.source_domain), spam: looksSpammy(r.source_domain), lastSeen: r.last_seen };
    d.links++;
    d.sample ??= r.source_url;
    d.anchor ??= r.anchor;
    if (r.authority !== undefined) d.authority = Math.max(d.authority ?? 0, r.authority);
    if (r.rel === "dofollow") d.dofollow = true;
    else if (r.rel && d.dofollow === undefined) d.dofollow = false;
    if (r.last_seen > d.lastSeen) d.lastSeen = r.last_seen;
    m.set(r.source_domain, d);
  }
  return [...m.values()].sort((a, b) => (b.authority ?? -1) - (a.authority ?? -1) || b.links - a.links);
}

export type Overview = {
  ours: DomainInfo[];
  competitors: { domain: string; domains: number; links: number; lastImport?: string }[];
  gap: GapItem[];
  tasks: LinkTaskRow[];
};

/** Our referring sites, each competitor's, and the gap: sites linking to competitors but not to us. */
export async function backlinkOverview(): Promise<Overview> {
  const competitors = await getCompetitors();
  const s = store();
  const [ourRows, tasks, theirRows] = await Promise.all([
    s.list<BacklinkRow>("links", { eq: { kind: "backlink", target: OUR_DOMAIN }, limit: 1000 }),
    listTasks(),
    Promise.all(competitors.map((c) => s.list<BacklinkRow>("links", { eq: { kind: "backlink", target: c }, limit: 1000 }))),
  ]);
  const ours = byDomain(ourRows);
  const ourSet = new Set(ours.map((d) => d.domain));
  const tracked = new Set(tasks.map((t) => domainOf(t.page_url || t.site_url || t.site)).filter(Boolean));
  const theirs = competitors.map((c, i) => ({ domain: c, list: byDomain(theirRows[i]), lastImport: theirRows[i].reduce((a, r) => (r.last_seen > a ? r.last_seen : a), "") || undefined }));
  const withData = theirs.filter((t) => t.list.length).length;
  const gapMap = new Map<string, GapItem>();
  for (const t of theirs) {
    for (const d of t.list) {
      if (ourSet.has(d.domain) || d.kind === "social") continue;
      const g = gapMap.get(d.domain) ?? { ...d, competitors: [], tracked: tracked.has(d.domain) };
      g.competitors.push(t.domain);
      if ((d.authority ?? -1) > (g.authority ?? -1)) g.authority = d.authority;
      gapMap.set(d.domain, g);
    }
  }
  const kindRank: Record<SiteKind, number> = { authority: 0, directory: 1, site: 2, qa: 3, web2: 4, social: 5 };
  // With 2+ competitors imported, a site that links to 2+ of them is a real pattern; with one, every site counts.
  const gap = [...gapMap.values()]
    .filter((g) => !g.spam && g.competitors.length >= Math.min(2, Math.max(1, withData)))
    .sort((a, b) => b.competitors.length - a.competitors.length || kindRank[a.kind] - kindRank[b.kind] || (b.authority ?? -1) - (a.authority ?? -1))
    .slice(0, 150);
  return {
    ours,
    competitors: theirs.map((t) => ({ domain: t.domain, domains: t.list.length, links: t.list.reduce((n, d) => n + d.links, 0), lastImport: t.lastImport })),
    gap,
    tasks,
  };
}

/* ------------------------------ directories and profiles ------------------------------ */

export type Directory = { id: string; name: string; url: string; group: string; note: string };

/** Real listings for a software company (free or with a free plan). Each is done once, by a person. */
export const DIRECTORIES: Directory[] = [
  { id: "clutch", name: "Clutch", url: "https://clutch.co/get-listed", group: "B2B agency directories", note: "Free profile; client reviews move you up. Also feeds The Manifest and Visual Objects." },
  { id: "goodfirms", name: "GoodFirms", url: "https://www.goodfirms.co/", group: "B2B agency directories", note: "Free listing; add services, portfolio and reviews." },
  { id: "designrush", name: "DesignRush", url: "https://www.designrush.com/", group: "B2B agency directories", note: "Free agency listing." },
  { id: "techbehemoths", name: "TechBehemoths", url: "https://techbehemoths.com/", group: "B2B agency directories", note: "Free company profile." },
  { id: "topdevelopers", name: "TopDevelopers.co", url: "https://www.topdevelopers.co/", group: "B2B agency directories", note: "Free listing for development companies." },
  { id: "sortlist", name: "Sortlist", url: "https://www.sortlist.com/", group: "B2B agency directories", note: "Free agency profile (Europe-focused)." },
  { id: "upcity", name: "UpCity", url: "https://upcity.com/", group: "B2B agency directories", note: "Free basic listing (US-focused)." },
  { id: "google-business", name: "Google Business Profile", url: "https://business.google.com/", group: "Business listings and maps", note: "Needs a real business address; shows in Google Maps." },
  { id: "bing-places", name: "Bing Places", url: "https://www.bingplaces.com/", group: "Business listings and maps", note: "Can import from Google Business Profile." },
  { id: "apple-business", name: "Apple Business Connect", url: "https://businessconnect.apple.com/", group: "Business listings and maps", note: "Apple Maps listing." },
  { id: "linkedin", name: "LinkedIn company page", url: "https://www.linkedin.com/company/setup/new/", group: "Company profiles", note: "Add the website, services and regular posts." },
  { id: "crunchbase", name: "Crunchbase", url: "https://www.crunchbase.com/", group: "Company profiles", note: "Free company profile; often cited by journalists." },
  { id: "wellfound", name: "Wellfound (AngelList)", url: "https://wellfound.com/", group: "Company profiles", note: "Company profile for hiring and startups." },
  { id: "f6s", name: "F6S", url: "https://www.f6s.com/", group: "Company profiles", note: "Free company profile in the startup community." },
  { id: "github", name: "GitHub organization", url: "https://github.com/organizations/plan", group: "Company profiles", note: "Free organization; link the website in the profile." },
  { id: "trustpilot", name: "Trustpilot Business", url: "https://business.trustpilot.com/", group: "Company profiles", note: "Free business account for client reviews." },
  { id: "pseb", name: "PSEB registration (Pakistan Software Export Board)", url: "https://pseb.org.pk/", group: "Pakistan", note: "Government registration for IT exporters; listed companies get a profile." },
  { id: "pasha", name: "P@SHA member directory", url: "https://www.pasha.org.pk/", group: "Pakistan", note: "Pakistan's software industry association (membership)." },
  { id: "yellowpages-au", name: "Yellow Pages Australia", url: "https://www.yellowpages.com.au/", group: "Australia", note: "Free basic listing (needs an Australian address)." },
  { id: "truelocal", name: "True Local", url: "https://www.truelocal.com.au/", group: "Australia", note: "Free business listing (Australia)." },
  { id: "hotfrog-au", name: "Hotfrog Australia", url: "https://www.hotfrog.com.au/", group: "Australia", note: "Free business listing." },
  { id: "manta", name: "Manta", url: "https://www.manta.com/", group: "USA", note: "Free US small-business listing." },
];

export type ProfileKit = { at: string; model: string; tagline: string; short: string; medium: string; long: string; services: string[]; industries: string[]; keywords: string[] };

export async function getProfileKit(): Promise<ProfileKit | null> {
  return getSetting<ProfileKit | null>("backlinks:profile", null);
}

/** One AI call: company profile text in the lengths directories ask for (only facts from Settings). */
export async function writeProfileKit(): Promise<ProfileKit> {
  const c = await getCompany();
  const industries = [...new Set(c.caseStudyList.map((x) => x.industry).filter(Boolean))].slice(0, 10);
  const countries = [...new Set(c.caseStudyList.map((x) => x.country).filter(Boolean))].slice(0, 10);
  const s = { type: "string" };
  const list = { type: "array", items: s };
  const { data, model } = await generateJson<Omit<ProfileKit, "at" | "model">>({
    purpose: "write",
    temperature: 0.4,
    schema: { type: "object", properties: { tagline: s, short: s, medium: s, long: s, services: list, industries: list, keywords: list }, required: ["tagline", "short", "medium", "long", "services", "industries", "keywords"] },
    system: `You write company profiles for business directories (Clutch, GoodFirms, Google Business Profile, LinkedIn). Use only the facts given. Never invent numbers, awards, founding years, team sizes, prices or client names.\n\nBRAND VOICE:\n${c.brandVoice}`,
    prompt: [
      `COMPANY: ${c.companyName} (${c.siteUrl})`,
      `ABOUT: ${c.summary}`,
      `SERVICES:\n${SERVICES.map((sv) => `- ${sv.name}: ${sv.subs.map((x) => x.name).join(", ")}`).join("\n")}`,
      industries.length ? `INDUSTRIES FROM CASE STUDIES: ${industries.join(", ")}` : "",
      countries.length ? `CLIENT COUNTRIES: ${countries.join(", ")}` : "",
      `CONTACT: ${c.contactUrl}${c.email ? ` · ${c.email}` : ""}`,
      "",
      "Write: tagline (max 80 characters); short (max 160 characters, for a listing summary); medium (max 500 characters); long (180-250 words, 2-3 paragraphs, ends with how to get in touch);",
      "services (8-12 short service names as directories list them); industries (up to 8); keywords (8-12 search terms buyers use). Plain text, no markdown, no emojis.",
    ]
      .filter(Boolean)
      .join("\n"),
  });
  const kit: ProfileKit = { ...data, at: new Date().toISOString(), model };
  await setSetting("backlinks:profile", kit);
  return kit;
}

/* ------------------------------ link tracker ------------------------------ */

export const TASK_TYPES: Record<LinkTaskType, string> = {
  directory: "Directory listing",
  profile: "Company profile",
  qa: "Q&A / forum answer",
  web2: "Web 2.0 article",
  outreach: "Outreach",
  pr: "Journalist request",
  other: "Other",
};

export const TASK_STATUSES: Record<LinkTaskStatus, string> = { planned: "Planned", posted: "Posted, waiting", live: "Live", lost: "Lost", rejected: "Rejected" };

const historyItem = (by: string, action: string, note?: string): HistoryItem => ({ at: new Date().toISOString(), by, action, ...(note ? { note } : {}) });

export async function listTasks(): Promise<LinkTaskRow[]> {
  return store().list<LinkTaskRow>("links", { eq: { kind: "task" }, order: ["updated_at", "desc"], limit: 500 });
}

export async function addTask(input: { type: LinkTaskType; site: string; site_url?: string; page_url?: string; target_url?: string; notes?: string; directory_id?: string }, by: string): Promise<LinkTaskRow> {
  if (!input.site.trim()) throw new Error("Name the site.");
  for (const u of [input.site_url, input.page_url, input.target_url]) if (u && !/^https?:\/\//.test(u)) throw new Error("Links should start with https://");
  const now = new Date().toISOString();
  const task: LinkTaskRow = {
    id: newId(),
    kind: "task",
    target: OUR_DOMAIN,
    status: input.page_url ? "posted" : "planned",
    type: input.type,
    site: input.site.trim().slice(0, 120),
    site_url: input.site_url || undefined,
    page_url: input.page_url || undefined,
    target_url: input.target_url || undefined,
    notes: input.notes?.trim().slice(0, 1000) || undefined,
    directory_id: input.directory_id,
    created_by: by,
    created_at: now,
    updated_at: now,
    history: [historyItem(by, "Added", TASK_TYPES[input.type])],
  };
  await store().insert("links", task as unknown as Record<string, unknown> & { id: string });
  return task.page_url ? checkTask(task) : task;
}

export async function updateTask(id: string, patch: { status?: LinkTaskStatus; page_url?: string; target_url?: string; notes?: string }, by: string): Promise<LinkTaskRow> {
  const task = await store().get<LinkTaskRow>("links", id);
  if (!task || task.kind !== "task") throw new Error("Link not found.");
  for (const u of [patch.page_url, patch.target_url]) if (u && !/^https?:\/\//.test(u)) throw new Error("Links should start with https://");
  const next: Partial<LinkTaskRow> = {
    ...(patch.status ? { status: patch.status } : {}),
    ...(patch.page_url !== undefined ? { page_url: patch.page_url || undefined } : {}),
    ...(patch.target_url !== undefined ? { target_url: patch.target_url || undefined } : {}),
    ...(patch.notes !== undefined ? { notes: patch.notes.slice(0, 1000) || undefined } : {}),
  };
  // Adding the page link to a planned item means it has been posted.
  if (patch.page_url && !patch.status && task.status === "planned") next.status = "posted";
  const what = [patch.status ? `status: ${TASK_STATUSES[patch.status]}` : "", patch.page_url ? "page link added" : "", patch.notes !== undefined ? "notes" : ""].filter(Boolean).join(", ");
  const saved = await store().update<LinkTaskRow>("links", id, { ...next, history: [...task.history.slice(-30), historyItem(by, "Updated", what)] });
  // A new page link is checked straight away.
  return patch.page_url && (saved.status === "posted" || saved.status === "live") ? checkTask(saved) : saved;
}

export async function removeTask(id: string): Promise<void> {
  const task = await store().get<LinkTaskRow>("links", id);
  if (task?.kind === "task") await store().remove("links", id);
}

/** Opens the page and looks for a link to devvibe.com: found → live (with dofollow/nofollow); gone → lost. */
export async function checkTask(task: LinkTaskRow): Promise<LinkTaskRow> {
  const at = new Date().toISOString();
  if (!task.page_url) return store().update<LinkTaskRow>("links", task.id, { last_checked: at, check_note: "Add the page where our link is (profile, answer or article)." });
  let patch: Partial<LinkTaskRow>;
  try {
    const r = await fetchText(task.page_url, { timeoutMs: 15000, retry429: false, headers: { Accept: "text/html" } });
    if (r.status >= 400) {
      patch = { check_note: `The page answered ${r.status}${r.status === 403 ? " (the site blocks automatic checks; check it by hand)" : ""}.`, ...(r.status === 404 || r.status === 410 ? (task.status === "live" ? { status: "lost" as const } : {}) : {}) };
    } else {
      const $ = cheerio.load(r.text);
      const noindex = /noindex/i.test($('meta[name="robots"]').attr("content") ?? "");
      const links = $("a[href]")
        .toArray()
        .map((el) => ({ href: $(el).attr("href") ?? "", rel: ($(el).attr("rel") ?? "").toLowerCase() }))
        .filter((l) => sameSite(domainOf(l.href), task.target));
      if (links.length) {
        const best = links.find((l) => !/nofollow|ugc|sponsored/.test(l.rel)) ?? links[0];
        const rel: LinkRel = /sponsored/.test(best.rel) ? "sponsored" : /ugc/.test(best.rel) ? "ugc" : /nofollow/.test(best.rel) ? "nofollow" : "dofollow";
        patch = { status: "live", rel, check_note: `Link found (${rel}) to ${best.href.replace(/^https?:\/\/(www\.)?/, "").slice(0, 80)}${noindex ? "; the page is set to noindex, so search engines ignore it" : ""}.` };
      } else {
        patch = task.status === "live" ? { status: "lost", check_note: "Our link is no longer on the page." } : { check_note: "No link to devvibe.com on the page yet (it may still be waiting for approval)." };
      }
    }
  } catch (err) {
    patch = { check_note: `Could not open the page (${err instanceof Error ? err.message.slice(0, 80) : String(err)}).` };
  }
  const changed = patch.status && patch.status !== task.status;
  return store().update<LinkTaskRow>("links", task.id, {
    ...patch,
    last_checked: at,
    ...(changed ? { history: [...task.history.slice(-30), historyItem("SEO Studio (auto)", `Checked: ${TASK_STATUSES[patch.status!]}`, patch.check_note)] } : {}),
  });
}

/** Weekly: every posted or live link is checked again (a few at a time). */
export async function checkAllTasks(): Promise<{ checked: number; live: number; lost: number }> {
  const tasks = (await listTasks()).filter((t) => t.page_url && (t.status === "posted" || t.status === "live")).slice(0, 80);
  const res = await pool(tasks, 3, (t) => checkTask(t));
  return { checked: res.ok.length, live: res.ok.filter((t) => t.status === "live").length, lost: res.ok.filter((t) => t.status === "lost").length };
}
