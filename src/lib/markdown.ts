import { marked } from "marked";
import sanitizeHtml from "sanitize-html";

/** [[PROOF: ...]] = place for a real DevVibe result. [[VERIFY: ...]] = a fact a person must check. */
export const MARKER_RE = /\[\[(PROOF|VERIFY)\s*:?\s*([^\]]*)\]\]/g;

function escapeHtml(s: string) {
  return s.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
}

export function slugify(s: string): string {
  return s
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^\w\s-]/g, "")
    .trim()
    .replace(/[\s_]+/g, "-")
    .replace(/-+/g, "-")
    .slice(0, 80)
    .replace(/-$/, "");
}

const SANITIZE: sanitizeHtml.IOptions = {
  allowedTags: [...sanitizeHtml.defaults.allowedTags, "h1", "h2", "img", "mark"],
  allowedAttributes: { a: ["href", "title", "target", "rel"], img: ["src", "alt", "title"], mark: ["class"], h2: ["id"], h3: ["id"], h4: ["id"] },
  allowedSchemes: ["http", "https", "mailto", "tel"],
};

/** Markdown to safe HTML. `highlight` shows markers in yellow for the editor preview. */
export function mdToHtml(md: string, opts: { markers?: "highlight" | "strip" } = {}): string {
  let src = md ?? "";
  if (opts.markers === "highlight") {
    src = src.replace(MARKER_RE, (_m, kind: string, text: string) => `<mark class="marker-${kind.toLowerCase()}">${kind}: ${escapeHtml(text.trim())}</mark>`);
  } else if (opts.markers === "strip") {
    src = src.replace(MARKER_RE, "");
  }
  const html = marked.parse(src, { async: false, gfm: true }) as string;
  const withIds = html.replace(/<h([234])>([\s\S]*?)<\/h\1>/g, (_m, level: string, inner: string) => `<h${level} id="${slugify(inner.replace(/<[^>]+>/g, ""))}">${inner}</h${level}>`);
  return sanitizeHtml(withIds, SANITIZE);
}

/**
 * Adds UTM tags to the post's contact and booking links, so a lead from the contact form
 * shows which blog it came from ("Lead tagged by source"). WhatsApp/phone links are left alone.
 */
export function tagContactLinks(md: string, slug: string, contactUrls: string[]): string {
  const targets = contactUrls.filter(Boolean).map((u) => u.replace(/\/$/, "").toLowerCase());
  if (!targets.length) return md;
  return (md ?? "").replace(/\]\((https?:\/\/[^)\s]+)\)/g, (whole, url: string) => {
    const base = url.split(/[?#]/)[0].replace(/\/$/, "").toLowerCase();
    if (!targets.includes(base) || /[?&]utm_source=/.test(url)) return whole;
    const [path, hash] = url.split("#");
    const sep = path.includes("?") ? "&" : "?";
    return `](${path}${sep}utm_source=blog&utm_medium=organic&utm_campaign=${encodeURIComponent(slug || "post")}${hash ? `#${hash}` : ""})`;
  });
}

export function plainText(md: string): string {
  return (md ?? "")
    .replace(/```[\s\S]*?```/g, " ")
    .replace(/!\[[^\]]*\]\([^)]*\)/g, " ")
    .replace(/\[([^\]]*)\]\([^)]*\)/g, "$1")
    .replace(MARKER_RE, " ")
    .replace(/^#{1,6}\s+/gm, "")
    .replace(/[*_`>|-]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function wordCount(md: string): number {
  const t = plainText(md);
  return t ? t.split(" ").length : 0;
}

export function headings(md: string): { level: number; text: string }[] {
  return [...(md ?? "").matchAll(/^(#{1,6})\s+(.+)$/gm)].map((m) => ({ level: m[1].length, text: m[2].trim() }));
}

export function mdLinks(md: string): { text: string; url: string }[] {
  return [...(md ?? "").matchAll(/(?<!!)\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)/g)].map((m) => ({ text: m[1], url: m[2] }));
}

export function countMarkers(md: string): { proof: number; verify: number } {
  let proof = 0;
  let verify = 0;
  for (const m of (md ?? "").matchAll(MARKER_RE)) {
    if (m[1] === "PROOF") proof++;
    else verify++;
  }
  return { proof, verify };
}

export function paragraphs(md: string): string[] {
  return (md ?? "")
    .split(/\n\s*\n/)
    .map((p) => p.trim())
    .filter((p) => p && !/^(#|[-*] |\d+\. |\||>|```)/.test(p));
}
