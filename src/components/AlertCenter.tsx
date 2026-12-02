"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

/**
 * In-app alerts on the same screen (replaces Discord): a bell with the unread count, a list of recent
 * alerts, and a pop-up for each new one (approval needed, decisions, hot trends, new AI drafts,
 * publish reminders, weekly analytics). Polls /api/notifications every 30 seconds while the tab is visible.
 */

type Alert = { id: string; created_at: string; type: string; title: string; body?: string; link?: string; tone?: string; read: boolean };

const POLL_MS = 30000;
const LAST_KEY = "seo-studio:last-alert";

function readLast(): string | null {
  try {
    return localStorage.getItem(LAST_KEY);
  } catch {
    return null;
  }
}

function writeLast(v: string) {
  try {
    localStorage.setItem(LAST_KEY, v);
  } catch {
    /* private mode: pop-ups still work for this visit */
  }
}

function ago(iso: string, now: number): string {
  const m = Math.round((now - new Date(iso).getTime()) / 60000);
  if (m < 1) return "just now";
  if (m < 60) return `${m} min ago`;
  const h = Math.round(m / 60);
  return h < 48 ? `${h}h ago` : `${Math.round(h / 24)} days ago`;
}

/** Important alerts stay until closed; the rest fade after 15 seconds. */
const sticky = (a: Alert) => a.type === "approval" || a.type === "decision" || a.type === "publish-reminder" || a.tone === "hot";

function Bell() {
  return (
    <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M6 8a6 6 0 0 1 12 0c0 7 3 9 3 9H3s3-2 3-9" />
      <path d="M10.3 21a1.94 1.94 0 0 0 3.4 0" />
    </svg>
  );
}

function Toast({ a, onOpen, onClose }: { a: Alert; onOpen: () => void; onClose: () => void }) {
  useEffect(() => {
    if (sticky(a)) return;
    const t = setTimeout(onClose, 15000);
    return () => clearTimeout(t);
  }, [a, onClose]);
  return (
    <div className={`toast tone-${a.tone ?? "info"}`} role="status">
      <div className="toast-body">
        <b>{a.title}</b>
        {a.body ? <p>{a.body}</p> : null}
        {a.link ? (
          <button type="button" className="btn sm" onClick={onOpen}>
            Open
          </button>
        ) : null}
      </div>
      <button type="button" className="toast-x" aria-label="Close" onClick={onClose}>
        ×
      </button>
    </div>
  );
}

export function AlertCenter() {
  const router = useRouter();
  const [items, setItems] = useState<Alert[]>([]);
  const [unread, setUnread] = useState(0);
  const [now, setNow] = useState(0);
  const [open, setOpen] = useState(false);
  const [toasts, setToasts] = useState<Alert[]>([]);
  const [off, setOff] = useState(false);
  const box = useRef<HTMLDivElement>(null);

  const poll = useCallback(async () => {
    try {
      const res = await fetch("/api/notifications", { cache: "no-store" });
      if (res.status === 401) {
        setOff(true);
        return;
      }
      if (!res.ok) return;
      const data = (await res.json()) as { unread: number; items: Alert[] };
      setItems(data.items);
      setUnread(data.unread);
      setNow(Date.now());
      const newest = data.items[0]?.created_at;
      const last = readLast();
      // First visit on this browser: show the count, but no pop-ups for old alerts.
      if (last === null) {
        writeLast(newest ?? new Date().toISOString());
        return;
      }
      const fresh = data.items.filter((i) => !i.read && i.created_at > last).slice(0, 3);
      if (fresh.length) setToasts((t) => [...fresh.filter((f) => !t.some((x) => x.id === f.id)), ...t].slice(0, 4));
      if (newest && newest > last) writeLast(newest);
    } catch {
      /* offline: try again on the next poll */
    }
  }, []);

  useEffect(() => {
    const first = setTimeout(() => void poll(), 0);
    const timer = setInterval(() => {
      if (document.visibilityState === "visible") void poll();
    }, POLL_MS);
    const wake = () => {
      if (document.visibilityState === "visible") void poll();
    };
    document.addEventListener("visibilitychange", wake);
    window.addEventListener("focus", wake);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
      document.removeEventListener("visibilitychange", wake);
      window.removeEventListener("focus", wake);
    };
  }, [poll]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    const onClick = (e: MouseEvent) => {
      if (box.current && !box.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("mousedown", onClick);
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("mousedown", onClick);
    };
  }, [open]);

  const markRead = useCallback(
    async (ids: string[] | "all") => {
      try {
        await fetch("/api/notifications", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(ids === "all" ? { all: true } : { ids }) });
      } finally {
        void poll();
      }
    },
    [poll],
  );

  const closeToast = useCallback((id: string) => setToasts((t) => t.filter((x) => x.id !== id)), []);

  const openAlert = (a: Alert) => {
    setOpen(false);
    closeToast(a.id);
    void markRead([a.id]);
    if (a.link) router.push(a.link);
  };

  if (off) return null;
  return (
    <>
      <div className="alerts" ref={box}>
        <button type="button" className={`bell ${unread ? "on" : ""}`} onClick={() => setOpen((o) => !o)} aria-expanded={open} aria-label={`Alerts, ${unread} unread`}>
          <Bell />
          <span>Alerts</span>
          {unread ? <span className="bell-count">{unread > 99 ? "99+" : unread}</span> : null}
        </button>
        {open ? (
          <div className="alert-panel" role="dialog" aria-label="Alerts">
            <div className="row between">
              <b>Alerts</b>
              {unread ? (
                <button type="button" className="btn ghost sm" onClick={() => void markRead("all")}>
                  Mark all read
                </button>
              ) : (
                <span className="small faint">All caught up</span>
              )}
            </div>
            {items.length ? (
              <ul>
                {items.map((a) => (
                  <li key={a.id} className={a.read ? "read" : ""}>
                    <button type="button" onClick={() => openAlert(a)}>
                      <span className={`dot tone-${a.tone ?? "info"}`} />
                      <span>
                        <b>{a.title}</b>
                        {a.body ? <span className="small muted alert-text">{a.body}</span> : null}
                        <span className="small faint">{ago(a.created_at, now)}</span>
                      </span>
                    </button>
                  </li>
                ))}
              </ul>
            ) : (
              <div className="empty small">No alerts yet. Approval requests, hot trends and new drafts show up here.</div>
            )}
          </div>
        ) : null}
      </div>
      <div className="toasts" aria-live="polite">
        {toasts.map((t) => (
          <Toast key={t.id} a={t} onOpen={() => openAlert(t)} onClose={() => closeToast(t.id)} />
        ))}
      </div>
    </>
  );
}
