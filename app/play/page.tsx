"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { PROVIDERS, type Config } from "@/lib/config";
import { fetchJson } from "@/lib/fetch-json";
import type { MatchView } from "@/lib/matches";
import type { Action } from "@/lib/poker";
import { play } from "@/lib/sound";
import { spendCost, describeSpend } from "@/lib/usage";
import type { SettingsResponse } from "../api/settings/route";
import { SettingsModal, type KeyEdits } from "../settings";
import {
  ActionBar,
  HeaderButton,
  LogPanel,
  StandDialog,
  StatsPanel,
  TableHeader,
  TableView,
  useLeaveGuard,
  useMuted,
  useTableSounds,
  yourTurnLine,
} from "../table";
import { Icon } from "../ui";
import { useMatch } from "../use-match";

const IDLE_MS = 5 * 60_000; // while you play: no clicks/keys for this long = you're away, stop paying for AI turns
const YOUR_COLOR = "#e8c27a";

/**
 * The Bots table. The match runs on the server (`lib/matches.ts`): this page shows your view of it, sends your moves,
 * and keeps it moving with step requests while it is open. A reload or a reopened tab picks the same match up again.
 */
export default function PlayPage() {
  const router = useRouter();
  const [standing, setStanding] = useState(false); // the stand-up prompt is open
  const [cfg, setCfg] = useState<Config | null>(null);
  const [hints, setHints] = useState<Record<string, string>>({});
  const [now, setNow] = useState(0);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [showLog, setShowLog] = useState(false);
  const [showStats, setShowStats] = useState(false);
  const [muted, toggleMute] = useMuted();
  const [loadError, setLoadError] = useState("");
  const lastActive = useRef(0);

  // Before each new deal at a table you play at: away for IDLE_MS means pause, since every AI turn is a paid call.
  const idleCheck = (current: MatchView) => {
    const betweenHands = current.game.street === "done";
    const idle = Date.now() - lastActive.current > IDLE_MS;
    return current.canPause && betweenHands && idle ? `No activity for ${IDLE_MS / 60_000} minutes` : null;
  };
  const { view, turnAt, error, receive, command } = useMatch(idleCheck);

  useEffect(() => {
    Promise.all([fetchJson<SettingsResponse>("/api/settings"), fetchJson<MatchView>("/api/match")])
      .then(([{ config, keys }, match]) => {
        setCfg(config);
        setHints(keys);
        receive(match);
      })
      .catch((e) => setLoadError(`Could not load the table: ${e.message}`));
    // receive only sets state; this runs once, on load
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  // Seated at a match, you leave with the Stand button only.
  useLeaveGuard(!!view && !standing, () => setStanding(true));

  // Track activity for the idle check. Switching tabs or windows doesn't pause the game: it plays on in the background.
  useEffect(() => {
    lastActive.current = Date.now();
    const markActive = () => {
      lastActive.current = Date.now();
    };
    window.addEventListener("pointerdown", markActive);
    window.addEventListener("keydown", markActive);
    return () => {
      window.removeEventListener("pointerdown", markActive);
      window.removeEventListener("keydown", markActive);
    };
  }, []);

  const game = view?.game ?? null;
  const humanSeat = view?.humanSeat ?? -1;
  useTableSounds(game, humanSeat, muted); // no "your turn" chime when your agent is the one to act

  // A clock for the AI "thinking" seconds; runs only while someone is to act.
  const ticking = !!game && game.turn >= 0 && view?.paused === null;
  useEffect(() => {
    if (!ticking) {
      return;
    }
    const clock = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(clock);
  }, [ticking]);

  if (!cfg || !view || !game) {
    return <main className="grid min-h-dvh place-items-center px-4 text-center font-display text-2xl text-gold">{loadError || "Shuffling…"}</main>;
  }

  const newGame = async () => receive(await fetchJson<MatchView>("/api/match", { method: "POST" }));

  const save = async (config: Config, keys: KeyEdits) => {
    const res = await fetch("/api/settings", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ config, keys }),
    });
    const reply = await res.json();
    if (!res.ok) {
      throw new Error(reply.error ?? "Save failed");
    }
    setCfg(reply.config);
    setHints(reply.keys);
    setSettingsOpen(false);
    receive(await fetchJson<MatchView>("/api/match")); // a new game if the table's shape changed, else the same one with the new settings
  };

  /** Leave the table: the match ends and is forgotten, and you go home. */
  const standUp = async () => {
    await fetch("/api/match", { method: "DELETE" }).catch(() => {});
    router.push("/");
  };

  const humanAct = (action: Action) => command({ type: "move", action });
  const me = view.me; // your seat, whether you or your agent plays it
  const yourAgent = me >= 0 && view.seats[me].kind === "agent" ? view.seats[me] : null;
  const labels = game.players.map((player, seat) => (seat === humanSeat ? "You" : player.name));
  const colors = view.seats.map((seat, i) => (i === me ? YOUR_COLOR : PROVIDERS[seat.provider ?? "anthropic"].color));
  const paused = view.paused;
  const myTurn = humanSeat >= 0 && game.turn === humanSeat && game.street !== "done" && paused === null;
  const aiTurn = game.turn >= 0 && game.turn !== humanSeat && game.street !== "done";
  const thinkingSecs = Math.floor(Math.max(0, now - turnAt) / 1000);
  // speech bubbles: the last three things said this hand, one per seat
  const saidThisHand = view.log.filter((entry) => entry.hand === game.hand && entry.say).slice(-3);
  const bubbles = new Map(saidThisHand.map((entry) => [entry.seat, entry.say]));
  const gameOver = view.over;
  const mine = me >= 0 ? game.players[me] : null;
  const busted = humanSeat >= 0 && !!mine && mine.stack === 0 && (!mine.cards.length || game.street === "done");
  const winnerSeat = game.players.findIndex((player) => player.stack > 0); // -1 when nobody has chips
  const winnerLabel = labels[winnerSeat] ?? "Nobody";
  const spend = view.spend;
  const togglePause = () => command(paused === null ? { type: "pause", reason: "" } : { type: "resume" });
  const tick = () => {
    if (!muted) {
      play("tick");
    }
  };

  return (
    <main className="flex min-h-dvh flex-col">
      <TableHeader
        onHome={() => setStanding(true)}
        stack={mine ? mine.stack.toLocaleString() : "Spectating"}
        status={
          <>
            Hand #{game.hand} · Blinds {game.sb}/{game.bb}
            {yourAgent && <> · {yourAgent.name} plays for you</>}
            {spend.match.calls > 0 && <span title={`AI spend this match: ${describeSpend(spend.match)}`}> · AI {spendCost(spend.match)}</span>}
          </>
        }
      >
        <HeaderButton label={muted ? "Turn sound on" : "Mute sound"} icon={muted ? "muted" : "sound"} onClick={toggleMute} />
        <HeaderButton label="Who's up" icon="stats" onClick={() => setShowStats(!showStats)} pressed={showStats} />
        <a href="/history" target="_blank" rel="noopener" aria-label="Hand history (opens a new tab)" title="Hand history" className="header-btn">
          <Icon name="history" className="h-5 w-5" />
        </a>
        {view.canPause && <HeaderButton label={paused === null ? "Pause" : "Resume"} icon={paused === null ? "pause" : "play"} onClick={togglePause} />}
        <HeaderButton label="New game" icon="restart" onClick={newGame} />
        <HeaderButton label="Table settings" icon="sliders" onClick={() => setSettingsOpen(true)} />
        <HeaderButton label="Stand up and leave" icon="stand" onClick={() => setStanding(true)} />
      </TableHeader>

      {Object.keys(hints).length === 0 && (
        <button
          onClick={() => setSettingsOpen(true)}
          className="mx-auto mt-3 rounded-full bg-black/40 px-4 py-1.5 text-sm text-cream/80 ring-1 ring-gold/30 hover:text-cream"
        >
          No API keys saved yet, so house bots are playing. Add keys in <b>Settings → Agents &amp; Keys</b>.
        </button>
      )}
      {error && (
        <p role="alert" className="mx-auto mt-3 rounded-full bg-black/40 px-4 py-1.5 text-sm text-red-200 ring-1 ring-red-300/30">
          {error}
        </p>
      )}

      <section className="table-stage">
        <TableView
          game={game}
          me={me}
          labels={labels}
          colors={colors}
          reveal={view.rules.reveal}
          thinking={aiTurn && paused === null ? { seat: game.turn, secs: thinkingSecs } : undefined}
          timer={myTurn ? { id: `${game.hand}-${game.history.length}`, seat: humanSeat, limitMs: view.humanTurnMs, elapsedMs: view.turnElapsedMs } : null}
          bubbles={bubbles}
          paused={paused}
          onResume={() => command({ type: "resume" })}
        />
      </section>

      {(myTurn || busted) && (
        <div className="fixed bottom-3 right-3 z-30 flex flex-col items-end gap-3 sm:bottom-5 sm:right-6">
          {busted && (
            <button className="btn-gold anim-pop" onClick={() => command({ type: "rebuy" })}>
              REBUY {view.rules.stack.toLocaleString()}
            </button>
          )}
          {myTurn && <ActionBar game={game} deadline={turnAt + view.humanTurnMs} onAct={humanAct} onTick={tick} hotkeys={!settingsOpen && !standing} />}
        </div>
      )}

      {showStats && <StatsPanel game={game} labels={labels} />}
      <LogPanel
        entries={view.log}
        open={showLog}
        onToggle={() => setShowLog(!showLog)}
        hidden={myTurn}
        yourTurn={yourTurnLine(game, humanSeat)}
        spend={spend.match.calls > 0 ? spendCost(spend.match) : undefined}
      />

      {gameOver && (
        <div className="anim-fade fixed inset-0 z-40 grid place-items-center bg-black/60 p-4">
          <div className="anim-modal panel p-8 text-center sm:p-12">
            <h2 className="font-display text-5xl font-bold text-white">GAME OVER</h2>
            <p className="mt-3 text-xl">{winnerLabel} takes the table.</p>
            <button className="btn-gold mt-8" onClick={newGame}>
              NEW GAME
            </button>
          </div>
        </div>
      )}

      {standing && <StandDialog detail="This match ends for good and can't be resumed." onStand={standUp} onStay={() => setStanding(false)} />}

      {settingsOpen && <SettingsModal cfg={cfg} hints={hints} onSave={save} onClose={() => setSettingsOpen(false)} />}
    </main>
  );
}
