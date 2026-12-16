/**
 * Link rules for blog posts (plain functions, so the quality gate and pages can use them too):
 * - Internal links: at least 3 to related DevVibe pages (service page, articles, projects). The contact
 *   page, the home page, booking/WhatsApp links and files do not count as related pages.
 * - External links: only authority sources: government sites, universities, Wikipedia, intergovernmental
 *   bodies and international standards bodies. Never software companies, vendors, consultancies,
 *   analysts or tech news/blog sites.
 */

export const isDevvibe = (url: string) => /^https?:\/\/(www\.)?devvibe\.com(\/|$)/i.test(url);

export function hostOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^www\./, "");
  } catch {
    return "";
  }
}

/** Government, military, universities, the EU and other intergovernmental (.int) domains, in any country. */
// "(^|\.)" so bare national domains count too: gov.uk, gov.au, gov.pk, govt.nz.
const AUTHORITY_SUFFIXES = [
  /(^|\.)gov$/,
  /(^|\.)gov\.[a-z]{2}$/,
  /(^|\.)govt\.[a-z]{2}$/,
  /(^|\.)gob\.[a-z]{2}$/,
  /(^|\.)gouv\.[a-z]{2}$/,
  /(^|\.)gc\.ca$/,
  /(^|\.)mil$/,
  /(^|\.)edu$/,
  /(^|\.)edu\.[a-z]{2}$/,
  /(^|\.)ac\.[a-z]{2}$/,
  /\.int$/,
  /(^|\.)europa\.eu$/,
];

/** Named authorities: Wikipedia, national governments on plain domains, intergovernmental and international standards bodies. */
const AUTHORITY_SITES = ["wikipedia.org", "canada.ca", "un.org", "oecd.org", "worldbank.org", "imf.org", "wto.org", "iso.org", "iec.ch", "ieee.org", "w3.org", "ietf.org"];

/** Is this an external authority source (and not DevVibe itself)? */
export function isAuthority(url: string): boolean {
  const h = hostOf(url);
  if (!h || isDevvibe(url)) return false;
  return AUTHORITY_SUFFIXES.some((re) => re.test(h)) || AUTHORITY_SITES.some((s) => h === s || h.endsWith(`.${s}`));
}

/** A URL without query, hash or trailing slash, lower case (for comparing links). */
export const normUrl = (u: string) => u.split(/[?#]/)[0].replace(/\/+$/, "").toLowerCase();

/** Internal links that count as related pages: not contact/booking, not the home page, not files. */
export function isRelatedInternal(url: string, contactUrls: string[] = []): boolean {
  if (!isDevvibe(url)) return false;
  const u = normUrl(url);
  if (/^https?:\/\/(www\.)?devvibe\.com$/.test(u)) return false;
  if (/\/wp-content\/|\.(jpe?g|png|gif|webp|svg|pdf)$/.test(u)) return false;
  if (/\/(contact|contact-us|book|booking|get-a-quote)(\/|$)/.test(u)) return false;
  return !contactUrls.filter(Boolean).some((c) => normUrl(c) === u);
}

/** Markdown links (not images) in a draft. */
export function draftLinks(md: string): { text: string; url: string; index: number; length: number }[] {
  return [...(md ?? "").matchAll(/(?<!!)\[([^\]]*)\]\((https?:\/\/[^)\s]+)\)/g)].map((m) => ({ text: m[1], url: m[2], index: m.index ?? 0, length: m[0].length }));
}

/** Counts for the quality gate: related internal pages (unique) and external links by kind. */
export function linkStats(md: string, contactUrls: string[] = []): { related: number; authority: string[]; other: string[] } {
  const links = draftLinks(md);
  const related = new Set(links.filter((l) => isRelatedInternal(l.url, contactUrls)).map((l) => normUrl(l.url)));
  const external = links.filter((l) => !isDevvibe(l.url));
  return {
    related: related.size,
    authority: [...new Set(external.filter((l) => isAuthority(l.url)).map((l) => hostOf(l.url)))],
    other: [...new Set(external.filter((l) => !isAuthority(l.url)).map((l) => hostOf(l.url)))],
  };
}
