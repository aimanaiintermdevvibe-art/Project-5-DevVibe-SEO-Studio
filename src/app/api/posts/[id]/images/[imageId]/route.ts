import { getUser } from "@/lib/auth";
import { getPost } from "@/lib/posts";
import { allowedImageUrl } from "@/lib/images";

/** Downloads one of a post's images with its SEO file name, ready to upload to WordPress. */
export async function GET(_req: Request, ctx: RouteContext<"/api/posts/[id]/images/[imageId]">) {
  const user = await getUser();
  if (!user) return new Response("Sign in first.", { status: 401 });
  const { id, imageId } = await ctx.params;
  const post = await getPost(id);
  const img = post?.images?.items.find((i) => i.id === imageId);
  if (!img?.src) return new Response("Image not found.", { status: 404 });
  // Only our two free sources are fetched here (own images are downloaded from where they already are).
  if (!allowedImageUrl(img.src)) return Response.redirect(img.src, 302);
  const res = await fetch(img.src, { signal: AbortSignal.timeout(20000) });
  if (!res.ok) return new Response("Could not fetch the image.", { status: 502 });
  const type = (res.headers.get("content-type") ?? "image/jpeg").split(";")[0];
  const ext = type.includes("png") ? "png" : type.includes("webp") ? "webp" : "jpg";
  return new Response(res.body, {
    headers: {
      "Content-Type": type,
      "Content-Disposition": `attachment; filename="${img.filename.replace(/[^a-z0-9-]/g, "") || img.id}.${ext}"`,
      "Cache-Control": "private, max-age=3600",
    },
  });
}
