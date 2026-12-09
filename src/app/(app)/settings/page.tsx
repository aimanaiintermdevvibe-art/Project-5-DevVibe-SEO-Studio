import Link from "next/link";
import type { Metadata } from "next";
import { requireUser, ROLE_LABEL } from "@/lib/auth";
import { store } from "@/lib/db";
import { env, keyStatus } from "@/lib/env";
import { SERVICES, targetLabel } from "@/lib/taxonomy";
import { getAuto, getCompany, readiness, type CaseStudy, type CompanySettings } from "@/lib/settings";
import { getLearning } from "@/lib/learning";
import { parseSeoFile } from "@/lib/seofile";
import { VOICE_SAMPLE_URLS } from "@/lib/writer";
import { SCAN_EVERY_HOURS } from "@/lib/scan";
import { ActionForm } from "@/components/ActionForm";
import { SubmitButton } from "@/components/SubmitButton";
import { fmtDate, PageHead, safeHref } from "@/components/ui";
import {
  addUserAction,
  deleteCaseStudyAction,
  importCaseStudiesAction,
  importCaseStudiesHtmlAction,
  learnVoiceAction,
  saveAutoAction,
  saveCaseStudyAction,
  saveCompanyAction,
  saveLessonsAction,
  saveSeoFileAction,
  testAlertAction,
  testGeminiAction,
  testSearchConsoleAction,
  updateProfileAction,
  updateUserAction,
} from "@/app/actions";
import type { UserRow } from "@/lib/db/types";

export const metadata: Metadata = { title: "Settings" };

function FromSite({ c, k }: { c: CompanySettings; k: string }) {
  if (!c.fromWebsite.includes(k)) return null;
  return (
    <span className="row" style={{ gap: 6, fontWeight: 400 }}>
      <span className="badge warn">from website, confirm</span>
      <label className="check small" style={{ alignItems: "center" }}>
        <input type="checkbox" name={`confirm.${k}`} style={{ marginTop: 0 }} /> confirmed
      </label>
    </span>
  );
}

function Num({ n }: { n: number }) {
  return <span className="section-num">{String(n).padStart(2, "0")}</span>;
}

const TARGETS = [{ value: "", label: "Any service" }, ...SERVICES.flatMap((s) => [{ value: s.slug, label: s.name }, ...s.subs.map((x) => ({ value: `${s.slug}/${x.slug}`, label: `${s.name} › ${x.name}` }))])];

function CaseStudyForm({ c, admin }: { c?: CaseStudy; admin: boolean }) {
  return (
    <ActionForm action={saveCaseStudyAction} className="stack">
      <fieldset disabled={!admin} style={{ border: 0, padding: 0, margin: 0 }} className="stack">
        {c ? <input type="hidden" name="id" value={c.id} /> : null}
        <div className="grid three">
          <label className="field">
            Title
            <input name="title" defaultValue={c?.title} required placeholder="Smart factory monitoring" />
          </label>
          <label className="field">
            Service it proves
            <select name="target" defaultValue={c ? (c.sub ? `${c.service}/${c.sub}` : c.service) : ""}>
              {TARGETS.map((t) => (
                <option key={t.value} value={t.value}>
                  {t.label}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            Link <span className="help">optional project page</span>
            <input name="url" type="url" defaultValue={c?.url} placeholder="https://devvibe.com/projects/…" />
          </label>
          <label className="field">
            Client industry
            <input name="industry" defaultValue={c?.industry} placeholder="Textile manufacturing" />
          </label>
          <label className="field">
            Country
            <input name="country" defaultValue={c?.country} placeholder="Pakistan" />
          </label>
          <label className="field">
            Client name
            <input name="client" defaultValue={c?.client} />
            <label className="check small">
              <input type="checkbox" name="canName" defaultChecked={c?.canName} /> We may name the client in posts
            </label>
          </label>
        </div>
        <div className="grid three">
          <label className="field">
            Problem
            <textarea name="problem" defaultValue={c?.problem} style={{ minHeight: 70 }} />
          </label>
          <label className="field">
            Solution
            <textarea name="solution" defaultValue={c?.solution} style={{ minHeight: 70 }} />
          </label>
          <label className="field">
            Results in numbers
            <textarea name="results" defaultValue={c?.results} required style={{ minHeight: 70 }} placeholder="Downtime down 23% in 6 months" />
          </label>
        </div>
        {admin ? (
          <div className="row">
            <SubmitButton className="btn secondary sm" pending="Saving…">
              {c ? "Save changes" : "Add case study"}
            </SubmitButton>
          </div>
        ) : null}
      </fieldset>
    </ActionForm>
  );
}

export default async function SettingsPage() {
  const user = await requireUser();
  const admin = user.role === "admin";
  const [c, auto, learning] = await Promise.all([getCompany(), getAuto(), getLearning()]);
  const r = readiness(c);
  const keys = keyStatus();
  const users = admin ? await store().list<UserRow>("users", { order: ["created_at", "asc"] }) : [];
  const seo = c.oldSchema ? parseSeoFile(c.oldSchema) : null;
  const perDay = auto.enabled ? SERVICES.length * auto.perServicePerDay : 0;

  return (
    <>
      <PageHead title="Settings" sub="What the company provides, the brand voice, the 12-hour automation, connections and accounts." />

      <section className="card" id="company">
        <div className="card-head">
          <div className="section-title">
            <Num n={1} />
            <h2>Company details</h2>
          </div>
          <span className={`badge ${r.ready ? "good" : "warn"}`}>{r.ready ? "Complete: publishing unlocked" : `${r.missing} required item(s) missing: publishing locked`}</span>
        </div>
        <div className="grid two small">
          {r.items.map((i) => (
            <div key={i.key} className="row" style={{ flexWrap: "nowrap", alignItems: "flex-start" }}>
              <span className={`dot ${i.ok ? (i.fromWebsite ? "warn" : "pass") : i.required ? "fail" : "warn"}`} />
              <span>
                <b>{i.label}</b>
                {i.fromWebsite ? <span className="faint"> · from website, confirm</span> : null}
                <br />
                <span className="muted">{i.why}</span>
              </span>
            </div>
          ))}
        </div>
        <div className="notice small">
          Agreed with the company: no special offers (every post ends with a contact step), no target keywords (the app researches them itself on the <Link href="/keywords">Keywords</Link> page), and budget
          ranges instead of an ideal-client profile, because clients range from individuals to industrial companies.
        </div>
        <ActionForm action={saveCompanyAction} className="stack">
          <fieldset disabled={!admin} style={{ border: 0, padding: 0, margin: 0 }} className="stack">
            <label className="field">
              <span className="row">
                Company summary <FromSite c={c} k="summary" />
              </span>
              <textarea name="summary" defaultValue={c.summary} style={{ minHeight: 60 }} />
            </label>
            <h3>Contact details (the next step in every post)</h3>
            <div className="grid three">
              <label className="field">
                <span className="row">
                  Contact form link <FromSite c={c} k="contactUrl" />
                </span>
                <input name="contactUrl" type="url" defaultValue={c.contactUrl} />
              </label>
              <label className="field">
                <span className="row">
                  Email <FromSite c={c} k="email" />
                </span>
                <input name="email" defaultValue={c.email} />
              </label>
              <label className="field">
                <span className="row">
                  Phone <FromSite c={c} k="phone" />
                </span>
                <input name="phone" defaultValue={c.phone} />
              </label>
              <label className="field">
                WhatsApp number <span className="help">the company will send it</span>
                <input name="whatsapp" defaultValue={c.whatsapp} placeholder="+92 3xx xxxxxxx" />
              </label>
              <label className="field">
                Meeting booking link <span className="help">e.g. Calendly or Google booking page</span>
                <input name="bookingUrl" type="url" defaultValue={c.bookingUrl} placeholder="https://calendly.com/…" />
              </label>
            </div>
            <div className="grid two">
              <label className="field">
                Client budget ranges <span className="help">one per line, smallest first. These are the ranges the company gave; edit the labels if they mean thousands (e.g. $0–5k).</span>
                <textarea name="budgetRanges" defaultValue={c.budgetRanges.join("\n")} style={{ minHeight: 130 }} />
              </label>
              <div className="stack tight">
                <label className="field">
                  Rival firms (optional) <span className="help">website URLs, one per line; used for competitor checks without SerpApi</span>
                  <textarea name="rivals" defaultValue={c.rivals} style={{ minHeight: 50 }} />
                </label>
                <label className="field">
                  <span className="row">
                    Social profiles (sameAs) <FromSite c={c} k="sameAs" />
                  </span>
                  <textarea name="sameAs" defaultValue={c.sameAs} style={{ minHeight: 50 }} />
                </label>
              </div>
            </div>
            {admin ? (
              <div className="row">
                <SubmitButton pending="Saving…">Save company details</SubmitButton>
              </div>
            ) : (
              <p className="small muted">Only an admin can edit these.</p>
            )}
          </fieldset>
        </ActionForm>
      </section>

      <section className="card" id="case-studies">
        <div className="card-head">
          <div className="section-title">
            <Num n={2} />
            <h2>Case studies</h2>
          </div>
          <span className="hint">{c.caseStudyList.length ? `${c.caseStudyList.length} saved` : "Waiting for the company"}</span>
        </div>
        <p className="small muted">
          Client industry, country, problem, solution, results in numbers, and whether we may name the client. The AI uses the matching ones as proof in every post, and only names a client when it is
          allowed.
        </p>
        {c.caseStudyList.length ? (
          <div className="grid two">
            {c.caseStudyList.map((cs) => (
              <div key={cs.id} className="case small">
                <div className="row between">
                  <b>{cs.url ? <a href={safeHref(cs.url)} target="_blank" rel="noreferrer">{cs.title}</a> : cs.title}</b>
                  <span className={`badge ${cs.canName ? "good" : ""}`}>{cs.canName && cs.client ? `Named: ${cs.client}` : "Client confidential"}</span>
                </div>
                <span className="muted">
                  {[cs.service ? targetLabel(cs.service, cs.sub || null) : "Any service", cs.industry, cs.country].filter(Boolean).join(" · ")}
                </span>
                {cs.problem ? <span>Problem: {cs.problem}</span> : null}
                {cs.solution ? <span>Solution: {cs.solution}</span> : null}
                <span>
                  <b>Results:</b> {cs.results || <span style={{ color: "var(--warn)" }}>missing numbers</span>}
                </span>
                {admin ? (
                  <div className="row">
                    <details>
                      <summary>Edit</summary>
                      <div style={{ marginTop: 8 }}>
                        <CaseStudyForm c={cs} admin={admin} />
                      </div>
                    </details>
                    <ActionForm action={deleteCaseStudyAction}>
                      <input type="hidden" name="id" value={cs.id} />
                      <SubmitButton className="btn ghost sm" pending="…" confirm={`Delete “${cs.title}”?`}>
                        Delete
                      </SubmitButton>
                    </ActionForm>
                  </div>
                ) : null}
              </div>
            ))}
          </div>
        ) : (
          <div className="empty">No case studies yet. Add them below when the company sends them.</div>
        )}
        {admin ? (
          <>
            <details>
              <summary>Add a case study</summary>
              <div style={{ marginTop: 10 }}>
                <CaseStudyForm admin={admin} />
              </div>
            </details>
            <details open={!c.caseStudyList.length}>
              <summary>Import from HTML pages or a ZIP (recommended)</summary>
              <ActionForm action={importCaseStudiesHtmlAction} className="stack" id="import-cases-html">
                <p className="small muted">
                  Upload a ZIP of case study pages, or select several .html files (up to 25 at a time, max 9.5 MB). The AI reads each page and fills in the title, client, industry, country,
                  service, problem, solution and results, using only what the page says. Pages that are not case studies, or are already saved, are skipped. Clients stay confidential until you tick
                  “can name the client” in Edit.
                </p>
                <input type="file" name="files" accept=".zip,.html,.htm,application/zip,text/html" multiple required />
                <div className="row">
                  <SubmitButton className="btn sm" pending="Reading the case studies (about 10–30 s per file)…">
                    Import case studies
                  </SubmitButton>
                </div>
              </ActionForm>
            </details>
            <details>
              <summary>Import many at once (JSON)</summary>
              <ActionForm action={importCaseStudiesAction} className="stack" id="import-cases">
                <p className="small muted">
                  A JSON list with fields like <code>title</code>, <code>client</code>, <code>can_name</code>, <code>industry</code>, <code>country</code>, <code>problem</code>, <code>solution</code>,{" "}
                  <code>results</code>, <code>url</code>. The service is guessed from the text; check it afterwards.
                </p>
                <input type="file" name="file" accept=".json,application/json" />
                <textarea name="json" className="mono" placeholder='[{"title": "…", "industry": "…", "country": "…", "problem": "…", "solution": "…", "results": "…", "can_name": false}]' style={{ minHeight: 70 }} />
                <div className="row">
                  <SubmitButton className="btn secondary sm" pending="Importing…">
                    Import case studies
                  </SubmitButton>
                </div>
              </ActionForm>
            </details>
          </>
        ) : null}
      </section>

      <section className="card" id="seo-file">
        <div className="card-head">
          <div className="section-title">
            <Num n={3} />
            <h2>Old JSON SEO file</h2>
          </div>
          <span className="hint">{c.oldSchemaName ? `Saved: ${c.oldSchemaName}` : "Waiting for the company"}</span>
        </div>
        <p className="small muted">
          The file that helped the website rank before. The app reuses what worked: the organization and service <code>@id</code> values in every post&apos;s JSON-LD, and its keywords go into the keyword
          bank.
        </p>
        {seo ? (
          seo.ok ? (
            <div className="notice good small stack tight">
              <span>
                Read {seo.blocks} JSON block(s):{" "}
                {Object.entries(seo.types)
                  .sort((a, b) => b[1] - a[1])
                  .slice(0, 10)
                  .map(([t, n]) => `${t}${n > 1 ? ` ×${n}` : ""}`)
                  .join(", ") || "no schema types"}
                .
              </span>
              <span>
                Organization @id: <code>{seo.orgId ?? "not found (default used)"}</code>
                {seo.orgName ? ` (${seo.orgName})` : ""}
              </span>
              <span>
                Service @ids reused:{" "}
                {Object.keys(seo.serviceIds).length
                  ? Object.entries(seo.serviceIds)
                      .map(([slug, id]) => `${targetLabel(slug)} → ${id}`)
                      .join(" · ")
                  : "none matched"}
              </span>
              {seo.people.length ? <span>People: {seo.people.map((p) => p.name + (p.jobTitle ? ` (${p.jobTitle})` : "")).join(", ")}</span> : null}
              <span>Keywords found: {seo.keywords.length ? `${seo.keywords.length} (e.g. ${seo.keywords.slice(0, 6).join(", ")})` : "none"}</span>
            </div>
          ) : (
            <div className="notice bad small">The saved file could not be read: {seo.error}</div>
          )
        ) : null}
        {admin ? (
          <ActionForm action={saveSeoFileAction} className="stack">
            <div className="grid two">
              <label className="field">
                Upload the file <span className="help">.json, .js or .html with a JSON-LD block (max 3 MB)</span>
                <input type="file" name="file" accept=".json,.js,.txt,.html,.jsonld,application/json,text/javascript,text/html" />
              </label>
              <label className="field">
                …or paste it
                <textarea name="oldSchema" defaultValue={c.oldSchema} className="mono" style={{ minHeight: 70 }} />
              </label>
            </div>
            <div className="row">
              <SubmitButton className="btn secondary" pending="Reading the file…">
                Save SEO file
              </SubmitButton>
            </div>
          </ActionForm>
        ) : null}
      </section>

      <section className="card" id="voice">
        <div className="section-title">
          <Num n={4} />
          <h2>Brand voice</h2>
        </div>
        <p className="small muted">Learned from the stronger posts on devvibe.com/insights/blogs. The AI follows it for every draft.</p>
        <ActionForm action={saveCompanyAction} className="stack">
          <fieldset disabled={!admin} style={{ border: 0, padding: 0, margin: 0 }} className="stack">
            <textarea name="brandVoice" defaultValue={c.brandVoice} style={{ minHeight: 320 }} />
            {admin ? (
              <div className="row">
                <SubmitButton className="btn secondary" pending="Saving…">
                  Save brand voice
                </SubmitButton>
              </div>
            ) : null}
          </fieldset>
        </ActionForm>
        {admin ? (
          <ActionForm action={learnVoiceAction} className="stack">
            <label className="field">
              Re-learn from these blog posts <span className="help">one URL per line (1 AI call)</span>
              <textarea name="urls" defaultValue={VOICE_SAMPLE_URLS.join("\n")} style={{ minHeight: 110 }} />
            </label>
            <div className="row">
              <SubmitButton className="btn ghost" pending="Reading posts and writing the guide…">
                Re-learn brand voice
              </SubmitButton>
            </div>
          </ActionForm>
        ) : null}
      </section>

      <section className="card" id="automation">
        <div className="card-head">
          <div className="section-title">
            <Num n={5} />
            <h2>Automation: the {SCAN_EVERY_HOURS}-hour loop</h2>
          </div>
          <span className={`badge ${auto.enabled ? "good" : ""}`}>{auto.enabled ? `Auto-drafting on · up to ${perDay}/day` : "Auto-drafting off"}</span>
        </div>
        <p className="small muted">
          Every {SCAN_EVERY_HOURS} hours the app loops over all {SERVICES.length} services: it finds live trends and researches keywords for each, then takes each service&apos;s best topic through the
          competitor check, brief, AI draft and quality gate. Writers get an alert in the app; a person still edits, adds proof and approves. Gemini free limit: {env.geminiDailyLimit} writing calls a
          day.
        </p>
        <ActionForm action={saveAutoAction} className="stack">
          <fieldset disabled={!admin} style={{ border: 0, padding: 0, margin: 0 }} className="stack">
            <label className="check">
              <input type="checkbox" name="enabled" defaultChecked={auto.enabled} /> Write a brief and an AI draft for the best topic of each service
            </label>
            <div className="grid four">
              <label className="field">
                Drafts per service per day
                <input name="perServicePerDay" type="number" min={0} max={3} defaultValue={auto.perServicePerDay} />
                <span className="help">+1 allowed for a hot trend</span>
              </label>
              <label className="field">
                Minimum opportunity score
                <input name="minScore" type="number" min={30} max={95} defaultValue={auto.minScore} />
              </label>
              <label className="field">
                AI calls kept for the team
                <input name="reserveCalls" type="number" min={0} max={50} defaultValue={auto.reserveCalls} />
                <span className="help">the loop stops before using these</span>
              </label>
              <div className="stack tight small" style={{ paddingTop: 18 }}>
                <label className="check">
                  <input type="checkbox" name="autoRevise" defaultChecked={auto.autoRevise} /> Let the AI revise once if the quality gate fails
                </label>
                <label className="check">
                  <input type="checkbox" name="competitorCheck" defaultChecked={auto.competitorCheck} /> Check competitors first (SerpApi, under 50% of the month&apos;s searches)
                </label>
              </div>
            </div>
            {admin ? (
              <div className="row">
                <SubmitButton className="btn secondary" pending="Saving…">
                  Save automation
                </SubmitButton>
              </div>
            ) : null}
          </fieldset>
        </ActionForm>

        <h3 id="lessons">What the app has learned</h3>
        <p className="small muted">
          Every Monday the weekly analytics rebuild each service&apos;s track record (clicks, rankings, leads and approvals) and write lessons for the AI writer from approver notes, human edits and
          results. {learning.updated_at ? `Last update ${fmtDate(learning.updated_at)}${learning.lessonsModel ? ` (lessons by ${learning.lessonsModel})` : ""}.` : "Nothing learned yet: the first weekly run starts it."}
        </p>
        <ActionForm action={saveLessonsAction} className="stack">
          <fieldset disabled={!admin} style={{ border: 0, padding: 0, margin: 0 }} className="stack">
            {learning.lessons.length ? (
              <div className="stack tight small">
                <input type="hidden" name="learnedShown" value="1" />
                <b>Learned lessons (untick to drop one)</b>
                {learning.lessons.map((l, i) => (
                  <label key={i} className="check">
                    <input type="checkbox" name="keep" value={i} defaultChecked /> {l}
                  </label>
                ))}
              </div>
            ) : null}
            {learning.topicInsights.length ? (
              <div className="small">
                <b>Topic insights:</b>
                <ul style={{ margin: "4px 0 0", paddingLeft: 18 }}>
                  {learning.topicInsights.map((t, i) => (
                    <li key={i}>{t}</li>
                  ))}
                </ul>
              </div>
            ) : null}
            <label className="field">
              Team lessons <span className="help">one per line; always given to the AI writer, e.g. “Mention ISA-95 when writing about factories”</span>
              <textarea name="manualLessons" defaultValue={learning.manualLessons} style={{ minHeight: 80 }} />
            </label>
            {admin ? (
              <div className="row">
                <SubmitButton className="btn secondary sm" pending="Saving…">
                  Save lessons
                </SubmitButton>
              </div>
            ) : null}
          </fieldset>
        </ActionForm>
      </section>

      <section className="card" id="connections">
        <div className="section-title">
          <Num n={6} />
          <h2>Connections (all free)</h2>
        </div>
        <div className="table-wrap">
          <table className="t">
            <thead>
              <tr>
                <th>Connection</th>
                <th>Status</th>
                <th>What it does</th>
                <th>Variable in .env.local</th>
              </tr>
            </thead>
            <tbody>
              {keys.map((k) => (
                <tr key={k.key}>
                  <td>{k.label}</td>
                  <td>
                    <span className={`badge ${k.set ? "good" : k.required ? "warn" : ""}`}>{k.set ? "Connected" : k.required ? "Missing" : "Later"}</span>
                  </td>
                  <td className="small muted">{k.note}</td>
                  <td>
                    <code>{k.key}</code>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="small muted">
          Keys live only in <code>.env.local</code> on your PC (and in Render&apos;s environment settings after deploying). They are never shown in the app. Alerts are shown inside the app, so no
          Discord or email set-up is needed.
        </p>
        {admin ? (
          <div className="row">
            <ActionForm action={testGeminiAction}>
              <SubmitButton className="btn secondary sm" pending="Testing…">
                Test Gemini
              </SubmitButton>
            </ActionForm>
            <ActionForm action={testSearchConsoleAction}>
              <SubmitButton className="btn secondary sm" pending="Testing…">
                Test Search Console
              </SubmitButton>
            </ActionForm>
            <ActionForm action={testAlertAction}>
              <SubmitButton className="btn secondary sm" pending="Sending…">
                Send a test alert
              </SubmitButton>
            </ActionForm>
          </div>
        ) : null}
      </section>

      {admin ? (
        <section className="card" id="users">
          <div className="section-title">
            <Num n={7} />
            <h2>Accounts</h2>
          </div>
          <p className="small muted">Demo accounts stand in until real writers and approvers are named. Writers get trend and draft alerts; approvers get approval alerts.</p>
          <div className="table-wrap">
            <table className="t">
              <thead>
                <tr>
                  <th>Name</th>
                  <th>Role</th>
                  <th>Reset password</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {users.map((u) => (
                  <tr key={u.id}>
                    <td>
                      <b>{u.name}</b>
                      <div className="small muted">
                        {u.email}
                        {u.title ? ` · ${u.title}` : ""}
                      </div>
                    </td>
                    <td>
                      <ActionForm action={updateUserAction} className="row">
                        <input type="hidden" name="userId" value={u.id} />
                        <select name="role" defaultValue={u.role} style={{ width: 130 }}>
                          {(["writer", "approver", "admin"] as const).map((role) => (
                            <option key={role} value={role}>
                              {ROLE_LABEL[role]}
                            </option>
                          ))}
                        </select>
                        <SubmitButton className="btn secondary sm" pending="…">
                          Save
                        </SubmitButton>
                      </ActionForm>
                    </td>
                    <td>
                      <ActionForm action={updateUserAction} className="row">
                        <input type="hidden" name="userId" value={u.id} />
                        <input type="password" name="password" placeholder="New password (10+)" style={{ width: 180 }} autoComplete="new-password" />
                        <SubmitButton className="btn secondary sm" pending="…">
                          Set
                        </SubmitButton>
                      </ActionForm>
                    </td>
                    <td>
                      {u.id !== user.id ? (
                        <ActionForm action={updateUserAction}>
                          <input type="hidden" name="userId" value={u.id} />
                          <input type="hidden" name="op" value="delete" />
                          <SubmitButton className="btn ghost sm" pending="…" confirm={`Delete ${u.name}?`}>
                            Delete
                          </SubmitButton>
                        </ActionForm>
                      ) : (
                        <span className="small faint">you</span>
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <ActionForm action={addUserAction} className="stack">
            <h3>Add an account</h3>
            <div className="grid three">
              <label className="field">
                Name
                <input name="name" required />
              </label>
              <label className="field">
                Email
                <input name="email" type="email" required />
              </label>
              <label className="field">
                Job title <span className="help">shown as author</span>
                <input name="title" />
              </label>
              <label className="field">
                Role
                <select name="role" defaultValue="writer">
                  <option value="writer">Writer</option>
                  <option value="approver">Approver</option>
                  <option value="admin">Admin</option>
                </select>
              </label>
              <label className="field">
                Password
                <input name="password" type="password" minLength={10} required autoComplete="new-password" />
              </label>
            </div>
            <div className="row">
              <SubmitButton className="btn secondary" pending="Creating…">
                Create account
              </SubmitButton>
            </div>
          </ActionForm>
        </section>
      ) : null}

      <section className="card" id="profile">
        <div className="section-title">
          <Num n={admin ? 8 : 7} />
          <h2>My profile</h2>
        </div>
        <ActionForm action={updateProfileAction} className="stack">
          <div className="grid two">
            <label className="field">
              Name <span className="help">used as the author in JSON-LD</span>
              <input name="name" defaultValue={user.name} required />
            </label>
            <label className="field">
              Job title
              <input name="title" defaultValue={user.title} />
            </label>
            <label className="field">
              Current password <span className="help">only to change it</span>
              <input name="current" type="password" autoComplete="current-password" />
            </label>
            <label className="field">
              New password
              <input name="password" type="password" minLength={10} autoComplete="new-password" />
            </label>
          </div>
          <div className="row">
            <SubmitButton className="btn secondary" pending="Saving…">
              Save profile
            </SubmitButton>
          </div>
        </ActionForm>
      </section>
    </>
  );
}
