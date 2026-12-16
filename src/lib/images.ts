import "server-only";
import { env } from "@/lib/env";
import { generateJson, getUsage } from "@/lib/gemini";
import { cached, store, storePublicFile } from "@/lib/db";
import { altWithKeyword } from "@/lib/alt";
import { plainText, slugify, wordCount } from "@/lib/markdown";
import { checkQuality, historyItem, savePost, type Actor } from "@/lib/posts";
import { DIAGRAM_TYPES, ICON_NAMES, PALETTES, diagramUrl, renderDiagram, validSpec, type DiagramSpec } from "@/lib/diagram";
import type { ImageCandidate, PostImage, PostImages, PostRow } from "@/lib/db/types";

/**
 * Blog images, free only, and never off-topic.
 *
 * 1. Plan (one Gemini call): a featured image plus 3-5 in-body images (about one per 400 words), each
 *    placed under the H2 it illustrates. Processes, architectures, steps and comparisons become diagrams;
 *    real-world scenes become photos. Every spot gets what it must show, alt text, a caption and a file name.
 * 2. Source: diagrams are drawn by the app from the section's own text (lib/diagram.ts: 10 Napkin-style
 *    layouts with icons; one Gemini call each). Photos come from Unsplash and Pixabay (free APIs, commercial
 *    use allowed; chosen Pixabay photos are copied to Supabase storage).
 *    Every blog gets its own visuals: no photo another blog shows, a colour set unlike the last diagrams,
 *    and a layout not used recently when several fit equally well (see recentVisuals).
 * 3. Relevance gate: Gemini looks at every candidate photo and scores it against what the spot must show.
 *    Only a clear match (8/10+) is used. If none passes, it tries one better search; if that fails too,
 *    the spot stays empty with a note for the writer. An irrelevant image is never inserted.
 */

const MIN_SCORE = 8;
const MAX_DIAGRAMS = 1;
const SKIP_SECTION = /\b(faq|frequently asked|conclusion|final thoughts|wrapping up|summary|next steps?|get started|contact|talk to|let'?s talk|key takeaways|quick answer|tl;?dr|introduction|intro)\b/i;
/** Sections that explain something a diagram shows better than a photo. */
const PROCESS = /\b(steps?|process|how to|framework|architecture|pipeline|workflow|migrat\w*|roadmap|phases?|stages?|lifecycle|vs\.?|versus|compar\w*|approach(es)?|strateg(y|ies)|layers?|flow|integration|stack|benefits?|features?|use cases?|components?|types of|levels?|maturity|timeline|cycle|loop|pros|cons|advantages|challenges|factors|pillars|principles)\b/i;

/* ------------------------------ every blog its own visuals ------------------------------ */

/**
 * What other blogs already show. Photos used in any published post, or in any post from the last 90 days,
 * are never used again. The layouts and colour sets of the 10 most recent diagrams steer the next one:
 * the best-fitting layout still wins, variety only decides between layouts that fit about equally well.
 */
export type Visuals = { used: Set<string>; layouts: string[]; palettes: number[] };

async function recentVisuals(postId: string): Promise<Visuals> {
  const since = Date.now() - 90 * 86400000;
  const posts = (await store().list<PostRow>("posts", { order: ["created_at", "desc"], limit: 400 }))
    .filter((p) => p.id !== postId && p.status !== "archived" && p.images?.items?.length)
    .sort((a, b) => Date.parse(b.images!.at || b.created_at) - Date.parse(a.images!.at || a.created_at));
  const v: Visuals = { used: new Set(), layouts: [], palettes: [] };
  for (const p of posts) {
    const items = p.images!.items;
    if (p.status === "published" || Date.parse(p.images!.at || p.created_at) >= since) {
      for (const i of items) if (i.status === "ready" && i.photoId) v.used.add(i.photoId);
    }
    const d = items.find((i) => i.kind === "diagram" && i.status === "ready" && i.diagram);
    if (!d || v.layouts.length >= 10) continue;
    try {
      const s = JSON.parse(d.diagram!) as { type?: unknown; palette?: unknown };
      if (typeof s.type !== "string") continue;
      v.layouts.push(s.type);
      v.palettes.push(typeof s.palette === "number" ? s.palette : 0);
    } catch {
      /* an old or broken spec: skip it */
    }
  }
  return v;
}

/** The blog's colour set: not one of the 3 most recent diagrams' sets, and the same each time for the same post. */
function pickPalette(postId: string, recent: number[]): number {
  let h = 0;
  for (const ch of postId) h = (h * 31 + ch.charCodeAt(0)) >>> 0;
  const avoid = new Set(recent.slice(0, 3));
  for (let k = 0; k < PALETTES; k++) {
    const p = (h + k) % PALETTES;
    if (!avoid.has(p)) return p;
  }
  return h % PALETTES;
}

/** What the AI is told about recent layouts, and the one layout it should not use a third time in a row. */
function layoutAdvice(v: Visuals): { text: string; avoid?: string } {
  if (!v.layouts.length) return { text: "Pick the layout that fits this section best." };
  const avoid = v.layouts.length >= 2 && v.layouts[0] === v.layouts[1] ? v.layouts[0] : undefined;
  return {
    avoid,
    text: [
      `Layouts used by the most recent blogs' diagrams (newest first): ${v.layouts.join(", ")}.`,
      "Pick the layout that fits this section best. When two or more layouts fit about equally well, pick one that was not used recently, so every blog looks different.",
      avoid ? `Do not use "${avoid}" (the last two blogs used it) unless the section can only be shown that way.` : "",
    ]
      .filter(Boolean)
      .join(" "),
  };
}

/** Google's free models are often briefly overloaded (503/504): wait a few seconds and try again. */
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

/* ------------------------------ plan ------------------------------ */

type PlanSlot = { after_index?: number; kind: "photo" | "diagram"; brief: string; query: string; keyword?: string; alt: string; caption: string; filename: string };

type Section = { index: number; title: string; text: string; full: string; hasTable: boolean };

function sections(md: string): Section[] {
  const out: Section[] = [];
  const parts = (md ?? "").split(/^##\s+/m).slice(1);
  parts.forEach((part, i) => {
    const [title, ...rest] = part.split("\n");
    const full = plainText(rest.join("\n"));
    // A section that already shows a markdown table needs no diagram of the same thing.
    const hasTable = rest.some((l) => /^\s*\|.*\|\s*$/.test(l));
    out.push({ index: i + 1, title: title.trim(), text: full.slice(0, 420), full: full.slice(0, 1800), hasTable });
  });
  return out;
}

export function inlineTarget(words: number): number {
  return Math.max(2, Math.min(5, Math.round(words / 400)));
}

async function planImages(post: PostRow): Promise<{ featured: PlanSlot; inline: PlanSlot[] }> {
  const md = post.draft_md ?? "";
  const secs = sections(md);
  const usable = secs.filter((s) => !SKIP_SECTION.test(s.title));
  const want = Math.min(inlineTarget(wordCount(md)), usable.length);
  const slot = {
    type: "object",
    properties: {
      after_index: { type: "integer" },
      kind: { type: "string", enum: ["photo", "diagram"] },
      brief: { type: "string" },
      query: { type: "string" },
      keyword: { type: "string" },
      alt: { type: "string" },
      caption: { type: "string" },
      filename: { type: "string" },
    },
    required: ["kind", "brief", "query", "keyword", "alt", "caption", "filename"],
  };
  const focus = post.primary_keyword || post.brief?.primary_keyword || post.topic;
  const secondary = (post.brief?.secondary_keywords ?? []).slice(0, 12);
  const { data } = await generateJson<{ featured: PlanSlot; inline: PlanSlot[] }>({
    purpose: "image",
    temperature: 0.3,
    schema: { type: "object", properties: { featured: slot, inline: { type: "array", items: slot } }, required: ["featured", "inline"] },
    system:
      "You are the photo editor and technical illustrator of DevVibe, a B2B software engineering company. You choose images that help a reader understand the article. Never decorative or generic images (no handshakes, lightbulbs, abstract 'innovation', puzzle pieces or random people at laptops unless the section is about that).",
    prompt: [
      `ARTICLE: "${post.title ?? post.topic}"`,
      `Focus keyword: ${focus}`,
      `Secondary keywords: ${secondary.join(", ") || "-"}`,
      `Sections (number. heading: start of the text; "[has a table]" means it already shows a table, so never a diagram there):\n${secs.map((s) => `${s.index}. ${s.title}${s.hasTable ? " [has a table]" : ""}: ${s.text}`).join("\n")}`,
      `Plan exactly 1 featured image and ${want} in-body images.`,
      "Featured image: kind photo, a real-world scene that shows the article's subject (landscape, no text in the image).",
      `In-body images: one per chosen section (after_index = the section number). Spread them through the article, never two in neighbouring sections when avoidable, never in these sections: ${secs
        .filter((s) => SKIP_SECTION.test(s.title))
        .map((s) => s.index)
        .join(", ") || "none"}.`,
      `kind: diagram when the section explains a process, workflow, architecture, layers, steps, a timeline, a cycle, a migration path, a comparison or pros and cons, or lists benefits, features, use cases or components; otherwise photo. Use 1-${MAX_DIAGRAMS} diagrams when such sections exist (most technical articles have them).`,
      "brief: one concrete sentence saying exactly what must be visible (objects, setting, action; for a diagram: what it shows).",
      "query: 2-4 plain words a stock photo site understands, describing a visible scene (e.g. 'robot arm factory', 'developers code review', 'warehouse barcode scanner'). No brand names, no abstract words. Also give one for diagrams (used if the diagram cannot be drawn).",
      `keyword: the featured image's keyword is the focus keyword "${focus}". For each in-body image, the main keyword of its section's topic: a 2-5 word lowercase phrase people search; use a secondary keyword when one matches the section, otherwise the section's own topic phrase; not the focus keyword unless the section is about it.`,
      "alt: describes the image for a blind reader in max 120 characters and contains its keyword word for word inside a natural sentence (it need not come first). Examples: keyword 'ai agent development' -> 'AI agent development team reviewing an agent workflow on a monitor'; keyword 'build a saas product' -> 'Engineers mapping out how to build a SaaS product on a whiteboard'. Write acronyms in capitals (AI, SaaS, USA). One keyword only, never a list of keywords.",
      "caption: max 90 characters, adds meaning (not a repeat of the alt text).",
      "filename: lowercase words joined by hyphens, keyword first, max 6 words, no extension.",
    ].join("\n\n"),
  });
  return { featured: data.featured, inline: (data.inline ?? []).slice(0, 5) };
}

/* ------------------------------ diagrams (drawn by the app) ------------------------------ */

/** One Gemini call: the section as a Napkin-style infographic (the AI picks the layout and the icons). */
async function writeDiagram(post: PostRow, sec: Section, v: Visuals, keyword?: string): Promise<{ spec: DiagramSpec; brief: string; alt: string; caption: string } | null> {
  const advice = layoutAdvice(v);
  const s = { type: "string" };
  const item = { type: "object", properties: { label: s, detail: s, icon: { type: "string", enum: ICON_NAMES } }, required: ["label"] };
  const side = { type: "object", properties: { label: s, points: { type: "array", items: s } }, required: ["label", "points"] };
  const { data } = await generateJson<Record<string, unknown> & { brief: string; alt: string; caption: string }>({
    purpose: "image",
    temperature: 0.2,
    schema: {
      type: "object",
      properties: {
        type: { type: "string", enum: [...DIAGRAM_TYPES] },
        title: s,
        center: s,
        items: { type: "array", items: item },
        columns: { type: "array", items: s },
        rows: { type: "array", items: { type: "object", properties: { label: s, values: { type: "array", items: s } }, required: ["label", "values"] } },
        tone: { type: "string", enum: ["pros-cons", "before-after", "neutral"] },
        left: side,
        right: side,
        brief: s,
        alt: s,
        caption: s,
      },
      required: ["type", "title", "brief", "alt", "caption"],
    },
    system:
      "You are an information designer making clean infographics (like Napkin AI) for a B2B software company's blog. You turn what a section explains into one clear visual, using only facts from the text.",
    prompt: [
      `Article: "${post.title ?? post.topic}"`,
      `Section: ${sec.title}`,
      `Text: ${sec.full}`,
      "Pick the layout that shows the idea most clearly:",
      "- steps: a process or how-to in order (items: 3-6 steps)",
      "- timeline: phases with a time (weeks, months, years) or a history (items: 3-6; label = the time or phase name)",
      "- cycle: a loop that repeats, e.g. build, measure, learn (items: 3-6; center: the loop's name)",
      "- layers: an architecture or tech stack, top layer first (items: 3-5)",
      "- hub: one central idea with its parts, components or use cases (center: the idea; items: 3-6)",
      "- cards: benefits, features, use cases, risks or factors with no order (items: 3-6)",
      "- funnel: stages that narrow down, widest first, e.g. visitors to leads to clients (items: 3-5)",
      "- pyramid: levels of a hierarchy or maturity model, the peak first and the foundation last (items: 3-5)",
      "- compare: 2-3 options compared on criteria (columns: option names; rows: 3-6 criteria with one short value per column; write Yes or No where it fits)",
      "- split: pros vs cons, before vs after, or two sides (left and right: a label and 2-5 short points; tone: pros-cons, before-after or neutral)",
      advice.text,
      "Give each item the icon from the list that best matches its meaning; leave icon empty if none fits.",
      "Keep the text short, it must fit small cards: labels max 4 words; details, values and points are short phrases of max 8 words (not full sentences); center max 4 words; title max 8 words.",
      `brief: one sentence saying what the diagram shows. alt: max 120 characters, says what the diagram shows${keyword ? ` and contains "${keyword}" word for word inside a natural sentence (acronyms in capitals)` : ""}. caption: max 90 characters.`,
    ].join("\n"),
  });
  let spec = validSpec(data);
  if (!spec) {
    console.error("[images] unusable diagram from the AI:", JSON.stringify(data).slice(0, 600));
    return null;
  }
  // A hub and cards show the same unordered content, so a third hub (or cards) in a row can safely switch.
  if (spec.type === advice.avoid && (spec.type === "hub" || spec.type === "cards")) spec = { ...spec, type: spec.type === "hub" ? "cards" : "hub" };
  spec = { ...spec, palette: pickPalette(post.id, v.palettes) };
  return { spec, brief: data.brief, alt: data.alt, caption: data.caption };
}

async function sourceDiagram(img: PostImage, post: PostRow, sec: Section | undefined, v: Visuals): Promise<PostImage> {
  let failure = !sec ? "section not found" : "";
  let aiError = false;
  let d: Awaited<ReturnType<typeof writeDiagram>> = null;
  // Up to two tries: the AI occasionally returns a diagram with too few clear parts.
  for (let attempt = 0; sec && !d && attempt < 2; attempt++) {
    if ((await checksLeft()) <= 0) {
      failure = "today's image-check limit is used";
      aiError = true;
      break;
    }
    d = await retrying(() => writeDiagram(post, sec, v, img.keyword)).catch((err) => {
      failure = err instanceof Error ? err.message.slice(0, 140) : String(err);
      aiError = true;
      console.error("[images] diagram", failure);
      return null;
    });
    if (failure) break;
  }
  if (!d && !failure) failure = "the AI's diagram did not have enough clear parts";
  if (d) {
    const drawn = renderDiagram(d.spec);
    const src = diagramUrl(d.spec);
    return {
      ...img,
      kind: "diagram",
      diagram: JSON.stringify(d.spec),
      brief: d.brief?.trim() || img.brief,
      // The diagram's own alt text, carrying the section's keyword like every in-body image.
      alt: altWithKeyword(d.alt?.trim() || img.alt, img.keyword),
      caption: d.caption?.trim().slice(0, 120) || img.caption,
      status: "ready",
      retry: undefined,
      src,
      thumb: src,
      width: drawn.width,
      height: drawn.height,
      credit: { name: "SEO Studio diagram", url: "", source: "Diagram" },
      score: 10,
      why: "Drawn from this section's own text.",
    };
  }
  // No diagram could be made: try a matching photo instead (and say why if that fails too).
  const photo = await sourcePhoto({ ...img, kind: "photo" }, post, v);
  return photo.status === "ready"
    ? photo
    : { ...photo, kind: "diagram", retry: photo.retry || aiError || undefined, why: `A diagram fits here, but it could not be made (${failure}). ${photo.why ?? ""}`.trim() };
}

/* ------------------------------ photos (Unsplash + Pixabay) ------------------------------ */

const UTM = "utm_source=devvibe_seo_studio&utm_medium=referral";

type Photo = {
  id: string;
  provider: "Unsplash" | "Pixabay";
  width: number;
  height: number;
  thumb: string;
  full: string;
  page: string;
  author: string;
  authorUrl: string;
  /** The source's own description or tags (helps the relevance check). */
  hint?: string;
  downloadLocation?: string;
};

export function photosEnabled(): boolean {
  return !!(env.unsplashKey || env.pixabayKey);
}

type UnsplashResult = {
  id: string;
  width: number;
  height: number;
  alt_description?: string | null;
  description?: string | null;
  urls: { raw: string; small: string };
  links: { html: string; download_location: string };
  user: { name: string; links: { html: string } };
};

async function searchUnsplash(query: string): Promise<Photo[]> {
  if (!env.unsplashKey) return [];
  return cached(`unsplash:${query.toLowerCase()}`, 24 * 60, async () => {
    const params = new URLSearchParams({ query, per_page: "6", orientation: "landscape", content_filter: "high" });
    const res = await fetch(`https://api.unsplash.com/search/photos?${params}`, {
      headers: { Authorization: `Client-ID ${env.unsplashKey}`, "Accept-Version": "v1" },
      signal: AbortSignal.timeout(20000),
    });
    if (res.status === 403 || res.status === 429) throw new Error("Unsplash's hourly limit is reached");
    if (!res.ok) throw new Error(`Unsplash answered ${res.status}`);
    const data = (await res.json()) as { results?: UnsplashResult[] };
    return (data.results ?? []).map((r) => ({
      id: `unsplash:${r.id}`,
      provider: "Unsplash" as const,
      width: r.width,
      height: r.height,
      thumb: r.urls.small,
      full: r.urls.raw,
      page: r.links.html,
      author: r.user.name,
      authorUrl: r.user.links.html,
      hint: r.alt_description ?? r.description ?? undefined,
      downloadLocation: r.links.download_location,
    }));
  });
}

type PixabayHit = { id: number; pageURL: string; tags: string; webformatURL: string; largeImageURL: string; imageWidth: number; imageHeight: number; user: string; user_id: number };

async function searchPixabay(query: string): Promise<Photo[]> {
  if (!env.pixabayKey) return [];
  // Pixabay asks API users to cache results for 24 hours.
  return cached(`pixabay:${query.toLowerCase()}`, 24 * 60, async () => {
    const params = new URLSearchParams({ key: env.pixabayKey!, q: query.slice(0, 100), image_type: "photo", orientation: "horizontal", per_page: "6", safesearch: "true", min_width: "1200" });
    const res = await fetch(`https://pixabay.com/api/?${params}`, { signal: AbortSignal.timeout(20000) });
    if (res.status === 429) throw new Error("Pixabay's rate limit is reached");
    if (!res.ok) throw new Error(`Pixabay answered ${res.status}`);
    const data = (await res.json()) as { hits?: PixabayHit[] };
    return (data.hits ?? []).map((h) => ({
      id: `pixabay:${h.id}`,
      provider: "Pixabay" as const,
      width: h.imageWidth,
      height: h.imageHeight,
      thumb: h.webformatURL,
      full: h.largeImageURL,
      page: h.pageURL,
      author: h.user,
      authorUrl: `https://pixabay.com/users/${encodeURIComponent(h.user)}-${h.user_id}/`,
      hint: h.tags,
    }));
  });
}

/** Both sources at once; their results are interleaved so the best of each are checked together. */
async function searchPhotos(query: string): Promise<{ photos: Photo[]; problems: string[] }> {
  const problems: string[] = [];
  const keep = (err: unknown) => {
    problems.push(err instanceof Error ? err.message : String(err));
    return [] as Photo[];
  };
  const [u, p] = await Promise.all([searchUnsplash(query).catch(keep), searchPixabay(query).catch(keep)]);
  const photos: Photo[] = [];
  for (let i = 0; i < Math.max(u.length, p.length); i++) {
    if (u[i]) photos.push(u[i]);
    if (p[i]) photos.push(p[i]);
  }
  return { photos: photos.slice(0, 8), problems };
}

function toCandidate(p: Photo, role: PostImage["role"]): Omit<ImageCandidate, "score" | "why"> {
  const featured = role === "featured";
  if (p.provider === "Unsplash") {
    const base = p.full + (p.full.includes("?") ? "&" : "?");
    return {
      src: featured ? `${base}w=1200&h=627&fit=crop&crop=entropy&q=80&fm=jpg` : `${base}w=1200&fit=max&q=80&fm=jpg`,
      thumb: p.thumb,
      width: 1200,
      height: featured ? 627 : Math.round((1200 * p.height) / p.width),
      credit: { name: p.author, url: `${p.authorUrl}?${UTM}`, source: "Unsplash", photoUrl: `${p.page}?${UTM}` },
      photoId: p.id,
      downloadLocation: p.downloadLocation,
    };
  }
  const w = Math.min(1280, p.width);
  return {
    src: p.full,
    thumb: p.thumb,
    width: w,
    height: Math.round((w * p.height) / p.width),
    credit: { name: p.author, url: p.authorUrl, source: "Pixabay", photoUrl: p.page },
    photoId: p.id,
    needsCopy: true,
  };
}

/**
 * What each source asks for when a photo is used: Unsplash counts the download (its API rule), Pixabay
 * images are copied to our Supabase storage because Pixabay does not allow permanent hotlinking.
 */
export async function finalizePhoto(c: Pick<ImageCandidate, "src" | "downloadLocation" | "needsCopy">, postId: string, filename: string): Promise<string> {
  if (c.downloadLocation && env.unsplashKey) {
    void fetch(c.downloadLocation, { headers: { Authorization: `Client-ID ${env.unsplashKey}` }, signal: AbortSignal.timeout(10000) }).catch(() => null);
  }
  if (c.needsCopy) {
    try {
      const res = await fetch(c.src, { signal: AbortSignal.timeout(20000) });
      if (res.ok) {
        const type = (res.headers.get("content-type") ?? "image/jpeg").split(";")[0];
        const url = await storePublicFile(`${postId}/${filename || "image"}-${Date.now().toString(36)}.${type.includes("png") ? "png" : "jpg"}`, Buffer.from(await res.arrayBuffer()), type);
        if (url) return url;
      }
    } catch (err) {
      console.error("[images] copy to storage", err);
    }
  }
  return c.src;
}

async function imageBytes(url: string): Promise<{ mimeType: string; data: string } | null> {
  try {
    const res = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!res.ok) return null;
    const type = (res.headers.get("content-type") ?? "image/jpeg").split(";")[0];
    if (!type.startsWith("image/")) return null;
    return { mimeType: type, data: Buffer.from(await res.arrayBuffer()).toString("base64") };
  } catch {
    return null;
  }
}

async function checksLeft(): Promise<number> {
  const u = await getUsage();
  return env.geminiImageChecksPerDay - (u.image ?? 0);
}

/** Gemini looks at the candidates and scores each against what the spot must show. */
async function judge(slot: Pick<PostImage, "brief" | "role">, post: PostRow, photos: Photo[]): Promise<{ scored: { photo: Photo; score: number; why: string }[]; betterQuery?: string }> {
  const loaded = (await Promise.all(photos.map(async (p) => ({ p, img: await imageBytes(p.thumb) })))).filter((x): x is { p: Photo; img: { mimeType: string; data: string } } => !!x.img);
  if (!loaded.length) return { scored: [] };
  const { data } = await generateJson<{ scores: { index: number; score: number; reason: string }[]; better_query: string }>({
    purpose: "image",
    temperature: 0,
    images: loaded.map((x) => x.img),
    schema: {
      type: "object",
      properties: {
        scores: { type: "array", items: { type: "object", properties: { index: { type: "integer" }, score: { type: "integer" }, reason: { type: "string" } }, required: ["index", "score", "reason"] } },
        better_query: { type: "string" },
      },
      required: ["scores", "better_query"],
    },
    system: "You are a strict photo editor for a B2B technology blog. Irrelevant images damage trust, so you reject anything that does not clearly show what is required.",
    prompt: [
      `Article: "${post.title ?? post.topic}" (keyword: ${post.primary_keyword ?? "-"})`,
      `This ${slot.role === "featured" ? "featured image" : "in-body image"} must show: ${slot.brief}`,
      `There are ${loaded.length} candidate photos, numbered 1 to ${loaded.length} in the order given. The source's own descriptions (may be inaccurate, judge the image itself): ${loaded
        .map((x, i) => `${i + 1}: ${x.p.hint ?? "-"}`)
        .join(" | ")}`,
      "Score each 0-10 for how clearly it shows what is required in the context of this article:",
      "9-10: the required subject is the clear main subject. 8: clearly matches with small differences. 5-7: related but generic or partly off. 0-4: wrong subject, abstract, stock cliché, misleading, or shows unrelated brands/text.",
      "Also give better_query: 2-4 plain words that would find a better matching stock photo.",
    ].join("\n"),
  });
  const scored = (data.scores ?? [])
    .map((s) => ({ photo: loaded[s.index - 1]?.p, score: Math.max(0, Math.min(10, Math.round(s.score))), why: s.reason }))
    .filter((s): s is { photo: Photo; score: number; why: string } => !!s.photo)
    .sort((a, b) => b.score - a.score);
  return { scored, betterQuery: data.better_query?.trim() || undefined };
}

/** Finds a relevant photo for one spot (or leaves it missing with the reason). */
async function sourcePhoto(img: PostImage, post: PostRow, v: Visuals): Promise<PostImage> {
  if (!photosEnabled()) return { ...img, status: "missing", why: "No photo key yet (UNSPLASH_ACCESS_KEY or PIXABAY_API_KEY), so a person adds this photo." };
  let query = img.query;
  const problems = new Set<string>();
  let judged = false;
  for (let attempt = 0; attempt < 2; attempt++) {
    if ((await checksLeft()) <= 0) return { ...img, status: "missing", retry: true, why: "Today's image-check limit is used. The next scheduler run tries this spot again." };
    const found = await searchPhotos(query);
    found.problems.forEach((p) => problems.add(p));
    // Never a photo this post or another blog already shows.
    const photos = found.photos.filter((p) => !v.used.has(p.id));
    if (!photos.length) {
      // Nothing found: one more try with a shorter, broader phrase.
      const shorter = query.split(/\s+/).slice(0, 2).join(" ");
      if (attempt === 0 && shorter !== query) {
        query = shorter;
        continue;
      }
      break;
    }
    const { scored, betterQuery } = await retrying(() => judge(img, post, photos));
    judged = true;
    const passing = scored.filter((s) => s.score >= MIN_SCORE);
    if (passing.length) {
      const [best, ...others] = passing;
      v.used.add(best.photo.id);
      const c = toCandidate(best.photo, img.role);
      const src = await finalizePhoto(c, post.id, img.filename);
      return {
        ...img,
        query,
        status: "ready",
        retry: undefined,
        src,
        thumb: c.needsCopy ? src : c.thumb,
        width: c.width,
        height: c.height,
        credit: c.credit,
        photoId: c.photoId,
        score: best.score,
        why: best.why,
        alternatives: others.slice(0, 4).map((o) => ({ ...toCandidate(o.photo, img.role), score: o.score, why: o.why })),
      };
    }
    if (!betterQuery || betterQuery.toLowerCase() === query.toLowerCase()) break;
    query = betterQuery;
  }
  const extra = problems.size ? ` (${[...problems].join("; ")})` : "";
  // Photo sites failing (e.g. their hourly limit) is not "nothing matched": try again next run.
  return { ...img, query, status: "missing", retry: !judged && problems.size ? true : undefined, why: `No stock photo clearly matched what this spot must show, so it was left for a person; no off-topic image is used${extra}.` };
}

/* ------------------------------ public ------------------------------ */

/**
 * A section's main keyword when the AI gave none: a secondary keyword found in its heading (or else its text),
 * otherwise the heading's own topic words ("How to Evaluate a Robotics Software Company" → "evaluate a robotics software").
 */
export function sectionKeyword(sec: { title: string; text?: string } | undefined, secondary: string[]): string {
  if (!sec) return "";
  const n = (s: string) => ` ${s.toLowerCase().replace(/[^a-z0-9]+/g, " ").trim()} `;
  const title = n(sec.title);
  const body = n(sec.text ?? "");
  const found = secondary.find((k) => n(k).trim() && title.includes(n(k))) ?? secondary.find((k) => n(k).trim() && body.includes(n(k)));
  if (found) return found.toLowerCase().trim();
  const words = sec.title
    .toLowerCase()
    .replace(/[:?!.].*$/, "")
    .replace(/^((how to|how do you|what is|what are|why|when|where|which|the|a|an|\d+[.)]?|20\d\d)\s+)+/g, "")
    .replace(/\s+(in|for)\s+20\d\d$/, "")
    .split(/\s+/)
    .slice(0, 5);
  // Never end on a joining word ("…when outsourcing saas and" → "…when outsourcing saas").
  while (words.length > 2 && /^(and|or|when|for|to|with|in|of|the|a|an|on|vs|your|our)$/.test(words[words.length - 1])) words.pop();
  return words.join(" ").trim();
}

/** Alt keyword of a spot: the focus keyword for the featured image, the section's main keyword for the others. */
function spotKeyword(role: PostImage["role"], focus: string, aiKeyword: string | undefined, sec: Section | undefined, secondary: string[]): string {
  const k = role === "featured" ? focus : aiKeyword?.trim() || sectionKeyword(sec, secondary);
  return k.toLowerCase().replace(/\s+/g, " ").trim().slice(0, 60);
}

function toImage(p: PlanSlot, role: PostImage["role"], id: string, secs: Section[], keyword: string, secondary: string[]): PostImage {
  const sec = role === "inline" ? secs.find((s) => s.index === p.after_index) : undefined;
  const kw = spotKeyword(role, keyword, p.keyword, sec, secondary);
  return {
    id,
    role,
    kind: role === "inline" && p.kind === "diagram" ? "diagram" : "photo",
    after: sec?.title,
    afterIndex: sec?.index,
    brief: p.brief.trim(),
    query: p.query.trim(),
    alt: altWithKeyword(p.alt, kw),
    ...(kw ? { keyword: kw } : {}),
    caption: p.caption?.trim().slice(0, 120) || undefined,
    filename: slugify(p.filename || `${keyword} ${id}`).slice(0, 60) || id,
    status: "missing",
  };
}

/** One spot: a diagram or a photo. An AI error or a limit leaves it missing, marked to try again. */
async function sourceSpot(img: PostImage, post: PostRow, secs: Section[], v: Visuals): Promise<PostImage> {
  try {
    const sec = secs.find((s) => s.index === img.afterIndex);
    return img.kind === "diagram" ? await sourceDiagram(img, post, sec, v) : await sourcePhoto(img, post, v);
  } catch (err) {
    return { ...img, status: "missing", retry: true, why: err instanceof Error ? err.message.slice(0, 160) : String(err) };
  }
}

/**
 * Scheduler: a post with no images gets them; a post whose spots were left empty only because of a limit
 * or a busy model gets just those spots again (no new plan, so few AI calls). Spots where nothing matched stay for a person.
 */
export async function fillImages(post: PostRow, actor: Actor): Promise<{ post: PostRow; ready: number; missing: number; filled: number }> {
  if (!post.images) {
    const r = await applyImages(post, actor);
    return { ...r, filled: r.ready };
  }
  if (!post.draft_md) throw new Error("Write the draft first.");
  const secs = sections(post.draft_md);
  const v = await recentVisuals(post.id);
  for (const i of post.images.items) if (i.photoId) v.used.add(i.photoId);
  const items: PostImage[] = [];
  let filled = 0;
  for (const img of post.images.items) {
    if (img.status !== "missing" || !img.retry) {
      items.push(img);
      continue;
    }
    const next = await sourceSpot(img, post, secs, v);
    if (next.status === "ready") filled++;
    items.push(next);
  }
  const ready = items.filter((i) => i.status === "ready").length;
  if (!filled) return { post, ready, missing: items.length - ready, filled };
  const next = await savePost(post.id, {
    images: { ...post.images, items, at: new Date().toISOString() },
    history: [...post.history.slice(-60), historyItem(actor, "Images filled in", `${filled} empty spot(s) filled on the next run`)],
  });
  return { post: await savePost(post.id, { quality: await checkQuality(next) }), ready, missing: items.length - ready, filled };
}

/** Posts that still need images from the scheduler (no images yet, or spots to try again). */
export function needsImages(post: PostRow): boolean {
  if (!post.draft_md) return false;
  return !post.images || post.images.items.some((i) => i.status === "missing" && i.retry);
}

/** Plans and finds every image for a post (featured + in-body) and saves them. */
export async function applyImages(post: PostRow, actor: Actor): Promise<{ post: PostRow; ready: number; missing: number }> {
  if (!post.draft_md) throw new Error("Write the draft first.");
  if (!env.geminiKey) throw new Error("Images need the Gemini key (to plan them and check that photos are relevant).");
  if ((await checksLeft()) < 2) throw new Error("Today's image-check limit is used. Try again tomorrow (or raise GEMINI_IMAGE_CHECKS_PER_DAY).");
  const secs = sections(post.draft_md);
  const plan = await retrying(() => planImages(post));
  const keyword = post.primary_keyword || post.brief?.primary_keyword || post.topic;
  const secondary = post.brief?.secondary_keywords ?? [];
  const seen = new Set<number>();
  const inlinePlan = plan.inline.filter((p) => {
    const sec = secs.find((s) => s.index === p.after_index);
    if (!sec || SKIP_SECTION.test(sec.title) || seen.has(sec.index)) return false;
    seen.add(sec.index);
    return true;
  });
  const planned = [toImage(plan.featured, "featured", "featured", secs, keyword, secondary), ...inlinePlan.map((p, i) => toImage(p, "inline", `img-${i + 1}`, secs, keyword, secondary))];

  // At most 1 diagram (saves AI calls); and technical posts get one: if the plan has none, the in-body spot
  // whose section explains a process, steps, an architecture or a comparison becomes a diagram.
  for (const p of planned) if (p.kind === "diagram" && secs.find((s) => s.index === p.afterIndex)?.hasTable) p.kind = "photo";
  planned.filter((p) => p.kind === "diagram").slice(MAX_DIAGRAMS).forEach((p) => (p.kind = "photo"));
  if (!planned.some((p) => p.kind === "diagram")) {
    const spot = planned.find((p) => {
      const sec = secs.find((s) => s.index === p.afterIndex);
      return p.role === "inline" && sec && !sec.hasTable && (PROCESS.test(sec.title) || PROCESS.test(sec.text));
    });
    if (spot) spot.kind = "diagram";
  }

  const v = await recentVisuals(post.id);
  const items: PostImage[] = [];
  for (const img of planned) items.push(await sourceSpot(img, post, secs, v));
  const ready = items.filter((i) => i.status === "ready").length;
  const images: PostImages = { items, at: new Date().toISOString(), note: photosEnabled() ? undefined : "Add UNSPLASH_ACCESS_KEY or PIXABAY_API_KEY for photos; diagrams work without them." };
  const next = await savePost(post.id, {
    images,
    history: [...post.history.slice(-60), historyItem(actor, "Images chosen", `${ready} added, ${items.length - ready} left for a person`)],
  });
  const quality = await checkQuality(next);
  return { post: await savePost(post.id, { quality }), ready, missing: items.length - ready };
}

/**
 * Next photo that also passed the relevance check (Pixabay photos are copied to storage when chosen).
 * Photos that another spot of this post or another blog now shows are skipped.
 */
export async function swapImage(post: PostRow, id: string): Promise<PostImages> {
  const images = post.images!;
  const taken = (await recentVisuals(post.id)).used;
  for (const i of images.items) if (i.id !== id && i.photoId) taken.add(i.photoId);
  const items = await Promise.all(
    images.items.map(async (img) => {
      if (img.id !== id || !img.alternatives?.length || !img.src) return img;
      const k = img.alternatives.findIndex((a) => !a.photoId || !taken.has(a.photoId));
      if (k < 0) throw new Error("The other matching photos are already used in other blogs. Find images again, or use your own image.");
      const next = img.alternatives[k];
      const rest = img.alternatives.filter((_, j) => j !== k);
      const src = await finalizePhoto(next, post.id, img.filename);
      const current: ImageCandidate = { src: img.src, thumb: img.thumb ?? img.src, width: img.width ?? 0, height: img.height ?? 0, credit: img.credit!, score: img.score ?? 0, why: img.why ?? "", photoId: img.photoId };
      return {
        ...img,
        src,
        thumb: next.needsCopy ? src : next.thumb,
        width: next.width,
        height: next.height,
        credit: next.credit,
        photoId: next.photoId,
        score: next.score,
        why: next.why,
        alternatives: [...rest, current],
      };
    }),
  );
  return { ...images, items };
}

/* ------------------------------ alt text keywords ------------------------------ */

/**
 * Puts the right keyword into every image's alt text, for images chosen before this rule or edited since:
 * the featured image gets the focus keyword, each in-body image its section's main keyword. No AI calls.
 */
export function keywordAlts(post: PostRow): { images: PostImages; changed: number } | null {
  if (!post.images) return null;
  const focus = (post.primary_keyword || post.brief?.primary_keyword || post.topic).toLowerCase().trim();
  const secondary = post.brief?.secondary_keywords ?? [];
  const secs = sections(post.draft_md ?? "");
  let changed = 0;
  const items = post.images.items.map((img) => {
    const sec = img.role === "inline" ? (secs.find((s) => s.title === img.after) ?? secs.find((s) => s.index === img.afterIndex)) : undefined;
    const kw = img.role === "featured" ? focus : img.keyword || spotKeyword("inline", focus, undefined, sec, secondary);
    const alt = altWithKeyword(img.alt, kw);
    if (alt !== img.alt) changed++;
    return { ...img, alt, ...(kw ? { keyword: kw } : {}) };
  });
  return { images: { ...post.images, items }, changed };
}

/** Image hosts the download route may fetch from (no other URLs). */
export function allowedImageUrl(url: string): boolean {
  try {
    const u = new URL(url);
    const storage = env.supabaseUrl ? new URL(env.supabaseUrl).hostname : "";
    return u.protocol === "https:" && (["images.unsplash.com", "pixabay.com", "cdn.pixabay.com"].includes(u.hostname) || (!!storage && u.hostname === storage));
  } catch {
    return false;
  }
}
