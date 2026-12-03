import crypto from "node:crypto";
import { env } from "@/lib/env";
import { runScan } from "@/lib/scan";
import { runCrawl } from "@/lib/crawler";
import { runReminders } from "@/lib/reminders";
import { autoDraftNext, autoDraftUntilDone } from "@/lib/autodraft";
import { runWeeklyAnalytics } from "@/lib/analytics";
import { runCitationCheck } from "@/lib/citations";

/**
 * Scheduler endpoint, called by the free GitHub Actions workflow (.github/workflows/scheduler.yml).
 *   GET /api/cron?task=scan                 -> every 2 hours: trends for every service (keywords every 12 hours), alerts, reminders
 *   GET /api/cron?task=draft                -> right after the scan: writes the next draft if today's limits allow
 *                                              (1 planned a day from the draft hour + 1 for a hot trend); the
 *                                              scheduler repeats it while it answers "drafted" (max 3)
 *   GET /api/cron?task=drafts               -> drafts until today's limits are reached, in one request (manual runs)
 *   GET /api/cron?task=crawl                -> weekly site health check
 *   GET /api/cron?task=analytics            -> weekly analytics and learning (after the crawl)
 *   GET /api/cron?task=citations            -> weekly AI answers check: does Google AI Mode / Gemini name DevVibe?
 *   GET /api/cron?task=reminders            -> publish reminders only
 * Requires the header:  Authorization: Bearer <CRON_SECRET>
 */
export const maxDuration = 600;

function authorized(req: Request): boolean {
  const secret = env.cronSecret;
  if (!secret) return false;
  const given = req.headers.get("authorization")?.replace(/^Bearer\s+/i, "") ?? "";
  const a = Buffer.from(given);
  const b = Buffer.from(secret);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export async function GET(req: Request) {
  if (!authorized(req)) return Response.json({ error: "unauthorized" }, { status: 401 });
  const params = new URL(req.url).searchParams;
  const raw = params.get("task") ?? "scan";
  const task = raw === "hourly" ? "scan" : raw; // old name, kept so an old workflow still works
  try {
    if (task === "crawl") {
      const r = await runCrawl();
      return Response.json({ ok: true, task, summary: r.summary, ms: r.ms });
    }
    if (task === "analytics") {
      const r = await runWeeklyAnalytics("cron");
      return Response.json({ ok: true, task, week: r.id, totals: r.totals, pipeline: r.pipeline, learned: r.learned.changes, ms: r.ms });
    }
    if (task === "citations") {
      const r = await runCitationCheck("cron");
      return Response.json({ ok: true, task, summary: r.summary, changes: r.changes, notes: r.notes, ms: r.ms });
    }
    if (task === "draft") return Response.json({ ok: true, task, result: await autoDraftNext("2-hour loop") });
    if (task === "drafts") return Response.json({ ok: true, task, results: await autoDraftUntilDone("manual scheduler run") });
    if (task === "reminders") return Response.json({ ok: true, task, ...(await runReminders()) });
    if (task !== "scan") return Response.json({ ok: false, task, error: "Unknown task" }, { status: 400 });
    const scan = await runScan("cron");
    // Keep the answer short: per-service details and failed sources only (the full list is in the app).
    return Response.json({ ok: true, task, scan: { ...scan, sources: scan.sources.filter((x) => x.error) } });
  } catch (err) {
    return Response.json({ ok: false, task, error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
