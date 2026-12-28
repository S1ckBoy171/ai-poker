"use client";

import { useEffect, useEffectEvent, useRef, useState } from "react";
import { fetchJson } from "@/lib/fetch-json";
import type { MatchCommand, MatchView } from "@/lib/matches";

const RETRY_MS = 2000; // after a failed step (server restarting, network blip)
const HUMAN_CLOCK_GRACE_MS = 300; // ask the server to play your timed-out turn just after its own clock runs out

const isHumanTurn = (view: MatchView) => view.humanSeat >= 0 && view.game.turn === view.humanSeat && view.game.street !== "done";

/** True while the match moves on its own: running, not paused, and nobody's turn waits on you. */
const movesOnItsOwn = (view: MatchView | null) => !!view && view.status === "running" && view.paused === null && !view.over && !isHumanTurn(view);

/**
 * A server-run match, from the browser: the latest view, and the loop that moves it forward. The loop chains one
 * step request straight after the other, with no timer in between, so it keeps going in a background tab (browsers
 * slow down timers there); the server itself waits out the pause between hands. `beforeStep` may pause the match
 * instead of stepping (the Bots table's idle check): return a reason to pause with.
 */
export function useMatch(beforeStep?: (view: MatchView) => string | null) {
  const [view, setView] = useState<MatchView | null>(null);
  const [turnAt, setTurnAt] = useState(0); // when the current turn started, on this browser's clock
  const [error, setError] = useState("");
  const latest = useRef<MatchView | null>(null);

  const receive = (next: MatchView) => {
    latest.current = next;
    setView(next);
    setTurnAt(Date.now() - next.turnElapsedMs);
    setError("");
  };

  const command = async (cmd: MatchCommand) => {
    const id = latest.current?.id;
    if (!id) {
      return;
    }
    try {
      receive(await fetchJson<MatchView>(`/api/matches/${id}`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(cmd) }));
    } catch (e) {
      setError((e as Error).message);
    }
  };

  const step = useEffectEvent(async (id: string, signal?: AbortSignal) => receive(await fetchJson<MatchView>(`/api/matches/${id}/step`, { method: "POST", signal })));

  const pauseReason = useEffectEvent((current: MatchView) => beforeStep?.(current) ?? null);
  const pauseFromLoop = useEffectEvent((reason: string) => command({ type: "pause", reason }));

  const id = view?.id;
  const looping = movesOnItsOwn(view);
  useEffect(() => {
    if (!looping || !id) {
      return;
    }
    const controller = new AbortController();
    (async () => {
      while (!controller.signal.aborted && movesOnItsOwn(latest.current)) {
        const reason = latest.current ? pauseReason(latest.current) : null;
        if (reason) {
          await pauseFromLoop(reason);
          return;
        }
        try {
          await step(id, controller.signal);
        } catch (e) {
          if (controller.signal.aborted) {
            return;
          }
          setError((e as Error).message);
          await new Promise((resolve) => setTimeout(resolve, RETRY_MS));
        }
      }
    })();
    return () => controller.abort(); // paused, stopped or left: a model call in flight is cancelled
  }, [looping, id]);

  // Your clock: when it runs out, the server checks (or folds) for you and pauses the match.
  const yourTurn = !!view && isHumanTurn(view) && view.paused === null && view.status === "running";
  useEffect(() => {
    if (!yourTurn || !id || !latest.current) {
      return;
    }
    const timer = setTimeout(() => step(id).catch(() => {}), turnAt + latest.current.humanTurnMs + HUMAN_CLOCK_GRACE_MS - Date.now());
    return () => clearTimeout(timer);
  }, [yourTurn, id, turnAt]);

  return { view, turnAt, error, receive, command, setError };
}
