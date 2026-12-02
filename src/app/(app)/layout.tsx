import { Suspense } from "react";
import Link from "next/link";
import { NavFallback, NavLinks } from "@/components/NavLinks";
import { AlertCenter } from "@/components/AlertCenter";
import { getUser, ROLE_LABEL } from "@/lib/auth";
import { logoutAction } from "@/app/actions";
import { store } from "@/lib/db";
import { env } from "@/lib/env";
import { getCompany, readiness } from "@/lib/settings";

export default function AppLayout({ children }: LayoutProps<"/">) {
  return (
    <div className="shell">
      <aside className="side">
        <Link href="/" className="brand" style={{ color: "inherit", textDecoration: "none" }}>
          <div className="brand-mark">S</div>
          <div>
            <div className="brand-name">SEO Studio</div>
            <div className="brand-sub">Trend-to-post engine</div>
          </div>
        </Link>
        <AlertCenter />
        <Suspense fallback={<NavFallback />}>
          <NavLinks />
        </Suspense>
        <div className="side-foot">
          <Suspense fallback={<span className="faint">…</span>}>
            <UserBox />
          </Suspense>
        </div>
      </aside>
      <main className="main">
        <div className="content">
          <Suspense fallback={null}>
            <Banners />
          </Suspense>
          <Suspense fallback={<div className="loading">Loading…</div>}>{children}</Suspense>
        </div>
      </main>
    </div>
  );
}

async function UserBox() {
  const user = await getUser();
  if (!user) return <Link href="/login">Sign in</Link>;
  return (
    <>
      <div>
        <div style={{ fontWeight: 600 }}>{user.name}</div>
        <div className="faint">{ROLE_LABEL[user.role]}</div>
      </div>
      <form action={logoutAction}>
        <button className="btn ghost sm" style={{ paddingInline: 0 }}>
          Sign out
        </button>
      </form>
    </>
  );
}

async function Banners() {
  const user = await getUser();
  if (!user) return null;
  const notes: { kind: string; text: React.ReactNode }[] = [];
  if (!env.geminiKey) notes.push({ kind: "warn", text: <>Gemini key missing: AI briefs and drafts are off. Paste <code>GEMINI_API_KEY</code> into <code>.env.local</code>.</> });
  if (store().kind === "local")
    notes.push({ kind: "", text: <>Using local demo storage (<code>.data/db.json</code>). Add the Supabase keys before deploying, or data will be lost on restarts.</> });
  const r = readiness(await getCompany());
  if (!r.ready)
    notes.push({
      kind: "warn",
      text: (
        <>
          {r.missing} company detail{r.missing > 1 ? "s are" : " is"} still missing ({r.items.filter((i) => i.required && !i.ok).map((i) => i.label.toLowerCase()).join(", ")}). Everything
          works, but publishing stays locked until they are filled in <Link href="/settings#company">Settings</Link>.
        </>
      ),
    });
  if (!notes.length) return null;
  return (
    <div className="stack tight">
      {notes.map((n, i) => (
        <div key={i} className={`notice small ${n.kind}`}>
          {n.text}
        </div>
      ))}
    </div>
  );
}
