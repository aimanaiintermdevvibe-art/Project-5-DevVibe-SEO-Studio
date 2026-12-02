import { after } from "next/server";
import { getUser } from "@/lib/auth";
import { alertsFor, markRead } from "@/lib/notify";
import { maybeRunReminders } from "@/lib/reminders";

/**
 * In-app alerts for the signed-in user (polled every 30 seconds by components/AlertCenter.tsx).
 *   GET  -> { unread, items }
 *   POST { ids: string[] } or { all: true } -> marks them read
 */
export async function GET() {
  const user = await getUser();
  if (!user) return Response.json({ error: "Sign in first." }, { status: 401 });
  // Publish slots are checked whenever someone has the app open (no hourly job needed).
  after(maybeRunReminders);
  const { items, unread } = await alertsFor(user, 20);
  return Response.json(
    { unread, items: items.map(({ id, created_at, type, title, body, link, tone, read }) => ({ id, created_at, type, title, body, link, tone, read })) },
    { headers: { "Cache-Control": "no-store" } },
  );
}

export async function POST(req: Request) {
  const user = await getUser();
  if (!user) return Response.json({ error: "Sign in first." }, { status: 401 });
  const body = (await req.json().catch(() => ({}))) as { ids?: unknown; all?: unknown };
  const ids = body.all === true ? "all" : Array.isArray(body.ids) ? body.ids.filter((x): x is string => typeof x === "string") : [];
  const changed = await markRead(user, ids);
  return Response.json({ ok: true, changed });
}
