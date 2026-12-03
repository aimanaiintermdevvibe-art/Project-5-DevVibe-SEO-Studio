import "server-only";
import { store } from "@/lib/db";
import { notify, WRITERS } from "@/lib/notify";
import type { PostRow } from "@/lib/db/types";

/**
 * Alerts the team in the app when an approved post's audience slot arrives (a person publishes it).
 * Runs with every 12-hour scan and, lazily, whenever someone has the app open (throttled to every
 * 5 minutes), so reminders are on time without an hourly job.
 */
export async function runReminders(): Promise<{ reminded: number }> {
  const s = store();
  const approved = await s.list<PostRow>("posts", { eq: { status: "approved" }, limit: 200 });
  const now = Date.now();
  let reminded = 0;
  for (const p of approved) {
    // Hot posts are "publish right away": the approval alert already says so.
    if (!p.slot || p.slot.mode === "now" || p.reminded_at) continue;
    if (new Date(p.slot.at).getTime() > now) continue;
    await s.update("posts", p.id, { reminded_at: new Date().toISOString() });
    await notify({
      type: "publish-reminder",
      title: `Time to publish: ${p.title ?? p.topic}`,
      body: `Its audience slot has arrived (${p.slot.label}). Copy the post into WordPress, then mark it published.`,
      link: `/posts/${p.id}#publish`,
      post_id: p.id,
      roles: WRITERS,
      users: [p.created_by, p.review?.submitted_by_id],
      tone: "warn",
    });
    reminded++;
  }
  return { reminded };
}

const globalReminders = globalThis as unknown as { __remindersAt?: number };

/** Cheap check used by the alerts endpoint: at most once every 5 minutes per server. */
export async function maybeRunReminders() {
  const last = globalReminders.__remindersAt ?? 0;
  if (Date.now() - last < 5 * 60000) return;
  globalReminders.__remindersAt = Date.now();
  try {
    await runReminders();
  } catch (err) {
    console.error("[reminders]", err);
  }
}
