import {
  Activity,
  ArrowRight,
  Award,
  Blocks,
  Bot,
  Brain,
  Bug,
  Building2,
  Calendar,
  ChartColumn,
  Check,
  CircleCheck,
  CircleDollarSign,
  ClipboardList,
  Clock,
  Cloud,
  Code,
  Cpu,
  Database,
  Eye,
  Factory,
  FileText,
  FlaskConical,
  Gauge,
  GitBranch,
  Globe,
  GraduationCap,
  Handshake,
  Headset,
  HeartPulse,
  KeyRound,
  Landmark,
  Layers,
  Leaf,
  Lightbulb,
  Lock,
  Mail,
  MessageSquare,
  Microchip,
  Monitor,
  Network,
  Package,
  Plug,
  Puzzle,
  Radio,
  RefreshCw,
  Rocket,
  Route,
  Scale,
  Search,
  Server,
  Settings,
  ShieldCheck,
  ShoppingCart,
  Smartphone,
  Sparkles,
  Target,
  Terminal,
  TrendingUp,
  TriangleAlert,
  Truck,
  User,
  Users,
  Wallet,
  Wifi,
  Workflow,
  Wrench,
  X,
  Zap,
  type IconNode,
} from "lucide";

/**
 * Blog diagrams drawn by the app itself: Napkin-style infographics (SVG, DevVibe colours), with no outside
 * service, no watermark and no cost. Ten layouts; the AI picks the one that fits the section:
 *   steps    - a process or how-to in order (3-6; side by side, or a list when there are 5+)
 *   timeline - phases over time (3-6)
 *   cycle    - a loop that repeats (3-6 around a ring)
 *   layers   - an architecture or stack, top to bottom (3-5)
 *   hub      - one central idea and its parts (3-6 around a centre)
 *   cards    - benefits, features, use cases or risks with no order (3-6)
 *   funnel   - stages that narrow down (3-5)
 *   pyramid  - levels of a hierarchy or maturity model, peak first (3-5)
 *   compare  - 2-3 options × 3-6 criteria (a table; Yes/No become ticks and crosses)
 *   split    - pros vs cons, before vs after, or two sides
 * Items can carry an icon from a fixed set (Lucide, ISC licence). The spec travels in the image URL
 * (/api/diagram/<spec>), so a diagram never needs storage. Old specs (steps, layers, compare) still work.
 */

/* ------------------------------ icons ------------------------------ */

/** Icons the AI may choose (by meaning). */
export const ICONS = {
  ai: Brain,
  bot: Bot,
  chip: Cpu,
  microchip: Microchip,
  database: Database,
  cloud: Cloud,
  server: Server,
  code: Code,
  terminal: Terminal,
  api: Plug,
  integration: Puzzle,
  network: Network,
  blocks: Blocks,
  package: Package,
  layers: Layers,
  workflow: Workflow,
  branch: GitBranch,
  security: ShieldCheck,
  lock: Lock,
  key: KeyRound,
  user: User,
  team: Users,
  support: Headset,
  partner: Handshake,
  chart: ChartColumn,
  growth: TrendingUp,
  performance: Gauge,
  monitoring: Activity,
  screen: Monitor,
  mobile: Smartphone,
  web: Globe,
  iot: Wifi,
  sensor: Radio,
  factory: Factory,
  logistics: Truck,
  retail: ShoppingCart,
  health: HeartPulse,
  finance: Landmark,
  money: CircleDollarSign,
  wallet: Wallet,
  enterprise: Building2,
  launch: Rocket,
  settings: Settings,
  tools: Wrench,
  search: Search,
  visibility: Eye,
  risk: TriangleAlert,
  done: CircleCheck,
  time: Clock,
  calendar: Calendar,
  goal: Target,
  idea: Lightbulb,
  chat: MessageSquare,
  document: FileText,
  mail: Mail,
  loop: RefreshCw,
  balance: Scale,
  learning: GraduationCap,
  route: Route,
  testing: FlaskConical,
  bug: Bug,
  magic: Sparkles,
  speed: Zap,
  checklist: ClipboardList,
  quality: Award,
  green: Leaf,
} satisfies Record<string, IconNode>;

export type IconName = keyof typeof ICONS;
export const ICON_NAMES = Object.keys(ICONS) as IconName[];
const isIcon = (v: unknown): v is IconName => typeof v === "string" && v in ICONS;

/* ------------------------------ spec ------------------------------ */

export type DiagramItem = { label: string; detail?: string; icon?: IconName };
export type ListType = "steps" | "timeline" | "cycle" | "layers" | "hub" | "cards" | "funnel" | "pyramid";
/** palette: 0-5, which colour of the set leads (set per blog so diagrams look different; 0 = DevVibe indigo). */
export type ListSpec = { type: ListType; title?: string; center?: string; items: DiagramItem[]; palette?: number };
export type CompareSpec = { type: "compare"; title?: string; columns: string[]; rows: { label: string; values: string[] }[]; palette?: number };
export type SplitSpec = { type: "split"; title?: string; tone?: "pros-cons" | "before-after" | "neutral"; left: { label: string; points: string[] }; right: { label: string; points: string[] }; palette?: number };
export type DiagramSpec = ListSpec | CompareSpec | SplitSpec;

export const LIST_MAX: Record<ListType, number> = { steps: 6, timeline: 6, cycle: 6, layers: 5, hub: 6, cards: 6, funnel: 5, pyramid: 5 };
export const DIAGRAM_TYPES = [...(Object.keys(LIST_MAX) as ListType[]), "compare", "split"] as const;

/* ------------------------------ drawing helpers ------------------------------ */

const W = 1200;
const INK = "#16161d";
const MUTED = "#5a5c70";
const LINE = "#d9d9e6";
const FONT = "'Segoe UI', Inter, Arial, Helvetica, sans-serif";

type Hue = { c: string; soft: string };
/** Strong colour (icons, badges, white text on it: 4.5:1 or better) and its soft tint (card backgrounds). */
const HUES: Hue[] = [
  { c: "#4b50cc", soft: "#ececfb" }, // indigo (DevVibe)
  { c: "#0b7f81", soft: "#e0f2f2" }, // teal
  { c: "#a86400", soft: "#fbefdb" }, // amber
  { c: "#b8335f", soft: "#fbe6ee" }, // rose
  { c: "#23689f", soft: "#e2eef8" }, // blue
  { c: "#6d3fc0", soft: "#efe8fb" }, // violet
];
export const PALETTES = HUES.length;

/** `hex` mixed with white: share 0 = white, 1 = the colour. */
function tint(hex: string, share: number): string {
  const n = parseInt(hex.slice(1), 16);
  const ch = (v: number) => Math.round(255 - (255 - v) * share).toString(16).padStart(2, "0");
  return `#${ch(n >> 16)}${ch((n >> 8) & 255)}${ch(n & 255)}`;
}

/** One blog's colours: the leading colour, the order of the others, and tints for lines and layers. */
type Theme = { primary: Hue; hue: (i: number) => Hue; arrow: string; track: string; layers: string[] };

function themeFor(palette = 0): Theme {
  const p = ((Math.round(palette) % PALETTES) + PALETTES) % PALETTES;
  const primary = HUES[p];
  return {
    primary,
    hue: (i) => HUES[(i + p) % PALETTES],
    arrow: tint(primary.c, 0.45),
    track: tint(primary.c, 0.12),
    // Light to deeper tints for stacked layers (ordered, one hue); dark text stays readable on all of them.
    layers: [0.07, 0.13, 0.19, 0.25, 0.31].map((s) => tint(primary.c, s)),
  };
}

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

/** Lines that fit a width at a font size (average character ≈ 0.55 × the size). */
function fit(text: string | undefined, width: number, size: number, lines: number): string[] {
  const t = (text ?? "").replace(/\s+/g, " ").trim();
  return t ? wrap(t, Math.max(6, Math.floor(width / (size * 0.55))), lines) : [];
}

type TextOpts = { weight?: number; fill?: string; anchor?: "start" | "middle" | "end"; gap?: number; spacing?: number };

function textLines(lines: string[], x: number, y: number, size: number, opts: TextOpts = {}): string {
  const gap = opts.gap ?? Math.round(size * 1.3);
  const spacing = opts.spacing ? ` letter-spacing="${opts.spacing}"` : "";
  return lines
    .map((l, i) => `<text x="${x}" y="${y + i * gap}" font-family="${FONT}" font-size="${size}" font-weight="${opts.weight ?? 400}" fill="${opts.fill ?? INK}" text-anchor="${opts.anchor ?? "middle"}"${spacing}>${esc(l)}</text>`)
    .join("");
}

/** A label (bold) with its detail (muted) below, starting at the top edge y. */
function block(label: string[], detail: string[], x: number, y: number, o: { anchor?: TextOpts["anchor"]; ls?: number; ds?: number; labelFill?: string } = {}): { svg: string; h: number } {
  const ls = o.ls ?? 22;
  const ds = o.ds ?? 18;
  const lg = Math.round(ls * 1.28);
  const dg = Math.round(ds * 1.38);
  const svg =
    textLines(label, x, y + Math.round(ls * 0.85), ls, { weight: 700, anchor: o.anchor, gap: lg, fill: o.labelFill }) +
    textLines(detail, x, y + label.length * lg + 6 + Math.round(ds * 0.85), ds, { fill: MUTED, anchor: o.anchor, gap: dg });
  return { svg, h: blockHeight(label, detail, ls, ds) };
}

function blockHeight(label: string[], detail: string[], ls = 22, ds = 18): number {
  return label.length * Math.round(ls * 1.28) + (detail.length ? 6 + detail.length * Math.round(ds * 1.38) : 0);
}

function iconSvg(node: IconNode | undefined, cx: number, cy: number, size: number, color: string): string {
  if (!node) return "";
  const parts = node
    .map(([tag, attrs]) => `<${tag} ${Object.entries(attrs ?? {})
      .filter(([k]) => k !== "key")
      .map(([k, v]) => `${k}="${esc(String(v))}"`)
      .join(" ")}/>`)
    .join("");
  return `<g transform="translate(${cx - size / 2} ${cy - size / 2}) scale(${size / 24})" fill="none" stroke="${color}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${parts}</g>`;
}

const icon = (name: IconName | undefined, cx: number, cy: number, size: number, color: string) => iconSvg(name ? ICONS[name] : undefined, cx, cy, size, color);

/** A coloured circle with the item's icon, or its number. */
function badge(i: number, it: DiagramItem, cx: number, cy: number, r: number, h: Hue, ring = false): string {
  const stroke = ring ? ` stroke="#ffffff" stroke-width="6"` : "";
  const inside = it.icon ? icon(it.icon, cx, cy, Math.round(r * 1.05), "#ffffff") : textLines([String(i + 1)], cx, cy + Math.round(r * 0.34), Math.round(r * 0.9), { weight: 700, fill: "#ffffff" });
  return `<circle cx="${cx}" cy="${cy}" r="${r}" fill="${h.c}"${stroke}/>${inside}`;
}

const card = (x: number, y: number, w: number, h: number, fill: string, rx = 18) => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${rx}" fill="${fill}" filter="url(#sh)"/>`;

const chevron = (cx: number, cy: number, color: string) => `<path d="M${cx - 7} ${cy - 15} L${cx + 8} ${cy} L${cx - 7} ${cy + 15}" fill="none" stroke="${color}" stroke-width="5" stroke-linecap="round" stroke-linejoin="round"/>`;

const topOf = (title?: string) => (title ? 116 : 52);

function frame(inner: string, height: number, title: string | undefined, t: Theme): string {
  const head = title ? textLines(wrap(clip(title, 90), 62, 1), 48, 64, 30, { weight: 700, anchor: "start" }) + `<rect x="48" y="82" width="64" height="6" rx="3" fill="${t.primary.c}"/>` : "";
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${height}" viewBox="0 0 ${W} ${height}" role="img">
<defs><filter id="sh" x="-10%" y="-10%" width="120%" height="140%"><feDropShadow dx="0" dy="3" stdDeviation="7" flood-color="#1b1b3a" flood-opacity="0.09"/></filter></defs>
<rect width="${W}" height="${height}" fill="#ffffff"/>
<rect x="1" y="1" width="${W - 2}" height="${height - 2}" rx="18" fill="none" stroke="${LINE}" stroke-width="2"/>
${head}${inner}
<text x="${W - 40}" y="${height - 22}" font-family="${FONT}" font-size="15" fill="#9a9cb0" text-anchor="end">devvibe.com</text>
</svg>`;
}

type Drawn = { svg: string; height: number };

/* ------------------------------ layouts ------------------------------ */

/** 3-4 steps side by side, with chevrons between them. */
function stepsRow(spec: ListSpec, t: Theme): Drawn {
  const items = spec.items;
  const n = items.length;
  const top = topOf(spec.title);
  const gap = 56;
  const bw = (W - 96 - gap * (n - 1)) / n;
  const labels = items.map((it) => fit(it.label, bw - 44, 25, 3));
  const details = items.map((it) => fit(it.detail, bw - 44, 20, 5));
  const lab = Math.max(...labels.map((l) => l.length));
  const det = Math.max(0, ...details.map((d) => d.length));
  const bh = det ? 158 + lab * 32 + 4 + (det - 1) * 27 + 30 : 158 + (lab - 1) * 32 + 34;
  let inner = "";
  items.forEach((it, i) => {
    const h = t.hue(i);
    const x = 48 + i * (bw + gap);
    const cx = x + bw / 2;
    inner += card(x, top, bw, bh, h.soft);
    inner += badge(i, it, cx, top + 58, 34, h);
    inner += textLines([`STEP ${i + 1}`], cx, top + 124, 15, { weight: 700, fill: h.c, spacing: 1.5 });
    inner += textLines(labels[i], cx, top + 158, 25, { weight: 700, gap: 32 });
    inner += textLines(details[i], cx, top + 158 + labels[i].length * 32 + 4, 20, { fill: MUTED, gap: 27 });
    if (i < n - 1) inner += chevron(x + bw + gap / 2, top + bh / 2, t.arrow);
  });
  const height = top + bh + 70;
  return { svg: frame(inner, height, spec.title, t), height };
}

/** 5-6 steps as a numbered list joined by a line. */
function stepsList(spec: ListSpec, t: Theme): Drawn {
  const top = topOf(spec.title);
  const cardX = 140;
  const cardW = W - 48 - cardX;
  let y = top;
  let cards = "";
  const centers: number[] = [];
  spec.items.forEach((it, i) => {
    const h = t.hue(i);
    const tx = cardX + (it.icon ? 88 : 30);
    const label = fit(it.label, cardW - (tx - cardX) - 30, 24, 1);
    const detail = fit(it.detail, cardW - (tx - cardX) - 30, 20, 2);
    const b = block(label, detail, tx, y + 20, { anchor: "start", ls: 24, ds: 20 });
    const rh = Math.max(84, b.h + 40);
    cards += card(cardX, y, cardW, rh, h.soft);
    if (it.icon) cards += icon(it.icon, cardX + 46, y + rh / 2, 34, h.c);
    cards += b.svg;
    cards += badge(i, { label: it.label }, 88, y + rh / 2, 28, h, true);
    centers.push(y + rh / 2);
    y += rh + 18;
  });
  const line = `<line x1="88" x2="88" y1="${centers[0]}" y2="${centers[centers.length - 1]}" stroke="${LINE}" stroke-width="4"/>`;
  const height = y - 18 + 64;
  return { svg: frame(line + cards, height, spec.title, t), height };
}

function layers(spec: ListSpec, t: Theme): Drawn {
  const top = topOf(spec.title);
  const lh = 96;
  const gap = 14;
  let inner = "";
  spec.items.forEach((it, i) => {
    const y = top + i * (lh + gap);
    inner += card(48, y, W - 96, lh, t.layers[Math.min(i, t.layers.length - 1)], 16);
    inner += `<rect x="48" y="${y + 14}" width="6" height="${lh - 28}" rx="3" fill="${t.primary.c}"/>`;
    inner += `<circle cx="108" cy="${y + lh / 2}" r="28" fill="#ffffff"/>`;
    inner += it.icon ? icon(it.icon, 108, y + lh / 2, 30, t.primary.c) : textLines([String(i + 1)], 108, y + lh / 2 + 9, 24, { weight: 700, fill: t.primary.c });
    inner += textLines(fit(it.label, 380, 25, 1), 156, y + lh / 2 + 9, 25, { weight: 700, anchor: "start" });
    const d = fit(it.detail, 520, 20, 2);
    inner += textLines(d, W - 80, y + (d.length > 1 ? lh / 2 - 5 : lh / 2 + 8), 20, { anchor: "end", fill: MUTED, gap: 27 });
  });
  const height = top + spec.items.length * (lh + gap) - gap + 64;
  return { svg: frame(inner, height, spec.title, t), height };
}

const YES = /^(yes|y|✓|✔|true|included|supported|available)$/i;
// "None" is left as text: "no monthly fees" is a good thing, not a cross.
const NO = /^(no|n|✗|✕|×|false|not supported|unsupported|not available)$/i;

function compare(spec: CompareSpec, t: Theme): Drawn {
  const cols = spec.columns.slice(0, 3);
  const rows = spec.rows.slice(0, 6);
  const top = topOf(spec.title);
  const labelW = 300;
  const cw = (W - 96 - labelW) / cols.length;
  const headH = 72;
  const rh = 86;
  const th = headH + rows.length * rh;
  let inner = card(48, top, W - 96, th, "#ffffff", 16);
  // Everything inside the table is clipped to its rounded corners.
  inner += `<clipPath id="tbl"><rect x="48" y="${top}" width="${W - 96}" height="${th}" rx="16"/></clipPath><g clip-path="url(#tbl)">`;
  inner += `<rect x="48" y="${top}" width="${W - 96}" height="${headH}" fill="${t.primary.c}"/>`;
  cols.forEach((c, j) => {
    inner += textLines(fit(c, cw - 24, 24, 1), 48 + labelW + cw * j + cw / 2, top + headH / 2 + 9, 24, { weight: 700, fill: "#ffffff" });
  });
  rows.forEach((r, i) => {
    const y = top + headH + i * rh;
    if (i % 2 === 0) inner += `<rect x="48" y="${y}" width="${W - 96}" height="${rh}" fill="${t.primary.soft}"/>`;
    const label = fit(r.label, labelW - 40, 23, 2);
    inner += textLines(label, 72, y + (label.length > 1 ? rh / 2 - 5 : rh / 2 + 8), 23, { weight: 700, anchor: "start", gap: 27 });
    cols.forEach((_, j) => {
      const v = clip(r.values[j], 60);
      const cx = 48 + labelW + cw * j + cw / 2;
      if (YES.test(v)) inner += `<circle cx="${cx}" cy="${y + rh / 2}" r="18" fill="#e3f3e9"/>` + iconSvg(Check, cx, y + rh / 2, 22, "#1d7a45");
      else if (NO.test(v)) inner += `<circle cx="${cx}" cy="${y + rh / 2}" r="18" fill="#fbe7e5"/>` + iconSvg(X, cx, y + rh / 2, 22, "#b3261e");
      else {
        const lines = fit(v, cw - 28, 21, 2);
        inner += textLines(lines, cx, y + (lines.length > 1 ? rh / 2 - 5 : rh / 2 + 8), 21, { gap: 27 });
      }
    });
  });
  inner += `</g><rect x="48" y="${top}" width="${W - 96}" height="${th}" rx="16" fill="none" stroke="${LINE}" stroke-width="1.5"/>`;
  const height = top + headH + rows.length * rh + 64;
  return { svg: frame(inner, height, spec.title, t), height };
}

function cycle(spec: ListSpec, t: Theme): Drawn {
  const items = spec.items;
  const n = items.length;
  const top = topOf(spec.title);
  const R = 200;
  const nodeR = 46;
  const tw = 280;
  const ang = items.map((_, i) => -Math.PI / 2 + (2 * Math.PI * i) / n);
  const blocks = items.map((it) => ({ label: fit(it.label, tw, 22, 2), detail: fit(it.detail, tw, 18, 3) }));
  const bh = blocks.map((b) => blockHeight(b.label, b.detail));
  const cx = W / 2;
  const cy = top + bh[0] + 16 + nodeR + R + 8;
  let inner = `<circle cx="${cx}" cy="${cy}" r="${R}" fill="none" stroke="${t.track}" stroke-width="14"/>`;
  // Arrows along the ring, clockwise from one node to the next.
  const d = (nodeR + 14) / R;
  for (let i = 0; i < n; i++) {
    const a1 = ang[i] + d;
    const a2 = ang[(i + 1) % n] + (i === n - 1 ? 2 * Math.PI : 0) - d;
    const p1 = [cx + R * Math.cos(a1), cy + R * Math.sin(a1)];
    const p2 = [cx + R * Math.cos(a2), cy + R * Math.sin(a2)];
    inner += `<path d="M${p1[0].toFixed(1)} ${p1[1].toFixed(1)} A${R} ${R} 0 0 1 ${p2[0].toFixed(1)} ${p2[1].toFixed(1)}" fill="none" stroke="${t.arrow}" stroke-width="5" stroke-linecap="round"/>`;
    // Arrowhead: along the ring's direction (tangent tg) at the end point, as wide as the normal nr allows.
    const tg = [-Math.sin(a2), Math.cos(a2)];
    const nr = [Math.cos(a2), Math.sin(a2)];
    const tip = [p2[0] + tg[0] * 7, p2[1] + tg[1] * 7];
    const b1 = [p2[0] - tg[0] * 9 + nr[0] * 10, p2[1] - tg[1] * 9 + nr[1] * 10];
    const b2 = [p2[0] - tg[0] * 9 - nr[0] * 10, p2[1] - tg[1] * 9 - nr[1] * 10];
    inner += `<path d="M${tip.map((v) => v.toFixed(1)).join(" ")} L${b1.map((v) => v.toFixed(1)).join(" ")} L${b2.map((v) => v.toFixed(1)).join(" ")} Z" fill="${t.arrow}"/>`;
  }
  if (spec.center) {
    const cr = R - nodeR - 36;
    inner += `<circle cx="${cx}" cy="${cy}" r="${cr}" fill="${t.primary.soft}"/>`;
    const c = fit(spec.center, cr * 2 - 40, 24, 3);
    inner += textLines(c, cx, cy - ((c.length - 1) * 30) / 2 + 8, 24, { weight: 700, fill: t.primary.c, gap: 30 });
  }
  let bottom = cy + R + nodeR;
  items.forEach((it, i) => {
    const h = t.hue(i);
    const nx = cx + R * Math.cos(ang[i]);
    const ny = cy + R * Math.sin(ang[i]);
    inner += `<g filter="url(#sh)">${badge(i, it, nx, ny, nodeR, h, true)}</g>`;
    const c = Math.cos(ang[i]);
    const s = Math.sin(ang[i]);
    let x = nx;
    let y: number;
    let anchor: TextOpts["anchor"] = "middle";
    if (Math.abs(c) < 0.35) y = s < 0 ? ny - nodeR - 14 - bh[i] : ny + nodeR + 14;
    else {
      anchor = c > 0 ? "start" : "end";
      x = c > 0 ? nx + nodeR + 18 : nx - nodeR - 18;
      y = ny - bh[i] / 2;
    }
    inner += block(blocks[i].label, blocks[i].detail, x, y, { anchor, labelFill: h.c }).svg;
    bottom = Math.max(bottom, y + bh[i]);
  });
  const height = Math.ceil(bottom + 60);
  return { svg: frame(inner, height, spec.title, t), height };
}

function timeline(spec: ListSpec, t: Theme): Drawn {
  const items = spec.items;
  const n = items.length;
  const top = topOf(spec.title);
  const spacing = (W - 96) / n;
  const cw = Math.min(330, spacing * 2 - 28);
  const blocks = items.map((it) => {
    const tx = it.icon ? 60 : 20;
    const label = fit(it.label, cw - tx - 20, 21, 2);
    const detail = fit(it.detail, cw - 40, 18, 4);
    return { tx, label, detail, h: 26 + blockHeight(label, detail, 21, 18) + 24 + (it.icon && label.length < 2 ? 4 : 0) };
  });
  const above = Math.max(...blocks.filter((_, i) => i % 2 === 0).map((b) => b.h));
  const below = Math.max(0, ...blocks.filter((_, i) => i % 2 === 1).map((b) => b.h));
  const lineY = top + above + 48;
  let inner = `<rect x="48" y="${lineY - 4}" width="${W - 96}" height="8" rx="4" fill="${t.track}"/>`;
  items.forEach((it, i) => {
    const h = t.hue(i);
    const b = blocks[i];
    const dx = 48 + spacing * (i + 0.5);
    const x = Math.min(Math.max(dx - cw / 2, 48), W - 48 - cw);
    const up = i % 2 === 0;
    const y = up ? lineY - 40 - b.h : lineY + 40;
    inner += `<line x1="${dx}" x2="${dx}" y1="${up ? y + b.h : lineY + 14}" y2="${up ? lineY - 14 : y}" stroke="${h.c}" stroke-width="2.5" stroke-dasharray="5 5"/>`;
    // The coloured top edge follows the card's rounded corners.
    inner += card(x, y, cw, b.h, "#ffffff", 16) + `<clipPath id="tl${i}"><rect x="${x}" y="${y}" width="${cw}" height="${b.h}" rx="16"/></clipPath><rect x="${x}" y="${y}" width="${cw}" height="6" fill="${h.c}" clip-path="url(#tl${i})"/>`;
    if (it.icon) inner += `<circle cx="${x + 36}" cy="${y + 40}" r="20" fill="${h.soft}"/>` + icon(it.icon, x + 36, y + 40, 22, h.c);
    inner += block(b.label, b.detail, x + b.tx, y + 26, { anchor: "start", ls: 21, ds: 18, labelFill: h.c }).svg;
    inner += `<circle cx="${dx}" cy="${lineY}" r="15" fill="${h.c}" stroke="#ffffff" stroke-width="5"/>`;
  });
  const height = lineY + 40 + below + 60;
  return { svg: frame(inner, height, spec.title, t), height };
}

/** Funnel (wide at the top) or pyramid (peak at the top): the shape on the left, the text on the right. */
function stacked(spec: ListSpec, kind: "funnel" | "pyramid", t: Theme): Drawn {
  const items = spec.items;
  const n = items.length;
  const top = topOf(spec.title);
  const lh = 100;
  const gap = 8;
  const sw = kind === "funnel" ? 500 : 560;
  const sx = 48;
  const cx = sx + sw / 2;
  const total = n * lh + (n - 1) * gap;
  const widthAt = (off: number) => (kind === "pyramid" ? (sw * off) / total : sw - ((sw - 170) * off) / total);
  const tx = sx + sw + 70;
  const tw = W - 48 - tx;
  let inner = "";
  items.forEach((it, i) => {
    const h = t.hue(i);
    const y0 = top + i * (lh + gap);
    const w0 = widthAt(i * (lh + gap));
    const w1 = widthAt(i * (lh + gap) + lh);
    const pts = [
      [cx - w0 / 2, y0],
      [cx + w0 / 2, y0],
      [cx + w1 / 2, y0 + lh],
      [cx - w1 / 2, y0 + lh],
    ];
    inner += `<polygon points="${pts.map((p) => p.map((v) => v.toFixed(1)).join(",")).join(" ")}" fill="${h.c}" stroke="${h.c}" stroke-width="6" stroke-linejoin="round"/>`;
    const iy = kind === "pyramid" && i === 0 ? y0 + lh * 0.64 : y0 + lh / 2;
    inner += it.icon ? icon(it.icon, cx, iy, 32, "#ffffff") : textLines([String(i + 1)], cx, iy + 10, 28, { weight: 700, fill: "#ffffff" });
    const edge = cx + Math.max(w0, w1) / 2 - Math.abs(w1 - w0) / 4 + 12;
    const my = y0 + lh / 2;
    inner += `<line x1="${edge}" x2="${tx - 18}" y1="${my}" y2="${my}" stroke="${h.c}" stroke-width="2" stroke-dasharray="4 5"/><circle cx="${tx - 14}" cy="${my}" r="5" fill="${h.c}"/>`;
    const label = fit(it.label, tw, 23, 1);
    const detail = fit(it.detail, tw, 19, 2);
    const bh = blockHeight(label, detail, 23, 19);
    inner += block(label, detail, tx, my - bh / 2, { anchor: "start", ls: 23, ds: 19, labelFill: h.c }).svg;
  });
  const height = top + total + 64;
  return { svg: frame(inner, height, spec.title, t), height };
}

function hub(spec: ListSpec, t: Theme): Drawn {
  const items = spec.items;
  const n = items.length;
  const top = topOf(spec.title);
  const Rx = 400;
  const Ry = 205;
  const cw = 300;
  const blocks = items.map((it) => {
    const label = fit(it.label, cw - 96, 21, 2);
    const detail = fit(it.detail, cw - 96, 17, 4);
    return { label, detail, h: Math.max(84, blockHeight(label, detail, 21, 17) + 36) };
  });
  const maxH = Math.max(...blocks.map((b) => b.h));
  const cx = W / 2;
  const cy = top + Ry + maxH / 2 + 10;
  const ang = items.map((_, i) => -Math.PI / 2 + (2 * Math.PI * i) / n);
  let spokes = "";
  let cards = "";
  items.forEach((it, i) => {
    const h = t.hue(i);
    const b = blocks[i];
    const nx = cx + Rx * Math.cos(ang[i]);
    const ny = cy + Ry * Math.sin(ang[i]);
    spokes += `<line x1="${cx}" y1="${cy}" x2="${nx.toFixed(1)}" y2="${ny.toFixed(1)}" stroke="${h.c}" stroke-opacity="0.45" stroke-width="3" stroke-dasharray="7 7"/>`;
    const x = nx - cw / 2;
    const y = ny - b.h / 2;
    cards += card(x, y, cw, b.h, h.soft, 16);
    cards += badge(i, it, x + 40, ny, 24, h);
    cards += block(b.label, b.detail, x + 78, ny - (b.h - 36) / 2, { anchor: "start", ls: 21, ds: 17 }).svg;
  });
  const cr = 104;
  const c = fit(spec.center || spec.title || "", cr * 2 - 44, 24, 3);
  const center = `<circle cx="${cx}" cy="${cy}" r="${cr}" fill="${t.primary.c}" filter="url(#sh)"/>` + textLines(c, cx, cy - ((c.length - 1) * 30) / 2 + 8, 24, { weight: 700, fill: "#ffffff", gap: 30 });
  const height = Math.ceil(cy + Ry + maxH / 2 + 60);
  return { svg: frame(spokes + center + cards, height, spec.title, t), height };
}

function cards(spec: ListSpec, t: Theme): Drawn {
  const items = spec.items;
  const n = items.length;
  const top = topOf(spec.title);
  const cols = n === 4 ? 2 : 3;
  const gap = 28;
  const cw = (W - 96 - gap * (cols - 1)) / cols;
  const blocks = items.map((it) => {
    const label = fit(it.label, cw - 56, 24, 2);
    const detail = fit(it.detail, cw - 56, 19, 4);
    return { label, detail, h: 112 + blockHeight(label, detail, 24, 19) + 30 };
  });
  let inner = "";
  let y = top;
  for (let r = 0; r * cols < n; r++) {
    const row = items.slice(r * cols, r * cols + cols);
    const rh = Math.max(...row.map((_, k) => blocks[r * cols + k].h));
    const offset = ((cols - row.length) * (cw + gap)) / 2; // centre a shorter last row
    row.forEach((it, k) => {
      const i = r * cols + k;
      const h = t.hue(i);
      const x = 48 + offset + k * (cw + gap);
      inner += card(x, y, cw, rh, h.soft);
      inner += badge(i, it, x + 58, y + 58, 30, h);
      inner += block(blocks[i].label, blocks[i].detail, x + 28, y + 112, { anchor: "start", ls: 24, ds: 19 }).svg;
    });
    y += rh + gap;
  }
  const height = y - gap + 64;
  return { svg: frame(inner, height, spec.title, t), height };
}

function split(spec: SplitSpec, t: Theme): Drawn {
  const top = topOf(spec.title);
  const tone = spec.tone ?? "neutral";
  const sides: [Hue, Hue] =
    tone === "pros-cons"
      ? [{ c: "#1d7a45", soft: "#e3f3e9" }, { c: "#b3261e", soft: "#fbe7e5" }]
      : tone === "before-after"
        ? [{ c: "#6b6d80", soft: "#f0f0f6" }, t.primary]
        : [t.primary, t.hue(1)];
  const gap = 72;
  const cw = (W - 96 - gap) / 2;
  const cols = [spec.left, spec.right].map((side) => side.points.map((p) => fit(p, cw - 104, 20, 3)));
  const colH = cols.map((pts) => 88 + pts.reduce((s, l) => s + l.length * 27 + 22, 0) + 14);
  const ch = Math.max(...colH);
  let inner = "";
  [spec.left, spec.right].forEach((side, k) => {
    const h = sides[k];
    const x = 48 + k * (cw + gap);
    inner += card(x, top, cw, ch, h.soft);
    inner += `<rect x="${x + 24}" y="${top + 22}" width="${cw - 48}" height="52" rx="26" fill="${h.c}"/>`;
    inner += textLines(fit(side.label, cw - 80, 23, 1), x + cw / 2, top + 56, 23, { weight: 700, fill: "#ffffff" });
    let y = top + 100;
    cols[k].forEach((lines) => {
      const mark =
        tone === "pros-cons" ? iconSvg(k === 0 ? Check : X, x + 52, y + 12, 22, h.c) : tone === "before-after" && k === 1 ? iconSvg(ArrowRight, x + 52, y + 12, 22, h.c) : `<circle cx="${x + 52}" cy="${y + 12}" r="6" fill="${h.c}"/>`;
      inner += `<circle cx="${x + 52}" cy="${y + 12}" r="17" fill="#ffffff"/>` + mark;
      inner += textLines(lines, x + 82, y + 19, 20, { anchor: "start", gap: 27 });
      y += lines.length * 27 + 22;
    });
  });
  if (tone === "before-after") inner += `<circle cx="${W / 2}" cy="${top + ch / 2}" r="26" fill="#ffffff" stroke="${LINE}" stroke-width="2" filter="url(#sh)"/>` + iconSvg(ArrowRight, W / 2, top + ch / 2, 26, t.primary.c);
  const height = top + ch + 64;
  return { svg: frame(inner, height, spec.title, t), height };
}

/* ------------------------------ checks and entry points ------------------------------ */

type RawItem = { label?: unknown; detail?: unknown; icon?: unknown } | string | null | undefined;
type RawSpec = {
  type?: unknown;
  title?: string;
  center?: string;
  tone?: unknown;
  items?: RawItem[];
  columns?: string[];
  rows?: { label?: string; values?: string[] }[];
  left?: { label?: string; points?: string[] };
  right?: { label?: string; points?: string[] };
  palette?: unknown;
};

const str = (v: unknown) => (typeof v === "string" ? v : undefined);

function toItems(list: RawItem[] | undefined, max: number): DiagramItem[] {
  return (list ?? [])
    .map((i): DiagramItem => {
      if (typeof i === "string") return { label: clip(i, 60) };
      const icon = isIcon(i?.icon) ? i.icon : undefined;
      return { label: clip(str(i?.label), 60), detail: clip(str(i?.detail), 120) || undefined, ...(icon ? { icon } : {}) };
    })
    .filter((i) => i.label)
    .slice(0, max);
}

/** Checks and trims a spec from the AI; null when it cannot be drawn well. */
export function validSpec(raw: unknown): DiagramSpec | null {
  const s = raw as RawSpec;
  if (!s || typeof s !== "object") return null;
  const title = clip(s.title, 90) || undefined;
  // The blog's colour set (set by the app, not the AI); old diagrams have none and stay indigo.
  const pal = typeof s.palette === "number" && Number.isInteger(s.palette) && s.palette >= 0 && s.palette < PALETTES ? { palette: s.palette } : {};
  // The AI sometimes mixes the formats: lists sent as rows, a comparison without columns, a split without sides.
  const rowItems: RawItem[] = (s.rows ?? []).map((r) => ({ label: r?.label, detail: (r?.values ?? []).filter(Boolean).join(" · ") }));
  const type = str(s.type) ?? "";
  if (type in LIST_MAX) {
    const t = type as ListType;
    const items = toItems(s.items?.length ? s.items : rowItems, LIST_MAX[t]);
    if (items.length < 3) return null;
    const center = t === "hub" || t === "cycle" ? clip(s.center, 40) || undefined : undefined;
    return { type: t, title, ...(center ? { center } : {}), items, ...pal };
  }
  if (type === "compare") {
    const columns = (s.columns ?? []).map((c) => clip(c, 40)).filter(Boolean).slice(0, 3);
    if (columns.length < 2) return rowItems.length >= 3 || (s.items?.length ?? 0) >= 3 ? validSpec({ ...s, type: "cards", items: s.items?.length ? s.items : rowItems }) : null;
    const rows = (s.rows ?? [])
      .map((r) => ({ label: clip(r?.label, 50), values: columns.map((_, j) => clip(r?.values?.[j], 60)) }))
      .filter((r) => r.label && r.values.some(Boolean))
      .slice(0, 6);
    return rows.length >= 3 ? { type: "compare", title, columns, rows, ...pal } : null;
  }
  if (type === "split") {
    const side = (x: RawSpec["left"]) => ({ label: clip(x?.label, 30), points: (x?.points ?? []).map((p) => clip(p, 90)).filter(Boolean).slice(0, 5) });
    const left = side(s.left);
    const right = side(s.right);
    if (left.label && right.label && left.points.length >= 2 && right.points.length >= 2) {
      const tone = s.tone === "pros-cons" || s.tone === "before-after" ? s.tone : "neutral";
      return { type: "split", title, tone, left, right, ...pal };
    }
    return (s.items?.length ?? 0) >= 3 ? validSpec({ ...s, type: "cards" }) : null;
  }
  return null;
}

export function renderDiagram(spec: DiagramSpec): { svg: string; width: number; height: number } {
  const t = themeFor(spec.palette);
  let r: Drawn;
  switch (spec.type) {
    case "compare":
      r = compare(spec, t);
      break;
    case "split":
      r = split(spec, t);
      break;
    case "steps":
      r = spec.items.length >= 5 ? stepsList(spec, t) : stepsRow(spec, t);
      break;
    case "layers":
      r = layers(spec, t);
      break;
    case "cycle":
      r = cycle(spec, t);
      break;
    case "timeline":
      r = timeline(spec, t);
      break;
    case "funnel":
    case "pyramid":
      r = stacked(spec, spec.type, t);
      break;
    case "hub":
      r = hub(spec, t);
      break;
    default:
      r = cards(spec, t);
  }
  return { svg: r.svg, width: W, height: Math.round(r.height) };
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
