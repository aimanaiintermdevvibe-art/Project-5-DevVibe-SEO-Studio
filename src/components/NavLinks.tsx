"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const LINKS = [
  { href: "/", label: "Dashboard", num: "00" },
  { href: "/services", label: "Services", num: "01" },
  { href: "/trends", label: "Live trends", num: "02" },
  { href: "/keywords", label: "Keywords", num: "03" },
  { href: "/posts", label: "Posts", num: "04" },
  { href: "/analytics", label: "Analytics", num: "05" },
  { href: "/ai-answers", label: "AI answers", num: "06" },
  { href: "/backlinks", label: "Backlinks", num: "07" },
  { href: "/leads", label: "Leads", num: "08" },
  { href: "/site-health", label: "Site health", num: "09" },
  { href: "/settings", label: "Settings", num: "10" },
];

function Nav({ path }: { path: string | null }) {
  return (
    <nav className="nav" aria-label="Main">
      {LINKS.map((l) => {
        const active = path !== null && (l.href === "/" ? path === "/" : path.startsWith(l.href) || (l.href === "/services" && path.startsWith("/new")));
        return (
          <Link key={l.href} href={l.href} className={active ? "active" : undefined} aria-current={active ? "page" : undefined}>
            <span className="num">{l.num}</span>
            {l.label}
          </Link>
        );
      })}
    </nav>
  );
}

/** Static version shown while the current path streams in. */
export function NavFallback() {
  return <Nav path={null} />;
}

export function NavLinks() {
  return <Nav path={usePathname()} />;
}
