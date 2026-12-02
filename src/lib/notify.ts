import "server-only";
import { newId, store } from "@/lib/db";
import type { NotificationRow, Role, SafeUser } from "@/lib/db/types";

/**
 * In-app alerts (replaces Discord). Alerts are saved in the "notifications" table and shown on the
 * same screen: a bell with the unread count and a pop-up for new ones (components/AlertCenter.tsx
 * polls /api/notifications every 30 seconds while the app is open).
 */

const KEEP_DAYS = 30;

export type NewAlert = Omit<NotificationRow, "id" | "created_at" | "read_by" | "users"> & { users?: (string | null | undefined)[] };

export async function notify(alert: NewAlert): Promise<void> {
  try {
    const users = [...new Set((alert.users ?? []).filter((u): u is string => !!u))];
    await store().insert("notifications", {
      id: newId(),
      created_at: new Date().toISOString(),
      ...alert,
      users: users.length ? users : undefined,
      read_by: [],
    });
  } catch (err) {
    console.error("[notify]", err);
  }
}

export function visibleTo(n: NotificationRow, user: Pick<SafeUser, "id" | "role">): boolean {
  const hasRoles = !!n.roles?.length;
  const hasUsers = !!n.users?.length;
  if (!hasRoles && !hasUsers) return true;
  return (hasRoles && n.roles!.includes(user.role)) || (hasUsers && n.users!.includes(user.id));
}

export type AlertItem = NotificationRow & { read: boolean };

export async function alertsFor(user: SafeUser, limit = 20): Promise<{ items: AlertItem[]; unread: number }> {
  const since = new Date(Date.now() - KEEP_DAYS * 86400000).toISOString();
  const rows = await store().list<NotificationRow>("notifications", { gte: ["created_at", since], order: ["created_at", "desc"], limit: 400 });
  const mine = rows.filter((n) => visibleTo(n, user)).map((n) => ({ ...n, read: (n.read_by ?? []).includes(user.id) }));
  return { items: mine.slice(0, limit), unread: mine.filter((n) => !n.read).length };
}

export async function markRead(user: SafeUser, ids: string[] | "all"): Promise<number> {
  const s = store();
  let targets: NotificationRow[];
  if (ids === "all") {
    const since = new Date(Date.now() - KEEP_DAYS * 86400000).toISOString();
    targets = (await s.list<NotificationRow>("notifications", { gte: ["created_at", since], limit: 400 })).filter((n) => visibleTo(n, user));
  } else {
    targets = [];
    for (const id of ids.slice(0, 50)) {
      const n = await s.get<NotificationRow>("notifications", id);
      if (n && visibleTo(n, user)) targets.push(n);
    }
  }
  let changed = 0;
  for (const n of targets) {
    if ((n.read_by ?? []).includes(user.id)) continue;
    await s.update("notifications", n.id, { read_by: [...(n.read_by ?? []), user.id] });
    changed++;
  }
  return changed;
}

/** Keeps the free database small. */
export async function cleanupAlerts() {
  const s = store();
  const old = new Date(Date.now() - KEEP_DAYS * 86400000).toISOString();
  const rows = await s.list<NotificationRow>("notifications", { order: ["created_at", "asc"], limit: 300 });
  for (const r of rows) {
    if (r.created_at >= old) break;
    await s.remove("notifications", r.id);
  }
}

/** Roles that write posts (they get trend and draft alerts). */
export const WRITERS: Role[] = ["writer", "admin"];
export const APPROVERS: Role[] = ["approver", "admin"];
