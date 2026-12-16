import { marked } from "marked";
import sanitizeHtml from "sanitize-html";
import type { PostImage } from "@/lib/db/types";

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
  allowedTags: [...sanitizeHtml.defaults.allowedTags, "h1", "h2", "img", "mark", "figure", "figcaption"],
  allowedAttributes: {
    a: ["href", "title", "target", "rel"],
    img: ["src", "alt", "title", "width", "height", "loading", "decoding"],
    mark: ["class"],
    figure: ["class"],
    div: ["class"],
    h2: ["id"],
    h3: ["id"],
    h4: ["id"],
  },
  allowedSchemes: ["http", "https", "mailto", "tel"],
};

/* ------------------------------ images ------------------------------ */

const normHeading = (s: string) =>
  s
    .toLowerCase()
    .replace(/[^a-z0-9 ]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** One image as an HTML figure (alt text, size, lazy loading, caption with the photo credit). */
export function figureHtml(img: PostImage, opts: { lazy?: boolean; baseUrl?: string } = {}): string {
  // Diagrams are served by the app (/api/diagram/…): exported HTML needs the full address.
  const src = img.src?.startsWith("/") && opts.baseUrl ? `${opts.baseUrl}${img.src}` : (img.src ?? "");
  // Attribution in the format each source asks for (Unsplash requires it with the API; Pixabay appreciates it).
  const link = (href: string | undefined, text: string) => (href ? `<a href="${escapeHtml(href)}" rel="nofollow noopener" target="_blank">${escapeHtml(text)}</a>` : escapeHtml(text));
  const credit =
    img.credit?.source === "Unsplash"
      ? ` Photo by ${link(img.credit.url, img.credit.name)} on ${link(img.credit.photoUrl, "Unsplash")}`
      : img.credit?.source === "Pixabay"
        ? ` Image by ${link(img.credit.url, img.credit.name)} from ${link(img.credit.photoUrl, "Pixabay")}`
        : "";
  const caption = img.caption || credit ? `<figcaption>${escapeHtml(img.caption ?? "")}${img.caption && credit ? " ·" : ""}${credit}</figcaption>` : "";
  const size = img.width && img.height ? ` width="${img.width}" height="${img.height}"` : "";
  return `<figure class="post-img"><img src="${escapeHtml(src)}" alt="${escapeHtml(img.alt)}"${size}${opts.lazy === false ? "" : ' loading="lazy" decoding="async"'}>${caption}</figure>`;
}

/**
 * Places the in-body images into the markdown, each after the first paragraph under its H2 (matched by
 * heading text, then by position if the heading was edited). `preview` also shows a box for every image a
 * person still has to add; `export` leaves those out.
 */
export function insertImages(md: string, items: PostImage[] | undefined, mode: "preview" | "export", baseUrl?: string): string {
  const inline = (items ?? []).filter((i) => i.role === "inline" && (i.status === "ready" || mode === "preview"));
  if (!inline.length) return md ?? "";
  const lines = (md ?? "").split("\n");
  const h2 = lines.map((l, i) => ({ i, text: /^##\s+(.+)$/.exec(l)?.[1]?.trim() })).filter((x): x is { i: number; text: string } => !!x.text);
  const inserts = new Map<number, string[]>();
  for (const img of inline) {
    const target = h2.find((h) => img.after && normHeading(h.text) === normHeading(img.after)) ?? (img.afterIndex ? h2[img.afterIndex - 1] : undefined);
    if (!target) continue;
    // After the first block under the heading (a paragraph, list or table).
    let j = target.i + 1;
    while (j < lines.length && !lines[j].trim()) j++;
    while (j < lines.length && lines[j].trim() && !/^#{1,6}\s/.test(lines[j])) j++;
    const html =
      img.status === "ready" && img.src
        ? figureHtml(img, { baseUrl })
        : `<div class="img-missing"><b>Image needed:</b> ${escapeHtml(img.brief)}</div>`;
    inserts.set(j, [...(inserts.get(j) ?? []), html]);
  }
  const out: string[] = [];
  lines.forEach((line, i) => {
    for (const html of inserts.get(i) ?? []) out.push("", html, "");
    out.push(line);
  });
  for (const html of inserts.get(lines.length) ?? []) out.push("", html, "");
  return out.join("\n");
}

/**
 * Markdown to safe HTML. `highlight` shows markers in yellow for the editor preview. `scrollTables` wraps
 * each table so it scrolls sideways on a phone (preview only: the export keeps plain tables for WordPress).
 */
export function mdToHtml(md: string, opts: { markers?: "highlight" | "strip"; scrollTables?: boolean } = {}): string {
  let src = md ?? "";
  if (opts.markers === "highlight") {
    src = src.replace(MARKER_RE, (_m, kind: string, text: string) => `<mark class="marker-${kind.toLowerCase()}">${kind}: ${escapeHtml(text.trim())}</mark>`);
  } else if (opts.markers === "strip") {
    src = src.replace(MARKER_RE, "");
  }
  const html = marked.parse(src, { async: false, gfm: true }) as string;
  const withIds = html.replace(/<h([234])>([\s\S]*?)<\/h\1>/g, (_m, level: string, inner: string) => `<h${level} id="${slugify(inner.replace(/<[^>]+>/g, ""))}">${inner}</h${level}>`);
  const wrapped = opts.scrollTables ? withIds.replace(/<table>/g, '<div class="table-wrap"><table>').replace(/<\/table>/g, "</table></div>") : withIds;
  return sanitizeHtml(wrapped, SANITIZE);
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
