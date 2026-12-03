# SEO Studio

Internal tool for DevVibe's blog. Every 2 hours it scans live trends for all DevVibe services (keyword research every 12 hours). Each day it writes an AI draft of the best topic across them, plus one for a hot trend. A person edits and approves every post; alerts show inside the app. Every blog is saved, measured each week, and the app learns from the results. Each week it also checks whether AI answers (Google AI Mode, Gemini) name DevVibe. Everything runs on free tools.

**Flow:** 2-hour scan of every service → live trends + keyword research (scored) → daily pick of the best topic → competitor check → SEO + AI brief → AI draft → quality gate → alert in the app → human edit → approval (in-app alert) → publish (by a person) → weekly analytics + AI answers check → learning feeds back into the scores and the AI writer.

## Run it on your PC

1. Install Node.js 22.
2. Open a terminal in this folder and run `npm install`.
3. Open `.env.local` and paste your keys (see below). `SESSION_SECRET`, `CRON_SECRET` and `DEMO_PASSWORD` are already generated.
4. Run `npm run dev` and open http://localhost:3000.
5. Sign in with a demo account. The password is `DEMO_PASSWORD` in `.env.local`.
   - `admin@devvibe.demo`: settings, accounts, automation, everything
   - `writer@devvibe.demo`: edits AI drafts and writes posts; gets trend and draft alerts
   - `approver@devvibe.demo`: approves or sends back posts; gets approval alerts

Without Supabase keys, data is saved in `.data/db.json` (fine for testing on your PC).

## Keys (all free)

| Variable | Where to get it |
| --- | --- |
| `GEMINI_API_KEY` | https://aistudio.google.com/apikey |
| `SUPABASE_URL`, `SUPABASE_SECRET_KEY` | Supabase project → Project Settings → API (use the **secret** key, never the publishable one in code that runs in the browser) |
| `SERPAPI_KEY` (optional) | https://serpapi.com/manage-api-key (250 searches/month). Used for competitor checks and the weekly AI answers check (about 35 searches a month). |
| `GSC_SITE_URL`, `GOOGLE_SERVICE_ACCOUNT_EMAIL`, `GOOGLE_PRIVATE_KEY` (optional, recommended) | Google Search Console for the weekly analytics. Steps below. |
| `GITHUB_TOKEN` (optional) | GitHub → Settings → Developer settings → Fine-grained tokens → public repositories, no permissions. Raises the GitHub trend source's rate limit (useful on Render). |

`GEMINI_MODEL` and `GEMINI_FAST_MODEL` stay blank: the app picks the newest free Flash and Flash-Lite models itself.

Restart the app after changing `.env.local`. Never commit `.env.local` or paste keys in chat. Discord and Reddit are no longer used: alerts are in the app, and Reddit no longer gives out new API keys.

### Google Search Console (weekly analytics)

1. Google Cloud console → new project → APIs & Services → enable **Google Search Console API**.
2. IAM & Admin → Service accounts → create one → Keys → Add key → JSON.
3. From the JSON, copy `client_email` into `GOOGLE_SERVICE_ACCOUNT_EMAIL` and `private_key` into `GOOGLE_PRIVATE_KEY` (one line, in quotes, keep the `\n`).
4. Search Console → Settings → Users and permissions → Add user → the `client_email` (Restricted is enough).
5. `GSC_SITE_URL` is `sc-domain:devvibe.com` for a domain property, or `https://devvibe.com/` for a URL-prefix property.
6. Settings → Connections → **Test Search Console**.

Without it, the analytics still run (blog library, leads, approvals, SerpApi rank checks), but there are no clicks, impressions or rankings to learn from.

## Set up Supabase (once)

1. Create a free project at https://supabase.com.
2. SQL Editor → New query → paste `supabase/schema.sql` → Run. This creates all 11 tables.
3. Put the project URL and secret key in `.env.local` (and in Render later).

If `schema.sql` changes later, run it again in the **same** project; never create a new one. The script only adds what is missing and keeps your existing data. (The AI answers check needed no new table: it is saved in `settings`.)

Row Level Security is on with no policies, so only this server can read or write the data.

## Deploy on Render (free)

1. Push this folder to a private GitHub repository.
2. Render → New → Blueprint → choose the repository (it reads `render.yaml`).
3. In the service's Environment tab, add the same values as `.env.local`. Set `APP_URL` to the Render address, e.g. `https://project-5-devvibe-seo-studio.onrender.com`.
4. Free services sleep after 15 minutes without traffic; the scheduler below wakes it.

## The 2-hour scan, the daily draft and the weekly analytics (free)

`.github/workflows/scheduler.yml` runs:

- **Every 2 hours** (minute 7 of every even UTC hour = 05:07, 07:07, 09:07 … PKT):
  1. `task=scan`: live trends for every service, hot-trend alerts, publish reminders. Keyword research and the per-sub-service news searches run only on the first scan after 12 hours. Keywords change slowly, and running them every 2 hours could get the app blocked by Google.
  2. `task=draft`: the app writes the next draft only if today's limits allow. The best topic across **all** services gets a competitor check, brief, AI draft and quality gate (one AI revision if it fails), and writers get an alert in the app. Services take turns, because each recent auto-draft lowers that service's topics a little.
- **Every Monday** (05:30 UTC): site health check, then weekly analytics and learning (`task=analytics`), then the AI answers check (`task=citations`).

In the GitHub repository → Settings → Secrets and variables → Actions, add:

- `APP_URL`: the Render address
- `CRON_SECRET`: the same value as in Render

You can also run it by hand from the Actions tab (choose `scan` or `weekly`), or in the app: **Scan trends now** and **Auto-draft now** (dashboard), **Run analytics now** (Analytics), **Check AI answers now** (AI answers).

Auto-drafting has safety limits in **Settings → Automation**:

- planned drafts per day across all services: default **1**, for one post every 24 hours
- the draft hour: default **09:00 PKT**, so the draft is ready for the working day
- **1 extra** draft a day for a hot trend, at any hour
- minimum score: 55
- Gemini calls always kept free for the team: 6 of the daily 20

That is at most 2 drafts, or about 4–6 Gemini writing calls and 2 SerpApi searches a day. **Auto-draft now** on the dashboard skips the draft hour but keeps the daily limit. Nothing is published without a person.

## What each part does

- **Live trends**: Google Trends (11 countries), Google News per service and per sub-service, Hacker News, GitHub and 17 release/industry feeds, every 2 hours (the per-sub-service news searches every 12 hours). Only topics that fit a DevVibe service and its buyers are kept; skipped items keep their reason.
- **Keyword bank** (new): the company has no target keywords, so the app researches them itself. Every 12 hours it runs Google Autocomplete for each sub-service in each audience's country. Weekly, it adds the searches people already find devvibe.com with (Search Console, with "quick wins" at position 8-20). It also takes the keywords in the old SEO file and the related searches from competitor checks. Local searches from markets DevVibe doesn't serve are filtered out. Mark keywords as **targets** to have them drafted first.
- **Opportunity score**: demand, freshness, service fit, lead value, ease of ranking and audience. A seventh part, **track record**, is added once the weekly analytics have evidence. It weighs up to 15%, scaled by how much data there is.
- **Competitors**: who ranks for the keyword (SerpApi) and what their pages contain: sections, length, schema and CTAs.
- **Brief and draft**: Gemini, in DevVibe's voice (learned from the blog). It uses the company's case studies as proof and names a client only when allowed. It picks the reader's budget range and follows the lessons learned from past posts. `[[PROOF]]` spots and `[[VERIFY]]` marks remain where a person must check.
- **Quality gate**: length, keyword placement, stuffing, structure, quick answer, FAQs, internal links, sources, CTA, duplicates, generic AI phrases and readability.
- **In-app alerts** (replaces Discord): a bell with the unread count plus pop-ups on the same screen. Approvers are alerted when a post needs approval. Writers get alerts for hot trends, new AI drafts, decisions and publish reminders. Everyone gets the weekly report.
- **Approval**: the approver approves in the app. Hot trends publish right after approval; planned posts go in the audience's morning slot.
- **Publish**: WordPress is not connected yet, so a person pastes the exported HTML. Contact and booking links carry UTM tags (`utm_campaign=<slug>`) so leads show which blog they came from. JSON-LD matches the site's existing graph and reuses the `@id` values from the old SEO file.
- **Leads** (new): log each enquiry with its blog, country, channel and budget range.
- **Weekly analytics** (new): one library of every blog (tool-made and older site posts) with clicks, impressions, position, top searches and leads. Blogs are flagged **refresh** (stuck at position 8-20 or declining) or **retire** (no visibility after 90 days, or off-topic), with a one-click refresh. It also runs the plan's **SEO team test** (tool posts vs other posts, per post) and shows the team's pipeline numbers.
- **Learning** (new): every week the app rebuilds each service's and sub-service's track record (results, leads by budget, approvals) and each trend source's approval rate. It writes up to 8 lessons for the AI writer from approver notes, what people changed in AI drafts, and the best and worst posts. Then it re-scores the keyword bank. Admins can drop lessons or add their own in Settings.
- **AI answers** (new): every Monday the app asks Google AI Mode (through SerpApi, one search per question) and Gemini up to 12 buyer questions, such as "Best AI agent development companies in the USA". It shows whether each answer names DevVibe or links to devvibe.com, which companies are recommended instead, and which sites the answers rely on. Those sites are where a mention helps most. Admins edit the questions on the page. On the free AI Studio key, Gemini can't use Google Search, so it answers from its own knowledge. ChatGPT and Perplexity are not checked because their APIs are paid.
- **Site health**: read-only weekly check of devvibe.com: AI crawler access, llms.txt (plus a suggested new one), sitemaps, schema, titles, descriptions, alt text and off-topic posts.

## What the company provides (Settings)

- **Contact details**: contact form, WhatsApp and booking link. There are no special offers; every post ends with a clear contact step.
- **Case studies**: industry, country, problem, solution, results in numbers, and whether the client may be named. Add them one by one or import a JSON list.
- **Old JSON SEO file**: upload or paste it. The app shows what it found (organization and service `@id`s, people, keywords) and reuses it.
- **Budget ranges**: $0–5, $5–10, $10–50, $50–100, $100+, as the company gave them (edit the labels if they mean thousands). They replace the "ideal client" profile, since clients range from individuals to industrial companies.

Publishing stays locked until the contact details, at least one case study and the budget ranges are in place. Everything else works without them.

## Commands

- `npm run dev`: development server
- `npm run build` then `npm start`: production
- `npm run lint`: code checks
