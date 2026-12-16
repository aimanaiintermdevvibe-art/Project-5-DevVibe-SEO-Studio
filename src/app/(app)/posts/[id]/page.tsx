import Link from "next/link";
import { notFound } from "next/navigation";
import type { Metadata } from "next";
import { can, requireUser } from "@/lib/auth";
import { getPost, canEdit, STEPS, stepIndex } from "@/lib/posts";
import { getAudience, busyHoursPkt, nextSlot, slotLabel, TIER_LABEL } from "@/lib/audiences";
import { getService, getSub, targetLabel } from "@/lib/taxonomy";
import { getCompany, readiness } from "@/lib/settings";
import { figureHtml, insertImages, mdToHtml, tagContactLinks } from "@/lib/markdown";
import { buildJsonLd, jsonLdScript, type SchemaRefs } from "@/lib/jsonld";
import { schemaRefs } from "@/lib/seofile";
import { env } from "@/lib/env";
import { serpEnabled } from "@/lib/sources/serpapi";
import { webCheckRoom } from "@/lib/proofing";
import { draftHash } from "@/lib/quality";
import { altHasKeyword } from "@/lib/alt";
import { ActionForm } from "@/components/ActionForm";
import { SubmitButton } from "@/components/SubmitButton";
import { CopyButton } from "@/components/CopyButton";
import { DraftEditor } from "@/components/DraftEditor";
import { ImageDownload } from "@/components/ImageDownload";
import { fmtDate, KindBadge, PageHead, safeHref, Score, ScoreParts, StatusBadge } from "@/components/ui";
import {
  archiveAction,
  competitorsAction,
  decideAction,
  findImagesAction,
  generateBriefAction,
  generateDraftAction,
  manualBriefAction,
  manualDraftAction,
  markPublishedAction,
  removeImageAction,
  reopenAction,
  reviseAction,
  saveBriefAction,
  saveDraftAction,
  saveImageAction,
  saveSeoAction,
  submitForApprovalAction,
  swapImageAction,
  ownImageAction,
  proofreadAction,
  grammarFixAction,
  grammarIgnoreAction,
  webCheckAction,
  altKeywordsAction,
  fixLinksAction,
} from "@/app/actions";
import type { PostImage, PostRow, SafeUser } from "@/lib/db/types";

export const metadata: Metadata = { title: "Post" };

export default async function PostPage({ params }: PageProps<"/posts/[id]">) {
  const user = await requireUser();
  const { id } = await params;
  const post = await getPost(id);
  if (!post) notFound();
  const company = await getCompany();
  const ready = readiness(company);
  const editable = canEdit(post);
  const audience = getAudience(post.audience)!;
  const step = stepIndex(post);
  const noAi = !env.geminiKey;
  const webRoom = await webCheckRoom().catch(() => ({ ok: false, left: 0, why: "SerpApi usage unknown." }));

  return (
    <>
      <PageHead
        crumbs={
          <>
            <Link href="/posts">Posts</Link> <span>›</span> <span>{targetLabel(post.service, post.sub_service)}</span> <span>›</span> <span>{audience.name}</span>
          </>
        }
        title={post.title ?? post.topic}
        sub={
          <span className="row" style={{ gap: 6 }}>
            <StatusBadge status={post.status} />
            <KindBadge kind={post.kind} />
            {post.auto ? <span className="badge accent">Auto-drafted by the 12-hour loop</span> : null}
            {post.refresh_of ? <span className="badge warn">Refresh of an existing blog</span> : null}
            {post.primary_keyword ? <span className="badge accent">Keyword: {post.primary_keyword}</span> : null}
            {post.quality ? <span className="badge">Quality {post.quality.score}/100</span> : null}
          </span>
        }
        actions={
          <>
            {post.status === "in_review" || post.status === "approved" || post.status === "changes_requested" ? (
              <ActionForm action={reopenAction}>
                <input type="hidden" name="postId" value={post.id} />
                <SubmitButton className="btn secondary sm" confirm="Move this post back to editing?">
                  Back to editing
                </SubmitButton>
              </ActionForm>
            ) : null}
            {post.status !== "archived" && post.status !== "published" ? (
              <ActionForm action={archiveAction}>
                <input type="hidden" name="postId" value={post.id} />
                <SubmitButton className="btn ghost sm" confirm="Archive this post?">
                  Archive
                </SubmitButton>
              </ActionForm>
            ) : null}
          </>
        }
      />

      <div className="stepper" aria-label="Progress">
        {STEPS.map((st, i) => (
          <a key={st.key} href={`#${st.key === "edit" ? "draft" : st.key}`} className={`step ${i < step ? "done" : i === step ? "now" : ""}`} style={{ textDecoration: "none" }}>
            <i>{i < step ? "✓" : i + 1}</i>
            {st.label}
          </a>
        ))}
      </div>

      {noAi ? <div className="notice warn small">AI writing is off until GEMINI_API_KEY is added. You can still write the post by hand.</div> : null}
      {post.auto && (post.status === "draft" || post.status === "brief") ? (
        <div className="notice small">
          The tool wrote this on its own from {post.source ? <b>{post.source.label}</b> : "the keyword bank"}. Now it needs a person: replace the [[PROOF]] spots, check every [[VERIFY]] fact, edit,
          then send it for approval.
        </div>
      ) : null}
      {post.refresh_of ? (
        <div className="notice warn small">
          This refreshes{" "}
          <a href={safeHref(post.refresh_of)} target="_blank" rel="noreferrer">
            {post.refresh_of}
          </a>
          . Update that page in WordPress (same URL) instead of publishing a new one.
        </div>
      ) : null}
      {post.status === "changes_requested" && post.review?.note ? (
        <div className="notice bad">
          <b>Changes requested by {post.review.decided_by}:</b> {post.review.note}
        </div>
      ) : null}

      <div className="grid side-r">
        <div className="stack" style={{ gap: 18 }}>
          <BriefSection post={post} editable={editable} noAi={noAi} ranges={company.budgetRanges} />
          <CompetitorSection post={post} editable={editable} />
          <DraftSection post={post} editable={editable} noAi={noAi} />
          <ImagesSection post={post} editable={editable} noAi={noAi} />
          <QualitySection post={post} editable={editable} webRoom={webRoom} />
          <SeoSection post={post} editable={editable} authorName={post.review?.submitted_by ?? user.name} refs={schemaRefs(company.oldSchema)} />
          <ApprovalSection post={post} user={user} editable={editable} />
          <PublishSection post={post} ready={ready.ready} missing={ready.missing} contactUrls={[company.contactUrl, company.bookingUrl]} />
        </div>
        <aside className="stack" style={{ position: "sticky", top: 16 }}>
          <OpportunityCard post={post} />
          <section className="card">
            <h3>Target</h3>
            <div className="small stack tight">
              <div>
                <span className="muted">Service:</span> {getService(post.service)?.name}
              </div>
              {post.sub_service ? (
                <div>
                  <span className="muted">Sub-service:</span> {getSub(post.service, post.sub_service)?.name}
                </div>
              ) : null}
              <div>
                <span className="muted">Audience:</span> {audience.name} ({TIER_LABEL[audience.tier]}) · {audience.spelling}
              </div>
              <div>
                <span className="muted">Reader budget:</span> {post.budget_range || post.brief?.budget_range || "Any"}{" "}
                <span className="faint">(clients range from individuals to industrial companies)</span>
              </div>
              <div>
                <span className="muted">Publish:</span> {post.slot?.label ?? (post.kind === "hot" ? "Right after approval" : slotLabel(audience, nextSlot(audience, new Date())))}
              </div>
              <div>
                <span className="muted">LinkedIn share:</span> {busyHoursPkt(audience, new Date())}
              </div>
            </div>
          </section>
          <section className="card">
            <h3>History</h3>
            <div className="small stack tight" style={{ maxHeight: 280, overflow: "auto" }}>
              {[...post.history].reverse().map((h, i) => (
                <div key={i}>
                  <b>{h.action}</b> <span className="muted">· {h.by}</span>
                  <div className="faint">
                    {fmtDate(h.at)}
                    {h.note ? ` · ${h.note}` : ""}
                  </div>
                </div>
              ))}
            </div>
          </section>
        </aside>
      </div>
    </>
  );
}

function Section({ id, num, title, hint, children }: { id: string; num: number; title: string; hint?: React.ReactNode; children: React.ReactNode }) {
  return (
    <section className="card" id={id} style={{ scrollMarginTop: 16 }}>
      <div className="card-head">
        <div className="section-title">
          <span className="section-num">{String(num).padStart(2, "0")}</span>
          <h2>{title}</h2>
        </div>
        {hint ? <span className="hint">{hint}</span> : null}
      </div>
      {children}
    </section>
  );
}

function OpportunityCard({ post }: { post: PostRow }) {
  const op = post.opportunity;
  return (
    <section className="card">
      <div className="card-head">
        <h3>Opportunity</h3>
        {op ? <Score value={op.score} /> : null}
      </div>
      {op ? (
        <>
          <ScoreParts op={op} />
          <ul className="small muted" style={{ margin: 0, paddingLeft: 18 }}>
            {op.reasons.map((r, i) => (
              <li key={i}>{r}</li>
            ))}
          </ul>
        </>
      ) : (
        <p className="small muted">Own topic (no score).</p>
      )}
      {post.source?.url ? (
        <a className="small" href={safeHref(post.source.url)} target="_blank" rel="noreferrer">
          Source: {post.source.label} ↗
        </a>
      ) : null}
    </section>
  );
}

/* ------------------------------ 1. Brief ------------------------------ */

function BriefSection({ post, editable, noAi, ranges }: { post: PostRow; editable: boolean; noAi: boolean; ranges: string[] }) {
  const b = post.brief;
  return (
    <Section id="brief" num={1} title="SEO + AI brief" hint={b?.model ? `${b.model} · ${fmtDate(b.generated_at)}` : "Keywords, intent, outline, links, CTA"}>
      {!b ? (
        <>
          <ActionForm action={generateBriefAction} className="stack">
            <input type="hidden" name="postId" value={post.id} />
            <p className="small muted">
              Topic: <b>{post.topic}</b>. The brief uses the topic, {post.keyword_ideas.length} keyword ideas people type, the keyword bank, competitor data (if checked first), internal links from
              devvibe.com, the case studies and the lessons learned from past posts. One AI call.
            </p>
            <div className="row">
              <SubmitButton pending="Writing the brief (20–60s)…" disabled={!editable || noAi}>
                Generate brief
              </SubmitButton>
              <a href="#competitors" className="small">
                Optional: check competitors first
              </a>
            </div>
          </ActionForm>
          {editable ? (
            <ActionForm action={manualBriefAction}>
              <input type="hidden" name="postId" value={post.id} />
              <SubmitButton className="btn ghost sm" pending="Creating…">
                Or fill the brief by hand (no AI)
              </SubmitButton>
            </ActionForm>
          ) : null}
        </>
      ) : (
        <>
          <ActionForm action={saveBriefAction} className="stack">
            <input type="hidden" name="postId" value={post.id} />
            <label className="field">
              Title
              <input name="title" defaultValue={post.title} list={`titles-${post.id}`} disabled={!editable} />
              <datalist id={`titles-${post.id}`}>
                {b.title_options.map((t) => (
                  <option key={t} value={t} />
                ))}
              </datalist>
              <span className="help">Other options: {b.title_options.filter((t) => t !== post.title).join(" · ")}</span>
            </label>
            <div className="grid two">
              <label className="field">
                Main keyword
                <input name="primary_keyword" defaultValue={post.primary_keyword} disabled={!editable} />
              </label>
              <label className="field">
                URL slug
                <input name="slug" defaultValue={post.slug} disabled={!editable} />
              </label>
            </div>
            <label className="field">
              Secondary keywords <span className="help">comma separated</span>
              <input name="secondary" defaultValue={b.secondary_keywords.join(", ")} disabled={!editable} />
            </label>
            <label className="field">
              Reader budget range <span className="help">the AI picks one; it sets the depth, examples and next step</span>
              <select name="budget_range" defaultValue={post.budget_range || b.budget_range || "Any"} disabled={!editable}>
                {[...ranges, "Any"].map((r) => (
                  <option key={r} value={r}>
                    {r}
                  </option>
                ))}
              </select>
            </label>
            <div className="grid two">
              <label className="field">
                SEO title <span className="help">under 60 characters</span>
                <input name="meta_title" defaultValue={post.meta_title} disabled={!editable} />
              </label>
              <label className="field">
                Meta description <span className="help">120–155 characters</span>
                <input name="meta_description" defaultValue={post.meta_description} disabled={!editable} />
              </label>
            </div>
            <label className="field">
              Angle
              <textarea name="angle" defaultValue={b.angle} disabled={!editable} style={{ minHeight: 60 }} />
            </label>
            <label className="field">
              Extra instructions for the AI <span className="help">e.g. mention a client industry, avoid a topic, add a comparison table</span>
              <textarea name="extra_instructions" defaultValue={post.extra_instructions} disabled={!editable} style={{ minHeight: 60 }} />
            </label>
            {editable ? (
              <div className="row">
                <SubmitButton className="btn secondary" pending="Saving…">
                  Save brief
                </SubmitButton>
              </div>
            ) : null}
          </ActionForm>
          <details>
            <summary>Full brief: intent, outline, FAQs, links, proof and facts</summary>
            <div className="stack small" style={{ marginTop: 10 }}>
              <div className="grid two">
                <div>
                  <b>Search intent:</b> {b.search_intent}
                </div>
                <div>
                  <b>Reader:</b> {b.reader}
                </div>
              </div>
              <div>
                <b>Evergreen angle:</b> {b.evergreen_angle}
              </div>
              <div>
                <b>Quick answer:</b> {b.quick_answer}
              </div>
              <div>
                <b>Outline</b>
                <ol style={{ margin: "4px 0 0", paddingLeft: 20 }}>
                  {b.outline.map((o, i) => (
                    <li key={i}>
                      {o.h2} <span className="muted">— {o.notes}</span>
                      {o.h3.length ? <div className="faint">{o.h3.join(" · ")}</div> : null}
                    </li>
                  ))}
                </ol>
              </div>
              <div>
                <b>FAQs:</b> {b.faqs.map((f) => f.q).join(" · ")}
              </div>
              <div>
                <b>Internal links</b>
                <ul style={{ margin: "4px 0 0", paddingLeft: 20 }}>
                  {b.internal_links.map((l, i) => (
                    <li key={i}>
                      <a href={safeHref(l.url)} target="_blank" rel="noreferrer">
                        {l.anchor}
                      </a>{" "}
                      <span className="muted">— {l.where}</span>
                    </li>
                  ))}
                </ul>
              </div>
              <div>
                <b>CTA:</b> {b.cta.offer} <span className="muted">({b.cta.placement})</span>
              </div>
              <div>
                <b>Proof needed:</b> {b.proof_needed.join(" · ") || "—"}
              </div>
              <div>
                <b>Facts to verify:</b> {b.facts_to_verify.join(" · ") || "—"}
              </div>
              <div>
                <b>Planned tables:</b>{" "}
                {b.tables?.length ? (
                  <ul style={{ margin: "4px 0 0", paddingLeft: 18 }}>
                    {b.tables.map((t, i) => (
                      <li key={i}>
                        {t.purpose} <span className="muted">— in “{t.section}” · columns: {t.columns.join(" | ")}</span>
                      </li>
                    ))}
                  </ul>
                ) : (
                  <span className="muted">{b.tables ? "none (nothing in this post is tabular)" : "— (brief made before tables were planned)"}</span>
                )}
              </div>
            </div>
          </details>
          {editable ? (
            <ActionForm action={generateBriefAction}>
              <input type="hidden" name="postId" value={post.id} />
              <SubmitButton className="btn ghost sm" pending="Rewriting the brief…" disabled={noAi} confirm="Replace the brief with a new one? Your title/keyword edits will be replaced.">
                Regenerate brief
              </SubmitButton>
            </ActionForm>
          ) : null}
        </>
      )}
    </Section>
  );
}

/* ------------------------------ 2. Competitors ------------------------------ */

function CompetitorSection({ post, editable }: { post: PostRow; editable: boolean }) {
  const r = post.competitors;
  const serp = serpEnabled();
  return (
    <Section
      id="competitors"
      num={2}
      title="Competitor analysis"
      hint={r ? `${r.source === "serpapi" ? "Google results" : "Your URLs"} · ${fmtDate(r.checked_at)}` : serp ? "Uses 1 SerpApi search (cached 7 days)" : "SerpApi key not added yet"}
    >
      {r ? (
        <>
          <div className="table-wrap">
            <table className="t">
              <thead>
                <tr>
                  <th>#</th>
                  <th>Page</th>
                  <th>Words</th>
                  <th>Schema</th>
                  <th>Offers / CTAs</th>
                </tr>
              </thead>
              <tbody>
                {r.results.map((c) => (
                  <tr key={c.url}>
                    <td className="num">{c.position ?? "—"}</td>
                    <td style={{ minWidth: 220 }}>
                      <a href={safeHref(c.url)} target="_blank" rel="noreferrer">
                        {c.title || c.domain}
                      </a>
                      <div className="small muted">{c.error ? `Could not read: ${c.error}` : `${c.domain} · ${c.h2.length} sections`}</div>
                      {c.h2.length ? (
                        <details className="small">
                          <summary>Sections</summary>
                          <ul style={{ margin: 0, paddingLeft: 18 }}>
                            {c.h2.map((h, i) => (
                              <li key={i}>{h}</li>
                            ))}
                          </ul>
                        </details>
                      ) : null}
                    </td>
                    <td className="num">{c.words ?? "—"}</td>
                    <td className="small">{c.schema.join(", ") || "none"}</td>
                    <td className="small">{c.ctas.join(" · ") || "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {r.questions.length ? (
            <p className="small">
              <b>People also ask:</b> {r.questions.join(" · ")}
            </p>
          ) : null}
          {r.related.length ? (
            <p className="small">
              <b>Related searches:</b> {r.related.join(" · ")}
            </p>
          ) : null}
          {r.source === "serpapi" ? <p className="small muted">{r.bigBrands} big brand(s) in the top 10. The brief uses these gaps to cover more than the pages above.</p> : null}
        </>
      ) : null}
      {editable ? (
        <ActionForm action={competitorsAction} className="stack">
          <input type="hidden" name="postId" value={post.id} />
          {!serp ? (
            <label className="field">
              Competitor URLs <span className="help">paste 1–6 pages that rank for the keyword (or add rival firms in Settings). With a SerpApi key the app finds them itself.</span>
              <textarea name="urls" placeholder="https://competitor.com/blog/..." style={{ minHeight: 60 }} />
            </label>
          ) : null}
          <div className="row">
            <SubmitButton className="btn secondary" pending="Reading competitor pages…">
              {r ? "Check again" : serp ? `Find who ranks for “${post.primary_keyword || post.topic}”` : "Analyse these pages"}
            </SubmitButton>
            {serp ? <span className="small muted">Run it after the brief so it uses the main keyword.</span> : null}
          </div>
        </ActionForm>
      ) : null}
    </Section>
  );
}

/* ------------------------------ 3. Draft ------------------------------ */

function DraftSection({ post, editable, noAi }: { post: PostRow; editable: boolean; noAi: boolean }) {
  const hasDraft = !!post.draft_md;
  return (
    <Section id="draft" num={3} title="Draft and human edit" hint={post.draft_model ? `AI draft: ${post.draft_model}` : undefined}>
      {!hasDraft ? (
        <>
          <ActionForm action={generateDraftAction} className="stack">
            <input type="hidden" name="postId" value={post.id} />
            <p className="small muted">Gemini writes the full post from the brief in the DevVibe voice, with [[PROOF]] spots for real results and [[VERIFY]] marks on facts to check. One AI call.</p>
            <div className="row">
              <SubmitButton pending="Writing the post (30–90s)…" disabled={!post.brief || !editable || noAi}>
                Write the draft with AI
              </SubmitButton>
              {!post.brief ? <span className="small muted">Generate the brief first.</span> : null}
            </div>
          </ActionForm>
          {editable && post.brief ? (
            <ActionForm action={manualDraftAction}>
              <input type="hidden" name="postId" value={post.id} />
              <SubmitButton className="btn ghost sm" pending="Creating…">
                Or write it myself (start from a DevVibe outline)
              </SubmitButton>
            </ActionForm>
          ) : null}
        </>
      ) : (
        <>
          <DraftEditor
            postId={post.id}
            markdown={post.draft_md ?? ""}
            previewHtml={previewWithImages(post)}
            editable={editable}
            action={saveDraftAction}
          />
          {editable ? (
            <div className="grid two">
              <ActionForm action={reviseAction} className="stack tight">
                <input type="hidden" name="postId" value={post.id} />
                <label className="field">
                  Revise with AI <span className="help">fixes the quality issues; add a note if you like</span>
                  <input name="note" placeholder="e.g. make the intro shorter, add a comparison table" />
                </label>
                <SubmitButton className="btn secondary sm" pending="Revising (30–90s)…" disabled={noAi}>
                  Revise with AI
                </SubmitButton>
              </ActionForm>
              <ActionForm action={generateDraftAction} className="stack tight">
                <input type="hidden" name="postId" value={post.id} />
                <span className="small muted">Start over from the brief (replaces the current text).</span>
                <SubmitButton className="btn ghost sm" pending="Rewriting…" disabled={noAi} confirm="Replace the whole draft with a new AI draft?">
                  Rewrite from brief
                </SubmitButton>
              </ActionForm>
              <ActionForm action={fixLinksAction} className="stack tight">
                <input type="hidden" name="postId" value={post.id} />
                <span className="small muted">
                  Links: at least 3 related DevVibe pages and 1 authority source (government, university or Wikipedia); removes links to software companies and tech sites. No AI.
                </span>
                <SubmitButton className="btn ghost sm" pending="Checking links…">
                  Fix links
                </SubmitButton>
              </ActionForm>
            </div>
          ) : null}
        </>
      )}
    </Section>
  );
}

/** The draft preview with the featured image on top and the in-body images where they will appear. */
function previewWithImages(post: PostRow): string {
  const items = post.images?.items;
  const featured = items?.find((i) => i.role === "featured" && i.status === "ready" && i.src);
  const md = insertImages(post.draft_md ?? "", items, "preview");
  return mdToHtml(featured ? `${figureHtml(featured, { lazy: false })}\n\n${md}` : md, { markers: "highlight", scrollTables: true });
}

/* ------------------------------ 4. Images ------------------------------ */

function ImagesSection({ post, editable, noAi }: { post: PostRow; editable: boolean; noAi: boolean }) {
  const items = post.images?.items ?? [];
  const ready = items.filter((i) => i.status === "ready").length;
  return (
    <Section id="images" num={4} title="Images" hint={items.length ? `${ready} of ${items.length} ready · ${fmtDate(post.images!.at)}` : "Featured image + 3–5 in the body"}>
      {!post.draft_md ? (
        <div className="empty">Images are chosen after the draft is written.</div>
      ) : (
        <>
          <p className="small muted">
            A featured image and about one image per 400 words, each under the heading it illustrates. Photos come from Unsplash and Pixabay (free) and are used only when Gemini rates
            them a clear match (8/10 or better). Processes and architectures become diagrams drawn from the post itself. Spots with no clear match stay empty for you: an off-topic image is
            never added.
          </p>
          {post.images?.note ? <div className="notice warn small">{post.images.note}</div> : null}
          {items.length ? (
            <div className="img-grid">
              {items.map((img) => (
                <ImageCard key={img.id} img={img} postId={post.id} editable={editable} focus={post.primary_keyword ?? ""} />
              ))}
            </div>
          ) : null}
          {editable ? (
            <div className="row">
              <ActionForm action={findImagesAction} className="row">
                <input type="hidden" name="postId" value={post.id} />
                <SubmitButton className={items.length ? "btn secondary sm" : "btn"} pending="Finding relevant images (about a minute)…" disabled={noAi} confirm={items.length ? "Replace all images with a new set?" : undefined}>
                  {items.length ? "Find images again" : "Find images"}
                </SubmitButton>
              </ActionForm>
              {items.length ? (
                <ActionForm action={altKeywordsAction} className="row">
                  <input type="hidden" name="postId" value={post.id} />
                  <SubmitButton className="btn ghost sm" pending="Updating alt texts…">
                    Add keywords to alt texts
                  </SubmitButton>
                </ActionForm>
              ) : null}
            </div>
          ) : null}
        </>
      )}
    </Section>
  );
}

function ImageCard({ img, postId, editable, focus }: { img: PostImage; postId: string; editable: boolean; focus: string }) {
  const ready = img.status === "ready" && !!img.thumb;
  // The featured image's alt text carries the focus keyword; the others carry their section's keyword.
  const altKeyword = img.role === "featured" ? focus : img.keyword;
  const altOk = altHasKeyword(img.alt, altKeyword);
  return (
    <div className={`img-card${img.role === "featured" ? " featured" : ""}`}>
      <div className="img-frame">
        {ready ? (
          // eslint-disable-next-line @next/next/no-img-element -- remote stock photos and diagrams, shown as-is
          <img src={img.thumb} alt={img.alt} loading="lazy" />
        ) : (
          <div className="img-ph">
            <b>Image needed</b>
            <span>{img.brief}</span>
          </div>
        )}
      </div>
      <div className="img-meta">
        <div className="tags">
          <span className="badge accent">{img.role === "featured" ? "Featured image" : `After: ${img.after ?? "a section"}`}</span>
          <span className="badge">{img.kind === "diagram" ? "Diagram" : "Photo"}</span>
          {ready && img.score !== undefined ? <span className="badge good">Match {img.score}/10</span> : null}
          {!ready ? <span className="badge warn">Add by hand</span> : null}
        </div>
        <span className="small">
          <span className="muted">Must show:</span> {img.brief}
        </span>
        {img.why ? <span className="small faint">{img.why}</span> : null}
        {img.credit && img.credit.source !== "Diagram" ? (
          <span className="small faint">
            {img.credit.source === "Unsplash" ? "Photo by" : "Image by"}{" "}
            <a href={safeHref(img.credit.url)} target="_blank" rel="noreferrer">
              {img.credit.name}
            </a>{" "}
            {img.credit.source === "Unsplash" ? "on" : "from"}{" "}
            <a href={safeHref(img.credit.photoUrl)} target="_blank" rel="noreferrer">
              {img.credit.source}
            </a>
          </span>
        ) : null}
        {editable ? (
          <ActionForm action={saveImageAction} className="stack tight">
            <input type="hidden" name="postId" value={postId} />
            <input type="hidden" name="imageId" value={img.id} />
            <label className="field">
              Alt text <span className="help">max 125 characters</span>
              <input name="alt" defaultValue={img.alt} maxLength={125} required />
              {altKeyword ? (
                <span className={`small ${altOk ? "faint" : ""}`} style={altOk ? undefined : { color: "var(--warn)" }}>
                  {img.role === "featured" ? "Focus keyword" : "Section keyword"}: “{altKeyword}”{altOk ? " ✓" : " is missing from the alt text"}
                </span>
              ) : null}
            </label>
            <div className="grid two">
              <label className="field">
                Caption
                <input name="caption" defaultValue={img.caption} maxLength={120} />
              </label>
              <label className="field">
                File name
                <input name="filename" defaultValue={img.filename} />
              </label>
            </div>
            <div className="row">
              <SubmitButton className="btn secondary sm" pending="Saving…">
                Save text
              </SubmitButton>
            </div>
          </ActionForm>
        ) : (
          <span className="small">
            <span className="muted">Alt:</span> {img.alt}
            {altKeyword ? <span className="faint"> · keyword “{altKeyword}”{altOk ? " ✓" : " missing"}</span> : null}
          </span>
        )}
        <div className="row">
          {ready ? <ImageDownload kind={img.kind} href={`/api/posts/${postId}/images/${img.id}`} svgUrl={img.kind === "diagram" ? img.src : undefined} filename={img.filename} /> : null}
          {editable && ready && img.alternatives?.length ? (
            <ActionForm action={swapImageAction}>
              <input type="hidden" name="postId" value={postId} />
              <input type="hidden" name="imageId" value={img.id} />
              <SubmitButton className="btn ghost sm" pending="Swapping…">
                Swap ({img.alternatives.length} more)
              </SubmitButton>
            </ActionForm>
          ) : null}
          {editable && ready ? (
            <ActionForm action={removeImageAction}>
              <input type="hidden" name="postId" value={postId} />
              <input type="hidden" name="imageId" value={img.id} />
              <SubmitButton className="btn ghost sm" pending="Removing…" confirm="Remove this image?">
                Remove
              </SubmitButton>
            </ActionForm>
          ) : null}
        </div>
        {editable && !ready ? (
          <ActionForm action={ownImageAction} className="row">
            <input type="hidden" name="postId" value={postId} />
            <input type="hidden" name="imageId" value={img.id} />
            <input name="url" type="url" placeholder="https://… link to your image" style={{ flex: 1, minWidth: 200 }} />
            <SubmitButton className="btn secondary sm" pending="Adding…">
              Use this image
            </SubmitButton>
          </ActionForm>
        ) : null}
      </div>
    </div>
  );
}

/* ------------------------------ 5. Quality ------------------------------ */

function QualitySection({ post, editable, webRoom }: { post: PostRow; editable: boolean; webRoom: { ok: boolean; left: number; why?: string } }) {
  const q = post.quality;
  return (
    <Section id="quality" num={5} title="Quality gate" hint={q ? `${q.words} words · checked ${fmtDate(q.checked_at)}` : "Runs after every save"}>
      {q ? (
        <>
          <div className={`notice ${q.passed ? "good" : "bad"} small`}>
            {q.passed ? `Passed (${q.score}/100). ` : `Not passed (${q.score}/100). Fix the red items. `}
            {q.proofMarkers || q.verifyMarkers ? `Before approval: ${q.proofMarkers} proof spot(s) and ${q.verifyMarkers} fact check(s) left.` : "No open proof or fact markers."}
          </div>
          <div className="checks">
            {q.checks.map((c) => (
              <div key={c.id}>
                <span className={`dot ${c.status}`} aria-label={c.status} />
                <b>{c.label}</b>
                <span className="muted">{c.detail}</span>
              </div>
            ))}
          </div>
          <ProofingPanel post={post} editable={editable} webRoom={webRoom} />
        </>
      ) : (
        <div className="empty">Write the draft to run the checks.</div>
      )}
    </Section>
  );
}

/** Grammar (LanguageTool) and originality results, with one-click fixes. */
function ProofingPanel({ post, editable, webRoom }: { post: PostRow; editable: boolean; webRoom: { ok: boolean; left: number; why?: string } }) {
  const pf = post.proofing;
  const fresh = !!pf && pf.hash === draftHash(post.draft_md ?? "");
  const g = pf?.grammar;
  const o = pf?.originality;
  const web = pf?.web && fresh && pf.web.hash === pf.hash ? pf.web : null;
  const shown = (g?.issues ?? []).slice(0, 40);
  return (
    <div className="proof">
      <div className="row between">
        <h3 style={{ margin: 0 }}>Grammar and originality</h3>
        <span className="hint">
          {pf ? `${fresh ? "Checked" : "Draft changed since the check"} · ${fmtDate(pf.at)}` : "Not checked yet"} · free: LanguageTool + page comparison
        </span>
      </div>
      {editable ? (
        <ActionForm action={proofreadAction} className="row">
          <input type="hidden" name="postId" value={post.id} />
          <SubmitButton className="btn secondary sm" pending="Checking… (up to a minute)">
            {pf ? "Check again" : "Check grammar and originality"}
          </SubmitButton>
          <span className="small faint">Runs by itself after every AI draft, AI revision and save.</span>
        </ActionForm>
      ) : null}

      {o ? (
        <div className="stack tight">
          <div className="small">
            <b>Originality:</b>{" "}
            {o.error && !o.sources ? (
              <span className="muted">could not run ({o.error})</span>
            ) : (
              <>
                <span className={`badge ${o.percent >= 15 ? "bad" : o.percent >= 3 || o.matches.some((m) => m.kind !== "post") ? "warn" : "good"}`}>{o.percent}% matches other pages</span>{" "}
                <span className="muted">
                  compared with {o.sources} page(s): the top competitors, our most similar blog posts and the most similar drafts in the app{o.error ? ` (${o.error})` : ""}.
                </span>
              </>
            )}
          </div>
          {o.matches.length ? (
            <details>
              <summary className="small">Pages with matching sentences ({o.matches.length})</summary>
              <div className="stack tight" style={{ marginTop: 8 }}>
                {o.matches.map((m, i) => (
                  <div key={i} className="small">
                    <span className="badge">{m.kind === "competitor" ? "Competitor" : m.kind === "site" ? "devvibe.com" : "Draft in the app"}</span>{" "}
                    {m.url ? (
                      <a href={m.url.startsWith("/") ? m.url : safeHref(m.url)} target={m.url.startsWith("/") ? undefined : "_blank"} rel="noreferrer">
                        {m.title}
                      </a>
                    ) : (
                      m.title
                    )}{" "}
                    <b>{m.percent}%</b>
                    {m.examples.map((e, j) => (
                      <div key={j} className="faint quote">
                        “{e}”
                      </div>
                    ))}
                  </div>
                ))}
              </div>
            </details>
          ) : null}
          <div className="row small">
            {editable && webRoom.ok ? (
              <ActionForm action={webCheckAction}>
                <input type="hidden" name="postId" value={post.id} />
                <SubmitButton className="btn ghost sm" pending="Searching Google…">
                  Search Google for 3 sentences
                </SubmitButton>
              </ActionForm>
            ) : null}
            <span className="faint">
              {webRoom.ok ? `Optional wider check: uses 3 SerpApi searches (${webRoom.left} free this month after the reserve).` : webRoom.why}
            </span>
          </div>
          {web ? (
            web.matches.length ? (
              <div className="stack tight small">
                {web.matches.map((m, i) => (
                  <div key={i}>
                    <span className="badge bad">Found on {m.domain}</span>{" "}
                    <a href={safeHref(m.url)} target="_blank" rel="noreferrer">
                      {m.title}
                    </a>
                    <div className="faint quote">“{m.sentence}…”</div>
                  </div>
                ))}
              </div>
            ) : (
              <span className="small faint">Google: none of the {web.searched.length} sentences were found on other sites ({fmtDate(web.at)}).</span>
            )
          ) : null}
        </div>
      ) : null}

      {g ? (
        <div className="stack tight">
          <div className="small">
            <b>Grammar and spelling ({g.language}):</b>{" "}
            {g.error ? <span className="muted">could not run ({g.error})</span> : g.total ? <span className={`badge ${g.total > 3 ? "warn" : "good"}`}>{g.total} issue(s)</span> : <span className="badge good">No mistakes found</span>}
          </div>
          {shown.length ? (
            <div className="issues">
              {shown.map((i) => (
                <div key={i.id} className="issue">
                  <div className="row" style={{ gap: 6 }}>
                    <span className="badge">{i.category}</span>
                    <span className="small">{i.message}</span>
                  </div>
                  <div className="small faint quote">
                    {i.context.slice(0, i.start)}
                    <mark className="err">{i.context.slice(i.start, i.start + i.length) || " "}</mark>
                    {i.context.slice(i.start + i.length)}
                  </div>
                  {editable && fresh ? (
                    <div className="row" style={{ gap: 6 }}>
                      {i.anchor
                        ? i.replacements.map((r) => (
                            <ActionForm key={r} action={grammarFixAction}>
                              <input type="hidden" name="postId" value={post.id} />
                              <input type="hidden" name="issueId" value={i.id} />
                              <input type="hidden" name="value" value={r} />
                              <SubmitButton className="btn secondary sm" pending="Fixing…">
                                {r ? `Use “${r}”` : "Remove it"}
                              </SubmitButton>
                            </ActionForm>
                          ))
                        : i.replacements.length
                          ? <span className="small faint">Suggestion: {i.replacements.join(", ")} (change it in the draft)</span>
                          : null}
                      <ActionForm action={grammarIgnoreAction}>
                        <input type="hidden" name="postId" value={post.id} />
                        <input type="hidden" name="issueId" value={i.id} />
                        <SubmitButton className="btn ghost sm" pending="…">
                          Ignore
                        </SubmitButton>
                      </ActionForm>
                    </div>
                  ) : null}
                </div>
              ))}
              {g.total > shown.length ? <span className="small faint">…and {g.total - shown.length} more. Fix these, then check again.</span> : null}
            </div>
          ) : null}
        </div>
      ) : null}
    </div>
  );
}

/* ------------------------------ 6. SEO & schema ------------------------------ */

function SeoSection({ post, editable, authorName, refs }: { post: PostRow; editable: boolean; authorName: string; refs: SchemaRefs }) {
  if (!post.brief) return null;
  const jsonld = jsonLdScript(buildJsonLd(post, { authorName, refs, budgetRange: post.budget_range ?? post.brief.budget_range }));
  return (
    <Section id="seo" num={6} title="SEO fields, JSON-LD and LinkedIn" hint="Structured data matches the site's existing graph">
      <ActionForm action={saveSeoAction} className="stack">
        <input type="hidden" name="postId" value={post.id} />
        <div className="grid two">
          <label className="field">
            Title (H1)
            <input name="title" defaultValue={post.title} disabled={!editable} />
          </label>
          <label className="field">
            Main keyword
            <input name="primary_keyword" defaultValue={post.primary_keyword} disabled={!editable} />
          </label>
          <label className="field">
            SEO title ({post.meta_title?.length ?? 0})
            <input name="meta_title" defaultValue={post.meta_title} disabled={!editable} />
          </label>
          <label className="field">
            Slug
            <input name="slug" defaultValue={post.slug} disabled={!editable} />
          </label>
        </div>
        <label className="field">
          Meta description ({post.meta_description?.length ?? 0})
          <textarea name="meta_description" defaultValue={post.meta_description} disabled={!editable} style={{ minHeight: 56 }} />
        </label>
        <label className="field">
          LinkedIn post <span className="help">share it in the audience&apos;s busy hours after publishing</span>
          <textarea name="linkedin_post" defaultValue={post.linkedin_post} disabled={!editable} />
        </label>
        {editable ? (
          <div className="row">
            <SubmitButton className="btn secondary" pending="Saving…">
              Save SEO fields
            </SubmitButton>
          </div>
        ) : null}
      </ActionForm>
      <details>
        <summary>JSON-LD for this post</summary>
        <div className="stack tight" style={{ marginTop: 8 }}>
          <p className="small muted">
            BlogPosting with the same @id as the site&apos;s Rank Math article, linked to the DevVibe Service and Organization nodes
            {refs.orgId ? " (IDs reused from the old SEO file)" : ""}, the audience and any project pages mentioned.
          </p>
          <pre className="code">{jsonld}</pre>
          <div>
            <CopyButton text={jsonld} label="Copy JSON-LD" />
          </div>
        </div>
      </details>
    </Section>
  );
}

/* ------------------------------ 7. Approval ------------------------------ */

function ApprovalSection({ post, user, editable }: { post: PostRow; user: SafeUser; editable: boolean }) {
  const q = post.quality;
  const items = [
    { ok: !!post.draft_md, text: "Draft written" },
    { ok: !!q?.passed, text: "Quality gate passed (no red items)" },
    { ok: !!q && q.proofMarkers === 0, text: "DevVibe proof added (no [[PROOF]] left)" },
    { ok: !!q && q.verifyMarkers === 0, text: "Facts checked (no [[VERIFY]] left)" },
  ];
  return (
    <Section id="approval" num={7} title="Approval" hint="A person approves every post; approvers get an alert in the app">
      {editable ? (
        <ActionForm action={submitForApprovalAction} className="stack">
          <input type="hidden" name="postId" value={post.id} />
          <div className="stack tight small">
            {items.map((i) => (
              <div key={i.text} className="row" style={{ gap: 8 }}>
                <span className={`dot ${i.ok ? "pass" : "fail"}`} style={{ marginTop: 0 }} />
                {i.text}
              </div>
            ))}
          </div>
          <label className="check small">
            <input type="checkbox" name="facts_checked" />I checked the facts, numbers, links and that the post sounds like DevVibe.
          </label>
          <div className="row">
            <SubmitButton pending="Sending…" disabled={!items.every((i) => i.ok)}>
              Send for approval
            </SubmitButton>
          </div>
        </ActionForm>
      ) : post.status === "in_review" ? (
        can(user, "approve") ? (
          <div className="stack">
            <p className="small">
              Sent by <b>{post.review?.submitted_by}</b> {post.review?.submitted_at ? `on ${fmtDate(post.review.submitted_at)}` : ""}. Read the draft above, then decide.
            </p>
            <div className="grid two">
              <ActionForm action={decideAction} className="stack tight">
                <input type="hidden" name="postId" value={post.id} />
                <input type="hidden" name="decision" value="approve" />
                <SubmitButton className="btn good lg" pending="Approving…">
                  Approve
                </SubmitButton>
                <span className="small muted">{post.kind === "hot" ? "Hot trend: publish right after approval." : "Planned: goes in the audience's next morning slot."}</span>
              </ActionForm>
              <ActionForm action={decideAction} className="stack tight">
                <input type="hidden" name="postId" value={post.id} />
                <input type="hidden" name="decision" value="changes" />
                <input name="note" placeholder="What should change?" />
                <SubmitButton className="btn danger" pending="Sending back…">
                  Request changes
                </SubmitButton>
              </ActionForm>
            </div>
          </div>
        ) : (
          <div className="notice small">Waiting for an approver. They got an alert in the app and see it under “Needs you”.</div>
        )
      ) : post.review?.decision ? (
        <div className={`notice small ${post.review.decision === "approved" ? "good" : "warn"}`}>
          {post.review.decision === "approved" ? "Approved" : "Changes requested"} by {post.review.decided_by} on {fmtDate(post.review.decided_at)}
          {post.review.note ? `: ${post.review.note}` : "."}
        </div>
      ) : (
        <div className="empty">Not sent yet.</div>
      )}
    </Section>
  );
}

/* ------------------------------ 8. Publish ------------------------------ */

function PublishSection({ post, ready, missing, contactUrls }: { post: PostRow; ready: boolean; missing: number; contactUrls: string[] }) {
  if (post.status !== "approved" && post.status !== "published") {
    return (
      <Section id="publish" num={8} title="Publish">
        <div className="empty">Available after approval.</div>
      </Section>
    );
  }
  const html = mdToHtml(insertImages(tagContactLinks(post.draft_md ?? "", post.slug ?? "", contactUrls), post.images?.items, "export", env.appUrl), { markers: "strip" });
  const readyImages = (post.images?.items ?? []).filter((i) => i.status === "ready");
  return (
    <Section id="publish" num={8} title="Publish" hint={post.slot ? `When: ${post.slot.label}` : undefined}>
      {post.status === "published" ? (
        <div className="stack">
          <div className="notice good small">
            Live at{" "}
            <a href={safeHref(post.published_url)} target="_blank" rel="noreferrer">
              {post.published_url}
            </a>{" "}
            since {fmtDate(post.published_at)}.
          </div>
          <ol className="small" style={{ margin: 0, paddingLeft: 20 }}>
            <li>Request indexing for the URL in Google Search Console (and Bing Webmaster Tools).</li>
            <li>Share the LinkedIn post in the audience&apos;s busy hours.</li>
            <li>The weekly analytics track its clicks, rankings and leads, and flag it if it needs a refresh.</li>
          </ol>
          <div>
            <Link className="btn secondary sm" href={`/leads?post=${post.id}`}>
              Log a lead from this post
            </Link>
          </div>
        </div>
      ) : !ready ? (
        <div className="notice warn small">
          Publishing is locked: {missing} company detail(s) are still missing (contact details, case studies or budget ranges). Fill them in <Link href="/settings#company">Settings</Link>. Everything
          else is ready.
        </div>
      ) : (
        <div className="stack">
          <p className="small muted">
            WordPress isn&apos;t connected yet (that comes after testing), so a person publishes: paste the HTML into {post.refresh_of ? "the existing post" : "a new post"}, set the SEO title, meta
            description and slug in Rank Math, and add the JSON-LD. Contact links carry UTM tags so leads show which blog they came from.
          </p>
          {readyImages.length ? (
            <p className="small muted">
              Images: download each one in the <a href="#images">Images</a> section (SEO file names), upload them to the WordPress media library with their alt text, set the featured image, and
              swap the image links in the HTML for the WordPress ones. Keep the photo credit in the caption (Unsplash asks for it), and host the images on devvibe.com: it is better for SEO than linking to the source.
            </p>
          ) : null}
          <div className="row">
            <a className="btn secondary" href={`/api/posts/${post.id}/export`}>
              Download HTML file
            </a>
            <CopyButton text={html} label="Copy post HTML" className="btn secondary" />
            <CopyButton text={post.draft_md ?? ""} label="Copy markdown" className="btn ghost" />
          </div>
          <ActionForm action={markPublishedAction} className="row">
            <input type="hidden" name="postId" value={post.id} />
            <label className="field" style={{ flex: 1, minWidth: 260 }}>
              Live URL
              <input name="url" type="url" defaultValue={post.refresh_of ?? undefined} placeholder={`https://devvibe.com/${post.slug ?? ""}/`} required />
            </label>
            <SubmitButton className="btn good" pending="Saving…">
              Mark as published
            </SubmitButton>
          </ActionForm>
        </div>
      )}
    </Section>
  );
}
