import "server-only";
import zlib from "node:zlib";
import * as cheerio from "cheerio";
import { generateJson } from "@/lib/gemini";
import { SERVICES, getService, getSub } from "@/lib/taxonomy";
import { similarity } from "@/lib/scoring";
import { newId } from "@/lib/db";
import type { CaseStudy } from "@/lib/settings";

/**
 * Case studies from HTML pages (one file per case study, or a ZIP of them). Each page's text is read
 * (menus, headers and footers removed) and Gemini extracts the fields, using only facts on the page.
 * Clients stay confidential until a person ticks "can name the client".
 */

export type HtmlFile = { name: string; html: string };

export const MAX_FILES = 25;

/** The .html / .htm files inside a ZIP (stored or deflated entries, which is what normal ZIP tools make). */
export function unzipHtml(buf: Buffer): HtmlFile[] {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("That file is not a valid ZIP.");
  const count = buf.readUInt16LE(eocd + 10);
  let p = buf.readUInt32LE(eocd + 16);
  const out: HtmlFile[] = [];
  for (let n = 0; n < count && p + 46 <= buf.length; n++) {
    if (buf.readUInt32LE(p) !== 0x02014b50) break;
    const flags = buf.readUInt16LE(p + 8);
    const method = buf.readUInt16LE(p + 10);
    const compressed = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const name = buf.toString(flags & 0x800 ? "utf8" : "latin1", p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;
    if (!/\.html?$/i.test(name) || name.startsWith("__MACOSX/") || /(^|\/)\._/.test(name)) continue;
    if (flags & 0x1) throw new Error("The ZIP is password-protected. Unzip it and upload the HTML files instead.");
    if (buf.readUInt32LE(local) !== 0x04034b50) continue;
    const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(start, start + compressed);
    const raw = method === 0 ? data : method === 8 ? zlib.inflateRawSync(data) : null;
    if (raw) out.push({ name: name.split("/").pop() || name, html: raw.toString("utf8") });
  }
  return out;
}

/** The readable text of a page, keeping one line per heading, paragraph, list item or table row. */
export function pageText(html: string): { title: string; url?: string; text: string } {
  const $ = cheerio.load(html);
  const title = ($("meta[property='og:title']").attr("content") || $("h1").first().text() || $("title").first().text() || "").replace(/\s+/g, " ").trim();
  const url = $("link[rel='canonical']").attr("href") || $("meta[property='og:url']").attr("content") || undefined;
  $("script, style, noscript, svg, nav, header, footer, form, iframe, button").remove();
  const main = $("main, article, [role=main]").first();
  // cheerio always wraps the content in <body>, even for a fragment.
  const root = main.length ? main : $("body");
  root.find("br").replaceWith("\n");
  root.find("h1, h2, h3, h4, h5, h6, p, li, tr, blockquote, section, div").each((_, el) => {
    $(el).append("\n");
  });
  const text = root
    .text()
    .split("\n")
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join("\n")
    .slice(0, 12000);
  return { title, url: url && /^https?:\/\//.test(url) ? url : undefined, text };
}

const TARGETS = ["", ...SERVICES.flatMap((s) => [s.slug, ...s.subs.map((x) => `${s.slug}/${x.slug}`)])];

type Extracted = {
  is_case_study: boolean;
  title: string;
  client: string;
  industry: string;
  country: string;
  target: string;
  problem: string;
  solution: string;
  results: string;
  url: string;
};

async function extract(file: HtmlFile): Promise<Extracted & { pageTitle: string; pageUrl?: string }> {
  const page = pageText(file.html);
  if (page.text.length < 150) throw new Error("almost no text on the page");
  const services = SERVICES.flatMap((s) => [`${s.slug}: ${s.name}`, ...s.subs.map((x) => `${s.slug}/${x.slug}: ${s.name} › ${x.name}`)]).join("\n");
  const str = { type: "string" };
  const { data } = await generateJson<Extracted>({
    purpose: "import",
    temperature: 0.1,
    schema: {
      type: "object",
      properties: { is_case_study: { type: "boolean" }, title: str, client: str, industry: str, country: str, target: { type: "string", enum: TARGETS }, problem: str, solution: str, results: str, url: str },
      required: ["is_case_study", "title", "client", "industry", "country", "target", "problem", "solution", "results", "url"],
    },
    system:
      "You extract client case studies for DevVibe, a software engineering company. Use only facts written on the page. Never invent or round numbers, clients, countries or results. Leave a field empty when the page does not say it.",
    prompt: [
      `FILE: ${file.name}`,
      `PAGE TITLE: ${page.title || "-"}`,
      `PAGE URL: ${page.url ?? "-"}`,
      `PAGE TEXT:\n${page.text}`,
      "",
      "is_case_study: true only if the page describes work DevVibe did for a client or project.",
      "title: a short title for the case study (max 90 characters).",
      "client: the client's name exactly as written, or empty if the page does not name it.",
      "industry: the client's industry. country: the client's country as a country name (e.g. 'United Kingdom', not a city); add the city in brackets if stated, e.g. 'United Kingdom (London)'. Empty if not stated.",
      `target: the DevVibe service (and sub-service) this work belongs to, from this list (empty if unclear):\n${services}`,
      "problem: the client's problem in 1-2 sentences. solution: what DevVibe built or did, in 1-3 sentences.",
      "results: the measurable outcomes exactly as stated, with their numbers (e.g. 'Downtime down 23% in 6 months; 2x faster reports'). If the page gives outcomes without numbers, write them briefly in words. Empty if none.",
      "url: the page URL if given, otherwise empty.",
    ].join("\n"),
  });
  return { ...data, pageTitle: page.title, pageUrl: page.url };
}

/** Google's free models are often briefly overloaded: wait a few seconds and try again. */
async function retrying<T>(fn: () => Promise<T>, tries = 3): Promise<T> {
  for (let i = 0; ; i++) {
    try {
      return await fn();
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (i >= tries - 1 || !/\b(500|502|503|504)\b|high demand|deadline|busy|did not answer in time/i.test(msg)) throw err;
      await new Promise((r) => setTimeout(r, 5000 * (i + 1)));
    }
  }
}

export type ImportResult = { added: CaseStudy[]; skipped: { file: string; reason: string }[] };

/** Turns HTML files into case studies, skipping pages that are not case studies and ones already saved. */
export async function caseStudiesFromHtml(files: HtmlFile[], existing: CaseStudy[]): Promise<ImportResult> {
  const added: CaseStudy[] = [];
  const skipped: ImportResult["skipped"] = [];
  const seen = (title: string) => [...existing, ...added].some((c) => similarity(c.title, title) >= 0.8);
  for (const file of files.slice(0, MAX_FILES)) {
    try {
      const x = await retrying(() => extract(file));
      const title = (x.title || x.pageTitle).replace(/\s+/g, " ").trim().slice(0, 120);
      if (!x.is_case_study) {
        skipped.push({ file: file.name, reason: "not a case study" });
        continue;
      }
      if (!title) {
        skipped.push({ file: file.name, reason: "no title found" });
        continue;
      }
      if (seen(title)) {
        skipped.push({ file: file.name, reason: "already saved" });
        continue;
      }
      const [service, sub] = (x.target ?? "").split("/");
      const url = [x.url, x.pageUrl].find((u) => u && /^https?:\/\/\S+$/.test(u.trim()))?.trim() ?? "";
      added.push({
        id: newId(),
        title,
        client: x.client?.trim() ?? "",
        canName: false,
        industry: x.industry?.trim() ?? "",
        country: x.country?.trim() ?? "",
        service: getService(service) ? service : "",
        sub: getService(service) && getSub(service, sub) ? sub : "",
        problem: x.problem?.trim() ?? "",
        solution: x.solution?.trim() ?? "",
        results: x.results?.trim() ?? "",
        url,
      });
    } catch (err) {
      skipped.push({ file: file.name, reason: err instanceof Error ? err.message.slice(0, 120) : String(err) });
    }
  }
  if (files.length > MAX_FILES) skipped.push({ file: `${files.length - MAX_FILES} more file(s)`, reason: `only ${MAX_FILES} are read at a time; upload the rest separately` });
  return { added, skipped };
}
