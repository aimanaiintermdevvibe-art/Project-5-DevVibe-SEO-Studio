# SEO Studio

Internal tool for DevVibe's blog. Every 12 hours it loops over all DevVibe services. For each one it finds live trends, researches keywords and writes an AI draft of the best topic. A person edits and approves every post; alerts show inside the app. Every blog is saved, measured each week, and the app learns from the results. Each week it also checks whether AI answers (Google AI Mode, Gemini) name DevVibe. Everything runs on free tools.

**Flow:** 12-hour loop over every service → live trends + keyword research (scored) → competitor check → SEO + AI brief → AI draft → quality gate → alert in the app → human edit → approval (in-app alert) → publish (by a person) → weekly analytics + AI answers check → learning feeds back into the scores and the AI writer.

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
| `SERPAPI_KEY` (optional) | https://serpapi.com/manage-api-key (250 searches/month). Used for competitor checks (stops at half the month), the weekly AI answers check (about 35 a month) and the dashboard's Google search-interest lines (1 per scan, about 60 a month). |
| `GSC_SITE_URL`, `GOOGLE_SERVICE_ACCOUNT_EMAIL`, `GOOGLE_PRIVATE_KEY` (optional, recommended) | Google Search Console for the weekly analytics. Steps below. |
| `UNSPLASH_ACCESS_KEY`, `PIXABAY_API_KEY` (optional, recommended) | Unsplash: https://unsplash.com/developers → New Application → **Access Key** (50 searches/hour). Pixabay: sign up, then https://pixabay.com/api/docs/ shows your key. Free photos for blog images (commercial use allowed). Without them, posts get diagrams only. |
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
2. SQL Editor → New query → paste `supabase/schema.sql` → Run. This creates all 12 tables.
3. Put the project URL and secret key in `.env.local` (and in Render later).

If `schema.sql` changes later, run it again in the **same** project; never create a new one. The script only adds what is missing and keeps your existing data. (The AI answers check needed no new table: it is saved in `settings`. The Backlinks page added one table, `links`: run the script once more after that update.)

Row Level Security is on with no policies, so only this server can read or write the data.

## Deploy on Render (free)

1. Push this folder to GitHub. The repository can be public: no keys are in it, because they live in `.env.local` and on Render only.
2. Render → New → **Blueprint** → connect the repository, or paste its public URL. A Blueprint reads `render.yaml`, which sets up the build, start command, free plan, region and health check. Give it any name, e.g. `devvibe-seo-studio`, and keep the branch `main`. Leave Blueprint Path empty.
3. Fill in the values Render asks for, copied from `.env.local` **without quotes**. This matters most for `GOOGLE_SERVICE_ACCOUNT_EMAIL`.
   - `GOOGLE_PRIVATE_KEY`: the whole key on one line, keeping the `\n` parts.
   - `APP_URL`: the Render address, e.g. `https://project-5-devvibe-seo-studio.onrender.com`.
   - `CRON_SECRET` and `DEMO_PASSWORD`: the **same** values as in `.env.local`. The demo accounts already exist in the shared Supabase database with that password.
   - `SESSION_SECRET`: Render generates it.
4. Click **Deploy Blueprint**, then check that `<APP_URL>/api/health` answers `{"ok":true}`. Sign in, then go to Settings → Connections and test Gemini and Search Console.
5. **After every push**: a repository added by its public URL does not redeploy on its own. Open the service → **Manual Deploy → Deploy latest commit**.
6. Free services sleep after 15 minutes without traffic; the scheduler below wakes them, and the first visit after a sleep takes about a minute.

Your PC and Render use the same Supabase database, so both show the same data. Keep `APP_URL=http://localhost:3000` in `.env.local`.

## The 12-hour loop and the weekly analytics (free)

`.github/workflows/scheduler.yml` runs:

- **Every 12 hours** (05:07 and 17:07 PKT), `scan`:
  1. `task=scan`: live trends and keyword research for every service, hot-trend alerts, publish reminders.
  2. Then one request per service (`task=draft&service=…`): the best new topic of that service gets a competitor check, brief, AI draft and quality gate (one AI revision if it fails). Writers get an alert in the app.
  3. After all drafts, one request per service (`task=images&service=…`): images for that service's new drafts (Flash-Lite models only, so drafts always come first).
- **Every Monday** (10:30 PKT), `weekly`: site health check, then weekly analytics and learning (`task=analytics`), then the AI answers check (`task=citations`), then the backlink check (`task=links`: are the links we built still live, dofollow or nofollow? plus new questions to answer and pages that name DevVibe without a link, from free sources, with an in-app alert).

The workflow is started on time by two free [cron-job.org](https://cron-job.org) jobs. GitHub's own schedule is not used: on free accounts it ran 7-13 hours late and sometimes skipped runs. Cron-job.org makes no Gemini calls; it only tells GitHub to start the workflow.

To turn it on, in the GitHub account that owns the repository:

1. **Settings → Secrets and variables → Actions → New repository secret**. Add:
   - `APP_URL`: the Render address, with no `/` at the end
   - `CRON_SECRET`: the same value as on Render
2. Open the **Actions** tab (next to Code, Issues, Pull requests). If it is missing, go to Settings → Actions → General → **Allow all actions** → Save.
3. Test it: Actions → **scheduler** → **Run workflow** → `scan`. It should end with a green tick.
4. Make a token for cron-job.org: GitHub → Settings → Developer settings → **Fine-grained tokens** → Generate new token. Repository access: only this repository. Permissions: **Actions: Read and write**.
5. On cron-job.org (free account, time zone **Asia/Karachi**), create two jobs:
   - URL (both): `https://api.github.com/repos/<owner>/<repo>/actions/workflows/scheduler.yml/dispatches`
   - Schedule: custom crontab `7 5,17 * * *` (scan) and `30 10 * * 1` (weekly)
   - Advanced: method **POST**; headers `Authorization: Bearer <token>`, `Accept: application/vnd.github+json`, `Content-Type: application/json`
   - Body: `{"ref":"main","inputs":{"task":"scan"}}` (scan) and `{"ref":"main","inputs":{"task":"weekly"}}` (weekly)
   - A successful start shows **204** in the job history. The token expires on the date you chose; make a new one before then and paste it into both jobs.

If one service's draft is slow (the free AI models sometimes take over 10 minutes), the run shows a yellow warning for it and goes on with the other services; the app keeps working and normally finishes that draft. Only real errors mark the run as failed.

You can also run it by hand from the Actions tab (choose `scan` or `weekly`), or in the app: **Scan trends now** and **Auto-draft now** (dashboard), **Run analytics now** (Analytics), **Check AI answers now** (AI answers).

Auto-drafting has safety limits in **Settings → Automation**: drafts per service per day (default 1, plus 1 for a hot trend), minimum score (55), and Gemini calls always kept free for the team (6 of the daily 20). Nothing is published without a person.

## What each part does

- **Dashboard**: KPI tiles with sparklines; **Trending now** with each topic's volume (searches, news stories, points or stars) and its Google search interest over the last 7 days (Google Trends through SerpApi, one search per scan for the top 5 topics). The best-scoring topic people actually search for is featured with a large chart. Below it: new trends per scan, new trends by service, Search Console clicks for the last 28 days, the content pipeline, free quotas, connections and the audience clock. Every chart has a hover readout, and the key ones can also be shown as a table.
- **Live trends**: Google Trends (11 countries), Google News per service and per sub-service, Hacker News, GitHub and 17 release/industry feeds, every 12 hours. Only topics that fit a DevVibe service and its buyers are kept; skipped items keep their reason.
- **Keyword bank** (new): the company has no target keywords, so the app researches them itself. Every 12 hours it runs Google Autocomplete for each sub-service in each audience's country. Weekly, it adds the searches people already find devvibe.com with (Search Console, with "quick wins" at position 8-20). It also takes the keywords in the old SEO file and the related searches from competitor checks. Local searches from markets DevVibe doesn't serve are filtered out. Mark keywords as **targets** to have them drafted first.
- **Opportunity score**: demand, freshness, service fit, lead value, ease of ranking and audience. A seventh part, **track record**, is added once the weekly analytics have evidence. It weighs up to 15%, scaled by how much data there is.
- **Competitors**: who ranks for the keyword (SerpApi) and what their pages contain: sections, length, schema and CTAs.
- **Brief and draft**: Gemini, in DevVibe's voice (learned from the blog). It uses the company's case studies as proof and names a client only when allowed. It picks the reader's budget range and follows the lessons learned from past posts. `[[PROOF]]` spots and `[[VERIFY]]` marks remain where a person must check.
  - Every Gemini call has a time limit: 2.5 minutes for writing, 1.5 for quick checks.
  - A model that is out of quota, overloaded or too slow is skipped for a while, and the next one is used.
  - On the free key, the bigger Flash models are often refused, so drafts are written by Flash-Lite. Enabling billing on the AI Studio project unlocks the bigger models and Google Search.
- **Images**: drafts come first. In the 12-hour run, images are added only after every service has its draft (`task=images`), and image work uses only the Flash-Lite models, so it never uses up the models that write drafts. Image calls have their own daily cap (`GEMINI_IMAGE_CHECKS_PER_DAY`, default 60, checked before every call and shown on the dashboard); a spot left empty by that limit or by a busy model is tried again on the next run. The app plans a featured image and about one image per 400 words (2-5 in the body), each placed after the first paragraph under the heading it illustrates. It never puts images in the quick answer, FAQs or conclusion. A section that explains a process, architecture, comparison or a set of benefits gets a **diagram** (at most one per post): a Napkin-style infographic the app draws itself from the section text, free and without a watermark. The AI picks one of 10 layouts (steps, timeline, cycle, layers, hub, cards, funnel, pyramid, comparison table, pros/cons or before/after) and an icon per item (from [Lucide](https://lucide.dev), ISC licence), in DevVibe colours. Napkin AI itself has no free API, so a writer who prefers a Napkin visual can make it on napkin.ai and add it with **Use this image**. **Every blog gets its own visuals:** a photo already shown in another blog (any published post, or any post from the last 90 days) is never used again, also when swapping; each blog's diagram gets a colour set unlike the last 3 diagrams; and the AI sees the layouts of the 10 most recent diagrams, so when several layouts fit a section equally well it picks one not used recently (the best fit always wins, and a third hub or cards in a row switches to the other). Other spots get a **photo** from Unsplash or Pixabay (both searched; Unsplash photos carry the "Photo by … on Unsplash" credit, chosen Pixabay photos are copied to Supabase storage because Pixabay does not allow hotlinking). Gemini looks at every candidate photo and uses it only when it is a clear match (8/10 or better); if nothing matches, the spot stays empty for the writer. An off-topic image is never added. Each image has SEO alt text, a caption and a file name. **Alt text keywords:** the featured image (the blog's first image) always carries the post's focus keyword; every other image carries the main keyword of the section it illustrates (a matching secondary keyword, or the section's own topic phrase), picked in the same planning call. If the AI leaves the keyword out, the app adds it ("Keyword: description"), and acronyms keep their spelling (AI, SaaS, USA). When the focus keyword is changed in the SEO fields, the featured image's alt text follows. For older drafts, **Add keywords to alt texts** in the Images section fixes them in one click (no AI calls), and the quality gate warns when an alt text misses its keyword. Each image can be swapped, removed, replaced with your own link or downloaded (diagrams as PNG). The featured image goes into the JSON-LD, and the HTML export includes the body images.
- **Quality gate**: length, keyword placement, stuffing, structure, quick answer, FAQs, internal links, authority source, CTA, duplicates, generic AI phrases, readability, tables, grammar and originality.
- **Backlinks page** (`lib/backlinks.ts`; free, a person in the loop for every link, no bots or automatic posting, which Google treats as link spam):
  1. **Import backlinks** from free tools for devvibe.com and up to 5 competitors: Google Search Console (Links → Export), Bing Webmaster Tools, Ahrefs' free backlink checker (copy the table and paste it), Moz Link Explorer (free account, CSV). Any CSV or pasted list of linking pages/sites works; re-importing updates instead of duplicating (up to 1,000 per site).
  2. **Link gap**: sites that link to competitors but not to us (with 2+ competitors imported, sites linking to 2 or more), government/university/Wikipedia and directories first, spam-looking domains (link farms, casinos, throwaway TLDs) left out. **Track** adds one to the tracker.
  3. **Directories and company profiles**: a checklist of real listings (Clutch, GoodFirms, DesignRush, Google Business Profile, Bing Places, LinkedIn, Crunchbase, PSEB, P@SHA, Australian and US listings), with **Write profile text with AI** (one call: tagline, short, medium and long descriptions, services, industries and keywords from Settings, no invented numbers).
  4. **Link tracker**: planned → posted → live (or lost/rejected). Adding the page with our link checks it at once; every Monday each posted or live link is checked again: still there, dofollow or nofollow, noindex page.
  5. **Q&A answers** tab (`lib/linkbuilding.ts`): questions that fit a DevVibe service, ranked by fit, buyer intent, freshness and how few answers they have. Free every Monday (and with **Find questions now**): Stack Exchange (Stack Overflow, AI, Software Engineering, Robotics, IoT, Electrical Engineering; past year, still open) and Ask HN (past 2 weeks). Reddit and Quora block automatic searches, so **Search Google** finds their questions (or forum threads) for one sub-service with one counted search. **Draft answer with AI** (a quick Flash-Lite call, never the blog drafts' budget) writes a genuinely helpful answer: no link and no company name on Stack Exchange, Reddit and Hacker News (they remove self-promotion); at most one relevant DevVibe link with a disclosure on Quora and forums. A person edits it and posts it from their real account; **I posted it** adds it to the tracker when it carries our link.
  6. **Web 2.0 articles** tab: a published post (from SEO Studio or the devvibe.com sitemap) rewritten as a new piece for Medium, LinkedIn, Dev.to or Hashnode (one quick call; new wording, only facts from the original, links back to it). The app shows how much repeats the original word for word, and each platform's way to credit devvibe.com (Dev.to front matter with `canonical_url`, Hashnode's "republishing" setting, Medium's import tool). **Published** adds the article's link to the tracker.
  7. **Outreach** tab: pages that name DevVibe without a link (free from Google News and Hacker News every Monday, optionally one Google search; pages that already link to us are added to our backlinks, sites that block automatic checks are kept as "not checked"), resource pages for a sub-service (one Google search, optionally universities and government only), and broken links on link-gap pages (free). Each page shows its contact email or contact page, broken links and competitor links. **Draft email with AI** writes a short email with one ask (the app lists the broken links itself, and our page is only suggested when it fits); **Open in email** prefills it, and **I sent it** adds the page to the tracker.
  - Google searches for backlinks are capped at 20 a month (SerpApi), and stop earlier when only the 25 searches kept for competitor research are left; the same search within a week is free (cached).
- **Links** (`lib/linkrules.ts`, `lib/links.ts`; free, no AI calls): every post links **at least 3 related DevVibe pages** (the service page, related articles or projects; the contact and home pages do not count) and **at least 1 authority source**: government sites (any country, e.g. .gov, gov.uk, gov.au), universities, Wikipedia, intergovernmental bodies (UN, OECD, World Bank, EU, WHO, ITU) or international standards bodies (ISO, IEC, IEEE). Links to software companies, vendors, cloud providers, consultancies, analysts or tech news sites are never kept. The brief names the Wikipedia article for the post's core concept, which the app checks with Wikipedia's free API before the draft. After every AI draft and revision the app enforces the rules: removes non-authority and dead external links (a `[[VERIFY]]` note asks for a proper source when the sentence had a figure), removes links to DevVibe pages that do not exist and images the AI wrote into the text, links a checked Wikipedia article if no authority source is left, and adds planned internal links (on their anchor text, or in a "Related reading" line before the FAQs) until there are 3. **Fix links** in the draft section does the same for existing drafts.
- **Tables**: the brief plans 1-3 tables where the content is really tabular (options compared, cost or budget ranges, timelines and phases, features by option, checklists with criteria), with the section and columns for each; the draft writes them as markdown tables (3-6 rows, 2-4 columns, short cells, no invented numbers). The quality gate warns (never blocks) when a long post has no table or a table is broken, so an AI revision adds or fixes it. Figures in a table (prices, percentages, multipliers, durations, counts) need a source: after every AI draft or revision, a `[[VERIFY]]` note listing them is added under any table whose figures have no source, so a person checks them before approval (the company's own budget ranges and case study results need none; names with numbers such as IEC 62443 or SOC 2 are not figures). A section with a table never also gets a diagram. In the preview, tables have a tinted header, striped rows and scroll sideways on phones; the export keeps plain tables, which WordPress turns into table blocks.
- **Grammar and originality** (free, in the Quality gate section of each post; runs by itself after every AI draft, AI revision and save, or with **Check again**):
  - Grammar and spelling: [LanguageTool](https://languagetool.org)'s free public API (no key, about 20 checks a minute), in the audience's English (US or UK). Each issue shows the sentence, the mistake and suggestions; a suggestion can be applied with one click, or the issue ignored. Product names, acronyms and our service terms are not flagged.
  - Originality (plagiarism): the draft is compared, 8 words at a time, with the top-ranking competitor pages, our most similar posts on devvibe.com and the most similar drafts in the app (pages are fetched for free and cached for a week). Any sentence that is also on another website is listed and gives a warning; 15% or more of the text blocks approval. An AI revision rewrites the matching sentences.
  - Optional **Search Google for 3 sentences**: exact-sentence search for a wider check of the web (3 SerpApi searches; 25 a month stay reserved for competitor research). A full web plagiarism scan needs a paid service, so writers can still use Duplichecker by hand.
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
- **Case studies**: industry, country, problem, solution, results in numbers, and whether the client may be named. Add them one by one, import a JSON list, or upload the case study HTML pages (or a ZIP of them): the AI fills in each one from the page and you check it; clients stay confidential until you allow naming.
- **Old JSON SEO file**: upload or paste it. The app shows what it found (organization and service `@id`s, people, keywords) and reuses it.
- **Budget ranges**: $0–5, $5–10, $10–50, $50–100, $100+, as the company gave them (edit the labels if they mean thousands). They replace the "ideal client" profile, since clients range from individuals to industrial companies.

Publishing stays locked until the contact details, at least one case study and the budget ranges are in place. Everything else works without them.

## Commands

- `npm run dev`: development server
- `npm run build` then `npm start`: production. If a build on your PC stops with "JavaScript heap out of memory" while `npm run dev` is running, stop the dev server, or run the build with `NODE_OPTIONS=--max-old-space-size=4096`.
- `npm run lint`: code checks
