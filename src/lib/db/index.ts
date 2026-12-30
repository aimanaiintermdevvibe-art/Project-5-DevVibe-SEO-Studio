import "server-only";
import { promises as fs } from "node:fs";
import path from "node:path";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { env } from "@/lib/env";

/**
 * One small storage interface with two drivers:
 * - Supabase (production): set SUPABASE_URL and SUPABASE_SECRET_KEY.
 * - Local JSON file in .data/ (your PC, demo): used when Supabase keys are missing.
 */

export type Table = "users" | "settings" | "trends" | "posts" | "events" | "crawls" | "cache" | "notifications" | "keywords" | "leads" | "analytics" | "links";
type Value = string | number | boolean | null;
export type Row = { id: string } & Record<string, unknown>;

export type Query = {
  eq?: Record<string, Value>;
  in?: [string, Value[]];
  gte?: [string, string | number];
  order?: [string, "asc" | "desc"];
  limit?: number;
};

export interface Store {
  kind: "supabase" | "local";
  list<T>(table: Table, query?: Query): Promise<T[]>;
  get<T>(table: Table, id: string): Promise<T | null>;
  insert<T>(table: Table, row: Row): Promise<T>;
  update<T>(table: Table, id: string, patch: Record<string, unknown>): Promise<T>;
  upsert<T>(table: Table, row: Row): Promise<T>;
  /** Writes many full rows at once (insert or replace by id). */
  upsertMany(table: Table, rows: Row[]): Promise<void>;
  remove(table: Table, id: string): Promise<void>;
  count(table: Table, query?: Query): Promise<number>;
}

/** Real columns per table in Supabase. Everything else is stored in the `data` jsonb column. */
const COLUMNS: Record<Table, string[]> = {
  users: ["id", "email", "name", "role", "password_hash", "created_at", "updated_at"],
  settings: ["id", "updated_at"],
  trends: ["id", "fingerprint", "status", "audience", "score", "created_at", "updated_at"],
  posts: ["id", "status", "service", "sub_service", "audience", "created_by", "created_at", "updated_at"],
  events: ["id", "type", "post_id", "user_id", "created_at"],
  crawls: ["id", "created_at"],
  cache: ["id", "created_at"],
  notifications: ["id", "type", "created_at"],
  keywords: ["id", "status", "service", "audience", "score", "created_at", "updated_at"],
  leads: ["id", "post_id", "created_at"],
  analytics: ["id", "created_at"],
  links: ["id", "kind", "target", "status", "created_at", "updated_at"],
};

const HAS_UPDATED_AT = new Set<Table>(["users", "settings", "trends", "posts", "keywords", "links"]);

function nowIso() {
  return new Date().toISOString();
}

/* ------------------------------ local driver ------------------------------ */

type LocalState = { db: Record<Table, Row[]> | null; chain: Promise<void> };
const globalForLocal = globalThis as unknown as { __seoStudioLocal?: LocalState };
const local: LocalState = (globalForLocal.__seoStudioLocal ??= { db: null, chain: Promise.resolve() });
const DATA_FILE = path.join(process.cwd(), ".data", "db.json");

async function loadLocal(): Promise<Record<Table, Row[]>> {
  if (local.db) return local.db;
  let parsed: Partial<Record<Table, Row[]>> = {};
  try {
    parsed = JSON.parse(await fs.readFile(DATA_FILE, "utf8"));
  } catch {
    parsed = {};
  }
  const db = {} as Record<Table, Row[]>;
  for (const t of Object.keys(COLUMNS) as Table[]) db[t] = Array.isArray(parsed[t]) ? (parsed[t] as Row[]) : [];
  local.db = db;
  return db;
}

function persistLocal(): Promise<void> {
  local.chain = local.chain
    .then(async () => {
      await fs.mkdir(path.dirname(DATA_FILE), { recursive: true });
      const json = JSON.stringify(local.db);
      const tmp = `${DATA_FILE}.tmp`;
      try {
        await fs.writeFile(tmp, json);
        await fs.rename(tmp, DATA_FILE);
      } catch {
        await fs.writeFile(DATA_FILE, json);
      }
    })
    .catch((err) => console.error("[db] local save failed", err));
  return local.chain;
}

function matches(row: Row, q?: Query): boolean {
  if (!q) return true;
  if (q.eq) for (const [k, v] of Object.entries(q.eq)) if ((row[k] ?? null) !== v) return false;
  if (q.in && !q.in[1].includes((row[q.in[0]] ?? null) as Value)) return false;
  if (q.gte) {
    const v = row[q.gte[0]] as string | number | undefined;
    if (v === undefined || v === null || v < q.gte[1]) return false;
  }
  return true;
}

function sortRows(rows: Row[], order?: Query["order"]) {
  if (!order) return rows;
  const [col, dir] = order;
  return rows.sort((a, b) => {
    const x = a[col] as string | number;
    const y = b[col] as string | number;
    if (x === y) return 0;
    const r = x > y ? 1 : -1;
    return dir === "asc" ? r : -r;
  });
}

const clone = <T>(v: unknown): T => structuredClone(v) as T;

const localStore: Store = {
  kind: "local",
  async list<T>(table: Table, q?: Query) {
    const db = await loadLocal();
    let rows = sortRows(db[table].filter((r) => matches(r, q)), q?.order);
    if (q?.limit) rows = rows.slice(0, q.limit);
    return clone<T[]>(rows);
  },
  async get<T>(table: Table, id: string) {
    const db = await loadLocal();
    const row = db[table].find((r) => r.id === id);
    return row ? clone<T>(row) : null;
  },
  async insert<T>(table: Table, row: Row) {
    const db = await loadLocal();
    if (db[table].some((r) => r.id === row.id)) throw new Error(`Duplicate id in ${table}`);
    const full: Row = { created_at: nowIso(), ...(HAS_UPDATED_AT.has(table) ? { updated_at: nowIso() } : {}), ...row };
    db[table].push(full);
    await persistLocal();
    return clone<T>(full);
  },
  async update<T>(table: Table, id: string, patch: Record<string, unknown>) {
    const db = await loadLocal();
    const i = db[table].findIndex((r) => r.id === id);
    if (i < 0) throw new Error(`Not found: ${table}/${id}`);
    db[table][i] = { ...db[table][i], ...patch, ...(HAS_UPDATED_AT.has(table) ? { updated_at: nowIso() } : {}) };
    await persistLocal();
    return clone<T>(db[table][i]);
  },
  async upsert<T>(table: Table, row: Row) {
    const db = await loadLocal();
    const i = db[table].findIndex((r) => r.id === row.id);
    const stamp = HAS_UPDATED_AT.has(table) ? { updated_at: nowIso() } : {};
    if (i >= 0) db[table][i] = { ...db[table][i], ...row, ...stamp };
    else db[table].push({ created_at: nowIso(), ...stamp, ...row });
    await persistLocal();
    return clone<T>(db[table][i >= 0 ? i : db[table].length - 1]);
  },
  async upsertMany(table: Table, rows: Row[]) {
    if (!rows.length) return;
    const db = await loadLocal();
    const index = new Map(db[table].map((r, i) => [r.id, i]));
    const stamp = HAS_UPDATED_AT.has(table) ? { updated_at: nowIso() } : {};
    for (const row of rows) {
      const i = index.get(row.id);
      if (i !== undefined) db[table][i] = { ...db[table][i], ...row, ...stamp };
      else {
        index.set(row.id, db[table].length);
        db[table].push({ created_at: nowIso(), ...stamp, ...row });
      }
    }
    await persistLocal();
  },
  async remove(table: Table, id: string) {
    const db = await loadLocal();
    db[table] = db[table].filter((r) => r.id !== id);
    await persistLocal();
  },
  async count(table: Table, q?: Query) {
    const db = await loadLocal();
    return db[table].filter((r) => matches(r, q)).length;
  },
};

/* ---------------------------- supabase driver ---------------------------- */

const globalForSb = globalThis as unknown as { __seoStudioSb?: { id: string; client: SupabaseClient } };

function sb(): SupabaseClient {
  // Rebuilt when the URL or key changes, so editing .env.local while `npm run dev` runs takes effect.
  const id = `${env.supabaseUrl}|${env.supabaseKey}`;
  if (globalForSb.__seoStudioSb?.id !== id) {
    globalForSb.__seoStudioSb = {
      id,
      client: createClient(env.supabaseUrl!, env.supabaseKey!, { auth: { persistSession: false, autoRefreshToken: false } }),
    };
  }
  return globalForSb.__seoStudioSb.client;
}

function toDb(table: Table, row: Record<string, unknown>) {
  const cols = COLUMNS[table];
  const out: Record<string, unknown> = {};
  const data: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(row)) {
    if (v === undefined) continue;
    if (cols.includes(k)) out[k] = v;
    else data[k] = v;
  }
  out.data = data;
  return out;
}

function fromDb<T>(r: Record<string, unknown> | null): T {
  if (!r) return r as T;
  const { data, ...rest } = r;
  return { ...((data as Record<string, unknown>) ?? {}), ...rest } as T;
}

function fail(action: string, table: Table, error: { message: string } | null): never {
  throw new Error(`Database ${action} on "${table}" failed: ${error?.message ?? "unknown error"}. Did you run supabase/schema.sql?`);
}

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function applyQuery(builder: any, q?: Query) {
  let b = builder;
  if (q?.eq) for (const [k, v] of Object.entries(q.eq)) b = v === null ? b.is(k, null) : b.eq(k, v);
  if (q?.in) b = b.in(q.in[0], q.in[1]);
  if (q?.gte) b = b.gte(q.gte[0], q.gte[1]);
  return b;
}

const supabaseStore: Store = {
  kind: "supabase",
  async list<T>(table: Table, q?: Query) {
    let b = applyQuery(sb().from(table).select("*"), q);
    if (q?.order) b = b.order(q.order[0], { ascending: q.order[1] === "asc" });
    b = b.limit(q?.limit ?? 1000);
    const { data, error } = await b;
    if (error) fail("read", table, error);
    return (data as Record<string, unknown>[]).map((r) => fromDb<T>(r));
  },
  async get<T>(table: Table, id: string) {
    const { data, error } = await sb().from(table).select("*").eq("id", id).maybeSingle();
    if (error) fail("read", table, error);
    return data ? fromDb<T>(data) : null;
  },
  async insert<T>(table: Table, row: Row) {
    const full = { created_at: nowIso(), ...(HAS_UPDATED_AT.has(table) ? { updated_at: nowIso() } : {}), ...row };
    const { data, error } = await sb().from(table).insert(toDb(table, full)).select("*").single();
    if (error) fail("insert", table, error);
    return fromDb<T>(data);
  },
  async update<T>(table: Table, id: string, patch: Record<string, unknown>) {
    const existing = await supabaseStore.get<Row>(table, id);
    if (!existing) throw new Error(`Not found: ${table}/${id}`);
    const merged = { ...existing, ...patch, ...(HAS_UPDATED_AT.has(table) ? { updated_at: nowIso() } : {}) };
    const { data, error } = await sb().from(table).update(toDb(table, merged)).eq("id", id).select("*").single();
    if (error) fail("update", table, error);
    return fromDb<T>(data);
  },
  async upsert<T>(table: Table, row: Row) {
    const existing = await supabaseStore.get<Row>(table, row.id);
    if (existing) return supabaseStore.update<T>(table, row.id, row);
    return supabaseStore.insert<T>(table, row);
  },
  async upsertMany(table: Table, rows: Row[]) {
    const stamp = HAS_UPDATED_AT.has(table) ? { updated_at: nowIso() } : {};
    for (let i = 0; i < rows.length; i += 400) {
      const chunk = rows.slice(i, i + 400).map((r) => toDb(table, { created_at: nowIso(), ...r, ...stamp }));
      const { error } = await sb().from(table).upsert(chunk, { onConflict: "id" });
      if (error) fail("upsert", table, error);
    }
  },
  async remove(table: Table, id: string) {
    const { error } = await sb().from(table).delete().eq("id", id);
    if (error) fail("delete", table, error);
  },
  async count(table: Table, q?: Query) {
    const { count, error } = await applyQuery(sb().from(table).select("id", { count: "exact", head: true }), q);
    if (error) fail("count", table, error);
    return count ?? 0;
  },
};

export function store(): Store {
  return env.supabaseUrl && env.supabaseKey ? supabaseStore : localStore;
}

export function newId(): string {
  return crypto.randomUUID();
}

/* --------------------------- small helpers on top --------------------------- */

export async function getSetting<T>(key: string, fallback: T): Promise<T> {
  const row = await store().get<{ value?: T }>("settings", key);
  return row?.value ?? fallback;
}

export async function setSetting<T>(key: string, value: T): Promise<void> {
  await store().upsert("settings", { id: key, value });
}

const IMAGE_BUCKET = "post-images";

/**
 * Saves a file in Supabase Storage (public bucket "post-images", created on first use; free plan: 1 GB)
 * and returns its public URL. Returns null without Supabase (local file mode).
 */
export async function storePublicFile(filePath: string, bytes: Buffer, contentType: string): Promise<string | null> {
  if (!(env.supabaseUrl && env.supabaseKey)) return null;
  const client = sb();
  const upload = () => client.storage.from(IMAGE_BUCKET).upload(filePath, bytes, { contentType, upsert: true });
  let res = await upload();
  if (res.error && /not found/i.test(res.error.message)) {
    await client.storage.createBucket(IMAGE_BUCKET, { public: true });
    res = await upload();
  }
  if (res.error) throw new Error(`Supabase Storage: ${res.error.message}`);
  return client.storage.from(IMAGE_BUCKET).getPublicUrl(filePath).data.publicUrl;
}

/** Cached value with a time-to-live, kept in the "cache" table. */
export async function cached<T>(key: string, ttlMinutes: number, load: () => Promise<T>): Promise<T> {
  const s = store();
  const row = await s.get<{ created_at: string; value: T }>("cache", key);
  if (row && Date.now() - new Date(row.created_at).getTime() < ttlMinutes * 60000) return row.value;
  const value = await load();
  await s.upsert("cache", { id: key, created_at: nowIso(), value });
  return value;
}

export async function logEvent(type: string, fields: { post_id?: string | null; user_id?: string | null; note?: string; meta?: Record<string, unknown> } = {}) {
  try {
    await store().insert("events", { id: newId(), type, ...fields });
  } catch (err) {
    console.error("[events]", err);
  }
}
