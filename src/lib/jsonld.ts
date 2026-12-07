import { getAudience } from "@/lib/audiences";
import { getService, getSub } from "@/lib/taxonomy";
import { mdLinks, wordCount } from "@/lib/markdown";
import type { PostRow } from "@/lib/db/types";

const SITE = "https://devvibe.com";

/** @id values reused from the company's old JSON SEO file (see lib/seofile.ts). */
export type SchemaRefs = { orgId?: string; serviceIds?: Record<string, string> };

/**
 * JSON-LD for a post. It uses the same @id values as the site's existing graph
 * (Rank Math "#richSnippet" article, the organization and Service nodes, taken from the old SEO file
 * when the company provides it), so Google merges it with what is already there instead of seeing duplicates.
 * After testing, a small WordPress plugin will print this in the page <head>.
 */
export function buildJsonLd(post: PostRow, opts: { authorName: string; refs?: SchemaRefs; budgetRange?: string }): Record<string, unknown> {
  const service = getService(post.service);
  const sub = getSub(post.service, post.sub_service);
  const audience = getAudience(post.audience);
  const slug = post.slug || "your-post-slug";
  const url = post.refresh_of || `${SITE}/${slug}/`;
  const md = post.draft_md ?? "";
  const keywords = [post.primary_keyword, ...(post.brief?.secondary_keywords ?? [])].filter(Boolean);
  const projects = [...new Set(mdLinks(md).map((l) => l.url).filter((u) => u.startsWith(`${SITE}/projects/`) && u !== `${SITE}/projects/`))];
  const orgId = opts.refs?.orgId || `${SITE}/#organization`;
  const serviceId = (service && opts.refs?.serviceIds?.[service.slug]) || service?.schemaId;

  const article: Record<string, unknown> = {
    "@type": "BlogPosting",
    "@id": `${url}#richSnippet`,
    headline: post.title,
    name: post.meta_title || post.title,
    description: post.meta_description,
    url,
    inLanguage: audience?.spelling === "US English" ? "en-US" : "en-GB",
    keywords: keywords.join(", "),
    articleSection: service?.name,
    wordCount: wordCount(md),
    isPartOf: { "@id": `${url}#webpage` },
    mainEntityOfPage: { "@id": `${url}#webpage` },
    author: { "@type": "Person", name: opts.authorName, worksFor: { "@id": orgId } },
    publisher: { "@id": orgId },
    about: [
      service ? { "@type": "Service", "@id": serviceId, name: service.name, provider: { "@id": orgId } } : null,
      sub ? { "@type": "Thing", name: sub.name } : null,
    ].filter(Boolean),
    audience: {
      "@type": "Audience",
      audienceType: opts.budgetRange && opts.budgetRange !== "Any" ? `Individuals and businesses (budget ${opts.budgetRange})` : "Individuals, startups and enterprises",
      geographicArea: (audience?.countries ?? []).map((c) => ({ "@type": "Country", name: c.name })),
    },
  };
  if (projects.length) article.mentions = projects.map((p) => ({ "@type": "CreativeWork", "@id": p, url: p }));
  // Featured image first (Google uses it in results), then the in-body images.
  const images = (post.images?.items ?? [])
    .filter((i) => i.status === "ready" && i.src?.startsWith("https://"))
    .sort((a, b) => Number(b.role === "featured") - Number(a.role === "featured"))
    .slice(0, 6);
  if (images.length)
    article.image = images.map((i) => ({ "@type": "ImageObject", url: i.src, width: i.width, height: i.height, caption: i.alt, ...(i.credit && i.credit.source !== "Diagram" ? { creditText: `${i.credit.name} / ${i.credit.source}` } : {}) }));
  if (post.published_at) {
    article.datePublished = post.published_at;
    article.dateModified = post.published_at;
  }
  return { "@context": "https://schema.org", "@graph": [article] };
}

export function jsonLdScript(data: Record<string, unknown>): string {
  return `<script type="application/ld+json">\n${JSON.stringify(data, null, 2).replace(/</g, "\\u003c")}\n</script>`;
}
