import "server-only";
import crypto from "node:crypto";
import { cache } from "react";
import { cookies } from "next/headers";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import { env } from "@/lib/env";
import { newId, store } from "@/lib/db";
import type { Role, SafeUser, UserRow } from "@/lib/db/types";

const COOKIE = "seo_studio_session";
const SESSION_DAYS = 7;

export const ROLE_LABEL: Record<Role, string> = { admin: "Admin", approver: "Approver", writer: "Writer" };

/* ------------------------------ passwords ------------------------------ */

export function hashPassword(password: string): string {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(password, salt, 64).toString("hex");
  return `scrypt$${salt}$${hash}`;
}

export function verifyPassword(password: string, stored: string): boolean {
  const [alg, salt, hash] = stored.split("$");
  if (alg !== "scrypt" || !salt || !hash) return false;
  const expected = Buffer.from(hash, "hex");
  const actual = crypto.scryptSync(password, salt, 64);
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

/* ------------------------------ sessions ------------------------------ */

function secret(): string {
  const s = env.sessionSecret;
  if (!s) throw new Error("SESSION_SECRET is missing. Add it to .env.local (see .env.example).");
  return s;
}

function sign(payload: string): string {
  return crypto.createHmac("sha256", secret()).update(payload).digest("base64url");
}

function createToken(userId: string): string {
  const payload = Buffer.from(JSON.stringify({ uid: userId, exp: Date.now() + SESSION_DAYS * 86400000 })).toString("base64url");
  return `${payload}.${sign(payload)}`;
}

function readToken(token: string): { uid: string } | null {
  const [payload, sig] = token.split(".");
  if (!payload || !sig) return null;
  const expected = Buffer.from(sign(payload));
  const given = Buffer.from(sig);
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return null;
  try {
    const data = JSON.parse(Buffer.from(payload, "base64url").toString("utf8")) as { uid: string; exp: number };
    if (!data.uid || data.exp < Date.now()) return null;
    return { uid: data.uid };
  } catch {
    return null;
  }
}

export async function startSession(userId: string) {
  (await cookies()).set(COOKIE, createToken(userId), {
    httpOnly: true,
    sameSite: "lax",
    secure: env.isProduction,
    path: "/",
    maxAge: SESSION_DAYS * 86400,
  });
}

export async function endSession() {
  (await cookies()).delete(COOKIE);
}

export function toSafe(u: UserRow): SafeUser {
  return { id: u.id, email: u.email, name: u.name, role: u.role, title: u.title };
}

/** The signed-in user, or null. Cached per request. */
export const getUser = cache(async (): Promise<SafeUser | null> => {
  // Every signed-in page is per-request (session expiry uses the clock), so never prerender past this point.
  await connection();
  const token = (await cookies()).get(COOKIE)?.value;
  if (!token) return null;
  const session = readToken(token);
  if (!session) return null;
  const user = await store().get<UserRow>("users", session.uid);
  return user ? toSafe(user) : null;
});

/** Use at the top of every protected page and action. */
export async function requireUser(roles?: Role[]): Promise<SafeUser> {
  const user = await getUser();
  if (!user) redirect("/login");
  if (roles && !roles.includes(user.role)) {
    throw new Error(`This needs the ${roles.map((r) => ROLE_LABEL[r]).join(" or ")} role.`);
  }
  return user;
}

export function can(user: SafeUser, action: "approve" | "settings" | "users" | "scan"): boolean {
  if (action === "approve") return user.role === "approver" || user.role === "admin";
  if (action === "scan") return true;
  return user.role === "admin";
}

/* ------------------------------ demo users ------------------------------ */

export const DEMO_USERS: { email: string; name: string; role: Role; title: string }[] = [
  { email: "admin@devvibe.demo", name: "Demo Admin", role: "admin", title: "SEO Lead" },
  { email: "writer@devvibe.demo", name: "Demo Writer", role: "writer", title: "Content Writer" },
  { email: "approver@devvibe.demo", name: "Demo Approver", role: "approver", title: "Technical Reviewer" },
];

/** Creates the three demo accounts the first time the app runs (password = DEMO_PASSWORD). */
export async function ensureDemoUsers(): Promise<{ created: boolean; reason?: string }> {
  const s = store();
  if ((await s.count("users")) > 0) return { created: false };
  const password = env.demoPassword;
  if (!password) return { created: false, reason: "DEMO_PASSWORD is missing in .env.local" };
  for (const u of DEMO_USERS) {
    await s.insert("users", { id: newId(), ...u, password_hash: hashPassword(password) });
  }
  return { created: true };
}

export async function findUserByEmail(email: string): Promise<UserRow | null> {
  const rows = await store().list<UserRow>("users", { eq: { email: email.trim().toLowerCase() }, limit: 1 });
  return rows[0] ?? null;
}
