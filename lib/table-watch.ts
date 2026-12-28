// Server-only: one watcher per open friend table in this process, shared by every player's live connection
// (app/api/tables/[code]/events). Each second it checks the table's version (a tiny query) and reads the whole row
// only when it changed; writes in this process wake it at once. It also runs the table's timers (turn timeouts, the
// next deal) when they are due, which the players' once-a-second reads used to do.
import { prisma } from "./db";
import { onTableChanged } from "./table-events";
import { runTimers, type TableData } from "./table-rules";
import { tickTable } from "./tables";

const CHECK_MS = 1000;

/** Called with the table each second (players' views also change with time: clocks, chat bubbles), or null once it's gone. */
export type TableListener = (table: TableData | null) => void;

type Watcher = { listeners: Set<TableListener>; version: number; table: TableData | null; dirty: boolean; busy: boolean; timer: ReturnType<typeof setInterval> };

const globalForWatch = globalThis as unknown as { tableWatchers?: Map<string, Watcher>; tableWatchUnhook?: () => void };
const watchers = (globalForWatch.tableWatchers ??= new Map());
globalForWatch.tableWatchUnhook ??= onTableChanged((code) => {
  const watcher = watchers.get(code);
  if (watcher) {
    watcher.dirty = true;
    void check(code, watcher);
  }
});

async function check(code: string, watcher: Watcher) {
  if (watcher.busy) {
    return; // a write during this check keeps `dirty` set, or changes the version, so the next one reads it
  }
  watcher.busy = true;
  const reread = watcher.dirty || !watcher.table;
  watcher.dirty = false;
  try {
    const row = await prisma.table.findUnique({ where: { code }, select: { version: true } });
    if (!row) {
      watcher.table = null;
    } else if (reread || row.version !== watcher.version) {
      const full = await prisma.table.findUnique({ where: { code } });
      watcher.table = (full?.data as unknown as TableData | undefined) ?? null;
      watcher.version = full?.version ?? -1;
    }
    const now = Date.now();
    if (watcher.table && runTimers(structuredClone(watcher.table), now)) {
      await tickTable(code); // the write wakes this watcher again with the new table
    }
    for (const listener of watcher.listeners) {
      listener(watcher.table);
    }
  } catch (error) {
    console.error(`table watch ${code} failed:`, error); // the next second tries again
  } finally {
    watcher.busy = false;
  }
}

/** Follow a table: `listener` gets it now and every second. Returns the function that stops following. */
export function watchTable(code: string, listener: TableListener): () => void {
  let watcher = watchers.get(code);
  if (!watcher) {
    const created: Watcher = { listeners: new Set(), version: -1, table: null, dirty: true, busy: false, timer: setInterval(() => void check(code, created), CHECK_MS) };
    watcher = created;
    watchers.set(code, created);
  }
  watcher.listeners.add(listener);
  void check(code, watcher);
  const current = watcher;
  return () => {
    current.listeners.delete(listener);
    if (!current.listeners.size) {
      clearInterval(current.timer);
      watchers.delete(code);
    }
  };
}
