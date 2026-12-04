"use client";

import { useEffect, useRef, useState, type KeyboardEvent } from "react";

/**
 * Small hand-made SVG charts for the dashboard (no chart library). Every chart has a hover/keyboard
 * readout; the page also offers the same numbers as text or a table, so nothing depends on hovering.
 * Colors come from CSS variables (--chart, --chart-wash, --grid) so light and dark mode both work.
 */

export type ChartPoint = { label: string; tick?: string; value: number };
export type ValueKind = "number" | "index" | "percent";

function compact(v: number): string {
  if (Math.abs(v) >= 10000) return new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 }).format(v);
  return (Math.round(v * 10) / 10).toLocaleString("en-US");
}

export function fmtValue(v: number, kind: ValueKind = "number"): string {
  if (kind === "percent") return `${Math.round(v * 10) / 10}%`;
  if (kind === "index") return `${Math.round(v)}`;
  return compact(v);
}

function niceMax(v: number): number {
  if (v <= 0) return 1;
  const p = 10 ** Math.floor(Math.log10(v));
  const n = v / p;
  const step = n <= 1 ? 1 : n <= 2 ? 2 : n <= 2.5 ? 2.5 : n <= 5 ? 5 : 10;
  return step * p;
}

/** Width of the chart's box, so the SVG is drawn at real pixels (text never scales). */
function useWidth(fallback: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([entry]) => setWidth(Math.round(entry.contentRect.width)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, width || fallback] as const;
}

function useHoverKeys(count: number) {
  const [hover, setHover] = useState<number | null>(null);
  const onKeyDown = (e: KeyboardEvent) => {
    if (!count) return;
    const cur = hover ?? count - 1;
    if (e.key === "ArrowRight") setHover(Math.min(count - 1, cur + 1));
    else if (e.key === "ArrowLeft") setHover(Math.max(0, cur - 1));
    else if (e.key === "Home") setHover(0);
    else if (e.key === "End") setHover(count - 1);
    else return;
    e.preventDefault();
  };
  return { hover, setHover, onKeyDown };
}

/* ------------------------------ area (line + wash) ------------------------------ */

export function AreaChart({ points, height = 200, kind = "number", label }: { points: ChartPoint[]; height?: number; kind?: ValueKind; label: string }) {
  const [wrap, W] = useWidth(560);
  const { hover, setHover, onKeyDown } = useHoverKeys(points.length);
  const n = points.length;
  if (!n) return null;
  const padL = 38;
  const padR = 12;
  const padT = 12;
  const padB = 24;
  const iw = Math.max(10, W - padL - padR);
  const ih = height - padT - padB;
  const max = niceMax(Math.max(1, ...points.map((p) => p.value)));
  const x = (i: number) => padL + (n === 1 ? iw / 2 : (i * iw) / (n - 1));
  const y = (v: number) => padT + ih - (v / max) * ih;
  const line = points.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join(" ");
  const area = `${line} L${x(n - 1).toFixed(1)},${padT + ih} L${x(0).toFixed(1)},${padT + ih} Z`;
  const ticks = max <= 2 ? [0, max] : [0, max / 2, max];
  const xTicks = n > 2 ? [0, Math.round((n - 1) / 2), n - 1] : points.map((_, i) => i);
  const pick = (clientX: number, el: Element) => {
    const r = el.getBoundingClientRect();
    const i = Math.round(((clientX - r.left - padL) / iw) * (n - 1));
    setHover(Math.max(0, Math.min(n - 1, i)));
  };
  const h = hover;
  return (
    <div ref={wrap} className="chart" style={{ height }}>
      <svg
        width={W}
        height={height}
        role="img"
        aria-label={label}
        tabIndex={0}
        onPointerMove={(e) => pick(e.clientX, e.currentTarget)}
        onPointerLeave={() => setHover(null)}
        onBlur={() => setHover(null)}
        onKeyDown={onKeyDown}
      >
        {ticks.map((t) => (
          <g key={t}>
            <line className="grid" x1={padL} x2={W - padR} y1={y(t)} y2={y(t)} />
            <text className="tick" x={padL - 8} y={y(t) + 4} textAnchor="end">
              {fmtValue(t, kind)}
            </text>
          </g>
        ))}
        <path className="area" d={area} />
        <path className="line" d={line} />
        {xTicks.map((i) => (
          <text key={i} className="tick" x={x(i)} y={height - 6} textAnchor={i === 0 ? "start" : i === n - 1 ? "end" : "middle"}>
            {points[i].tick ?? points[i].label}
          </text>
        ))}
        {h === null ? <circle className="dot" cx={x(n - 1)} cy={y(points[n - 1].value)} r={4} /> : null}
        {h !== null ? (
          <g>
            <line className="cross" x1={x(h)} x2={x(h)} y1={padT} y2={padT + ih} />
            <circle className="dot" cx={x(h)} cy={y(points[h].value)} r={4.5} />
          </g>
        ) : null}
      </svg>
      {h !== null ? (
        <div className="tip" style={{ left: Math.min(Math.max(x(h), 60), W - 60), top: Math.max(0, y(points[h].value) - 10) }}>
          <b>{fmtValue(points[h].value, kind)}</b>
          <span>{points[h].label}</span>
        </div>
      ) : null}
    </div>
  );
}

/* ------------------------------ sparkline ------------------------------ */

export function Sparkline({ points, width = 112, height = 34, kind = "index", label }: { points: ChartPoint[]; width?: number; height?: number; kind?: ValueKind; label: string }) {
  const { hover, setHover, onKeyDown } = useHoverKeys(points.length);
  const n = points.length;
  if (n < 2) return <span className="faint small">—</span>;
  const pad = 4;
  const max = Math.max(1, ...points.map((p) => p.value));
  const x = (i: number) => pad + (i * (width - pad * 2)) / (n - 1);
  const y = (v: number) => pad + (height - pad * 2) * (1 - v / max);
  const line = points.map((p, i) => `${i ? "L" : "M"}${x(i).toFixed(1)},${y(p.value).toFixed(1)}`).join(" ");
  const area = `${line} L${x(n - 1).toFixed(1)},${height - pad} L${x(0).toFixed(1)},${height - pad} Z`;
  const h = hover;
  return (
    <span className="chart spark" style={{ width, height }}>
      <svg
        width={width}
        height={height}
        role="img"
        aria-label={label}
        tabIndex={0}
        onPointerMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setHover(Math.max(0, Math.min(n - 1, Math.round(((e.clientX - r.left - pad) / (width - pad * 2)) * (n - 1)))));
        }}
        onPointerLeave={() => setHover(null)}
        onBlur={() => setHover(null)}
        onKeyDown={onKeyDown}
      >
        <path className="area" d={area} />
        <path className="line" d={line} />
        <circle className="dot sm" cx={x(h ?? n - 1)} cy={y(points[h ?? n - 1].value)} r={3.5} />
      </svg>
      {h !== null ? (
        <span className="tip" style={{ left: Math.min(Math.max(x(h), 40), width - 40), top: -4 }}>
          <b>{fmtValue(points[h].value, kind)}</b>
          <span>{points[h].label}</span>
        </span>
      ) : null}
    </span>
  );
}

/* ------------------------------ columns ------------------------------ */

export function ColumnChart({ bars, height = 190, kind = "number", label }: { bars: ChartPoint[]; height?: number; kind?: ValueKind; label: string }) {
  const [wrap, W] = useWidth(520);
  const { hover, setHover, onKeyDown } = useHoverKeys(bars.length);
  const n = bars.length;
  if (!n) return null;
  const padL = 34;
  const padR = 6;
  const padT = 16;
  const padB = 24;
  const iw = Math.max(10, W - padL - padR);
  const ih = height - padT - padB;
  const max = niceMax(Math.max(1, ...bars.map((b) => b.value)));
  const slot = iw / n;
  const bw = Math.max(4, Math.min(24, slot - 6));
  const cx = (i: number) => padL + slot * (i + 0.5);
  const y = (v: number) => padT + ih - (v / max) * ih;
  const base = padT + ih;
  const peak = bars.reduce((best, b, i) => (b.value > bars[best].value ? i : best), 0);
  const labelled = new Set([peak, n - 1]);
  const col = (i: number) => {
    const top = y(bars[i].value);
    const hgt = base - top;
    if (hgt <= 0) return "";
    const r = Math.min(4, bw / 2, hgt);
    const l = cx(i) - bw / 2;
    return `M${l},${base} V${top + r} Q${l},${top} ${l + r},${top} H${l + bw - r} Q${l + bw},${top} ${l + bw},${top + r} V${base} Z`;
  };
  const h = hover;
  return (
    <div ref={wrap} className="chart" style={{ height }}>
      <svg
        width={W}
        height={height}
        role="img"
        aria-label={label}
        tabIndex={0}
        onPointerMove={(e) => {
          const r = e.currentTarget.getBoundingClientRect();
          setHover(Math.max(0, Math.min(n - 1, Math.floor((e.clientX - r.left - padL) / slot))));
        }}
        onPointerLeave={() => setHover(null)}
        onBlur={() => setHover(null)}
        onKeyDown={onKeyDown}
      >
        {(max <= 2 ? [0, max] : [0, max / 2, max]).map((t) => (
          <g key={t}>
            <line className="grid" x1={padL} x2={W - padR} y1={y(t)} y2={y(t)} />
            <text className="tick" x={padL - 8} y={y(t) + 4} textAnchor="end">
              {fmtValue(t, kind)}
            </text>
          </g>
        ))}
        {bars.map((b, i) => (
          <path key={i} className={`col${h === i ? " on" : ""}`} d={col(i)} />
        ))}
        {bars.map((b, i) =>
          labelled.has(i) && h === null && b.value > 0 ? (
            <text key={`v${i}`} className="val" x={cx(i)} y={y(b.value) - 5} textAnchor="middle">
              {fmtValue(b.value, kind)}
            </text>
          ) : null,
        )}
        <text className="tick" x={cx(0)} y={height - 6} textAnchor="start">
          {bars[0].tick ?? bars[0].label}
        </text>
        {n > 1 ? (
          <text className="tick" x={cx(n - 1)} y={height - 6} textAnchor="end">
            {bars[n - 1].tick ?? bars[n - 1].label}
          </text>
        ) : null}
      </svg>
      {h !== null ? (
        <div className="tip" style={{ left: Math.min(Math.max(cx(h), 60), W - 60), top: Math.max(0, y(bars[h].value) - 8) }}>
          <b>{fmtValue(bars[h].value, kind)}</b>
          <span>{bars[h].label}</span>
        </div>
      ) : null}
    </div>
  );
}

/* ------------------------------ ranked bars (HTML) ------------------------------ */

export type BarRow = { label: string; value: number; note?: string; href?: string };

export function BarList({ rows, kind = "number" }: { rows: BarRow[]; kind?: ValueKind }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  return (
    <div className="barlist">
      {rows.map((r) => {
        const name = r.href ? <a href={r.href}>{r.label}</a> : r.label;
        return (
          <div key={r.label} className="brow" title={`${r.label}: ${fmtValue(r.value, kind)}${r.note ? ` · ${r.note}` : ""}`}>
            <span className="bl">{name}</span>
            <span className="track">
              {/* The longest bar takes 76% of the lane so its value still fits at the tip. */}
              <i className="fill" style={{ width: `${r.value ? Math.max(1.5, (r.value / max) * 76) : 0}%` }} />
              <span className="bv">
                {fmtValue(r.value, kind)}
                {r.note ? <span className="bn"> · {r.note}</span> : null}
              </span>
            </span>
          </div>
        );
      })}
    </div>
  );
}
