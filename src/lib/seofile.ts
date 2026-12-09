import { SERVICES } from "@/lib/taxonomy";
import { normalize, similarity } from "@/lib/scoring";

/**
 * Reads the old JSON SEO file the company provides ("the one that helped the website rank").
 * It may be JSON-LD, a <script type="application/ld+json"> block, a JavaScript file that holds
 * JSON, or a plain JSON list of pages/keywords. Whatever the shape, the app pulls out:
 * - @id values of Organization, WebSite and Service nodes, so new posts link to the same graph,
 * - people (founders/authors) and social profiles,
 * - keywords (keywords, focus keywords, knowsAbout, serviceType...), added to the keyword bank.
 */

export type SeoFileSummary = {
  ok: boolean;
  error?: string;
  blocks: number;
  types: Record<string, number>;
  orgId?: string;
  orgName?: string;
  websiteId?: string;
  /** DevVibe service slug -> @id from the file. */
  serviceIds: Record<string, string>;
  people: { name: string; id?: string; jobTitle?: string }[];
  sameAs: string[];
  keywords: string[];
};

const EMPTY: SeoFileSummary = { ok: false, blocks: 0, types: {}, serviceIds: {}, people: [], sameAs: [], keywords: [] };

const ORG_TYPES = /^(Organization|Corporation|LocalBusiness|ProfessionalService|OnlineBusiness)$/;
const KEYWORD_KEYS = /^(keywords?|focus_?keywords?|focuskw|rank_math_focus_keyword|_yoast_wpseo_focuskw|keyphrases?|knowsAbout|serviceType|tags?)$/i;

function candidates(raw: string): string[] {
  const text = raw.replace(/^﻿/, "").trim();
  const scripts = [...text.matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)].map((m) => m[1].trim());
  if (scripts.length) return scripts;
  const out = [text];
  // A JS file: "const schema = {...};" or "export default [...]"
  const start = text.search(/[[{]/);
  const end = Math.max(text.lastIndexOf("}"), text.lastIndexOf("]"));
  if (start > 0 && end > start) out.push(text.slice(start, end + 1));
  return out;
}

function tryParse(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    // Tolerate trailing commas and single-line comments from hand-written JS.
    try {
      return JSON.parse(s.replace(/^\s*\/\/.*$/gm, "").replace(/,\s*([}\]])/g, "$1"));
    } catch {
      return undefined;
    }
  }
}

function asList(v: unknown): unknown[] {
  return Array.isArray(v) ? v : v === undefined || v === null ? [] : [v];
}

function typesOf(o: Record<string, unknown>): string[] {
  return asList(o["@type"]).filter((t): t is string => typeof t === "string");
}

function words(v: unknown): string[] {
  if (typeof v === "string") return v.split(/[,;|\n]/).map((x) => x.trim());
  if (Array.isArray(v)) return v.flatMap(words);
  if (v && typeof v === "object") {
    const o = v as Record<string, unknown>;
    return typeof o.name === "string" ? [o.name] : [];
  }
  return [];
}

type ServiceNode = { id: string; name: string; serviceTypes: string[] };

const sameUrl = (a: string, b: string) => a.trim().replace(/\/+$/, "").toLowerCase() === b.trim().replace(/\/+$/, "").toLowerCase();

/**
 * DevVibe service slug -> the file's Service @id. A service's own page (taxonomy schemaId) wins when the
 * file has it; otherwise the closest Service node by name and serviceType (sub-services), if close enough.
 */
function matchServices(nodes: ServiceNode[]): Record<string, string> {
  const out: Record<string, string> = {};
  for (const s of SERVICES) {
    const own = nodes.find((n) => sameUrl(n.id, s.schemaId));
    if (own) out[s.slug] = own.id;
  }
  for (const s of SERVICES) {
    if (out[s.slug]) continue;
    const ours = [s.name, ...s.subs.map((x) => x.name)];
    let best: { id: string; sim: number } | undefined;
    for (const n of nodes) {
      const theirs = [n.name, ...n.serviceTypes];
      const sim = Math.max(...theirs.flatMap((t) => ours.map((o) => similarity(o, t))), normalize(n.name).includes(normalize(s.name)) ? 1 : 0);
      if (!best || sim > best.sim) best = { id: n.id, sim };
    }
    if (best && best.sim >= 0.5) out[s.slug] = best.id;
  }
  return out;
}

/** The @id values new posts should reuse (cached per file text). */
let refsCache: { raw: string; refs: { orgId?: string; serviceIds: Record<string, string> } } | null = null;
export function schemaRefs(raw: string): { orgId?: string; serviceIds: Record<string, string> } {
  if (!raw.trim()) return { serviceIds: {} };
  if (refsCache?.raw === raw) return refsCache.refs;
  const p = parseSeoFile(raw);
  const refs = p.ok ? { orgId: p.orgId, serviceIds: p.serviceIds } : { serviceIds: {} };
  refsCache = { raw, refs };
  return refs;
}

export function parseSeoFile(raw: string): SeoFileSummary {
  if (!raw.trim()) return { ...EMPTY, error: "Empty file." };
  const docs = candidates(raw)
    .map(tryParse)
    .filter((d) => d !== undefined);
  if (!docs.length) return { ...EMPTY, error: "Could not read the file as JSON. Paste the JSON (or the <script type=\"application/ld+json\"> block) as it is." };

  const out: SeoFileSummary = { ...EMPTY, ok: true, blocks: docs.length, types: {}, serviceIds: {}, people: [], sameAs: [], keywords: [] };
  const keywords = new Set<string>();
  const sameAs = new Set<string>();
  const seen = new Set<unknown>();
  const serviceNodes: ServiceNode[] = [];

  const walk = (node: unknown, depth = 0) => {
    if (depth > 12 || node === null || typeof node !== "object" || seen.has(node)) return;
    seen.add(node);
    if (Array.isArray(node)) return node.forEach((n) => walk(n, depth + 1));
    const o = node as Record<string, unknown>;
    const types = typesOf(o);
    const id = typeof o["@id"] === "string" ? (o["@id"] as string) : undefined;
    const name = typeof o.name === "string" ? (o.name as string) : undefined;
    for (const t of types) out.types[t] = (out.types[t] ?? 0) + 1;
    if (types.some((t) => ORG_TYPES.test(t)) && id && !out.orgId) {
      out.orgId = id;
      out.orgName = name;
    }
    if (types.includes("WebSite") && id && !out.websiteId) out.websiteId = id;
    if (types.includes("Service") && id && name && !serviceNodes.some((n) => n.id === id)) serviceNodes.push({ id, name, serviceTypes: words(o.serviceType) });
    if (types.includes("Person") && name) out.people.push({ name, id, jobTitle: typeof o.jobTitle === "string" ? o.jobTitle : undefined });
    for (const [k, v] of Object.entries(o)) {
      if (k === "sameAs") asList(v).forEach((u) => typeof u === "string" && /^https?:\/\//.test(u) && sameAs.add(u));
      else if (KEYWORD_KEYS.test(k)) words(v).forEach((w) => keywords.add(w));
      if (v && typeof v === "object") walk(v, depth + 1);
    }
  };
  docs.forEach((d) => walk(d));
  out.serviceIds = matchServices(serviceNodes);

  out.sameAs = [...sameAs].slice(0, 20);
  out.people = out.people.filter((p, i, a) => a.findIndex((x) => x.name === p.name) === i).slice(0, 20);
  out.keywords = [...keywords]
    .map((k) => k.toLowerCase().replace(/\s+/g, " ").trim())
    .filter((k) => k.length >= 3 && k.length <= 80 && /[a-z]/.test(k) && !/^https?:/.test(k))
    .filter((k, i, a) => a.indexOf(k) === i)
    .slice(0, 300);
  return out;
}
