// Server-only: "this table just changed", within one server process. lib/tables.ts emits after every write, and
// lib/table-watch.ts listens, so players connected to this process see a move at once. Other processes find the
// change on their next version check.
import { EventEmitter } from "node:events";

const globalForEvents = globalThis as unknown as { tableEvents?: EventEmitter };
const events = (globalForEvents.tableEvents ??= new EventEmitter().setMaxListeners(0));

export const tableChanged = (code: string) => events.emit("changed", code);
export function onTableChanged(listener: (code: string) => void): () => void {
  events.on("changed", listener);
  return () => events.off("changed", listener);
}
