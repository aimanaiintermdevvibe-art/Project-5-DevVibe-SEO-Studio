import type { ReactNode } from "react";
import type { Opportunity, PostStatus, SourceType } from "@/lib/db/types";

export function Score({ value, title }: { value: number; title?: string }) {
  const cls = value >= 68 ? "high" : value >= 50 ? "mid" : "low";
  return (
    <span className={`score ${cls}`} title={title ?? "Opportunity score (0-100)"}>
      {value}
    </span>
  );
}

const STATUS_CLASS: Record<PostStatus, string> = {
  brief: "",
  draft: "accent",
  in_review: "warn",
  changes_requested: "bad",
  approved: "good",
  published: "good",
  archived: "",
};

const STATUS_TEXT: Record<PostStatus, string> = {
  brief: "Brief",
  draft: "Draft",
  in_review: "Waiting for approval",
  changes_requested: "Changes requested",
  approved: "Approved",
  published: "Published",
  archived: "Archived",
};

export function StatusBadge({ status }: { status: PostStatus }) {
  return <span className={`badge ${STATUS_CLASS[status]}`}>{STATUS_TEXT[status]}</span>;
}

export function KindBadge({ kind }: { kind: "hot" | "planned" }) {
  return kind === "hot" ? <span className="badge hot">Hot trend</span> : <span className="badge">Planned</span>;
}

const SOURCE_TEXT: Record<SourceType, string> = {
  "google-trends": "Google Trends",
  "google-news": "Google News",
  "hacker-news": "Hacker News",
  github: "GitHub",
  reddit: "Reddit",
  "tech-feed": "Release / industry news",
  autocomplete: "Google Autocomplete",
  "search-console": "Search Console",
  "seo-file": "Old SEO file",
  manual: "Team",
};

export function sourceName(t: SourceType) {
  return SOURCE_TEXT[t] ?? t;
}

export function ScoreParts({ op }: { op: Opportunity }) {
  return (
    <div className="stack tight">
      {op.parts.map((p) => (
        <div key={p.key} style={{ display: "grid", gridTemplateColumns: "120px 1fr 34px", gap: 8, alignItems: "center", fontSize: 12.5 }}>
          <span className="muted">
            {p.label} <span className="faint">×{Number(p.weight.toFixed(2))}</span>
          </span>
          <div className="bar" title={p.note}>
            <i style={{ width: `${p.value}%` }} />
          </div>
          <span className="mono">{p.value}</span>
        </div>
      ))}
    </div>
  );
}

export function PageHead({ title, sub, actions, crumbs }: { title: ReactNode; sub?: ReactNode; actions?: ReactNode; crumbs?: ReactNode }) {
  return (
    <div className="page-head">
      <div>
        {crumbs ? <div className="crumbs">{crumbs}</div> : null}
        <h1>{title}</h1>
        {sub ? <p className="sub">{sub}</p> : null}
      </div>
      {actions ? <div className="row">{actions}</div> : null}
    </div>
  );
}

/** "in 3h 20m" for a future time. */
export function timeUntil(at: number, now: number): string {
  const m = Math.max(0, Math.round((at - now) / 60000));
  if (m < 1) return "any minute";
  if (m < 60) return `in ${m} min`;
  const h = Math.floor(m / 60);
  return `in ${h}h${m % 60 ? ` ${m % 60}m` : ""}`;
}

export function Delta({ now, before, suffix = "" }: { now: number; before: number; suffix?: string }) {
  if (!before) return null;
  const pct = Math.round(((now - before) / before) * 100);
  const cls = pct > 0 ? "good" : pct < 0 ? "bad" : "";
  return (
    <span className={`delta ${cls}`}>
      {pct > 0 ? "+" : ""}
      {pct}%{suffix}
    </span>
  );
}

export function timeAgo(iso: string | undefined, now: number): string {
  if (!iso) return "";
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return "";
  const m = Math.round((now - t) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  if (h < 48) return `${h}h ago`;
  return `${Math.round(h / 24)} days ago`;
}

export function fmtDate(iso: string | undefined): string {
  if (!iso) return "";
  return new Intl.DateTimeFormat("en-GB", { timeZone: "Asia/Karachi", day: "numeric", month: "short", hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso)) + " PKT";
}

/** Only http(s) links from feeds, search results or AI output are rendered as links. */
export function safeHref(url: string | undefined | null): string | undefined {
  if (!url) return undefined;
  try {
    const u = new URL(url);
    return u.protocol === "http:" || u.protocol === "https:" ? u.toString() : undefined;
  } catch {
    return undefined;
  }
}
