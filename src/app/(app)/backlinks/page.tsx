import type { Metadata } from "next";
import { requireUser } from "@/lib/auth";
import {
  backlinkOverview,
  DIRECTORIES,
  getCompetitors,
  getProfileKit,
  MAX_COMPETITORS,
  OUR_DOMAIN,
  TASK_STATUSES,
  TASK_TYPES,
  type GapItem,
  type Overview,
  type SiteKind,
} from "@/lib/backlinks";
import { ActionForm } from "@/components/ActionForm";
import { SubmitButton } from "@/components/SubmitButton";
import { CopyButton } from "@/components/CopyButton";
import { BacklinkTabs } from "@/components/BacklinkTabs";
import { fmtDate, PageHead, safeHref } from "@/components/ui";
import {
  addLinkTaskAction,
  checkLinksNowAction,
  importBacklinksAction,
  removeLinkTaskAction,
  saveCompetitorsAction,
  updateLinkTaskAction,
  writeProfileKitAction,
} from "@/app/actions";
import type { LinkRel, LinkTaskRow, LinkTaskStatus, LinkTaskType } from "@/lib/db/types";

export const metadata: Metadata = { title: "Backlinks" };

const KIND_LABEL: Record<SiteKind, string> = { authority: "Gov / edu / Wikipedia", directory: "Directory", qa: "Q&A / forum", social: "Social", web2: "Web 2.0 / blog platform", site: "Website" };
const KIND_TO_TASK: Record<SiteKind, LinkTaskType> = { authority: "outreach", directory: "directory", qa: "qa", social: "profile", web2: "web2", site: "outreach" };
const STATUS_TONE: Record<LinkTaskStatus, string> = { planned: "", posted: "warn", live: "good", lost: "bad", rejected: "bad" };

function RelBadge({ rel }: { rel?: LinkRel | boolean }) {
  const r = rel === true ? "dofollow" : rel === false ? "nofollow" : rel;
  if (!r || r === "unknown") return null;
  return <span className={`badge ${r === "dofollow" ? "good" : ""}`}>{r}</span>;
}

function Tile({ label, value, foot }: { label: string; value: number | string; foot: string }) {
  return (
    <div className="card tile">
      <div className="tile-top">
        <span className="lbl">{label}</span>
      </div>
      <div className="val">{value}</div>
      <div className="foot">
        <span>{foot}</span>
      </div>
    </div>
  );
}

function TaskRow({ t }: { t: LinkTaskRow }) {
  return (
    <tr>
      <td>
        <b>{t.site}</b>
        <div className="small muted">{TASK_TYPES[t.type]}</div>
        {t.site_url ? (
          <a className="small" href={safeHref(t.site_url)} target="_blank" rel="noreferrer">
            Open site
          </a>
        ) : null}
      </td>
      <td>
        <span className={`badge ${STATUS_TONE[t.status]}`}>{TASK_STATUSES[t.status]}</span> <RelBadge rel={t.rel} />
        {t.check_note ? <div className="small faint" style={{ marginTop: 4 }}>{t.check_note}</div> : null}
        {t.last_checked ? <div className="small faint">Checked {fmtDate(t.last_checked)}</div> : null}
      </td>
      <td style={{ minWidth: 320 }}>
        <ActionForm action={updateLinkTaskAction} className="stack tight">
          <input type="hidden" name="id" value={t.id} />
          <input name="page_url" type="url" defaultValue={t.page_url} placeholder="https://… page with our link (profile, answer, article)" />
          <div className="row">
            <select name="status" defaultValue="" aria-label="Status">
              <option value="">Keep status</option>
              {(Object.keys(TASK_STATUSES) as LinkTaskStatus[]).map((st) => (
                <option key={st} value={st}>
                  {TASK_STATUSES[st]}
                </option>
              ))}
            </select>
            <SubmitButton className="btn secondary sm" pending="Saving…">
              Save
            </SubmitButton>
          </div>
        </ActionForm>
        {t.notes ? <div className="small faint" style={{ marginTop: 4 }}>{t.notes}</div> : null}
      </td>
      <td>
        <ActionForm action={removeLinkTaskAction}>
          <input type="hidden" name="id" value={t.id} />
          <SubmitButton className="btn ghost sm" pending="…" confirm={`Remove ${t.site} from the tracker?`}>
            Remove
          </SubmitButton>
        </ActionForm>
      </td>
    </tr>
  );
}

function GapRow({ g }: { g: GapItem }) {
  return (
    <tr>
      <td>
        <a href={safeHref(g.sample ?? `https://${g.domain}/`)} target="_blank" rel="noreferrer">
          <b>{g.domain}</b>
        </a>
        {g.anchor ? <div className="small faint">Anchor: “{g.anchor}”</div> : null}
      </td>
      <td>
        <span className="badge">{KIND_LABEL[g.kind]}</span> <RelBadge rel={g.dofollow} />
      </td>
      <td className="small">{g.competitors.join(", ")}</td>
      <td className="num">{g.authority ?? "–"}</td>
      <td>
        {g.tracked ? (
          <span className="small faint">In the tracker</span>
        ) : (
          <ActionForm action={addLinkTaskAction}>
            <input type="hidden" name="type" value={KIND_TO_TASK[g.kind]} />
            <input type="hidden" name="site" value={g.domain} />
            <input type="hidden" name="site_url" value={`https://${g.domain}/`} />
            <input type="hidden" name="notes" value={`Links to ${g.competitors.join(", ")}${g.sample ? ` (e.g. ${g.sample})` : ""}.`} />
            <SubmitButton className="btn ghost sm" pending="Adding…">
              Track
            </SubmitButton>
          </ActionForm>
        )}
      </td>
    </tr>
  );
}

export default async function BacklinksPage() {
  const user = await requireUser();
  const lead = user.role === "admin" || user.role === "approver";
  let overview: Overview | null = null;
  let missing = false;
  try {
    overview = await backlinkOverview();
  } catch (err) {
    console.error("[backlinks]", err);
    missing = true;
  }
  const [competitors, kit] = await Promise.all([getCompetitors(), getProfileKit()]);
  const tasks = overview?.tasks ?? [];
  const byDirectory = new Map(tasks.filter((t) => t.directory_id).map((t) => [t.directory_id!, t]));
  const live = tasks.filter((t) => t.status === "live").length;
  const groups = [...new Set(DIRECTORIES.map((d) => d.group))];

  return (
    <>
      <PageHead
        title="Backlinks"
        sub="Free backlink building with a person in the loop: import backlink lists from free tools, find the sites that link to competitors but not to us, list DevVibe in real directories, answer questions, republish posts, send outreach emails, and track every link we build (checked every Monday). No bots or automatic posting: Google treats those as link spam."
        actions={
          <ActionForm action={checkLinksNowAction}>
            <SubmitButton pending="Checking links…">Check links now</SubmitButton>
          </ActionForm>
        }
      />

      <BacklinkTabs active="overview" />

      {missing ? (
        <div className="notice warn">
          <b>One-time setup:</b> the backlinks table does not exist yet. In Supabase open <b>SQL Editor → New query</b>, paste <code>supabase/schema.sql</code> and click <b>Run</b>. It only adds what is missing and keeps your data.
        </div>
      ) : null}

      <div className="grid four">
        <Tile label="Sites linking to us" value={overview?.ours.length ?? 0} foot={overview?.ours.length ? "from your imports" : "import Search Console's list"} />
        <Tile label="Competitor sites imported" value={overview?.competitors.reduce((n, c) => n + c.domains, 0) ?? 0} foot={`${competitors.length} competitor(s)`} />
        <Tile label="Link gap" value={overview?.gap.length ?? 0} foot="sites linking to them, not us" />
        <Tile label="Links we built" value={`${live} live`} foot={`${tasks.length} in the tracker`} />
      </div>

      {/* ---------- 1. Import ---------- */}
      <section className="card" id="import">
        <div className="card-head">
          <h2>1. Import backlinks</h2>
          <span className="hint">CSV export or pasted list · up to 1,000 per site · re-importing updates, never duplicates</span>
        </div>
        <details className="small">
          <summary>How to get the lists for free</summary>
          <ul style={{ margin: "6px 0 0", paddingLeft: 18 }} className="stack tight">
            <li>
              <b>Our site, Google Search Console:</b> Links → External links → <i>Top linking sites</i> (or <i>Latest links</i>) → Export → CSV.
            </li>
            <li>
              <b>Our site, Bing Webmaster Tools:</b> Backlinks → choose devvibe.com → Export. Bing can also show a competitor&apos;s backlinks under <i>Similar sites</i>.
            </li>
            <li>
              <b>Competitors, Ahrefs free backlink checker</b> (ahrefs.com/backlink-checker): enter the competitor&apos;s domain, select the results table and copy it, then paste it here.
            </li>
            <li>
              <b>Competitors, Moz Link Explorer</b> (free account, a few searches a month): Inbound links → Export CSV.
            </li>
          </ul>
        </details>
        <ActionForm action={importBacklinksAction} className="stack">
          <div className="grid three">
            <label className="field">
              The links point to
              <select name="target" defaultValue="__ours">
                <option value="__ours">{OUR_DOMAIN} (our site)</option>
                {competitors.map((c) => (
                  <option key={c} value={c}>
                    {c} (competitor)
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              From which tool
              <select name="tool" defaultValue="Google Search Console">
                {["Google Search Console", "Bing Webmaster Tools", "Ahrefs free checker", "Moz Link Explorer", "Other"].map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </select>
            </label>
            <label className="field">
              CSV file <span className="help">or paste below</span>
              <input type="file" name="file" accept=".csv,.tsv,.txt,text/csv,text/plain" />
            </label>
          </div>
          <label className="field">
            …or paste the list (linking pages or sites, one per line, or a copied table)
            <textarea name="list" style={{ minHeight: 90 }} placeholder={"https://example.com/blog/best-software-companies\nanother-site.com"} />
          </label>
          <div className="row">
            <SubmitButton pending="Importing…">Import</SubmitButton>
          </div>
        </ActionForm>
      </section>

      {/* ---------- 2. Competitors + gap ---------- */}
      <section className="card" id="gap">
        <div className="card-head">
          <h2>2. Link gap: sites that link to competitors, not to us</h2>
          <span className="hint">best first: sites linking to several competitors, then authority, directories and websites; spam left out</span>
        </div>
        <div className="grid two">
          <ActionForm action={saveCompetitorsAction} className="stack tight">
            <label className="field">
              Competitors <span className="help">website addresses, one per line, up to {MAX_COMPETITORS}</span>
              <textarea name="competitors" defaultValue={competitors.join("\n")} style={{ minHeight: 90 }} disabled={!lead} placeholder={"competitor-one.com\ncompetitor-two.com"} />
            </label>
            {lead ? (
              <div className="row">
                <SubmitButton className="btn secondary sm" pending="Saving…">
                  Save competitors
                </SubmitButton>
              </div>
            ) : null}
          </ActionForm>
          <div className="small stack tight">
            {overview?.competitors.length ? (
              overview.competitors.map((c) => (
                <div key={c.domain}>
                  <b>{c.domain}</b>: {c.domains} linking site(s){c.lastImport ? ` · imported ${fmtDate(c.lastImport)}` : " · not imported yet"}
                </div>
              ))
            ) : (
              <span className="muted">Add competitors, then import each one&apos;s backlinks (Ahrefs&apos; free checker shows the top 100).</span>
            )}
          </div>
        </div>
        {overview?.gap.length ? (
          <div className="table-wrap" style={{ marginTop: 12 }}>
            <table className="t">
              <thead>
                <tr>
                  <th>Site</th>
                  <th>Type</th>
                  <th>Links to</th>
                  <th>Authority</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {overview.gap.slice(0, 60).map((g) => (
                  <GapRow key={g.domain} g={g} />
                ))}
              </tbody>
            </table>
            {overview.gap.length > 60 ? <p className="small faint">…and {overview.gap.length - 60} more.</p> : null}
          </div>
        ) : (
          <div className="empty" style={{ marginTop: 12 }}>
            No gap yet: import our backlinks and at least one competitor&apos;s.
          </div>
        )}
      </section>

      {/* ---------- 3. Directories ---------- */}
      <section className="card" id="directories">
        <div className="card-head">
          <h2>3. Directories and company profiles</h2>
          <span className="hint">real listings, each done once by a person · the app checks the profile for our link</span>
        </div>
        <div className="stack tight">
          <div className="row between">
            <b className="small">Profile text to paste</b>
            {lead ? (
              <ActionForm action={writeProfileKitAction}>
                <SubmitButton className="btn secondary sm" pending="Writing (about a minute)…">
                  {kit ? "Write it again" : "Write profile text with AI"}
                </SubmitButton>
              </ActionForm>
            ) : null}
          </div>
          {kit ? (
            <div className="grid two small">
              {(
                [
                  ["Tagline", kit.tagline],
                  ["Short (160 characters)", kit.short],
                  ["Medium (500 characters)", kit.medium],
                  ["Long description", kit.long],
                  ["Services", kit.services.join(", ")],
                  ["Industries and keywords", [...kit.industries, ...kit.keywords].join(", ")],
                ] as const
              ).map(([label, text]) => (
                <div key={label} className="issue">
                  <div className="row between">
                    <b>{label}</b>
                    <CopyButton text={text} label="Copy" className="btn ghost sm" />
                  </div>
                  <div style={{ whiteSpace: "pre-wrap" }}>{text}</div>
                </div>
              ))}
            </div>
          ) : (
            <span className="small muted">One AI call writes the tagline, short, medium and long descriptions and the service list from Settings, without invented numbers or awards.</span>
          )}
        </div>
        {groups.map((group) => (
          <div key={group} style={{ marginTop: 14 }}>
            <h3 style={{ margin: "0 0 6px" }}>{group}</h3>
            <div className="table-wrap">
              <table className="t">
                <tbody>
                  {DIRECTORIES.filter((d) => d.group === group).map((d) => {
                    const t = byDirectory.get(d.id);
                    return (
                      <tr key={d.id}>
                        <td style={{ width: "30%" }}>
                          <a href={safeHref(d.url)} target="_blank" rel="noreferrer">
                            <b>{d.name}</b>
                          </a>
                        </td>
                        <td className="small muted">{d.note}</td>
                        <td style={{ width: 170 }}>
                          {t ? (
                            <a href="#tracker" className="small">
                              <span className={`badge ${STATUS_TONE[t.status]}`}>{TASK_STATUSES[t.status]}</span>
                            </a>
                          ) : (
                            <ActionForm action={addLinkTaskAction}>
                              <input type="hidden" name="directory" value={d.id} />
                              <SubmitButton className="btn ghost sm" pending="Adding…">
                                Start
                              </SubmitButton>
                            </ActionForm>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        ))}
      </section>

      {/* ---------- 4. Tracker ---------- */}
      <section className="card" id="tracker">
        <div className="card-head">
          <h2>4. Link tracker</h2>
          <span className="hint">planned → posted → live · every posted or live link is checked each Monday (still there? dofollow?)</span>
        </div>
        <ActionForm action={addLinkTaskAction} className="stack tight">
          <div className="grid four">
            <label className="field">
              Type
              <select name="type" defaultValue="qa">
                {(Object.keys(TASK_TYPES) as LinkTaskType[]).map((k) => (
                  <option key={k} value={k}>
                    {TASK_TYPES[k]}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              Site
              <input name="site" placeholder="e.g. Quora, Medium, a blog" required />
            </label>
            <label className="field">
              Page with our link <span className="help">if already posted</span>
              <input name="page_url" type="url" placeholder="https://…" />
            </label>
            <label className="field">
              Our page it links to
              <input name="target_url" type="url" placeholder="https://devvibe.com/…" />
            </label>
          </div>
          <div className="row">
            <input name="notes" placeholder="Notes (optional)" style={{ flex: 1, minWidth: 220 }} />
            <SubmitButton className="btn secondary sm" pending="Adding…">
              Add link
            </SubmitButton>
          </div>
        </ActionForm>
        {tasks.length ? (
          <div className="table-wrap" style={{ marginTop: 12 }}>
            <table className="t">
              <thead>
                <tr>
                  <th>Site</th>
                  <th>Status</th>
                  <th>Page with our link</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {tasks.map((t) => (
                  <TaskRow key={t.id} t={t} />
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="empty" style={{ marginTop: 12 }}>
            Nothing tracked yet. Start a directory above, track a site from the link gap, or add a link here.
          </div>
        )}
      </section>

      {/* ---------- 5. Our backlinks ---------- */}
      <section className="card" id="ours">
        <div className="card-head">
          <h2>5. Sites linking to {OUR_DOMAIN}</h2>
          <span className="hint">from your imports · spam-looking sites are marked</span>
        </div>
        {overview?.ours.length ? (
          <div className="table-wrap">
            <table className="t">
              <thead>
                <tr>
                  <th>Site</th>
                  <th>Type</th>
                  <th>Links</th>
                  <th>Authority</th>
                  <th>Last seen</th>
                </tr>
              </thead>
              <tbody>
                {overview.ours.slice(0, 80).map((d) => (
                  <tr key={d.domain}>
                    <td>
                      <a href={safeHref(d.sample ?? `https://${d.domain}/`)} target="_blank" rel="noreferrer">
                        {d.domain}
                      </a>{" "}
                      {d.spam ? <span className="badge bad">Looks spammy</span> : null}
                    </td>
                    <td>
                      <span className="badge">{KIND_LABEL[d.kind]}</span> <RelBadge rel={d.dofollow} />
                    </td>
                    <td className="num">{d.links}</td>
                    <td className="num">{d.authority ?? "–"}</td>
                    <td className="small faint">{fmtDate(d.lastSeen)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="empty">No backlinks imported for {OUR_DOMAIN} yet. Export Search Console&apos;s list and import it above.</div>
        )}
      </section>
    </>
  );
}
