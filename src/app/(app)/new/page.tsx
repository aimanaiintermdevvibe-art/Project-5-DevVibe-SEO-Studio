import { requestNow } from "@/lib/time";
import Link from "next/link";
import { Suspense } from "react";
import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { getService, getSub } from "@/lib/taxonomy";
import { AUDIENCES, getAudience, inFocus, nextSlot, slotLabel, TIER_LABEL, type AudienceId } from "@/lib/audiences";
import { findOpportunities, type Candidate } from "@/lib/opportunities";
import { ActionForm } from "@/components/ActionForm";
import { SubmitButton } from "@/components/SubmitButton";
import { KindBadge, PageHead, safeHref, Score, ScoreParts, sourceName, timeAgo } from "@/components/ui";
import { createPostAction } from "@/app/actions";

export const metadata: Metadata = { title: "New post" };

export default async function NewPostPage({ searchParams }: PageProps<"/new">) {
  await requireUser();
  const sp = await searchParams;
  const one = (v: string | string[] | undefined) => (Array.isArray(v) ? v[0] : v) ?? "";
  const service = getService(one(sp.service));
  if (!service) redirect("/services");
  const sub = getSub(service.slug, one(sp.sub));
  const audience = getAudience(one(sp.audience));
  const base = `/new?service=${service.slug}${sub ? `&sub=${sub.slug}` : ""}`;
  const now = new Date();

  return (
    <>
      <PageHead
        crumbs={
          <>
            <Link href="/services">Services</Link> <span>›</span> <span>{service.name}</span>
            {sub ? (
              <>
                <span>›</span> <span>{sub.name}</span>
              </>
            ) : null}
          </>
        }
        title={audience ? `Pick a topic for ${audience.name}` : "Who is this post for?"}
        sub={
          audience
            ? "Live trends first (post fast while they are active), then keyword ideas people type into Google. Each has a score: demand, freshness, service fit, lead value, ease and audience."
            : "Step 2 of 3. The audience decides the keywords, spelling, examples and the publish time."
        }
      />

      <section className="card">
        <div className="card-head">
          <h2>{audience ? "Audience" : "Step 2 · Choose the audience"}</h2>
          {audience ? (
            <Link href={base} className="small">
              Change
            </Link>
          ) : null}
        </div>
        <div className="grid" style={{ gridTemplateColumns: "repeat(auto-fit, minmax(190px, 1fr))" }}>
          {AUDIENCES.map((a) => {
            const focus = inFocus(a, sub?.slug, service.slug);
            const on = audience?.id === a.id;
            return (
              <Link key={a.id} href={`${base}&audience=${a.id}`} className={`choice ${on ? "on" : ""} ${focus ? "" : "dim"}`}>
                <div className="row between">
                  <b>{a.name}</b>
                  <span className={`badge ${a.tier === "primary" ? "accent" : ""}`}>{TIER_LABEL[a.tier]}</span>
                </div>
                <span className="small muted">{a.countries.map((c) => c.code).join(" · ")}</span>
                <span className="small">Next slot: {slotLabel(a, nextSlot(a, now))}</span>
                {!focus ? <span className="small" style={{ color: "var(--warn)" }}>Outside focus: {a.focus?.note}</span> : null}
              </Link>
            );
          })}
        </div>
      </section>

      {audience ? (
        <>
          <OwnTopic service={service.slug} sub={sub?.slug ?? null} audience={audience.id} />
          <Suspense
            key={`${service.slug}-${sub?.slug}-${audience.id}-${one(sp.refresh)}`}
            fallback={<div className="card loading">Checking Google News, Hacker News, the 12-hour scan, the keyword bank and Google Autocomplete for {audience.name}…</div>}
          >
            <Opportunities service={service.slug} sub={sub?.slug ?? null} audience={audience.id} refresh={one(sp.refresh) === "1"} base={`${base}&audience=${audience.id}`} />
          </Suspense>
        </>
      ) : null}
    </>
  );
}

function OwnTopic({ service, sub, audience }: { service: string; sub: string | null; audience: AudienceId }) {
  return (
    <section className="card">
      <ActionForm action={createPostAction} className="row" id="own-topic">
        <input type="hidden" name="service" value={service} />
        <input type="hidden" name="sub" value={sub ?? ""} />
        <input type="hidden" name="audience" value={audience} />
        <input type="hidden" name="sourceType" value="manual" />
        <label className="field" style={{ flex: 1, minWidth: 260 }}>
          Or use your own topic
          <input name="topic" placeholder="e.g. How much does a custom ERP cost for a mid-size manufacturer?" required minLength={4} />
        </label>
        <SubmitButton pending="Creating…" className="btn secondary" >
          Start with this topic
        </SubmitButton>
      </ActionForm>
    </section>
  );
}

async function Opportunities({ service, sub, audience, refresh, base }: { service: string; sub: string | null; audience: AudienceId; refresh: boolean; base: string }) {
  const result = await findOpportunities(service, sub, audience, refresh);
  const now = requestNow();
  const ideas = result.keywords.slice(0, 15).map((k) => k.title).join(" | ");
  return (
    <>
      <section className="card">
        <div className="card-head">
          <h2>Step 3 · Live trends</h2>
          <span className="hint">
            Updated {timeAgo(result.at, now)} · <Link href={`${base}&refresh=1`}>Refresh</Link>
          </span>
        </div>
        <CandidateTable items={result.trends} service={service} sub={sub} audience={audience} ideas={ideas} now={now} empty="No active trend fits this selection right now. Pick a keyword below or try the whole service." />
      </section>
      <section className="card">
        <div className="card-head">
          <h2>Keyword ideas (evergreen)</h2>
          <span className="hint">From the keyword bank and Google Autocomplete in {getAudience(audience)?.countries[0].name}. Good for planned posts.</span>
        </div>
        <CandidateTable items={result.keywords} service={service} sub={sub} audience={audience} ideas={ideas} now={now} empty="No keyword ideas came back." />
      </section>
      {result.errors.length ? (
        <details className="small muted">
          <summary>{result.errors.length} source(s) did not answer</summary>
          <ul>
            {result.errors.map((e, i) => (
              <li key={i}>{e}</li>
            ))}
          </ul>
        </details>
      ) : null}
    </>
  );
}

function CandidateTable({ items, service, sub, audience, ideas, now, empty }: { items: Candidate[]; service: string; sub: string | null; audience: AudienceId; ideas: string; now: number; empty: string }) {
  if (!items.length) return <div className="empty">{empty}</div>;
  return (
    <div className="table-wrap">
      <table className="t">
        <thead>
          <tr>
            <th>Score</th>
            <th>Topic</th>
            <th>Why</th>
            <th />
          </tr>
        </thead>
        <tbody>
          {items.map((c) => (
            <tr key={c.key}>
              <td>
                <Score value={c.opportunity.score} />
              </td>
              <td className="title-cell" style={{ minWidth: 260 }}>
                {c.url ? (
                  <a href={safeHref(c.url)} target="_blank" rel="noreferrer" style={{ color: "var(--ink)" }}>
                    {c.title}
                  </a>
                ) : (
                  c.title
                )}
                <div className="small muted">
                  {c.sourceLabel || sourceName(c.source)}
                  {c.publishedAt ? ` · ${timeAgo(c.publishedAt, now)}` : ""} <KindBadge kind={c.opportunity.kind} />
                </div>
                {c.angle ? <div className="small">Angle: {c.angle}</div> : null}
              </td>
              <td style={{ minWidth: 240 }}>
                <details>
                  <summary className="small">{c.opportunity.reasons[0] ?? "Score details"}</summary>
                  <div className="stack tight" style={{ marginTop: 8 }}>
                    <ScoreParts op={c.opportunity} />
                    <ul className="small muted" style={{ margin: 0, paddingLeft: 18 }}>
                      {c.opportunity.reasons.slice(1).map((r, i) => (
                        <li key={i}>{r}</li>
                      ))}
                    </ul>
                  </div>
                </details>
              </td>
              <td>
                <ActionForm action={createPostAction}>
                  <input type="hidden" name="service" value={service} />
                  <input type="hidden" name="sub" value={sub ?? ""} />
                  <input type="hidden" name="audience" value={audience} />
                  <input type="hidden" name="topic" value={c.title} />
                  <input type="hidden" name="sourceType" value={c.source} />
                  <input type="hidden" name="sourceLabel" value={c.sourceLabel} />
                  <input type="hidden" name="sourceUrl" value={c.url ?? ""} />
                  <input type="hidden" name="publishedAt" value={c.publishedAt ?? ""} />
                  <input type="hidden" name="related" value={(c.related ?? []).join(" | ")} />
                  <input type="hidden" name="opportunity" value={JSON.stringify(c.opportunity)} />
                  <input type="hidden" name="trendId" value={c.trendId ?? ""} />
                  <input type="hidden" name="keywordId" value={c.keywordId ?? ""} />
                  <input type="hidden" name="keywordIdeas" value={ideas} />
                  <SubmitButton className="btn sm" pending="Creating…">
                    Start post
                  </SubmitButton>
                </ActionForm>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
