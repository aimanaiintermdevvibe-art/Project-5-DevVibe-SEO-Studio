import Link from "next/link";
import type { Metadata } from "next";
import { requireUser } from "@/lib/auth";
import { store } from "@/lib/db";
import { AUDIENCES, getAudience } from "@/lib/audiences";
import { SERVICES, targetLabel } from "@/lib/taxonomy";
import { getCompany } from "@/lib/settings";
import { siteIndex } from "@/lib/site";
import { ActionForm } from "@/components/ActionForm";
import { SubmitButton } from "@/components/SubmitButton";
import { fmtDate, PageHead, safeHref } from "@/components/ui";
import { deleteLeadAction, logLeadAction } from "@/app/actions";
import type { LeadChannel, LeadRow, PostRow } from "@/lib/db/types";

export const metadata: Metadata = { title: "Leads" };

const CHANNEL_LABEL: Record<LeadChannel, string> = {
  "contact-form": "Contact form",
  whatsapp: "WhatsApp",
  booking: "Booked a meeting",
  email: "Email",
  phone: "Phone",
  other: "Other",
};

function Tally({ title, rows }: { title: string; rows: [string, number][] }) {
  return (
    <div className="stack tight small">
      <b>{title}</b>
      {rows.length ? (
        rows.map(([k, v]) => (
          <div key={k} className="row between">
            <span>{k}</span>
            <span className="mono">{v}</span>
          </div>
        ))
      ) : (
        <span className="faint">—</span>
      )}
    </div>
  );
}

function tally<T>(list: T[], key: (x: T) => string | undefined): [string, number][] {
  const m = new Map<string, number>();
  for (const x of list) {
    const k = key(x) ?? "Unknown";
    m.set(k, (m.get(k) ?? 0) + 1);
  }
  return [...m.entries()].sort((a, b) => b[1] - a[1]);
}

export default async function LeadsPage({ searchParams }: PageProps<"/leads">) {
  const user = await requireUser();
  const sp = await searchParams;
  const preselect = Array.isArray(sp.post) ? sp.post[0] : sp.post;
  const [leads, company, posts, pages] = await Promise.all([
    store().list<LeadRow>("leads", { order: ["created_at", "desc"], limit: 500 }),
    getCompany(),
    store().list<PostRow>("posts", { eq: { status: "published" }, limit: 500 }),
    siteIndex().catch(() => []),
  ]);
  const toolUrls = new Set(posts.map((p) => p.published_url?.replace(/\/$/, "")));
  const siteBlogs = pages.filter((p) => p.type === "post" && !toolUrls.has(p.url.replace(/\/$/, ""))).sort((a, b) => a.title.localeCompare(b.title));
  const countries = AUDIENCES.flatMap((a) => a.countries);
  const today = new Date().toISOString().slice(0, 10);

  return (
    <>
      <PageHead
        title="Leads"
        sub="Log every enquiry that came from a blog: which post, which country and which budget range. The weekly analytics use them to learn which services and topics bring clients, and the opportunity score follows."
      />

      <section className="card" id="log">
        <h2>Log a lead</h2>
        <p className="small muted">
          Tip: contact links in exported posts carry <code>utm_campaign=&lt;post slug&gt;</code>, so the website&apos;s form or analytics shows which blog sent the lead.
        </p>
        <ActionForm action={logLeadAction} className="stack">
          <div className="grid three">
            <label className="field">
              Which blog did it come from?
              <select name="from" defaultValue={preselect ? `post:${preselect}` : ""}>
                <option value="">Not sure / other page</option>
                {posts.length ? (
                  <optgroup label="Published by the tool">
                    {posts.map((p) => (
                      <option key={p.id} value={`post:${p.id}`}>
                        {(p.title ?? p.topic).slice(0, 90)}
                      </option>
                    ))}
                  </optgroup>
                ) : null}
                {siteBlogs.length ? (
                  <optgroup label="Other blogs on devvibe.com">
                    {siteBlogs.map((p) => (
                      <option key={p.url} value={p.url}>
                        {p.title.slice(0, 90)}
                      </option>
                    ))}
                  </optgroup>
                ) : null}
              </select>
            </label>
            <label className="field">
              Or the page URL <span className="help">if it is not in the list</span>
              <input name="url" type="url" placeholder="https://devvibe.com/…" />
            </label>
            <label className="field">
              Date
              <input name="date" type="date" defaultValue={today} max={today} />
            </label>
            <label className="field">
              Budget range
              <select name="range" required defaultValue="">
                <option value="" disabled>
                  Choose…
                </option>
                {company.budgetRanges.map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              Client country
              <select name="country" defaultValue="">
                <option value="">Unknown</option>
                {countries.map((c) => (
                  <option key={c.code} value={c.code}>
                    {c.name}
                  </option>
                ))}
                <option value="ZZ">Other country</option>
              </select>
            </label>
            <label className="field">
              How they reached us
              <select name="channel" defaultValue="contact-form">
                {(Object.keys(CHANNEL_LABEL) as LeadChannel[]).map((c) => (
                  <option key={c} value={c}>
                    {CHANNEL_LABEL[c]}
                  </option>
                ))}
              </select>
            </label>
            <label className="field">
              Service <span className="help">taken from the blog when empty</span>
              <select name="service" defaultValue="">
                <option value="">From the blog</option>
                {SERVICES.map((s) => (
                  <option key={s.slug} value={s.slug}>
                    {s.name}
                  </option>
                ))}
              </select>
            </label>
            <label className="field" style={{ gridColumn: "span 2" }}>
              Note <span className="help">optional: industry, what they asked for (no personal data needed)</span>
              <input name="note" maxLength={500} />
            </label>
          </div>
          <div className="row">
            <SubmitButton pending="Saving…">Save lead</SubmitButton>
          </div>
        </ActionForm>
      </section>

      <section className="card">
        <div className="card-head">
          <h2>Summary</h2>
          <span className="hint">{leads.length} lead(s) logged</span>
        </div>
        <div className="grid four">
          <Tally title="By budget range" rows={company.budgetRanges.map((r) => [r, leads.filter((l) => l.range === r).length] as [string, number]).filter(([, n]) => n)} />
          <Tally title="By service" rows={tally(leads, (l) => (l.service ? targetLabel(l.service, l.sub) : undefined))} />
          <Tally title="By audience" rows={tally(leads, (l) => (l.audience === "other" ? "Other countries" : getAudience(l.audience)?.name))} />
          <Tally title="By channel" rows={tally(leads, (l) => CHANNEL_LABEL[l.channel])} />
        </div>
      </section>

      <section className="card">
        <h2>All leads</h2>
        {leads.length ? (
          <div className="table-wrap">
            <table className="t">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>From</th>
                  <th>Service</th>
                  <th>Country</th>
                  <th>Budget</th>
                  <th>Channel</th>
                  <th>Note</th>
                  <th />
                </tr>
              </thead>
              <tbody>
                {leads.map((l) => (
                  <tr key={l.id}>
                    <td className="small">{fmtDate(l.created_at).replace(/ \d\d:\d\d PKT$/, "")}</td>
                    <td className="small" style={{ minWidth: 200 }}>
                      {l.post_id ? <Link href={`/posts/${l.post_id}`}>{l.title ?? "Post"}</Link> : l.url ? <a href={safeHref(l.url)} target="_blank" rel="noreferrer">{l.title || l.url}</a> : <span className="faint">Unknown</span>}
                    </td>
                    <td className="small">{l.service ? targetLabel(l.service, l.sub) : "—"}</td>
                    <td className="small">{countries.find((c) => c.code === l.country)?.name ?? (l.country === "ZZ" ? "Other" : "—")}</td>
                    <td>
                      <span className="badge accent">{l.range}</span>
                    </td>
                    <td className="small">{CHANNEL_LABEL[l.channel]}</td>
                    <td className="small muted">
                      {l.note}
                      <div className="faint">by {l.created_by_name}</div>
                    </td>
                    <td>
                      {user.role === "admin" ? (
                        <ActionForm action={deleteLeadAction}>
                          <input type="hidden" name="leadId" value={l.id} />
                          <SubmitButton className="btn ghost sm" pending="…" confirm="Delete this lead?">
                            Delete
                          </SubmitButton>
                        </ActionForm>
                      ) : null}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : (
          <div className="empty">No leads yet. Log the first one above when an enquiry comes in from a blog.</div>
        )}
      </section>
    </>
  );
}
