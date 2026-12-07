/**
 * Blog diagrams drawn by the app itself (SVG, DevVibe colours): no outside service, always available.
 * Three shapes cover most technical posts:
 *   steps   - a process, workflow or migration path (3-6 numbered steps with arrows)
 *   layers  - an architecture or stack (3-5 layers, top to bottom)
 *   compare - an "X vs Y" comparison (2-3 options × 3-5 criteria)
 * The spec travels in the image URL (/api/diagram/<spec>.svg), so a diagram never needs storage.
 */

export type DiagramSpec =
  | { type: "steps"; title?: string; items: { label: string; detail?: string }[] }
  | { type: "layers"; title?: string; items: { label: string; detail?: string }[] }
  | { type: "compare"; title?: string; columns: string[]; rows: { label: string; values: string[] }[] };

const W = 1200;
const ACCENT = "#4b50cc";
const INK = "#16161d";
const MUTED = "#5a5c70";
const SOFT = "#ececfb";
const LINE = "#d9d9e6";
const FONT = "'Segoe UI', Inter, Arial, Helvetica, sans-serif";
/** Indigo steps from light to dark for stacked layers (ordered, one hue). */
const LAYER_FILLS = ["#e4e5fb", "#cfd1f7", "#b3b6f1", "#9095e6", "#6c71d9"];

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
const clip = (s: string | undefined, n: number) => (s ?? "").replace(/\s+/g, " ").trim().slice(0, n);

/** Splits text into lines of at most `max` characters (by words), at most `lines` lines. */
function wrap(text: string, max: number, lines: number): string[] {
  const out: string[] = [];
  let cur = "";
  for (const word of text.split(" ").filter(Boolean)) {
    if ((cur + " " + word).trim().length > max && cur) {
      out.push(cur);
      cur = word;
    } else cur = (cur + " " + word).trim();
  }
  if (cur) out.push(cur);
  if (out.length > lines) {
    const kept = out.slice(0, lines);
    kept[lines - 1] = kept[lines - 1].replace(/\s*\S*$/, "") + "…";
    return kept;
  }
  return out;
}

function textLines(lines: string[], x: number, y: number, size: number, opts: { weight?: number; fill?: string; anchor?: "start" | "middle" | "end"; gap?: number } = {}): string {
  const gap = opts.gap ?? Math.round(size * 1.3);
  return lines
    .map((l, i) => `<text x="${x}" y="${y + i * gap}" font-family="${FONT}" font-size="${size}" font-weight="${opts.weight ?? 400}" fill="${opts.fill ?? INK}" text-anchor="${opts.anchor ?? "middle"}">${esc(l)}</text>`)
    .join("");
}

function frame(inner: string, height: number, title?: string): string {
  const head = title ? textLines(wrap(clip(title, 90), 70, 1), 48, 58, 26, { weight: 700, anchor: "start" }) : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${height}" viewBox="0 0 ${W} ${height}" role="img">
<rect width="${W}" height="${height}" fill="#ffffff"/>
<rect x="1" y="1" width="${W - 2}" height="${height - 2}" rx="18" fill="none" stroke="${LINE}" stroke-width="2"/>
${head}${inner}
<text x="${W - 40}" y="${height - 22}" font-family="${FONT}" font-size="15" fill="#9a9cb0" text-anchor="end">devvibe.com</text>
</svg>`;
}

function steps(spec: Extract<DiagramSpec, { type: "steps" }>): { svg: string; height: number } {
  const items = spec.items.slice(0, 6);
  const top = spec.title ? 96 : 48;
  const n = items.length;
  const gap = 46;
  const bw = (W - 96 - gap * (n - 1)) / n;
  const chars = Math.max(10, Math.floor(bw / 12.5));
  const labels = items.map((it) => wrap(clip(it.label, 60), Math.max(8, Math.floor(bw / 15.5)), 3));
  const details = items.map((it) => wrap(clip(it.detail, 120), chars, 4));
  const bh = 100 + Math.max(...labels.map((l) => l.length)) * 33 + Math.max(0, ...details.map((d) => d.length)) * 28;
  let inner = "";
  items.forEach((_, i) => {
    const x = 48 + i * (bw + gap);
    const cx = x + bw / 2;
    inner += `<rect x="${x}" y="${top}" width="${bw}" height="${bh}" rx="16" fill="${SOFT}" stroke="${LINE}" stroke-width="1.5"/>`;
    inner += `<circle cx="${cx}" cy="${top + 42}" r="22" fill="${ACCENT}"/>`;
    inner += textLines([String(i + 1)], cx, top + 50, 22, { weight: 700, fill: "#ffffff" });
    inner += textLines(labels[i], cx, top + 100, 26, { weight: 700, gap: 33 });
    inner += textLines(details[i], cx, top + 108 + labels[i].length * 33, 21, { fill: MUTED, gap: 28 });
    if (i < n - 1) {
      const ax = x + bw + 8;
      const ay = top + bh / 2;
      inner += `<path d="M${ax} ${ay} H${ax + gap - 18}" stroke="${ACCENT}" stroke-width="3" fill="none"/><path d="M${ax + gap - 18} ${ay - 8} L${ax + gap - 6} ${ay} L${ax + gap - 18} ${ay + 8} Z" fill="${ACCENT}"/>`;
    }
  });
  const height = top + bh + 64;
  return { svg: frame(inner, height, spec.title), height };
}

function layers(spec: Extract<DiagramSpec, { type: "layers" }>): { svg: string; height: number } {
  const items = spec.items.slice(0, 5);
  const top = spec.title ? 96 : 48;
  const lh = 92;
  const gap = 14;
  let inner = "";
  items.forEach((it, i) => {
    const y = top + i * (lh + gap);
    const fill = LAYER_FILLS[Math.min(i, LAYER_FILLS.length - 1)];
    const dark = i >= 3;
    inner += `<rect x="48" y="${y}" width="${W - 96}" height="${lh}" rx="14" fill="${fill}"/>`;
    inner += textLines(wrap(clip(it.label, 50), 26, 1), 80, y + lh / 2 + 9, 25, { weight: 700, anchor: "start", fill: dark ? "#ffffff" : INK });
    inner += textLines(wrap(clip(it.detail, 140), 48, 2), W - 80, y + (it.detail && it.detail.length > 48 ? lh / 2 - 5 : lh / 2 + 8), 21, { anchor: "end", fill: dark ? "#f2f2ff" : MUTED, gap: 27 });
  });
  const height = top + items.length * (lh + gap) - gap + 64;
  return { svg: frame(inner, height, spec.title), height };
}

function compare(spec: Extract<DiagramSpec, { type: "compare" }>): { svg: string; height: number } {
  const cols = spec.columns.slice(0, 3);
  const rows = spec.rows.slice(0, 6);
  const top = spec.title ? 96 : 48;
  const labelW = 300;
  const cw = (W - 96 - labelW) / cols.length;
  const headH = 70;
  const rh = 86;
  let inner = `<rect x="48" y="${top}" width="${W - 96}" height="${headH}" rx="14" fill="${ACCENT}"/>`;
  cols.forEach((c, j) => {
    inner += textLines(wrap(clip(c, 40), Math.floor(cw / 13), 1), 48 + labelW + cw * j + cw / 2, top + headH / 2 + 9, 24, { weight: 700, fill: "#ffffff" });
  });
  rows.forEach((r, i) => {
    const y = top + headH + i * rh;
    if (i % 2 === 0) inner += `<rect x="48" y="${y}" width="${W - 96}" height="${rh}" fill="${SOFT}"/>`;
    inner += textLines(wrap(clip(r.label, 50), 22, 2), 72, y + (clip(r.label, 50).length > 22 ? rh / 2 - 5 : rh / 2 + 8), 23, { weight: 700, anchor: "start", gap: 27 });
    cols.forEach((_, j) => {
      const v = clip(r.values[j], 60);
      const lines = wrap(v, Math.floor(cw / 12.5), 2);
      inner += textLines(lines, 48 + labelW + cw * j + cw / 2, y + (lines.length > 1 ? rh / 2 - 5 : rh / 2 + 8), 22, { fill: INK, gap: 27 });
    });
    inner += `<line x1="48" x2="${W - 48}" y1="${y + rh}" y2="${y + rh}" stroke="${LINE}" stroke-width="1"/>`;
  });
  const height = top + headH + rows.length * rh + 64;
  return { svg: frame(inner, height, spec.title), height };
}

/** Checks and trims a spec from the AI; null when it cannot be drawn well. */
export function validSpec(raw: unknown): DiagramSpec | null {
  const s = raw as Partial<DiagramSpec> & { items?: { label?: string; detail?: string }[]; columns?: string[]; rows?: { label?: string; values?: string[] }[] };
  if (!s || typeof s !== "object") return null;
  const title = clip(s.title, 90) || undefined;
  // The AI sometimes mixes the formats: steps/layers sent as rows, or a comparison without columns.
  const asItems = (s.items?.length ? s.items : (s.rows ?? []).map((r) => ({ label: r?.label, detail: (r?.values ?? []).filter(Boolean).join(" · ") }))) as { label?: string; detail?: string }[];
  if ((s.type === "steps" || s.type === "layers") && (s.items?.length ?? 0) < 3 && asItems.length >= 3) return validSpec({ type: s.type, title, items: asItems });
  if (s.type === "compare" && (s.columns?.length ?? 0) < 2 && asItems.length >= 3) return validSpec({ type: "steps", title, items: asItems });
  if (s.type === "steps" || s.type === "layers") {
    const max = s.type === "steps" ? 6 : 5;
    const items = (s.items ?? [])
      .map((i) => (typeof i === "string" ? { label: clip(i, 60) } : { label: clip(i?.label, 60), detail: clip(i?.detail, 120) || undefined }))
      .filter((i) => i.label)
      .slice(0, max);
    return items.length >= 3 ? { type: s.type, title, items } : null;
  }
  if (s.type === "compare") {
    const columns = (s.columns ?? []).map((c) => clip(c, 40)).filter(Boolean).slice(0, 3);
    const rows = (s.rows ?? [])
      .map((r) => ({ label: clip(r?.label, 50), values: columns.map((_, j) => clip(r?.values?.[j], 60)) }))
      .filter((r) => r.label && r.values.some(Boolean))
      .slice(0, 6);
    return columns.length >= 2 && rows.length >= 3 ? { type: "compare", title, columns, rows } : null;
  }
  return null;
}

export function renderDiagram(spec: DiagramSpec): { svg: string; width: number; height: number } {
  const r = spec.type === "steps" ? steps(spec) : spec.type === "layers" ? layers(spec) : compare(spec);
  return { svg: r.svg, width: W, height: r.height };
}

export function encodeSpec(spec: DiagramSpec): string {
  return Buffer.from(JSON.stringify(spec), "utf8").toString("base64url");
}

export function decodeSpec(code: string): DiagramSpec | null {
  try {
    return validSpec(JSON.parse(Buffer.from(code, "base64url").toString("utf8")));
  } catch {
    return null;
  }
}

/** Relative URL of a diagram image (served by app/api/diagram/[spec]/route.ts). */
export function diagramUrl(spec: DiagramSpec): string {
  return `/api/diagram/${encodeSpec(spec)}`;
}
