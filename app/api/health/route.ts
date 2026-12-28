import { connection } from "next/server";
import { prisma } from "@/lib/db";

// For a host's health check or uptime monitor: 200 when the app can reach the database, 503 when it can't.
// No session needed, and it says nothing beyond up or down.
export async function GET() {
  await connection(); // check at request time, never a cached answer
  try {
    await Promise.race([
      prisma.$queryRaw`SELECT 1`,
      new Promise((_, reject) => setTimeout(() => reject(new Error("database timed out")), 3000)),
    ]);
    return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    console.error("Health check failed:", error);
    return Response.json({ ok: false }, { status: 503, headers: { "Cache-Control": "no-store" } });
  }
}
