import { connection } from "next/server";
import { prisma } from "@/lib/db";
import { report } from "@/lib/monitor";

// For a host's health check or uptime monitor: 200 when the app can reach the database, 503 when it can't.
// No session needed, and it says nothing beyond up or down.
export async function GET() {
  await connection(); // check at request time, never a cached answer
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    await Promise.race([
      prisma.$queryRaw`SELECT 1`,
      new Promise((_, reject) => {
        timer = setTimeout(() => reject(new Error("database timed out")), 3000);
      }),
    ]);
    return Response.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
  } catch (error) {
    void report("health check failed", error); // not awaited: the monitor's answer comes now, not after the alert
    return Response.json({ ok: false }, { status: 503, headers: { "Cache-Control": "no-store" } });
  } finally {
    clearTimeout(timer);
  }
}
