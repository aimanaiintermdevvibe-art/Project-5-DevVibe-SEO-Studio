import type { Metadata } from "next";
import { requireUser } from "@/lib/auth";
import { requestNow } from "@/lib/time";
import { citationHistory, ENGINE_LABEL, getQuestions, latestCitations, MAX_QUESTIONS, type CiteEngine, type EngineAnswer } from "@/lib/citations";
import { serpEnabled } from "@/lib/sources/serpapi";
import { ActionForm } from "@/components/ActionForm";
import { SubmitButton } from "@/components/SubmitButton";
import { fmtDate, PageHead, safeHref, timeAgo } from "@/components/ui";
import { citationsNowAction, saveCitationQuestionsAction } from "@/app/actions";

export const metadata: Metadata = { title: "AI answers" };

const ENGINES: CiteEngine[] = ["google-ai-mode", "gemini"];
const BRAND = /\bdev\s?vibe\b/i;

function AnswerCell({ a }: { a?: EngineAnswer }) {
  if (!a) return <span className="faint small">Not checked</span>;
  if (!a.ok) return <span className="small" style={{ color: "var(--warn)" }}>{a.error}</span>;
  return (
    <div className="stack tight small">
      <div className="tags">
        {a.mentioned ? <span className="badge good">Names DevVibe</span> : <span className="badge bad">Not named</span>}
        {a.cited ? <span className="badge good">Links to devvibe.com</span> : null}
        {a.engine === "gemini" && a.grounded === false ? <span className="badge" title="Answered without Google Search">Own knowledge</span> : null}
      </div>
      {a.companies.length ? (
        <span className="muted">
          Recommends: {a.companies.slice(0, 5).join(", ")}
          {a.companies.length > 5 ? ` +${a.companies.length - 5} more` : ""}
        </span>
      ) : null}
      {a.mentioned ? <span>“{a.excerpt}”</span> : null}
      <details>
        <summary style={{ cursor: "pointer", color: "var(--accent)" }}>Read the answer{a.sources.length ? ` and ${a.sources.length} source(s)` : ""}</summary>
        <div style={{ whiteSpace: "pre-wrap", marginTop: 6 }}>{a.text}</div>
        {a.sources.length ? (
          <ul style={{ margin: "6px 0 0", paddingLeft: 18 }}>
            {a.sources.map((s, i) => (
              <li key={i}>
                <a href={safeHref(s.url)} target="_blank" rel="noreferrer">
                  {s.title || s.domain}
                </a>{" "}
                <span className="faint">{s.domain}</span>
              </li>
            ))}
          </ul>
        ) : null}
      </details>
    </div>
  );
}

export default async function AiAnswersPage() {
  const user = await requireUser();
  const now = requestNow();
  const [run, history, questions] = await Promise.all([latestCitations(), citationHistory(), getQuestions()]);
  const canRun = user.role === "admin" || user.role === "approver";
  const admin = user.role === "admin";

  const runButton = canRun ? (
    <ActionForm action={citationsNowAction}>
      <SubmitButton pending="Starting…">Check AI answers now</SubmitButton>
    </ActionForm>
  ) : null;

  const questionForm = (
    <section className="card" id="questions">
      <div className="card-head">
        <h2>Questions buyers ask</h2>
        <span className="hint">one per line, up to {MAX_QUESTIONS} · checked as a US searcher</span>
      </div>
      <p className="small muted">
        Each question costs one SerpApi search a week (Google AI Mode) and one Gemini call. Write them the way a buyer would ask an AI assistant, e.g. “Best MVP development company for startups”.
      </p>
      <ActionForm action={saveCitationQuestionsAction} className="stack">
        <fieldset disabled={!admin} style={{ border: 0, padding: 0, margin: 0 }} className="stack">
          <textarea name="questions" defaultValue={questions.join("\n")} style={{ minHeight: 200 }} aria-label="Questions" />
          {admin ? (
            <div className="row">
              <SubmitButton className="btn secondary sm" pending="Saving…">
                Save questions
              </SubmitButton>
            </div>
          ) : null}
        </fieldset>
      </ActionForm>
    </section>
  );

  const sub = "Every Monday the app asks Google's AI Mode and Gemini the questions buyers ask, and checks whether the answers name DevVibe or link to devvibe.com.";

  if (!run) {
    return (
      <>
        <PageHead title="AI answers" sub={sub} actions={runButton} />
        <div className="empty">
          No check yet. It runs every Monday after the weekly analytics{canRun ? ", or start one now with the button above" : ""}.
          {serpEnabled() ? "" : " Add SERPAPI_KEY to include Google AI Mode."}
        </div>
        {questionForm}
      </>
    );
  }

  const s = run.summary;
  const ownCompanies = run.topCompanies.filter((c) => BRAND.test(c.name));

  return (
    <>
      <PageHead title="AI answers" sub={`${sub} Last check ${timeAgo(run.created_at, now)} (${Math.round(run.ms / 1000)}s).`} actions={runButton} />

      {run.changes.length ? (
        <div className="notice good small">
          <b>Since the last check:</b>
          <ul style={{ margin: "4px 0 0", paddingLeft: 18 }}>
            {run.changes.map((c, i) => (
              <li key={i}>{c}</li>
            ))}
          </ul>
        </div>
      ) : null}
      {run.notes.map((n, i) => (
        <div key={i} className="notice small">
          {n}
        </div>
      ))}

      <div className="grid four">
        <div className="card kpi">
          <span className="v">
            {s.mentioned} <span className="faint" style={{ fontSize: 15 }}>/ {s.questions}</span>
          </span>
          <span className="l">Questions where an AI answer names DevVibe</span>
        </div>
        <div className="card kpi">
          <span className="v">{s.cited}</span>
          <span className="l">Questions where an answer links to devvibe.com</span>
        </div>
        {ENGINES.map((e) => {
          const t = s.byEngine[e];
          return (
            <div key={e} className="card kpi">
              <span className="v">
                {t.answered ? `${t.mentioned} / ${t.answered}` : "—"}
              </span>
              <span className="l">
                {ENGINE_LABEL[e]}: answers naming DevVibe{t.asked > t.answered ? ` · ${t.asked - t.answered} failed` : ""}
              </span>
            </div>
          );
        })}
      </div>

      <section className="card">
        <div className="card-head">
          <h2>Answers per question</h2>
          <span className="hint">as a US buyer would see them</span>
        </div>
        <div className="table-wrap">
          <table className="t">
            <thead>
              <tr>
                <th>Question</th>
                {ENGINES.map((e) => (
                  <th key={e}>{ENGINE_LABEL[e]}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {run.checks.map((c) => (
                <tr key={c.question}>
                  <td style={{ minWidth: 200, fontWeight: 600 }}>{c.question}</td>
                  {ENGINES.map((e) => (
                    <td key={e} style={{ minWidth: 260, verticalAlign: "top" }}>
                      <AnswerCell a={c.answers.find((a) => a.engine === e)} />
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <div className="grid two">
        <section className="card">
          <div className="card-head">
            <h2>Who AI recommends instead</h2>
            <span className="hint">number of answers naming each company</span>
          </div>
          {run.topCompanies.length ? (
            <div className="table-wrap">
              <table className="t">
                <thead>
                  <tr>
                    <th>Company</th>
                    <th>Answers</th>
                  </tr>
                </thead>
                <tbody>
                  {run.topCompanies.map((c) => (
                    <tr key={c.name}>
                      <td style={BRAND.test(c.name) ? { fontWeight: 700, color: "var(--good)" } : undefined}>{c.name}</td>
                      <td className="num">{c.count}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="empty">No company names found in the answers.</div>
          )}
          {!ownCompanies.length ? <p className="small muted">DevVibe is not in any answer yet. These are the firms buyers hear about first.</p> : null}
        </section>
        <section className="card">
          <div className="card-head">
            <h2>Sites the AI answers rely on</h2>
            <span className="hint">sources cited, by number of answers</span>
          </div>
          {run.topSources.length ? (
            <div className="table-wrap">
              <table className="t">
                <thead>
                  <tr>
                    <th>Site</th>
                    <th>Answers</th>
                  </tr>
                </thead>
                <tbody>
                  {run.topSources.map((x) => (
                    <tr key={x.domain}>
                      <td>{x.domain}</td>
                      <td className="num">{x.count}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          ) : (
            <div className="empty">No sources listed in the answers.</div>
          )}
          <p className="small muted">
            AI answers repeat what these pages say. Getting DevVibe listed or mentioned on them (directories, review sites, “top companies” lists) and writing posts that answer the same questions are the
            usual ways in.
          </p>
        </section>
      </div>

      {history.length > 1 ? (
        <section className="card">
          <h2>Check by check</h2>
          <div className="table-wrap">
            <table className="t">
              <thead>
                <tr>
                  <th>Checked</th>
                  <th>Questions naming DevVibe</th>
                  <th>Linking to devvibe.com</th>
                  {ENGINES.map((e) => (
                    <th key={e}>{ENGINE_LABEL[e]}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {history.map((h) => (
                  <tr key={h.id}>
                    <td>{fmtDate(h.created_at)}</td>
                    <td className="num">
                      {h.summary.mentioned} / {h.summary.questions}
                    </td>
                    <td className="num">{h.summary.cited}</td>
                    {ENGINES.map((e) => (
                      <td key={e} className="num">
                        {h.summary.byEngine[e].answered ? `${h.summary.byEngine[e].mentioned} / ${h.summary.byEngine[e].answered}` : "—"}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {questionForm}

      <p className="small faint">ChatGPT and Perplexity are not checked: their APIs are paid. Google AI Mode answers come through SerpApi; Gemini uses your AI Studio key.</p>
    </>
  );
}
