import type { Metadata } from "next";
import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { linkSearchRoom, listOutreach, OUTREACH_STATUSES, OUTREACH_TYPES } from "@/lib/linkbuilding";
import { targetLabel } from "@/lib/taxonomy";
import { ActionForm } from "@/components/ActionForm";
import { SubmitButton } from "@/components/SubmitButton";
import { CopyButton } from "@/components/CopyButton";
import { BacklinkTabs, SubServiceSelect } from "@/components/BacklinkTabs";
import { fmtDate, PageHead, safeHref } from "@/components/ui";
import { draftEmailAction, findBrokenOnGapAction, findMentionsAction, findResourcePagesAction, markOutreachSentAction, setOutreachStatusAction } from "@/app/actions";
import type { OutreachRow, OutreachStatus } from "@/lib/db/types";

export const metadata: Metadata = { title: "Outreach · Backlinks" };

const VIEWS: { key: OutreachStatus; label: string }[] = [
  { key: "new", label: "To contact" },
  { key: "drafted", label: "Email drafted" },
  { key: "sent", label: "Sent" },
  { key: "skipped", label: "Skipped" },
];

const TYPE_TONE: Record<OutreachRow["type"], string> = { mention: "good", resource: "accent", broken: "warn" };
const EMAIL = /^[^@\s]+@[^@\s]+\.[a-z]{2,}$/i;

function mailto(email: string, subject: string, body: string): string | undefined {
  return EMAIL.test(email) ? `mailto:${email}?subject=${encodeURIComponent(subject)}&body=${encodeURIComponent(body)}` : undefined;
}

function OutreachItem({ o }: { o: OutreachRow }) {
  const email = o.contact?.emails?.[0];
  return (
    <div className="issue">
      <div className="row between" style={{ alignItems: "flex-start" }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <a href={safeHref(o.page_url)} target="_blank" rel="noreferrer">
            <b>{o.title}</b>
          </a>
          <div className="small muted" style={{ marginTop: 2 }}>
            <span className={`badge ${TYPE_TONE[o.type]}`}>{OUTREACH_TYPES[o.type]}</span>{" "}
            {o.unchecked ? (
              <span className="badge warn" title="The site blocks automatic checks">
                Not checked
              </span>
            ) : null}{" "}
            {o.domain}
            {o.service ? <> · {targetLabel(o.service, o.sub_service)}</> : null}
            {o.outbound ? <> · {o.outbound} outbound links</> : null}
            {o.competitors?.length ? <> · links to {o.competitors.join(", ")}</> : null}
            <span className="faint"> · found via {o.found_via}</span>
          </div>
        </div>
      </div>
      {o.snippet ? <div className="small faint">{o.snippet}</div> : null}
      {o.broken?.length ? (
        <div className="small">
          <b>Broken links on the page:</b>
          <ul style={{ margin: "2px 0 0", paddingLeft: 18 }}>
            {o.broken.slice(0, 5).map((b) => (
              <li key={b.url}>
                <span style={{ fontFamily: "var(--mono)" }}>{b.url.replace(/^https?:\/\//, "").slice(0, 90)}</span> <span className="badge bad">{b.status}</span>
                {b.text ? <span className="faint"> “{b.text}”</span> : null}
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <div className="small">
        <b>Contact:</b>{" "}
        {o.contact?.emails?.length ? o.contact.emails.join(", ") : null}
        {o.contact?.contact_url ? (
          <>
            {o.contact.emails?.length ? " · " : ""}
            <a href={safeHref(o.contact.contact_url)} target="_blank" rel="noreferrer">
              contact page
            </a>
          </>
        ) : null}
        {!o.contact?.emails?.length && !o.contact?.contact_url ? <span className="faint">none on the page: look for the author or an “About” or “Contact” page.</span> : null}
        {o.contact?.author ? <span className="faint"> · author: {o.contact.author}</span> : null}
      </div>

      {o.draft ? (
        <div className="stack tight" style={{ marginTop: 4 }}>
          <div className="row between">
            <span className="small">
              <b>Subject:</b> {o.draft.subject} <span className="faint">({o.draft.model})</span>
            </span>
            <span className="row" style={{ gap: 6 }}>
              <CopyButton text={o.draft.subject} label="Copy subject" className="btn ghost sm" />
              <CopyButton text={o.draft.body} label="Copy email" className="btn secondary sm" />
              {email && mailto(email, o.draft.subject, o.draft.body) ? (
                <a className="btn ghost sm" href={mailto(email, o.draft.subject, o.draft.body)}>
                  Open in email
                </a>
              ) : null}
            </span>
          </div>
          <div className="draft-text">{o.draft.body}</div>
        </div>
      ) : null}

      {o.status === "sent" ? (
        <div className="small">
          <span className="badge good">Sent</span> <span className="faint">· in the link tracker: the Monday check notices when our link appears.</span>
        </div>
      ) : (
        <div className="row" style={{ marginTop: 4, alignItems: "flex-start", flexWrap: "wrap" }}>
          {o.status !== "skipped" ? (
            <ActionForm action={draftEmailAction} className="row">
              <input type="hidden" name="id" value={o.id} />
              <input name="our_url" type="url" defaultValue={o.our_url} placeholder="Our page to suggest (https://devvibe.com/…)" style={{ minWidth: 260 }} aria-label="Our page to suggest" />
              <SubmitButton className={`btn ${o.draft ? "ghost" : "secondary"} sm`} pending="Drafting…">
                {o.draft ? "Draft again" : "Draft email with AI"}
              </SubmitButton>
            </ActionForm>
          ) : null}
          {o.draft ? (
            <ActionForm action={markOutreachSentAction}>
              <input type="hidden" name="id" value={o.id} />
              <SubmitButton className="btn secondary sm" pending="Saving…">
                I sent it
              </SubmitButton>
            </ActionForm>
          ) : null}
          <ActionForm action={setOutreachStatusAction}>
            <input type="hidden" name="id" value={o.id} />
            <input type="hidden" name="status" value={o.status === "skipped" ? "new" : "skipped"} />
            <SubmitButton className="btn ghost sm" pending="…">
              {o.status === "skipped" ? "Put back" : "Skip"}
            </SubmitButton>
          </ActionForm>
        </div>
      )}
      <div className="small faint">Updated {fmtDate(o.updated_at)}</div>
    </div>
  );
}

export default async function OutreachPage({ searchParams }: PageProps<"/backlinks/outreach">) {
  await requireUser();
  const sp = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
  const view = VIEWS.find((v) => v.key === one(sp.view)) ?? VIEWS[0];
  let all: OutreachRow[] = [];
  let missing = false;
  try {
    all = await listOutreach();
  } catch (err) {
    console.error("[backlinks/outreach]", err);
    missing = true;
  }
  const room = await linkSearchRoom();
  const count = (st: OutreachStatus) => all.filter((o) => o.status === st).length;
  const typeRank: Record<OutreachRow["type"], number> = { mention: 0, broken: 1, resource: 2 };
  const list = all
    .filter((o) => o.status === view.key)
    .sort((a, b) => typeRank[a.type] - typeRank[b.type] || (b.broken?.length ?? 0) - (a.broken?.length ?? 0) || b.updated_at.localeCompare(a.updated_at))
    .slice(0, 80);

  return (
    <>
      <PageHead
        title="Backlinks"
        sub="Outreach: pages that name DevVibe without a link, resource pages on our topics, and broken links on pages that link to competitors. The AI drafts a short, specific email; a person sends it from their own inbox."
      />
      <BacklinkTabs active="outreach" />

      {missing ? (
        <div className="notice warn">
          <b>One-time setup:</b> the backlinks table does not exist yet. In Supabase open <b>SQL Editor → New query</b>, paste <code>supabase/schema.sql</code> and click <b>Run</b>.
        </div>
      ) : null}

      <div className="grid four">
        {VIEWS.slice(0, 3).map((v) => (
          <div key={v.key} className="card tile">
            <div className="tile-top">
              <span className="lbl">{v.label}</span>
            </div>
            <div className="val">{count(v.key)}</div>
            <div className="foot">
              <span>{v.key === "new" ? "pages worth an email" : v.key === "drafted" ? "ready to send" : "waiting for a reply"}</span>
            </div>
          </div>
        ))}
        <div className="card tile">
          <div className="tile-top">
            <span className="lbl">Google searches left</span>
          </div>
          <div className="val">{Math.max(0, room.limit - room.used)}</div>
          <div className="foot">
            <span>of {room.limit} this month for backlinks</span>
          </div>
        </div>
      </div>

      <section className="card">
        <div className="card-head">
          <h2>Find pages to contact</h2>
          <span className="hint">the easiest wins first: sites that already name us</span>
        </div>
        <div className="grid three">
          <ActionForm action={findMentionsAction} className="stack tight">
            <b className="small">1. Mentions without a link</b>
            <span className="small muted">Free: Google News and Hacker News (also every Monday). Pages that already link to us are added to our backlinks instead.</span>
            <label className="small row" style={{ gap: 4 }}>
              <input type="checkbox" name="google" disabled={!room.ok} /> also search Google (1 search)
            </label>
            <div className="row">
              <SubmitButton className="btn secondary sm" pending="Checking pages…">
                Find mentions
              </SubmitButton>
            </div>
          </ActionForm>
          <ActionForm action={findResourcePagesAction} className="stack tight">
            <b className="small">2. Resource pages on our topics</b>
            <span className="small muted">One Google search: pages that list useful links on a topic, checked for broken links and competitor links.</span>
            <SubServiceSelect />
            <label className="small row" style={{ gap: 4 }}>
              <input type="checkbox" name="authority" /> universities and government only
            </label>
            <div className="row">
              <SubmitButton className="btn secondary sm" pending="Searching (up to 2 minutes)…" disabled={!room.ok}>
                Search Google
              </SubmitButton>
            </div>
            {!room.ok ? <span className="small faint">{room.why}</span> : null}
          </ActionForm>
          <ActionForm action={findBrokenOnGapAction} className="stack tight">
            <b className="small">3. Broken links on link-gap pages</b>
            <span className="small muted">Free: pages that link to competitors (from the Overview tab&apos;s imports) checked for dead links. Offering a fix is the friendliest way to ask for a link.</span>
            <div className="row">
              <SubmitButton className="btn secondary sm" pending="Checking links (up to 2 minutes)…">
                Check link-gap pages
              </SubmitButton>
            </div>
          </ActionForm>
        </div>
        <details className="small" style={{ marginTop: 10 }}>
          <summary>How to send outreach that works</summary>
          <ul style={{ margin: "6px 0 0", paddingLeft: 18 }} className="stack tight">
            <li>Send from your own work email, one email per site, and personalise the draft (their name, the exact page).</li>
            <li>Never offer money or a link swap: Google counts paid and exchanged links as link spam.</li>
            <li>Follow up once after a week at most. Then mark it skipped if there is no reply.</li>
            <li>The tracker checks the page every Monday and marks the link live (dofollow or nofollow) when it appears.</li>
          </ul>
        </details>
      </section>

      <section className="card">
        <div className="row" style={{ marginBottom: 10, flexWrap: "wrap", gap: 6 }}>
          {VIEWS.map((v) => (
            <Link key={v.key} href={v.key === "new" ? "/backlinks/outreach" : `/backlinks/outreach?view=${v.key}`} className={`btn ${v.key === view.key ? "secondary" : "ghost"} sm`}>
              {v.label} ({count(v.key)})
            </Link>
          ))}
        </div>
        {list.length ? (
          <div className="stack">
            {list.map((o) => (
              <OutreachItem key={o.id} o={o} />
            ))}
          </div>
        ) : (
          <div className="empty">{view.key === "new" ? "No pages yet. Start with “Find mentions”, then search for resource pages." : `Nothing ${OUTREACH_STATUSES[view.key].toLowerCase()} yet.`}</div>
        )}
      </section>
    </>
  );
}
