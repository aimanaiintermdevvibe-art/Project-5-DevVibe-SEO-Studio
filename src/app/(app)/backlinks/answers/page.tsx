import type { Metadata } from "next";
import Link from "next/link";
import { requireUser } from "@/lib/auth";
import { GOOGLE_WHERE, linkSearchRoom, listQuestions, QUESTION_STATUSES, type GoogleWhere } from "@/lib/linkbuilding";
import { SERVICES, targetLabel } from "@/lib/taxonomy";
import { ActionForm } from "@/components/ActionForm";
import { SubmitButton } from "@/components/SubmitButton";
import { CopyButton } from "@/components/CopyButton";
import { BacklinkTabs, SubServiceSelect } from "@/components/BacklinkTabs";
import { PageHead, safeHref } from "@/components/ui";
import { draftAnswerAction, findQuestionsFreeAction, findQuestionsGoogleAction, markQuestionPostedAction, setQuestionStatusAction } from "@/app/actions";
import type { QuestionRow, QuestionStatus } from "@/lib/db/types";

export const metadata: Metadata = { title: "Q&A answers · Backlinks" };

const VIEWS: { key: QuestionStatus; label: string }[] = [
  { key: "new", label: "To answer" },
  { key: "drafted", label: "Answer drafted" },
  { key: "posted", label: "Posted" },
  { key: "skipped", label: "Skipped" },
];

const day = (iso?: string) => (iso ? new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Karachi" }).format(new Date(iso)) : "");

function QuestionItem({ q }: { q: QuestionRow }) {
  const meta = [q.asked_at ? `asked ${day(q.asked_at)}` : "", q.answers !== undefined ? `${q.answers} ${q.source === "hackernews" ? "comment" : "answer"}${q.answers === 1 ? "" : "s"}` : "", q.views ? `${q.views.toLocaleString("en")} views` : "", q.answered ? "has an accepted answer" : ""].filter(Boolean);
  return (
    <div className="issue">
      <div className="row between" style={{ alignItems: "flex-start" }}>
        <div style={{ flex: 1, minWidth: 0 }}>
          <a href={safeHref(q.url)} target="_blank" rel="noreferrer">
            <b>{q.title}</b>
          </a>
          <div className="small muted" style={{ marginTop: 2 }}>
            <span className="badge">{q.site}</span> <span className="badge accent">{targetLabel(q.service, q.sub_service)}</span> {meta.join(" · ")}
          </div>
        </div>
        <span className="badge" title="How worth answering it is: fit with our services, buyer intent, freshness, few answers">
          {q.rank}
        </span>
      </div>
      {q.excerpt ? <div className="small faint">{q.excerpt}</div> : null}

      {q.draft ? (
        <div className="stack tight" style={{ marginTop: 4 }}>
          <div className="row between">
            <span className="small">
              <b>Draft answer</b> <span className="faint">({q.draft.model}{q.draft.fit !== undefined ? ` · fit ${q.draft.fit}/100` : ""})</span>
              {q.draft.fit !== undefined && q.draft.fit < 40 ? <span className="badge warn" style={{ marginLeft: 6 }}>Weak fit: maybe skip</span> : null}
            </span>
            <CopyButton text={q.draft.text} label="Copy answer" className="btn secondary sm" />
          </div>
          <div className="draft-text">{q.draft.text}</div>
          <div className="small">
            {q.draft.link_url ? (
              <>
                Link used:{" "}
                <a href={safeHref(q.draft.link_url)} target="_blank" rel="noreferrer">
                  {q.draft.link_url.replace(/^https?:\/\//, "")}
                </a>
                {q.draft.link_reason ? <span className="faint"> · {q.draft.link_reason}</span> : null}
              </>
            ) : (
              <span className="faint">No link: a helpful answer that builds the name (best for this site).</span>
            )}
          </div>
          {q.draft.notes ? <div className="small faint">Before posting: {q.draft.notes}</div> : null}
        </div>
      ) : null}

      {q.status === "posted" ? (
        <div className="small">
          <span className="badge good">Posted</span>
          {q.answer_url ? (
            <>
              {" "}
              <a href={safeHref(q.answer_url)} target="_blank" rel="noreferrer">
                Our answer
              </a>
            </>
          ) : null}
          {q.task_id ? <span className="faint"> · in the link tracker</span> : null}
        </div>
      ) : (
        <div className="row" style={{ marginTop: 4, alignItems: "flex-start" }}>
          {q.status !== "skipped" ? (
            <ActionForm action={draftAnswerAction}>
              <input type="hidden" name="id" value={q.id} />
              <SubmitButton className={`btn ${q.draft ? "ghost" : "secondary"} sm`} pending="Drafting (up to a minute)…">
                {q.draft ? "Draft again" : "Draft answer with AI"}
              </SubmitButton>
            </ActionForm>
          ) : null}
          {q.draft ? (
            <ActionForm action={markQuestionPostedAction} className="row">
              <input type="hidden" name="id" value={q.id} />
              <input name="answer_url" type="url" placeholder="Link to our answer (optional)" style={{ minWidth: 220 }} />
              <label className="small row" style={{ gap: 4 }}>
                <input type="checkbox" name="with_link" defaultChecked={!!q.draft.link_url} /> it links to us
              </label>
              <SubmitButton className="btn secondary sm" pending="Saving…">
                I posted it
              </SubmitButton>
            </ActionForm>
          ) : null}
          <ActionForm action={setQuestionStatusAction}>
            <input type="hidden" name="id" value={q.id} />
            <input type="hidden" name="status" value={q.status === "skipped" ? "new" : "skipped"} />
            <SubmitButton className="btn ghost sm" pending="…">
              {q.status === "skipped" ? "Put back" : "Skip"}
            </SubmitButton>
          </ActionForm>
        </div>
      )}
    </div>
  );
}

export default async function AnswersPage({ searchParams }: PageProps<"/backlinks/answers">) {
  await requireUser();
  const sp = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
  const view = VIEWS.find((v) => v.key === one(sp.view)) ?? VIEWS[0];
  const service = SERVICES.find((s) => s.slug === one(sp.service))?.slug ?? "";
  let all: QuestionRow[] = [];
  let missing = false;
  try {
    all = await listQuestions();
  } catch (err) {
    console.error("[backlinks/answers]", err);
    missing = true;
  }
  const room = await linkSearchRoom();
  const count = (st: QuestionStatus) => all.filter((q) => q.status === st && (!service || q.service === service)).length;
  const list = all
    .filter((q) => q.status === view.key && (!service || q.service === service))
    .sort((a, b) => (view.key === "posted" ? b.updated_at.localeCompare(a.updated_at) : b.rank - a.rank))
    .slice(0, 60);
  const href = (v: string, svc: string) => `/backlinks/answers?${new URLSearchParams({ ...(v !== "new" ? { view: v } : {}), ...(svc ? { service: svc } : {}) })}`;

  return (
    <>
      <PageHead
        title="Backlinks"
        sub="Questions on Q&A sites and forums that DevVibe can genuinely help with. The AI drafts the answer; a person edits it and posts it from their own real account, adding a link only where it truly helps."
      />
      <BacklinkTabs active="answers" />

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
              <span>{v.key === "new" ? "found, best first" : v.key === "drafted" ? "waiting to be posted" : "answers we posted"}</span>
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
          <h2>Find questions</h2>
          <span className="hint">questions that fit a DevVibe service, ranked by fit, buyer intent, freshness and how few answers they have</span>
        </div>
        <div className="grid two">
          <ActionForm action={findQuestionsFreeAction} className="stack tight">
            <b className="small">Stack Exchange and Hacker News (free)</b>
            <span className="small muted">Stack Overflow, AI, Software Engineering, Robotics, IoT and Electrical Engineering Stack Exchange (past year, still open) and Ask HN (past 2 weeks). Also runs by itself every Monday.</span>
            <div className="row">
              <SubmitButton className="btn secondary sm" pending="Searching (about a minute)…">
                Find questions now
              </SubmitButton>
            </div>
          </ActionForm>
          <ActionForm action={findQuestionsGoogleAction} className="stack tight">
            <b className="small">Reddit, Quora and forums (one Google search)</b>
            <span className="small muted">Reddit and Quora block automatic searches, so these come from Google (past year). Each click uses 1 of this month&apos;s {room.limit} backlink searches; the same search within a week is free.</span>
            <div className="row">
              <SubServiceSelect />
              <select name="where" defaultValue="community" aria-label="Where">
                {(Object.keys(GOOGLE_WHERE) as GoogleWhere[]).map((k) => (
                  <option key={k} value={k}>
                    {GOOGLE_WHERE[k]}
                  </option>
                ))}
              </select>
              <SubmitButton className="btn secondary sm" pending="Searching Google…" disabled={!room.ok}>
                Search Google
              </SubmitButton>
            </div>
            {!room.ok ? <span className="small faint">{room.why}</span> : null}
          </ActionForm>
        </div>
        <details className="small" style={{ marginTop: 10 }}>
          <summary>How to post answers safely (read once)</summary>
          <ul style={{ margin: "6px 0 0", paddingLeft: 18 }} className="stack tight">
            <li>Post from a real person&apos;s account with a full profile (name, role at DevVibe, website). Never use fake or bought accounts.</li>
            <li>Answer the question first. Edit the draft so it sounds like you and adds something only you know.</li>
            <li>Link only when the page truly helps that person, and say you work at DevVibe. Stack Exchange and most subreddits remove self-promotion.</li>
            <li>Read each subreddit&apos;s or forum&apos;s rules before posting. Never post the same answer twice.</li>
            <li>A few good answers a week beat many quick ones. Most links from these sites are nofollow: the value is visits, trust and brand searches.</li>
          </ul>
        </details>
      </section>

      <section className="card">
        <div className="row between" style={{ marginBottom: 10, flexWrap: "wrap", gap: 8 }}>
          <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
            {VIEWS.map((v) => (
              <Link key={v.key} href={href(v.key, service)} className={`btn ${v.key === view.key ? "secondary" : "ghost"} sm`}>
                {v.label} ({count(v.key)})
              </Link>
            ))}
          </div>
          <div className="row" style={{ flexWrap: "wrap", gap: 6 }}>
            <Link href={href(view.key, "")} className={`btn ${!service ? "secondary" : "ghost"} sm`}>
              All services
            </Link>
            {SERVICES.map((s) => (
              <Link key={s.slug} href={href(view.key, s.slug)} className={`btn ${service === s.slug ? "secondary" : "ghost"} sm`}>
                {s.name}
              </Link>
            ))}
          </div>
        </div>
        {list.length ? (
          <div className="stack">
            {list.map((q) => (
              <QuestionItem key={q.id} q={q} />
            ))}
          </div>
        ) : (
          <div className="empty">{view.key === "new" ? "No questions yet. Click “Find questions now”, or search Google for Reddit and Quora questions." : `Nothing ${view.label.toLowerCase()} yet.`}</div>
        )}
        <p className="small faint" style={{ marginTop: 8 }}>
          {QUESTION_STATUSES.new} questions nobody picks up are cleared after 4 months.
        </p>
      </section>
    </>
  );
}
