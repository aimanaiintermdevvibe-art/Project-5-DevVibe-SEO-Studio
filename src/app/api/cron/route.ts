import crypto from "node:crypto";
import { env } from "@/lib/env";
import { runScan } from "@/lib/scan";
import { runCrawl } from "@/lib/crawler";
import { runReminders } from "@/lib/reminders";
import { autoDraftAll, autoDraftService, autoImagesService } from "@/lib/autodraft";
import { runWeeklyAnalytics } from "@/lib/analytics";
import { runCitationCheck } from "@/lib/citations";
import { SERVICES } from "@/lib/taxonomy";
import { checkAllTasks } from "@/lib/backlinks";
import { runLinkBuildingWeekly } from "@/lib/linkbuilding";

/**
 * Scheduler endpoint, called by the free GitHub Actions workflow (.github/workflows/scheduler.yml).
 *   GET /api/cron?task=scan                  -> every 12 hours: trends + keywords for every service, alerts, reminders
 *   GET /api/cron?task=draft&service=<slug>  -> right after the scan, once per service: auto-draft its best topic
 *   GET /api/cron?task=images&service=<slug> -> after ALL drafts (drafts first): images for that service's new drafts
 *   GET /api/cron?task=drafts                -> all services in one request, then their images (manual runs)
 *   GET /api/cron?task=crawl                -> weekly site health check
 *   GET /api/cron?task=analytics            -> weekly analytics and learning (after the crawl)
 *   GET /api/cron?task=citations            -> weekly AI answers check: does Google AI Mode / Gemini name DevVibe?
 *   GET /api/cron?task=links                -> weekly backlinks: are the links we built still live (dofollow?), plus new
 *                                              questions to answer and pages naming DevVibe without a link (free sources)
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
    if (task === "links") {
      const checked = await checkAllTasks();
      return Response.json({ ok: true, task, ...checked, found: await runLinkBuildingWeekly() });
    }
    if (task === "draft" || task === "images") {
      const service = params.get("service") ?? "";
      if (!SERVICES.some((s) => s.slug === service)) return Response.json({ ok: false, task, error: "Unknown service" }, { status: 400 });
      if (task === "images") {
        // Optional "hours" (1-168) widens the window for a one-off catch-up; the scheduler uses the default.
        const hours = Math.min(168, Math.max(1, Number(params.get("hours")) || 36));
        return Response.json({ ok: true, task, result: await autoImagesService(service, 2, hours) });
      }
      return Response.json({ ok: true, task, result: await autoDraftService(service, "12-hour loop") });
    }
    if (task === "drafts") return Response.json({ ok: true, task, results: await autoDraftAll("manual scheduler run") });
    if (task === "reminders") return Response.json({ ok: true, task, ...(await runReminders()) });
    if (task !== "scan") return Response.json({ ok: false, task, error: "Unknown task" }, { status: 400 });
    const scan = await runScan("cron");
    return Response.json({
      ok: true,
      task,
      // The scheduler drafts these one by one after the scan (each request stays short).
      services: SERVICES.map((s) => s.slug),
      scan: { ...scan, sources: scan.sources.filter((x) => x.error) },
    });
  } catch (err) {
    return Response.json({ ok: false, task, error: err instanceof Error ? err.message : String(err) }, { status: 500 });
  }
}
