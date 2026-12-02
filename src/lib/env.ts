import "server-only";

/** Reads an env var; treats empty values and "PASTE_..." placeholders as missing. */
function read(key: string): string | undefined {
  const value = process.env[key];
  if (!value) return undefined;
  const trimmed = value.trim();
  if (!trimmed || trimmed.startsWith("PASTE_")) return undefined;
  return trimmed;
}

export const env = {
  get geminiKey() {
    return read("GEMINI_API_KEY");
  },
  /** Optional: force a model for writing (briefs and drafts). Auto-picked when empty. */
  get geminiModel() {
    return read("GEMINI_MODEL");
  },
  /** Optional: force a model for quick checks (trend relevance). Auto-picked when empty. */
  get geminiFastModel() {
    return read("GEMINI_FAST_MODEL");
  },
  /** Soft daily cap for writing calls, so the free quota is not used up by accident. */
  get geminiDailyLimit() {
    return Number(read("GEMINI_DAILY_LIMIT") ?? 20);
  },
  /** Max AI relevance checks per day during automatic scans (uses the fast model). */
  get geminiScanChecksPerDay() {
    return Number(read("GEMINI_SCAN_CHECKS_PER_DAY") ?? 24);
  },
  get supabaseUrl() {
    return read("SUPABASE_URL");
  },
  get supabaseKey() {
    return read("SUPABASE_SECRET_KEY") ?? read("SUPABASE_SERVICE_ROLE_KEY");
  },
  get serpApiKey() {
    return read("SERPAPI_KEY");
  },
  get serpApiMonthlyLimit() {
    return Number(read("SERPAPI_MONTHLY_LIMIT") ?? 250);
  },
  get redditClientId() {
    return read("REDDIT_CLIENT_ID");
  },
  get redditClientSecret() {
    return read("REDDIT_CLIENT_SECRET");
  },
  get githubToken() {
    return read("GITHUB_TOKEN");
  },
  /** Google Search Console property, e.g. "sc-domain:devvibe.com" or "https://devvibe.com/". */
  get gscSiteUrl() {
    return read("GSC_SITE_URL");
  },
  /** Service account (free, Google Cloud) that was added as a user to the Search Console property. */
  get googleClientEmail() {
    return read("GOOGLE_SERVICE_ACCOUNT_EMAIL");
  },
  get googlePrivateKey() {
    // .env files keep the key on one line with literal "\n"; turn those back into line breaks.
    return read("GOOGLE_PRIVATE_KEY")?.replace(/^"|"$/g, "").replace(/\\n/g, "\n");
  },
  get sessionSecret() {
    return read("SESSION_SECRET");
  },
  get demoPassword() {
    return read("DEMO_PASSWORD");
  },
  get cronSecret() {
    return read("CRON_SECRET");
  },
  get appUrl() {
    return (read("APP_URL") ?? "http://localhost:3000").replace(/\/$/, "");
  },
  get isProduction() {
    return process.env.NODE_ENV === "production";
  },
};

export type KeyStatus = { key: string; label: string; set: boolean; required: boolean; note: string };

export function keyStatus(): KeyStatus[] {
  return [
    { key: "GEMINI_API_KEY", label: "Gemini API key", set: !!env.geminiKey, required: true, note: "Writes briefs and drafts (free AI Studio key)." },
    { key: "SUPABASE_URL + SUPABASE_SECRET_KEY", label: "Supabase database", set: !!(env.supabaseUrl && env.supabaseKey), required: true, note: "Without it, data is kept in a local file (fine on your PC, lost on Render restarts)." },
    { key: "SERPAPI_KEY", label: "SerpApi (competitors)", set: !!env.serpApiKey, required: false, note: "Finds who ranks for a keyword. 250 free searches a month." },
    {
      key: "GSC_SITE_URL + GOOGLE_SERVICE_ACCOUNT_EMAIL + GOOGLE_PRIVATE_KEY",
      label: "Google Search Console",
      set: !!(env.gscSiteUrl && env.googleClientEmail && env.googlePrivateKey),
      required: false,
      note: "Clicks, impressions and rankings for the weekly analytics, plus the keywords people already find the site with. Free.",
    },
    { key: "SESSION_SECRET", label: "Session secret", set: !!env.sessionSecret, required: true, note: "Signs login cookies. Already generated for you." },
    { key: "CRON_SECRET", label: "Scheduler secret", set: !!env.cronSecret, required: true, note: "Protects the 12-hour scan and weekly analytics links. Already generated for you." },
    { key: "REDDIT_CLIENT_ID + REDDIT_CLIENT_SECRET", label: "Reddit (optional)", set: !!(env.redditClientId && env.redditClientSecret), required: false, note: "Adds Reddit communities to the trend scan. Free app at reddit.com/prefs/apps." },
    { key: "APP_URL", label: "App address", set: !!process.env.APP_URL, required: false, note: "Set it to the Render URL after deploying (used by the scheduler)." },
  ];
}
