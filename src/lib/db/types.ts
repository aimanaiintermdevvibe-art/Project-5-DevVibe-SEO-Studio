import type { AudienceId } from "@/lib/audiences";

export type Role = "admin" | "approver" | "writer";

export type UserRow = {
  id: string;
  email: string;
  name: string;
  role: Role;
  password_hash: string;
  title?: string;
  created_at: string;
  updated_at: string;
};

export type SafeUser = Pick<UserRow, "id" | "email" | "name" | "role" | "title">;

export type SourceType =
  | "google-trends"
  | "google-news"
  | "hacker-news"
  | "github"
  | "tech-feed"
  | "autocomplete"
  | "search-console"
  | "seo-file"
  | "manual";

export type ScorePart = { key: string; label: string; value: number; weight: number; note: string };

export type Opportunity = {
  score: number;
  parts: ScorePart[];
  kind: "hot" | "planned";
  reasons: string[];
};

export type Match = {
  service: string;
  sub: string | null;
  fit: number;
  matched: string[];
  buyer: string[];
  noise: string[];
  softNoise?: string[];
  learner?: string[];
};

export type TrendRow = {
  id: string;
  fingerprint: string;
  status: "new" | "skipped" | "used" | "dismissed";
  audience: AudienceId;
  score: number;
  created_at: string;
  updated_at: string;
  title: string;
  source: SourceType;
  sourceLabel: string;
  url?: string;
  country?: string;
  traffic?: number;
  publishedAt?: string;
  summary?: string;
  related?: string[];
  buzz?: number;
  match?: Match;
  opportunity?: Opportunity;
  /** Gemini second opinion. `query` is the short Google search for the topic (used for search-interest charts). */
  ai?: { fits: boolean; buyerFit: number; angle: string; reason: string; model: string; query?: string };
  skipReason?: string;
  seenCount: number;
  lastSeen: string;
  postId?: string;
};

export type BriefOutline = { h2: string; notes: string; h3: string[] };

/** A planned table: the H2 it belongs under, what it shows, and its column headings. */
export type BriefTable = { section: string; purpose: string; columns: string[] };

export type Brief = {
  title_options: string[];
  primary_keyword: string;
  secondary_keywords: string[];
  search_intent: string;
  reader: string;
  angle: string;
  evergreen_angle: string;
  quick_answer: string;
  outline: BriefOutline[];
  faqs: { q: string; hint: string }[];
  internal_links: { url: string; anchor: string; where: string }[];
  cta: { offer: string; placement: string };
  proof_needed: string[];
  facts_to_verify: string[];
  slug: string;
  meta_title: string;
  meta_description: string;
  /** Tables the draft should contain (only where the content is really tabular). Older briefs have none. */
  tables?: BriefTable[];
  /** The English Wikipedia article that best explains the post's core concept (chosen by the AI). */
  wikipedia_topic?: string;
  /** Authority sources the app verified for this post (e.g. that Wikipedia article), for the writer to link. */
  sources?: { title: string; url: string }[];
  /** Budget range of the reader this post is written for (one of the company's ranges, or "Any"). */
  budget_range?: string;
  model?: string;
  generated_at?: string;
};

export type QualityCheck = {
  id: string;
  label: string;
  status: "pass" | "warn" | "fail";
  detail: string;
  blocking: boolean;
};

export type QualityReport = {
  checks: QualityCheck[];
  score: number;
  passed: boolean;
  words: number;
  proofMarkers: number;
  verifyMarkers: number;
  checked_at: string;
};

export type CompetitorPage = {
  url: string;
  domain: string;
  position?: number;
  title: string;
  words?: number;
  h2: string[];
  schema: string[];
  ctas: string[];
  error?: string;
};

export type CompetitorReport = {
  keyword: string;
  country: string;
  source: "serpapi" | "manual";
  results: CompetitorPage[];
  questions: string[];
  related: string[];
  bigBrands: number;
  checked_at: string;
};

export type PostStatus = "brief" | "draft" | "in_review" | "changes_requested" | "approved" | "published" | "archived";

export type HistoryItem = { at: string; by: string; action: string; note?: string };

export type PostRow = {
  id: string;
  status: PostStatus;
  service: string;
  sub_service: string | null;
  audience: AudienceId;
  created_by: string | null;
  created_at: string;
  updated_at: string;
  kind: "hot" | "planned";
  topic: string;
  source?: { type: SourceType; label: string; title: string; url?: string; traffic?: number; detected_at?: string; related?: string[] } | null;
  trend_id?: string | null;
  opportunity?: Opportunity | null;
  keyword_ideas: string[];
  extra_instructions?: string;
  competitors?: CompetitorReport | null;
  brief?: Brief | null;
  title?: string;
  meta_title?: string;
  meta_description?: string;
  slug?: string;
  excerpt?: string;
  primary_keyword?: string;
  draft_md?: string;
  draft_model?: string;
  linkedin_post?: string;
  faqs?: { q: string; a: string }[];
  quality?: QualityReport | null;
  facts_checked?: boolean;
  review?: {
    submitted_by?: string;
    submitted_by_id?: string;
    submitted_at?: string;
    decided_by?: string;
    decided_at?: string;
    decision?: "approved" | "changes_requested";
    note?: string;
  } | null;
  slot?: { at: string; label: string; mode: "now" | "slot" } | null;
  published_url?: string;
  published_at?: string;
  history: HistoryItem[];
  /** Created by the 12-hour service loop (not by a person). */
  auto?: boolean;
  /** The first AI draft, kept so the weekly learning can see what people changed. */
  ai_draft_md?: string;
  /** Budget range of the reader (copied from the brief, editable). */
  budget_range?: string;
  /** URL of an existing blog this post refreshes. */
  refresh_of?: string | null;
  /** When the in-app "time to publish" alert was sent. */
  reminded_at?: string;
  /** Featured and in-body images (lib/images.ts). Kept apart from the markdown and placed when rendering. */
  images?: PostImages | null;
  /** Grammar (LanguageTool) and originality checks of the draft (lib/proofing.ts). */
  proofing?: Proofing | null;
};

/** One grammar, spelling or style mistake found by LanguageTool. */
export type GrammarIssue = {
  id: string;
  message: string;
  /** Spelling, Grammar, Punctuation, Word choice, Style, Capitals… */
  category: string;
  rule: string;
  /** The sentence around the mistake; the mistake is context.slice(start, start + length). */
  context: string;
  start: number;
  length: number;
  replacements: string[];
  /** Text around the mistake that appears exactly once in the draft, so a suggestion can be applied with one click. */
  anchor?: { text: string; start: number; length: number };
};

/** A page whose text overlaps the draft (same 8-word runs). */
export type OriginalityMatch = { title: string; url?: string; kind: "competitor" | "site" | "post"; percent: number; examples: string[] };

export type Proofing = {
  at: string;
  /** draftHash() of the draft that was checked; a different hash means the draft changed since. */
  hash: string;
  grammar?: { language: string; issues: GrammarIssue[]; total: number; error?: string };
  /** percent = share of the draft's sentences also found on another page. */
  originality?: { percent: number; sources: number; matches: OriginalityMatch[]; error?: string };
  /** On demand: exact sentences searched on Google (SerpApi). */
  web?: { at: string; hash: string; searched: string[]; matches: { sentence: string; url: string; title: string; domain: string }[]; error?: string };
  /** Issues a person marked "Ignore" ("rule:word"), so they do not come back on the next check. */
  ignored?: string[];
};

/** Who made the image: the photographer (Unsplash / Pixabay) or the app (diagram). `url` is their page. */
export type ImageCredit = { name: string; url: string; source: "Unsplash" | "Pixabay" | "Diagram"; photoUrl?: string };

export type ImageCandidate = {
  src: string;
  thumb: string;
  width: number;
  height: number;
  credit: ImageCredit;
  score: number;
  why: string;
  /** "unsplash:<id>" / "pixabay:<id>", so one photo is not used twice in a post. */
  photoId?: string;
  /** Unsplash: endpoint to call when the photo is used (required by Unsplash). */
  downloadLocation?: string;
  /** Pixabay: the image is copied to our storage when chosen (Pixabay does not allow permanent hotlinking). */
  needsCopy?: boolean;
};

export type PostImage = {
  /** "featured" or "img-1", "img-2", … */
  id: string;
  role: "featured" | "inline";
  kind: "photo" | "diagram";
  /** The H2 the image belongs under (in-body images), and its position as a fallback when the heading is edited. */
  after?: string;
  afterIndex?: number;
  /** What the image must show; every photo is checked against this. */
  brief: string;
  /** Stock-photo search phrase. */
  query: string;
  /** Diagram spec as JSON (lib/diagram.ts: steps, layers or compare), drawn by the app. */
  diagram?: string;
  alt: string;
  /** Keyword the alt text carries: the focus keyword (featured image) or the section's main keyword (lib/alt.ts). */
  keyword?: string;
  caption?: string;
  /** SEO file name without extension. */
  filename: string;
  /** "missing": nothing relevant was found, a person adds the image (never an off-topic one). */
  status: "ready" | "missing";
  /** Missing only because of a limit or a busy AI model (not because nothing matched): the next scheduler run tries this spot again. */
  retry?: boolean;
  src?: string;
  thumb?: string;
  width?: number;
  height?: number;
  credit?: ImageCredit;
  /** Relevance 0-10 from the Gemini check. */
  score?: number;
  /** Why it was chosen, or why nothing was. */
  why?: string;
  /** Source and id of the photo ("unsplash:…"), so one photo is not used twice. */
  photoId?: string;
  /** Other photos that also passed the check (for "Swap"). */
  alternatives?: ImageCandidate[];
};

export type PostImages = { items: PostImage[]; at: string; note?: string };

export type EventRow = {
  id: string;
  created_at: string;
  type: string;
  post_id?: string | null;
  user_id?: string | null;
  note?: string;
  meta?: Record<string, unknown>;
};

export type CrawlRow = {
  id: string;
  created_at: string;
  [key: string]: unknown;
};

export type SettingRow = { id: string; updated_at?: string; value: unknown };

export type CacheRow = { id: string; created_at: string; value: unknown };

/* ------------------------------ in-app alerts ------------------------------ */

export type NotificationType = "approval" | "decision" | "hot-trends" | "auto-draft" | "publish-reminder" | "weekly-report" | "ai-answers" | "backlinks" | "scan" | "system";

export type NotificationRow = {
  id: string;
  created_at: string;
  type: NotificationType;
  title: string;
  body?: string;
  link?: string;
  post_id?: string | null;
  /** Who sees it: anyone with one of these roles, or one of these user ids. Neither = everyone. */
  roles?: Role[];
  users?: string[];
  read_by: string[];
  tone?: "info" | "good" | "warn" | "hot";
};

/* ------------------------------ keyword bank ------------------------------ */

/** Where the app found a keyword. The company has no target list, so the app builds it itself. */
export type KeywordSource = "autocomplete" | "search-console" | "seo-file" | "serp" | "brief";

export type KeywordRow = {
  id: string;
  keyword: string;
  status: "new" | "target" | "used" | "ignored";
  service: string;
  sub: string | null;
  audience: AudienceId;
  score: number;
  created_at: string;
  updated_at: string;
  sources: KeywordSource[];
  /** Best Google Autocomplete position seen (0 = first suggestion). */
  rank?: number;
  /** Search Console numbers for this query (last 28 days). */
  gsc?: { clicks: number; impressions: number; position: number; page?: string; at: string };
  /** Ranks on page 1-2 already (position 8-20): a small push can bring clicks. */
  quickWin?: boolean;
  match: Match;
  opportunity: Opportunity;
  postIds?: string[];
  seenCount: number;
  lastSeen: string;
};

/* ------------------------------ leads ------------------------------ */

export type LeadChannel = "contact-form" | "whatsapp" | "booking" | "email" | "phone" | "other";

export type LeadRow = {
  id: string;
  created_at: string;
  post_id?: string | null;
  url?: string;
  title?: string;
  service?: string;
  sub?: string | null;
  country?: string;
  audience?: AudienceId | "other";
  /** One of the company's budget ranges, e.g. "$10–50". */
  range: string;
  channel: LeadChannel;
  note?: string;
  created_by?: string;
  created_by_name?: string;
};

/* ------------------------------ backlinks (table "links") ------------------------------ */

/** How a link passes value: dofollow, or marked nofollow / ugc (user content) / sponsored. */
export type LinkRel = "dofollow" | "nofollow" | "ugc" | "sponsored" | "unknown";

/** A backlink imported from a free tool (Search Console, Bing, Ahrefs' free checker, Moz) for us or a competitor. */
export type BacklinkRow = {
  id: string;
  kind: "backlink";
  /** Domain the link points to: devvibe.com or a competitor. */
  target: string;
  status: "live";
  source_domain: string;
  /** The linking page (missing when a tool only lists linking sites). */
  source_url?: string;
  target_url?: string;
  anchor?: string;
  rel?: LinkRel;
  /** Domain/authority score the tool showed (Ahrefs DR, Moz DA, Semrush AS), if any. */
  authority?: number;
  tool: string;
  first_seen: string;
  last_seen: string;
  created_at: string;
  updated_at: string;
};

export type LinkTaskType = "directory" | "profile" | "qa" | "web2" | "outreach" | "pr" | "other";
/** planned → posted (submitted / published, waiting for the link) → live (link found) | lost (was live, gone) | rejected. */
export type LinkTaskStatus = "planned" | "posted" | "live" | "lost" | "rejected";

/** A link the team builds; the app checks the page every week. */
export type LinkTaskRow = {
  id: string;
  kind: "task";
  target: string;
  status: LinkTaskStatus;
  type: LinkTaskType;
  /** Site name or domain (e.g. "Clutch"). */
  site: string;
  /** Where to sign up or post (submission page). */
  site_url?: string;
  /** The page that carries (or will carry) our link: a profile, answer or article. */
  page_url?: string;
  /** Our page the link should point to. */
  target_url?: string;
  rel?: LinkRel;
  notes?: string;
  /** Directory from the checklist (lib/backlinks.ts DIRECTORIES). */
  directory_id?: string;
  last_checked?: string;
  check_note?: string;
  created_by?: string;
  created_at: string;
  updated_at: string;
  history: HistoryItem[];
};

/* ---------- Backlinks part 2: Q&A answers, Web 2.0 articles, outreach (all in the "links" table) ---------- */

export type QuestionSource = "stackexchange" | "hackernews" | "reddit" | "quora" | "forum";
export type QuestionStatus = "new" | "drafted" | "posted" | "skipped";

/** A question on a Q&A site or forum that DevVibe can answer helpfully (a person posts the answer). */
export type QuestionRow = {
  id: string;
  kind: "question";
  target: string;
  status: QuestionStatus;
  source: QuestionSource;
  /** "Stack Overflow", "r/SaaS", "Quora", "forum.example.com". */
  site: string;
  url: string;
  /** Where to read the full question: "se:<site>:<id>" or "hn:<id>". */
  ref?: string;
  title: string;
  excerpt?: string;
  tags?: string[];
  service: string;
  sub_service?: string | null;
  asked_at?: string;
  answers?: number;
  views?: number;
  score?: number;
  answered?: boolean;
  /** How worth answering it is (0-100): fit, buyer intent, freshness, few answers. */
  rank: number;
  found_at: string;
  found_by: string;
  draft?: { text: string; link_url?: string; link_reason?: string; fit?: number; notes?: string; model: string; at: string; by: string };
  answer_url?: string;
  task_id?: string;
  created_at: string;
  updated_at: string;
  history: HistoryItem[];
};

export type RepostPlatform = "medium" | "linkedin" | "devto" | "hashnode";

/** A blog post rewritten for a Web 2.0 platform; a person publishes it from the company account. */
export type RepostRow = {
  id: string;
  kind: "repost";
  target: string;
  status: "draft" | "posted";
  platform: RepostPlatform;
  source_url: string;
  source_title: string;
  post_id?: string;
  title: string;
  subtitle?: string;
  body: string;
  tags: string[];
  /** Share of 8-word runs copied from the original (0-100): high means too close to it. */
  overlap: number;
  model: string;
  created_by: string;
  page_url?: string;
  task_id?: string;
  created_at: string;
  updated_at: string;
  history: HistoryItem[];
};

export type OutreachType = "mention" | "resource" | "broken";
export type OutreachStatus = "new" | "drafted" | "sent" | "skipped";

/** A page worth an email: it names DevVibe without a link, lists resources, or has broken links. */
export type OutreachRow = {
  id: string;
  kind: "outreach";
  target: string;
  status: OutreachStatus;
  type: OutreachType;
  page_url: string;
  domain: string;
  title: string;
  snippet?: string;
  found_via: string;
  /** The site blocks automatic checks: a person opens it to see whether we are mentioned and linked. */
  unchecked?: boolean;
  service?: string;
  sub_service?: string | null;
  contact?: { emails: string[]; contact_url?: string; author?: string };
  /** Dead outbound links on the page (404/410 or the site no longer exists). */
  broken?: { url: string; text?: string; status: string }[];
  /** Competitors the page links to. */
  competitors?: string[];
  outbound?: number;
  our_url?: string;
  our_title?: string;
  draft?: { subject: string; body: string; model: string; at: string; by: string };
  task_id?: string;
  created_at: string;
  updated_at: string;
  history: HistoryItem[];
};
