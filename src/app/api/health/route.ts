import { connection } from "next/server";

/** Health check for the host (Render). */
export async function GET() {
  await connection();
  return Response.json({ ok: true, at: new Date().toISOString() });
}
