import { requestNow } from "@/lib/time";
import Link from "next/link";
import type { Metadata } from "next";
import { requireUser } from "@/lib/auth";
import { store } from "@/lib/db";
import { getAudience } from "@/lib/audiences";
import { targetLabel } from "@/lib/taxonomy";
import { KindBadge, PageHead, Score, StatusBadge, timeAgo } from "@/components/ui";
import type { PostRow, PostStatus } from "@/lib/db/types";

export const metadata: Metadata = { title: "Posts" };

const FILTERS: { key: string; label: string; statuses: PostStatus[] }[] = [
  { key: "active", label: "In progress", statuses: ["brief", "draft", "changes_requested", "in_review"] },
  { key: "approved", label: "Approved", statuses: ["approved"] },
  { key: "published", label: "Published", statuses: ["published"] },
  { key: "archived", label: "Archived", statuses: ["archived"] },
];

export default async function PostsPage({ searchParams }: PageProps<"/posts">) {
  await requireUser();
  const sp = await searchParams;
  const key = (Array.isArray(sp.filter) ? sp.filter[0] : sp.filter) ?? "active";
  const filter = FILTERS.find((f) => f.key === key) ?? FILTERS[0];
  const now = requestNow();
  const all = await store().list<PostRow>("posts", { order: ["updated_at", "desc"], limit: 500 });
  const posts = all.filter((p) => filter.statuses.includes(p.status));
  const users = new Map((await store().list<{ id: string; name: string }>("users")).map((u) => [u.id, u.name]));

  return (
    <>
      <PageHead
        title="Posts"
        sub="Every post goes Brief → AI draft → Quality gate → Human edit → Approval → Publish. Posts marked Auto were drafted by the app after a scan and wait for a person."
        actions={
          <Link className="btn" href="/services">
            Start a post
          </Link>
        }
      />
      <div className="chips">
        {FILTERS.map((f) => (
          <Link key={f.key} className={`chip ${f.key === filter.key ? "on" : ""}`} href={`/posts?filter=${f.key}`}>
            {f.label} <span className="faint" style={{ marginLeft: 6 }}>{all.filter((p) => f.statuses.includes(p.status)).length}</span>
          </Link>
        ))}
      </div>
      <section className="card">
        {posts.length ? (
          <div className="table-wrap">
            <table className="t">
              <thead>
                <tr>
                  <th>Post</th>
                  <th>Service</th>
                  <th>Audience</th>
                  <th>Status</th>
                  <th>Quality</th>
                  <th>Updated</th>
                </tr>
              </thead>
              <tbody>
                {posts.map((p) => (
                  <tr key={p.id}>
                    <td className="title-cell" style={{ minWidth: 260 }}>
                      <Link href={`/posts/${p.id}`} style={{ color: "var(--ink)" }}>
                        {p.title ?? p.topic}
                      </Link>
                      <div className="small muted">
                        <KindBadge kind={p.kind} /> {p.auto ? <span className="badge accent">Auto</span> : null} {p.primary_keyword ? `· ${p.primary_keyword}` : ""} · by{" "}
                        {p.auto ? "SEO Studio (auto)" : (users.get(p.created_by ?? "") ?? "—")}
                      </div>
                    </td>
                    <td className="small">{targetLabel(p.service, p.sub_service)}</td>
                    <td className="small">{getAudience(p.audience)?.name}</td>
                    <td>
                      <StatusBadge status={p.status} />
                      {p.status === "approved" && p.slot ? <div className="small muted">{p.slot.label}</div> : null}
                    </td>
                    <td>{p.quality ? <Score value={p.quality.score} title="Quality score" /> : <span className="faint">—</span>}</td>
                    <td className="small muted">{timeAgo(p.updated_at, now)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="empty">
            No posts here yet. <Link href="/services">Start one from a service</Link>.
          </div>
        )}
      </section>
    </>
  );
}
