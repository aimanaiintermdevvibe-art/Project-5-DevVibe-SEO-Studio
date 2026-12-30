import Link from "next/link";
import { SERVICES } from "@/lib/taxonomy";

const TABS = [
  { key: "overview", href: "/backlinks", label: "Overview and tracker" },
  { key: "answers", href: "/backlinks/answers", label: "Q&A answers" },
  { key: "web2", href: "/backlinks/web2", label: "Web 2.0 articles" },
  { key: "outreach", href: "/backlinks/outreach", label: "Outreach" },
] as const;

export type BacklinkTab = (typeof TABS)[number]["key"];

export function BacklinkTabs({ active }: { active: BacklinkTab }) {
  return (
    <nav className="tabs page-tabs" aria-label="Backlinks">
      {TABS.map((t) => (
        <Link key={t.key} href={t.href} className={t.key === active ? "on" : undefined} aria-current={t.key === active ? "page" : undefined}>
          {t.label}
        </Link>
      ))}
    </nav>
  );
}

/** Sub-service picker, value "service|sub". */
export function SubServiceSelect({ name = "target", defaultValue }: { name?: string; defaultValue?: string }) {
  return (
    <select name={name} defaultValue={defaultValue ?? `${SERVICES[0].slug}|${SERVICES[0].subs[0].slug}`} required>
      {SERVICES.map((svc) => (
        <optgroup key={svc.slug} label={svc.name}>
          {svc.subs.map((sub) => (
            <option key={sub.slug} value={`${svc.slug}|${sub.slug}`}>
              {sub.name}
            </option>
          ))}
        </optgroup>
      ))}
    </select>
  );
}
