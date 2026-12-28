import { requireUser } from "@/lib/guard";
import { createTable, errorResponse } from "@/lib/tables";
import { rateLimit } from "@/lib/rate-limit";

/** Body: { name, stack?, bb?, avatar? } -> { code }. The creator is the host, in seat 1. Accounts only: guests can join, not host. */
export async function POST(req: Request) {
  const userId = await requireUser(req);
  if (userId instanceof Response) {
    return userId;
  }
  const limited = await rateLimit(userId, "newTable");
  if (limited) {
    return limited;
  }
  const body = (await req.json().catch(() => ({}))) as { name?: unknown; stack?: unknown; bb?: unknown; avatar?: unknown };
  try {
    return Response.json(await createTable(userId, body.name, body.stack, body.bb, body.avatar));
  } catch (e) {
    return errorResponse(e);
  }
}
