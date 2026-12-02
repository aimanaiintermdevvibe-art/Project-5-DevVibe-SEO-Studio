import Link from "next/link";
import type { Metadata } from "next";
import { requireUser } from "@/lib/auth";
import { SERVICES } from "@/lib/taxonomy";
import { AUDIENCES } from "@/lib/audiences";
import { getSetting } from "@/lib/db";
import { lastAutoDrafts } from "@/lib/autodraft";
import { SCAN_EVERY_HOURS, type ScanStats } from "@/lib/scan";
import { PageHead } from "@/components/ui";

export const metadata: Metadata = { title: "Services" };

export default async function ServicesPage() {
  await requireUser();
  const pk = AUDIENCES.find((a) => a.id === "pakistan")!;
  const [last, drafts] = await Promise.all([getSetting<ScanStats | null>("scan:last", null), lastAutoDrafts()]);
  const loop = new Map((last?.services ?? []).map((x) => [x.slug, x]));
  return (
    <>
      <PageHead
        crumbs={<span>Step 1 of 3</span>}
        title="Which service is this post for?"
        sub="Pick a whole service or one sub-service. Posts can target either level. Next you choose the audience, then a live trend or keyword."
      />
      <div className="grid two">
        {SERVICES.map((svc, i) => (
          <section key={svc.slug} className="card svc">
            <div className="svc-head">
              <div className="section-title">
                <span className="section-num">{String(i + 1).padStart(2, "0")}</span>
                <h2>{svc.name}</h2>
              </div>
              <Link className="btn secondary sm" href={`/new?service=${svc.slug}`}>
                Whole service
              </Link>
            </div>
            <p className="muted small">{svc.summary}</p>
            {loop.get(svc.slug) || drafts[svc.slug] ? (
              <p className="small">
                <span className="faint">Last {SCAN_EVERY_HOURS}-hour loop:</span> {loop.get(svc.slug)?.matched ?? 0} new trends, +{loop.get(svc.slug)?.keywords.added ?? 0} keywords
                {drafts[svc.slug]?.status === "drafted" && drafts[svc.slug].postId ? (
                  <>
                    {" "}
                    · drafted <Link href={`/posts/${drafts[svc.slug].postId}`}>{drafts[svc.slug].title?.slice(0, 60)}</Link>
                  </>
                ) : null}{" "}
                · <Link href={`/keywords?service=${svc.slug}`}>keywords</Link>
              </p>
            ) : null}
            <div className="chips">
              {svc.subs.map((sub) => (
                <Link key={sub.slug} className="chip" href={`/new?service=${svc.slug}&sub=${sub.slug}`} title={pk.focus?.subs.includes(sub.slug) ? "Also in Pakistan focus" : undefined}>
                  {sub.name}
                  {pk.focus?.subs.includes(sub.slug) ? <span className="faint" style={{ marginLeft: 6 }}>PK</span> : null}
                </Link>
              ))}
            </div>
          </section>
        ))}
      </div>
      <p className="small muted">
        <span className="faint">PK</span> marks sub-services inside the Pakistan focus (Industrial IoT, manufacturing AI, ERP and automation). Every other audience can get every service.
      </p>
    </>
  );
}
