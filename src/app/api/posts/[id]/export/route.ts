import { getUser } from "@/lib/auth";
import { getPost } from "@/lib/posts";
import { getCompany, readiness } from "@/lib/settings";
import { mdToHtml, tagContactLinks } from "@/lib/markdown";
import { buildJsonLd, jsonLdScript } from "@/lib/jsonld";
import { schemaRefs } from "@/lib/seofile";

/** Downloads an approved post as an HTML file ready to paste into WordPress. */
export async function GET(_req: Request, ctx: RouteContext<"/api/posts/[id]/export">) {
  const user = await getUser();
  if (!user) return new Response("Sign in first.", { status: 401 });
  const { id } = await ctx.params;
  const post = await getPost(id);
  if (!post) return new Response("Not found.", { status: 404 });
  if (post.status !== "approved" && post.status !== "published") return new Response("Only approved posts can be exported.", { status: 403 });
  const company = await getCompany();
  if (!readiness(company).ready) return new Response("Publishing is blocked until the company details are filled in Settings.", { status: 403 });
  const jsonld = jsonLdScript(
    buildJsonLd(post, { authorName: post.review?.submitted_by ?? "DevVibe Team", refs: schemaRefs(company.oldSchema), budgetRange: post.budget_range ?? post.brief?.budget_range }),
  );
  const md = tagContactLinks(post.draft_md ?? "", post.slug ?? "", [company.contactUrl, company.bookingUrl]);
  const esc = (t = "") => t.replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]!);
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<title>${esc(post.meta_title ?? post.title)}</title>
<meta name="description" content="${esc(post.meta_description)}">
<!-- Slug: ${esc(post.slug)} | Primary keyword: ${esc(post.primary_keyword)}${post.refresh_of ? ` | Refresh of: ${esc(post.refresh_of)}` : ""} -->
${jsonld}
</head>
<body>
<h1>${esc(post.title)}</h1>
${mdToHtml(md, { markers: "strip" })}
</body>
</html>`;
  return new Response(html, {
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Disposition": `attachment; filename="${(post.slug || "post").replace(/[^a-z0-9-]/g, "")}.html"`,
    },
  });
}
