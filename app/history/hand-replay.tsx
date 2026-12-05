"use client";

// A saved hand played back one step at a time: the board, the pot and every seat after each blind, action and street.
import { useEffect, useMemo, useState } from "react";
import type { HandRecord } from "@/lib/poker";
import { replaySteps, type ReplayStep } from "@/lib/replay";
import { Card, Icon, netColor } from "../ui";

const AUTOPLAY_MS = 1200;

/** Hands come back from the database as saved by the page, so a malformed one shows no replay instead of breaking the page. */
function safeSteps(hand: HandRecord): ReplayStep[] | null {
  try {
    return replaySteps(hand);
  } catch {
    return null;
  }
}

export function HandReplay({ hand }: { hand: HandRecord }) {
  const steps = useMemo(() => safeSteps(hand), [hand]);
  const [index, setIndex] = useState(0);
  const [playing, setPlaying] = useState(false);
  const last = (steps?.length ?? 1) - 1;

  const running = playing && index < last; // playing stops by itself at the last step

  useEffect(() => {
    if (!running) {
      return;
    }
    const timer = setTimeout(() => setIndex((current) => Math.min(last, current + 1)), AUTOPLAY_MS);
    return () => clearTimeout(timer);
  }, [running, index, last]);

  if (!steps) {
    return <p className="text-sm text-cream/50">No replay for this hand: it was saved before replays existed. The action log is below.</p>;
  }
  const step = steps[index];
  const go = (to: number) => {
    setPlaying(false);
    setIndex(Math.max(0, Math.min(last, to)));
  };
  const togglePlay = () => {
    if (index >= last) {
      setIndex(0); // from the end, play starts over
    }
    setPlaying(!running);
  };

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-3 rounded-xl bg-emerald-950/60 px-3 py-3 ring-1 ring-gold/15">
        <span className="w-16 font-display text-xs uppercase tracking-wider text-gold">{step.street}</span>
        <span className="flex min-h-8 gap-1">
          {step.board.length ? step.board.map((card) => <Card key={card} card={card} size="xs" />) : <span className="self-center text-xs text-cream/40">no cards yet</span>}
        </span>
        {step.pot > 0 && <span className="text-sm text-cream/80">Pot {step.pot.toLocaleString("en")}</span>}
      </div>

      <p className="text-sm" aria-live="polite">
        <span className="font-semibold text-white">{step.caption}</span>
        {step.reason && <span className="mt-1 block italic text-cream/70">&ldquo;{step.reason}&rdquo;</span>}
      </p>

      <ul className="grid gap-2 sm:grid-cols-2">
        {step.seats.map((seat, k) => (
          <li
            key={seat.name}
            className={`flex items-center gap-2 rounded-lg px-2 py-1.5 text-sm ring-1 ${k === step.actor ? "bg-gold/15 ring-gold/60" : "bg-black/30 ring-white/5"} ${seat.folded ? "opacity-45" : ""}`}
          >
            <span className="flex gap-0.5">
              {seat.cards.map((card, c) => (
                <Card key={c} card={card} size="xs" />
              ))}
            </span>
            <span className="min-w-0 flex-1">
              <span className="block truncate">
                {seat.name}
                {seat.you && <span className="text-gold"> (you)</span>}
              </span>
              <span className="block text-xs text-cream/60 tabular-nums">
                {seat.stack.toLocaleString("en")}
                {seat.last && ` · ${seat.last}`}
                {seat.bet > 0 && ` ${seat.bet.toLocaleString("en")}`}
              </span>
            </span>
            {seat.won !== undefined && <span className={`font-display text-sm ${netColor(seat.won)}`}>+{seat.won.toLocaleString("en")}</span>}
          </li>
        ))}
      </ul>

      <div className="flex items-center gap-2">
        <button type="button" className="rounded-lg px-2 py-1 text-sm ring-1 ring-gold/30 hover:bg-gold/10 disabled:opacity-40" onClick={() => go(index - 1)} disabled={index === 0}>
          ‹ Back
        </button>
        <button type="button" aria-label={running ? "Pause" : "Play"} className="rounded-lg p-1.5 ring-1 ring-gold/30 hover:bg-gold/10" onClick={togglePlay}>
          <Icon name={running ? "pause" : "play"} className="h-4 w-4" />
        </button>
        <button type="button" className="rounded-lg px-2 py-1 text-sm ring-1 ring-gold/30 hover:bg-gold/10 disabled:opacity-40" onClick={() => go(index + 1)} disabled={index === last}>
          Next ›
        </button>
        <input
          type="range"
          aria-label="Step"
          min={0}
          max={last}
          value={index}
          onChange={(event) => go(Number(event.target.value))}
          className="flex-1 accent-[#e8c27a]"
        />
        <span className="w-14 text-right text-xs text-cream/50 tabular-nums">
          {index + 1}/{steps.length}
        </span>
      </div>
    </div>
  );
}
