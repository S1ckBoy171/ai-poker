import { requirePlayer } from "@/lib/guard";
import { watchTable } from "@/lib/table-watch";
import { errorResponse, readTable, tableViewFor, type TableView } from "@/lib/tables";

const STREAM_MS = 5 * 60_000; // then the browser reconnects, which checks the session again
const HEARTBEAT_MS = 15_000; // keeps proxies from closing a quiet stream

// What a view looks like apart from the clock, which the browser runs itself; a view is only sent when this changes.
const sameAsLast = (view: TableView) => JSON.stringify({ ...view, turnMsLeft: undefined });

/**
 * The table as you see it, pushed as server-sent events: one `data:` line with the whole view each time it changes.
 * Replaces polling GET /api/tables/[code] every second. The first view is read like a GET (it counts as a visit).
 */
export async function GET(req: Request, ctx: RouteContext<"/api/tables/[code]/events">) {
  const userId = await requirePlayer(req);
  if (userId instanceof Response) {
    return userId;
  }
  const { code } = await ctx.params;
  let first: TableView;
  try {
    first = await readTable(code, userId);
  } catch (e) {
    return errorResponse(e);
  }

  const encoder = new TextEncoder();
  let stop = () => {};
  const stream = new ReadableStream<Uint8Array>({
    start(controller) {
      let last = "";
      let closed = false;
      const write = (text: string) => {
        if (!closed) {
          controller.enqueue(encoder.encode(text));
        }
      };
      const send = (view: TableView) => {
        const key = sameAsLast(view);
        if (key !== last) {
          last = key;
          write(`data: ${JSON.stringify(view)}\n\n`);
        }
      };
      write("retry: 1000\n\n");
      send(first);

      let lastSeenWrite = Date.now();
      const unwatch = watchTable(code, (table) => {
        if (!table) {
          write(`event: gone\ndata: ${JSON.stringify({ error: "No table with that code." })}\n\n`);
          stop();
          return;
        }
        // Before the first deal, visits are written down every few seconds (who hosts depends on them).
        if (!table.game && Date.now() - lastSeenWrite >= 5000) {
          lastSeenWrite = Date.now();
          readTable(code, userId).catch(() => {});
        }
        send(tableViewFor(code, table, userId));
      });
      const heartbeat = setInterval(() => write(": ping\n\n"), HEARTBEAT_MS);
      const end = setTimeout(() => stop(), STREAM_MS);
      stop = () => {
        if (closed) {
          return;
        }
        closed = true;
        unwatch();
        clearInterval(heartbeat);
        clearTimeout(end);
        controller.close();
      };
      req.signal.addEventListener("abort", () => stop());
    },
    cancel() {
      stop();
    },
  });

  return new Response(stream, {
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      Connection: "keep-alive",
      "X-Accel-Buffering": "no", // nginx: don't hold the events back
    },
  });
}
