"use client";

import { useParams, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { PROVIDERS } from "@/lib/config";
import { fetchJson } from "@/lib/fetch-json";
import type { MatchView, SeatResult } from "@/lib/matches";
import { describeSpend, spendCost } from "@/lib/usage";
import { HeaderButton, LogPanel, StatsPanel, TableHeader, TableView, useMuted, useTableSounds } from "../../table";
import { Icon } from "../../ui";
import { useMatch } from "../../use-match";

/**
 * Watch an agent vs agent tournament. The match runs on the server; this page keeps it moving while it is open (a
 * closed page leaves it waiting, so nothing is spent), and there is no pause: Stop ends it for good.
 */
export function TournamentWatch() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const { view, turnAt, error, receive, command } = useMatch();
  const [loadError, setLoadError] = useState("");
  const [now, setNow] = useState(0);
  const [showLog, setShowLog] = useState(true);
  const [showStats, setShowStats] = useState(false);
  const [confirmStop, setConfirmStop] = useState(false);
  const [rematchError, setRematchError] = useState("");
  const [muted, toggleMute] = useMuted();

  useEffect(() => {
    fetchJson<MatchView>(`/api/matches/${encodeURIComponent(id)}`)
      .then(receive)
      .catch((e) => setLoadError(e.message));
    // receive only sets state; this runs once per match
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [id]);

  const game = view?.game ?? null;
  useTableSounds(game, -1, muted);

  const ticking = !!game && game.turn >= 0 && view?.status === "running";
  useEffect(() => {
    if (!ticking) {
      return;
    }
    const clock = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(clock);
  }, [ticking]);

  if (!view || !game) {
    return <main className="grid min-h-dvh place-items-center px-4 text-center font-display text-2xl text-gold">{loadError || "Shuffling…"}</main>;
  }

  const labels = game.players.map((player) => player.name);
  const colors = view.seats.map((seat) => PROVIDERS[seat.provider ?? "anthropic"].color);
  const running = view.status === "running" && !view.over;
  const aiTurn = running && game.turn >= 0 && game.street !== "done";
  const saidThisHand = view.log.filter((entry) => entry.hand === game.hand && entry.say).slice(-3);
  const bubbles = new Map(saidThisHand.map((entry) => [entry.seat, entry.say]));
  const spend = view.spend.match;

  const rematch = async () => {
    try {
      const next = await fetchJson<MatchView>("/api/matches", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ rematch: view.id }) });
      router.push(`/tournament/${next.id}`);
    } catch (e) {
      setRematchError((e as Error).message);
    }
  };

  return (
    <main className="flex min-h-dvh flex-col">
      <TableHeader
        onHome={() => router.push("/")}
        stack="Tournament"
        status={
          <>
            Hand #{game.hand}
            {view.rules.handCap > 0 && ` of ${view.rules.handCap}`} · Blinds {game.sb}/{game.bb}
            {spend.calls > 0 && <span title={`AI spend this match: ${describeSpend(spend)}`}> · AI {spendCost(spend)}</span>}
          </>
        }
      >
        <HeaderButton label={muted ? "Turn sound on" : "Mute sound"} icon={muted ? "muted" : "sound"} onClick={toggleMute} />
        <HeaderButton label="Who's up" icon="stats" onClick={() => setShowStats(!showStats)} pressed={showStats} />
        <a href="/history" target="_blank" rel="noopener" aria-label="Hand history (opens a new tab)" title="Hand history" className="header-btn">
          <Icon name="history" className="h-5 w-5" />
        </a>
        {running && <HeaderButton label="Stop match" icon="stand" onClick={() => setConfirmStop(true)} />}
      </TableHeader>

      {running && <p className="mx-auto mt-3 text-sm text-cream/60">The match plays on while this page is open. Close it and the match waits; nothing is spent.</p>}
      {error && (
        <p role="alert" className="mx-auto mt-3 rounded-full bg-black/40 px-4 py-1.5 text-sm text-red-200 ring-1 ring-red-300/30">
          {error}
        </p>
      )}

      <section className="table-stage">
        <TableView
          game={game}
          me={-1}
          labels={labels}
          colors={colors}
          reveal={view.rules.reveal}
          thinking={aiTurn ? { seat: game.turn, secs: Math.floor(Math.max(0, now - turnAt) / 1000) } : undefined}
          bubbles={bubbles}
        />
      </section>

      {showStats && <StatsPanel game={game} labels={labels} />}
      <LogPanel entries={view.log} open={showLog} onToggle={() => setShowLog(!showLog)} spend={spend.calls > 0 ? spendCost(spend) : undefined} />

      {!running && (
        <div className="anim-fade fixed inset-0 z-40 grid place-items-center overflow-y-auto bg-black/60 p-4">
          <div className="anim-modal panel w-full max-w-4xl p-6 sm:p-10">
            <h2 className="text-center font-display text-4xl font-bold text-white">{view.status === "stopped" ? "MATCH STOPPED" : "FINAL STANDINGS"}</h2>
            <p className="mt-2 text-center text-cream/70">{standingsLine(view)}</p>
            <Results rows={view.results} />
            {rematchError && (
              <p role="alert" className="mt-4 text-center text-sm text-red-200">
                {rematchError}
              </p>
            )}
            <div className="mt-6 flex justify-center gap-3">
              <button className="rounded-full px-5 py-2 ring-1 ring-gold/40 hover:bg-black/30" onClick={() => router.push("/")}>
                HOME
              </button>
              <button className="btn-gold" onClick={rematch}>
                REMATCH
              </button>
            </div>
          </div>
        </div>
      )}

      {confirmStop && (
        <div className="anim-fade fixed inset-0 z-50 grid place-items-center bg-black/60 p-4" onClick={() => setConfirmStop(false)}>
          <div role="dialog" aria-modal aria-labelledby="stop-title" className="anim-modal panel max-w-md p-8 text-center" onClick={(e) => e.stopPropagation()}>
            <h2 id="stop-title" className="font-display text-3xl font-bold text-white">
              STOP THE MATCH?
            </h2>
            <p className="mt-3 text-cream/80">It ends for good, with the standings as they are now. To only take a break, close the page instead.</p>
            <div className="mt-6 flex justify-center gap-3">
              <button autoFocus className="rounded-full px-5 py-2 ring-1 ring-gold/40 hover:bg-black/30" onClick={() => setConfirmStop(false)}>
                KEEP PLAYING
              </button>
              <button
                className="btn-gold"
                onClick={() => {
                  setConfirmStop(false);
                  command({ type: "stop" });
                }}
              >
                STOP
              </button>
            </div>
          </div>
        </div>
      )}
    </main>
  );
}

/** Who won, or who led when the match was stopped or hit its hand cap. */
function standingsLine(view: MatchView): string {
  const leader = view.results[0]?.name ?? "Nobody";
  const hands = `${view.game.hand} hand${view.game.hand === 1 ? "" : "s"}`;
  if (view.status === "stopped") {
    return `Stopped after ${hands}, with ${leader} in the lead.`;
  }
  const playersLeft = view.game.players.filter((player) => player.stack > 0).length;
  return playersLeft > 1 ? `${leader} has the most chips when the ${hands} limit is reached.` : `${leader} takes every chip in ${hands}.`;
}

const seconds = (ms: number) => `${(ms / 1000).toFixed(1)} s`;

/** The standings: place, chips, hands won, and how each seat's AI behaved (calls, rejected answers, timeouts, think time, spend). */
function Results({ rows }: { rows: SeatResult[] }) {
  return (
    <div className="mt-6 overflow-x-auto">
      <table className="w-full min-w-[40rem] text-sm">
        <thead>
          <tr className="text-left text-xs uppercase tracking-wider text-cream/50">
            <th className="pb-2 font-normal">Place</th>
            <th className="pb-2 font-normal">Player</th>
            <th className="pb-2 text-right font-normal">Chips</th>
            <th className="pb-2 text-right font-normal">Hands won</th>
            <th className="pb-2 text-right font-normal">Model calls</th>
            <th className="pb-2 text-right font-normal">Rejected</th>
            <th className="pb-2 text-right font-normal">Timeouts</th>
            <th className="pb-2 text-right font-normal">Avg think</th>
            <th className="pb-2 text-right font-normal">AI spend</th>
          </tr>
        </thead>
        <tbody>
          {rows.map((row) => (
            <tr key={row.seat} className="border-t border-gold/10">
              <td className="py-2 font-display text-gold">{row.place}</td>
              <td className="py-2">
                {row.name}
                {row.model && <span className="block text-xs text-cream/50">{row.model}</span>}
              </td>
              <td className="py-2 text-right">{row.chips.toLocaleString()}</td>
              <td className="py-2 text-right">
                {row.won} / {row.hands}
              </td>
              <td className="py-2 text-right">{row.tally.calls}</td>
              <td className="py-2 text-right">{row.tally.rejected}</td>
              <td className="py-2 text-right">{row.tally.timeouts}</td>
              <td className="py-2 text-right">{row.tally.turns ? seconds(row.tally.thinkMs / row.tally.turns) : "–"}</td>
              <td className="py-2 text-right">{row.tally.spend.calls ? spendCost(row.tally.spend) : "–"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
