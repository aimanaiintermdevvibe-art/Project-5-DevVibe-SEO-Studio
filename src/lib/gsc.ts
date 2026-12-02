import "server-only";
import crypto from "node:crypto";
import { env } from "@/lib/env";

/**
 * Google Search Console (free) for the weekly analytics: clicks, impressions, CTR and position per page,
 * per query and per country. Uses a Google Cloud service account (no extra library):
 *   1. Google Cloud console → create a project → enable "Google Search Console API".
 *   2. Create a service account → Keys → Add key → JSON. Copy client_email and private_key into .env.local.
 *   3. Search Console → Settings → Users and permissions → Add user → the service account email (Restricted is enough).
 *   4. GSC_SITE_URL = "sc-domain:devvibe.com" (domain property) or "https://devvibe.com/" (URL-prefix property).
 */

export type GscRow = { keys: string[]; clicks: number; impressions: number; ctr: number; position: number };

export function gscEnabled(): boolean {
  return !!(env.gscSiteUrl && env.googleClientEmail && env.googlePrivateKey);
}

const globalToken = globalThis as unknown as { __gscToken?: { value: string; until: number } };

async function token(): Promise<string> {
  const hit = globalToken.__gscToken;
  if (hit && hit.until > Date.now()) return hit.value;
  const now = Math.floor(Date.now() / 1000);
  const enc = (o: unknown) => Buffer.from(JSON.stringify(o)).toString("base64url");
  const unsigned = `${enc({ alg: "RS256", typ: "JWT" })}.${enc({
    iss: env.googleClientEmail,
    scope: "https://www.googleapis.com/auth/webmasters.readonly",
    aud: "https://oauth2.googleapis.com/token",
    iat: now,
    exp: now + 3600,
  })}`;
  let signature: string;
  try {
    signature = crypto.createSign("RSA-SHA256").update(unsigned).sign(env.googlePrivateKey!).toString("base64url");
  } catch {
    throw new Error("GOOGLE_PRIVATE_KEY could not be read. Paste the private_key value from the service account JSON (with its \\n line breaks).");
  }
  const res = await fetch("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion: `${unsigned}.${signature}` }),
    signal: AbortSignal.timeout(20000),
  });
  const data = (await res.json().catch(() => ({}))) as { access_token?: string; expires_in?: number; error_description?: string; error?: string };
  if (!res.ok || !data.access_token) throw new Error(`Google sign-in failed: ${data.error_description ?? data.error ?? res.status}`);
  globalToken.__gscToken = { value: data.access_token, until: Date.now() + ((data.expires_in ?? 3600) - 120) * 1000 };
  return data.access_token;
}

export async function gscQuery(opts: { startDate: string; endDate: string; dimensions: ("page" | "query" | "country" | "date")[]; rowLimit?: number }): Promise<GscRow[]> {
  if (!gscEnabled()) throw new Error("Search Console is not connected.");
  const url = `https://searchconsole.googleapis.com/webmasters/v3/sites/${encodeURIComponent(env.gscSiteUrl!)}/searchAnalytics/query`;
  const res = await fetch(url, {
    method: "POST",
    headers: { Authorization: `Bearer ${await token()}`, "Content-Type": "application/json" },
    body: JSON.stringify({ startDate: opts.startDate, endDate: opts.endDate, dimensions: opts.dimensions, rowLimit: opts.rowLimit ?? 1000, type: "web" }),
    signal: AbortSignal.timeout(30000),
  });
  const data = (await res.json().catch(() => ({}))) as { rows?: GscRow[]; error?: { message?: string } };
  if (!res.ok) {
    const hint = res.status === 403 ? " Add the service account email as a user of the Search Console property." : "";
    throw new Error(`Search Console answered ${res.status}: ${data.error?.message ?? "error"}.${hint}`);
  }
  return data.rows ?? [];
}

export async function gscStatus(): Promise<{ ok: boolean; message: string }> {
  if (!gscEnabled()) return { ok: false, message: "Add GSC_SITE_URL, GOOGLE_SERVICE_ACCOUNT_EMAIL and GOOGLE_PRIVATE_KEY to .env.local first." };
  try {
    const end = new Date(Date.now() - 3 * 86400000).toISOString().slice(0, 10);
    const start = new Date(Date.now() - 9 * 86400000).toISOString().slice(0, 10);
    const rows = await gscQuery({ startDate: start, endDate: end, dimensions: ["page"], rowLimit: 5 });
    const clicks = rows.reduce((s, r) => s + r.clicks, 0);
    return { ok: true, message: `Connected to ${env.gscSiteUrl}. Top pages last week: ${rows.length}, ${clicks} clicks.` };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : String(err) };
  }
}

/** Search Console country codes are ISO alpha-3 (e.g. "usa"). */
export const ALPHA3: Record<string, string> = { usa: "US", gbr: "GB", deu: "DE", nld: "NL", irl: "IE", fra: "FR", aus: "AU", are: "AE", sau: "SA", qat: "QA", pak: "PK" };
