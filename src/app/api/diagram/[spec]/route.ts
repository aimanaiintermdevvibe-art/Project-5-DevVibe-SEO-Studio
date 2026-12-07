import { decodeSpec, renderDiagram } from "@/lib/diagram";

/**
 * A blog diagram as SVG, drawn from the spec in the URL (see lib/diagram.ts). Public and cacheable:
 * the spec only holds short labels, which are escaped before drawing.
 */
export async function GET(_req: Request, ctx: RouteContext<"/api/diagram/[spec]">) {
  const { spec } = await ctx.params;
  const parsed = decodeSpec(spec.replace(/\.svg$/, ""));
  if (!parsed) return new Response("Invalid diagram.", { status: 400 });
  return new Response(renderDiagram(parsed).svg, {
    headers: {
      "Content-Type": "image/svg+xml; charset=utf-8",
      "Cache-Control": "public, max-age=31536000, immutable",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'",
    },
  });
}
