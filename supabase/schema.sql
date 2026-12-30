-- SEO Studio database (Supabase free plan).
-- Run once: Supabase dashboard → SQL Editor → New query → paste this file → Run.
-- Safe to run again after an update: it only adds what is missing.
-- Every table keeps a few real columns for filtering plus a jsonb "data" column for the rest.
-- Row Level Security is ON with no policies, so only the server (secret key) can read or write.

create table if not exists public.users (
  id uuid primary key,
  email text not null unique,
  name text not null,
  role text not null check (role in ('admin', 'approver', 'writer')),
  password_hash text not null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  data jsonb not null default '{}'::jsonb
);

create table if not exists public.settings (
  id text primary key,
  updated_at timestamptz not null default now(),
  data jsonb not null default '{}'::jsonb
);

create table if not exists public.trends (
  id uuid primary key,
  fingerprint text not null unique,
  status text not null default 'new',
  audience text not null,
  score integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  data jsonb not null default '{}'::jsonb
);
create index if not exists trends_created_idx on public.trends (created_at desc);
create index if not exists trends_status_score_idx on public.trends (status, score desc);

create table if not exists public.posts (
  id uuid primary key,
  status text not null,
  service text not null,
  sub_service text,
  audience text not null,
  created_by uuid references public.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  data jsonb not null default '{}'::jsonb
);
create index if not exists posts_status_idx on public.posts (status, updated_at desc);

create table if not exists public.events (
  id uuid primary key,
  type text not null,
  post_id uuid references public.posts (id) on delete cascade,
  user_id uuid,
  created_at timestamptz not null default now(),
  data jsonb not null default '{}'::jsonb
);
create index if not exists events_created_idx on public.events (created_at desc);

create table if not exists public.crawls (
  id uuid primary key,
  created_at timestamptz not null default now(),
  data jsonb not null default '{}'::jsonb
);

create table if not exists public.cache (
  id text primary key,
  created_at timestamptz not null default now(),
  data jsonb not null default '{}'::jsonb
);

-- In-app alerts (replaces Discord).
create table if not exists public.notifications (
  id uuid primary key,
  type text not null,
  created_at timestamptz not null default now(),
  data jsonb not null default '{}'::jsonb
);
create index if not exists notifications_created_idx on public.notifications (created_at desc);

-- Keyword bank the app builds itself (no target list from the company).
create table if not exists public.keywords (
  id text primary key,
  status text not null default 'new',
  service text not null,
  audience text not null,
  score integer not null default 0,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  data jsonb not null default '{}'::jsonb
);
create index if not exists keywords_service_score_idx on public.keywords (service, score desc);
create index if not exists keywords_status_idx on public.keywords (status, score desc);

-- Leads, tagged by post, service, country and budget range.
create table if not exists public.leads (
  id uuid primary key,
  post_id uuid references public.posts (id) on delete set null,
  created_at timestamptz not null default now(),
  data jsonb not null default '{}'::jsonb
);
create index if not exists leads_created_idx on public.leads (created_at desc);

-- Weekly analytics reports (one row per ISO week, e.g. 2026-W49).
create table if not exists public.analytics (
  id text primary key,
  created_at timestamptz not null default now(),
  data jsonb not null default '{}'::jsonb
);

-- Backlinks: imported backlink lists (ours and competitors', kind = 'backlink') and the links
-- the team builds (kind = 'task': directories, profiles, answers, outreach), checked every week.
create table if not exists public.links (
  id text primary key,
  kind text not null,
  target text not null,
  status text not null default 'live',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  data jsonb not null default '{}'::jsonb
);
create index if not exists links_kind_target_idx on public.links (kind, target);
create index if not exists links_status_idx on public.links (status, updated_at desc);

-- Lock everything down: no public access, server only.
alter table public.users enable row level security;
alter table public.settings enable row level security;
alter table public.trends enable row level security;
alter table public.posts enable row level security;
alter table public.events enable row level security;
alter table public.crawls enable row level security;
alter table public.cache enable row level security;
alter table public.notifications enable row level security;
alter table public.keywords enable row level security;
alter table public.leads enable row level security;
alter table public.analytics enable row level security;
alter table public.links enable row level security;

revoke all on public.users, public.settings, public.trends, public.posts, public.events, public.crawls, public.cache,
  public.notifications, public.keywords, public.leads, public.analytics, public.links from anon, authenticated;
grant all on public.users, public.settings, public.trends, public.posts, public.events, public.crawls, public.cache,
  public.notifications, public.keywords, public.leads, public.analytics, public.links to service_role;
