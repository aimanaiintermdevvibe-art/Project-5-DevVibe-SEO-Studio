/**
 * Alt text keywords. The featured image (the blog's first image) carries the post's focus keyword; every
 * in-body image carries the main keyword of the section it illustrates. The AI writes the alt text with the
 * keyword; these helpers check it and, if the keyword is missing, add it at the start ("Keyword: description").
 * Plain functions (no server code), so the quality gate and the pages can use them too.
 */
import type { PostImages } from "@/lib/db/types";

const norm = (s: string) =>
  s
    .toLowerCase()
    .replace(/[’']/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();

/** Does the alt text contain the keyword (word for word, ignoring case and punctuation)? */
export function altHasKeyword(alt: string | undefined, keyword: string | undefined): boolean {
  const k = norm(keyword ?? "");
  return !k || ` ${norm(alt ?? "")} `.includes(` ${k} `);
}

/** Acronyms and names keep their usual spelling when a keyword is put into an alt text. */
const CASE: Record<string, string> = {
  ai: "AI", api: "API", apis: "APIs", iot: "IoT", iiot: "IIoT", erp: "ERP", crm: "CRM", saas: "SaaS", mvp: "MVP", rag: "RAG", llm: "LLM", llms: "LLMs",
  ml: "ML", ui: "UI", ux: "UX", qa: "QA", aws: "AWS", sap: "SAP", b2b: "B2B", roi: "ROI", it: "IT", hr: "HR", cto: "CTO", gpu: "GPU", cpu: "CPU",
  plc: "PLC", plcs: "PLCs", scada: "SCADA", mes: "MES", oee: "OEE", rfid: "RFID", usa: "USA", us: "US", uk: "UK", eu: "EU", uae: "UAE", sql: "SQL",
  ipaas: "iPaaS", devops: "DevOps", mlops: "MLOps", fpga: "FPGA", rf: "RF", gpt: "GPT", genai: "GenAI", mcp: "MCP", sdk: "SDK", cicd: "CI/CD",
};

/** The keyword as it should read in a sentence: "ai agent development" → "AI agent development". */
export function keywordText(keyword: string): string {
  const words = keyword.replace(/\s+/g, " ").trim().split(" ");
  const out = words.map((w) => CASE[w.toLowerCase()] ?? w);
  if (out[0] && !CASE[words[0].toLowerCase()]) out[0] = out[0].charAt(0).toUpperCase() + out[0].slice(1);
  return out.join(" ");
}

/** Cuts at a word boundary so the alt text stays within `max` characters. */
function clipWords(s: string, max: number): string {
  if (s.length <= max) return s;
  const cut = s.slice(0, max + 1);
  return cut.slice(0, Math.max(cut.lastIndexOf(" "), 1)).replace(/[\s,:;–-]+$/, "");
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Acronyms inside the keyword get their usual spelling where it appears in the alt ("saas … usa" → "SaaS … USA"). */
function fixKeywordCase(alt: string, keyword: string): string {
  const m = new RegExp(`\\b${escapeRe(keyword.trim()).replace(/\s+/g, "\\s+")}\\b`, "i").exec(alt);
  if (!m) return alt;
  const fixed = m[0].replace(/[A-Za-z0-9]+/g, (w) => CASE[w.toLowerCase()] ?? (m.index === 0 && w === m[0].split(/\s+/)[0] ? w.charAt(0).toUpperCase() + w.slice(1) : w));
  return alt.slice(0, m.index) + fixed + alt.slice(m.index + m[0].length);
}

/** The alt text with the keyword in it: unchanged if it already has it, otherwise "Keyword: description". */
export function altWithKeyword(alt: string | undefined, keyword: string | undefined, max = 125): string {
  const a = (alt ?? "").replace(/\s+/g, " ").trim();
  const k = (keyword ?? "").replace(/\s+/g, " ").trim();
  if (!k) return clipWords(a, max);
  if (altHasKeyword(a, k)) return clipWords(fixKeywordCase(a, k), max);
  const lead = keywordText(k);
  return clipWords(a ? `${lead}: ${a}` : lead, max);
}

/**
 * When the focus keyword changes, the featured image's alt text follows: the old keyword is swapped for the
 * new one where it appears, otherwise the new one is added. Other images keep their section keywords.
 */
export function retargetFeaturedAlt(images: PostImages, oldKw: string | null | undefined, newKw: string): PostImages {
  const next = newKw.toLowerCase().trim();
  return {
    ...images,
    items: images.items.map((img) => {
      if (img.role !== "featured" || !next) return img;
      let alt = img.alt;
      if (oldKw && oldKw.toLowerCase().trim() !== next) {
        const m = new RegExp(escapeRe(oldKw.trim()).replace(/\s+/g, "\\s+"), "i").exec(alt);
        if (m) {
          const text = keywordText(next);
          // Mid-sentence the keyword starts lower case, unless its first word is an acronym or name (AI, IoT, SaaS).
          const first = text.split(" ")[0];
          const isName = first !== first.charAt(0).toUpperCase() + first.slice(1).toLowerCase();
          const fitted = m.index === 0 || /^[A-Z]/.test(m[0]) || isName ? text : text.charAt(0).toLowerCase() + text.slice(1);
          alt = alt.slice(0, m.index) + fitted + alt.slice(m.index + m[0].length);
        }
      }
      return { ...img, alt: altWithKeyword(alt, next), keyword: next };
    }),
  };
}
