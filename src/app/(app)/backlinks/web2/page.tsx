import type { Metadata } from "next";
import { requireUser } from "@/lib/auth";
import { devtoFrontMatter, listReposts, PLATFORMS, repostSources, type RepostSource } from "@/lib/linkbuilding";
import { ActionForm } from "@/components/ActionForm";
import { SubmitButton } from "@/components/SubmitButton";
import { CopyButton } from "@/components/CopyButton";
import { BacklinkTabs } from "@/components/BacklinkTabs";
import { fmtDate, PageHead, safeHref } from "@/components/ui";
import { markRepostPostedAction, removeRepostAction, writeRepostAction } from "@/app/actions";
import type { RepostPlatform, RepostRow } from "@/lib/db/types";

export const metadata: Metadata = { title: "Web 2.0 articles · Backlinks" };

function RepostItem({ r }: { r: RepostRow }) {
  const spec = PLATFORMS[r.platform];
  const words = r.body.split(/\s+/).filter(Boolean).length;
  return (
    <div className="issue">
      <div className="row between" style={{ alignItems: "flex-start" }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <b>{r.title}</b>
          {r.subtitle ? <div className="small muted">{r.subtitle}</div> : null}
          <div className="small faint" style={{ marginTop: 2 }}>
            <span className="badge accent">{spec.name}</span> {r.status === "posted" ? <span className="badge good">Published</span> : <span className="badge">Draft</span>}{" "}
            {r.overlap >= 25 ? <span className="badge warn">{r.overlap}% repeats the original</span> : <span className="badge good">Original wording</span>} {words} words · from{" "}
            <a href={safeHref(r.source_url)} target="_blank" rel="noreferrer">
              {r.source_title}
            </a>{" "}
            · {fmtDate(r.created_at)} · {r.model}
          </div>
        </div>
      </div>
      <details>
        <summary className="small">Show the article</summary>
        <div className="draft-text" style={{ marginTop: 6 }}>
          {r.body}
        </div>
      </details>
      <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
        <CopyButton text={r.title} label="Copy title" className="btn ghost sm" />
        {r.subtitle ? <CopyButton text={r.subtitle} label="Copy subtitle" className="btn ghost sm" /> : null}
        {r.platform === "devto" ? <CopyButton text={devtoFrontMatter(r)} label="Copy for Dev.to (with canonical link)" className="btn secondary sm" /> : <CopyButton text={r.body} label="Copy article (markdown)" className="btn secondary sm" />}
        {r.tags.length ? <CopyButton text={r.platform === "linkedin" ? r.tags.map((t) => `#${t.replace(/\s+/g, "")}`).join(" ") : r.tags.join(", ")} label="Copy tags" className="btn ghost sm" /> : null}
        <a className="btn ghost sm" href={spec.url} target="_blank" rel="noreferrer">
          Open {spec.name}
        </a>
      </div>
      <div className="small faint">{spec.canonical}</div>
      {r.status === "posted" ? (
        <div className="small">
          Published:{" "}
          <a href={safeHref(r.page_url)} target="_blank" rel="noreferrer">
            {r.page_url?.replace(/^https?:\/\//, "")}
          </a>{" "}
          <span className="faint">· in the link tracker</span>
        </div>
      ) : (
        <div className="row" style={{ alignItems: "flex-start" }}>
          <ActionForm action={markRepostPostedAction} className="row">
            <input type="hidden" name="id" value={r.id} />
            <input name="page_url" type="url" required placeholder={`Link to the published ${spec.name} article`} style={{ minWidth: 260 }} />
            <SubmitButton className="btn secondary sm" pending="Saving…">
              Published
            </SubmitButton>
          </ActionForm>
          <ActionForm action={removeRepostAction}>
            <input type="hidden" name="id" value={r.id} />
            <SubmitButton className="btn ghost sm" pending="…" confirm="Remove this article draft?">
              Remove
            </SubmitButton>
          </ActionForm>
        </div>
      )}
    </div>
  );
}

function SourceOptions({ list, from }: { list: RepostSource[]; from: RepostSource["from"] }) {
  const items = list.filter((s) => s.from === from);
  if (!items.length) return null;
  return (
    <optgroup label={from === "app" ? "Published from SEO Studio" : "Blog posts on devvibe.com"}>
      {items.map((s) => (
        <option key={s.key} value={s.key}>
          {s.title.slice(0, 110)}
        </option>
      ))}
    </optgroup>
  );
}

export default async function Web2Page() {
  await requireUser();
  let list: RepostRow[] = [];
  let missing = false;
  try {
    list = await listReposts();
  } catch (err) {
    console.error("[backlinks/web2]", err);
    missing = true;
  }
  const sources = await repostSources();
  const posted = list.filter((r) => r.status === "posted").length;

  return (
    <>
      <PageHead
        title="Backlinks"
        sub="Web 2.0 articles: one of our posts rewritten as a new, shorter piece for Medium, LinkedIn, Dev.to or Hashnode, linking back to the original. A team member publishes it from the company account."
      />
      <BacklinkTabs active="web2" />

      {missing ? (
        <div className="notice warn">
          <b>One-time setup:</b> the backlinks table does not exist yet. In Supabase open <b>SQL Editor → New query</b>, paste <code>supabase/schema.sql</code> and click <b>Run</b>.
        </div>
      ) : null}

      <div className="grid four">
        {(
          [
            ["Articles written", list.length, "drafts and published"],
            ["Published", posted, "in the link tracker"],
            ["Posts to choose from", sources.length, "published posts and blog posts"],
            ["Platforms", Object.keys(PLATFORMS).length, "Medium, LinkedIn, Dev.to, Hashnode"],
          ] as const
        ).map(([label, value, foot]) => (
          <div key={label} className="card tile">
            <div className="tile-top">
              <span className="lbl">{label}</span>
            </div>
            <div className="val">{value}</div>
            <div className="foot">
              <span>{foot}</span>
            </div>
          </div>
        ))}
      </div>

      <section className="card">
        <div className="card-head">
          <h2>Write an article for a platform</h2>
          <span className="hint">one quick AI call · new wording, only facts from the original · links back to it</span>
        </div>
        {sources.length ? (
          <ActionForm action={writeRepostAction} className="stack tight">
            <div className="grid two">
              <label className="field">
                Our post
                <select name="source" required>
                  <SourceOptions list={sources} from="app" />
                  <SourceOptions list={sources} from="site" />
                </select>
              </label>
              <label className="field">
                Platform
                <select name="platform" defaultValue="medium">
                  {(Object.keys(PLATFORMS) as RepostPlatform[]).map((p) => (
                    <option key={p} value={p}>
                      {PLATFORMS[p].name} ({PLATFORMS[p].words} words)
                    </option>
                  ))}
                </select>
              </label>
            </div>
            <div className="row">
              <SubmitButton pending="Writing (up to a minute)…">Write with AI</SubmitButton>
            </div>
          </ActionForm>
        ) : (
          <div className="empty">No published posts found yet: publish a post (or check that devvibe.com&apos;s sitemap can be read).</div>
        )}
        <details className="small" style={{ marginTop: 10 }}>
          <summary>Why a rewrite, and how the platforms credit devvibe.com</summary>
          <ul style={{ margin: "6px 0 0", paddingLeft: 18 }} className="stack tight">
            <li>The same text on two sites competes with itself in Google. A new piece with a link back sends readers (and trust) to the original.</li>
            {(Object.keys(PLATFORMS) as RepostPlatform[]).map((p) => (
              <li key={p}>
                <b>{PLATFORMS[p].name}:</b> {PLATFORMS[p].canonical}
              </li>
            ))}
            <li>Publish from the company&apos;s real account, one article per post per platform, and space them out (for example one a week).</li>
          </ul>
        </details>
      </section>

      <section className="card">
        <div className="card-head">
          <h2>Articles</h2>
          <span className="hint">copy, publish, then paste the article&apos;s link: it goes into the link tracker and is checked every Monday</span>
        </div>
        {list.length ? (
          <div className="stack">
            {list.map((r) => (
              <RepostItem key={r.id} r={r} />
            ))}
          </div>
        ) : (
          <div className="empty">No articles yet. Choose a post and a platform above.</div>
        )}
      </section>
    </>
  );
}
