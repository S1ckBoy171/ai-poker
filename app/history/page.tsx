import type { Metadata } from "next";
import Link from "next/link";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { Suspense } from "react";
import { auth } from "@/lib/auth";
import { recentHands } from "@/lib/db";
import { playerStats, type PlayerStats } from "@/lib/hand-stats";
import type { HandRecord } from "@/lib/poker";
import { describeSpend, spendCost, sumSpend, type Spend } from "@/lib/usage";
import { Card, netColor } from "../ui";
import { HandReplay } from "./hand-replay";

const HANDS_SHOWN = 200;
const HANDS_IN_STATS = 2000;

export const metadata: Metadata = { title: "Hand history · Agent Hold'em" };

const gameStart = (date: Date) => date.toLocaleString("en", { dateStyle: "medium", timeStyle: "short" });

export default function HistoryPage() {
  return (
    <main className="mx-auto max-w-4xl px-4 py-8 sm:py-12">
      <header className="mb-8 flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="font-display text-4xl font-bold tracking-wide text-white sm:text-5xl">HAND HISTORY</h1>
          <p className="mt-1 text-sm text-cream/70">Your stats, then your last {HANDS_SHOWN} hands at bot matches and friend tables, newest first. Your game keeps running in the table tab.</p>
        </div>
        <Link href="/play" className="btn-gold">
          TABLE
        </Link>
      </header>
      <Suspense fallback={<p className="text-cream/70">Loading hands…</p>}>
        <Hands />
      </Suspense>
    </main>
  );
}

async function Hands() {
  await connection(); // read the DB on every request
  const session = await auth.api.getSession({ headers: await headers() });
  if (!session) {
    redirect("/login?next=/history");
  }
  if (session.user.isAnonymous) {
    redirect("/"); // guests only play at friend tables
  }
  const rows = await recentHands(session.user.id, HANDS_IN_STATS); // only this account's games
  if (!rows.length) {
    return <p className="text-cream/70">No hands played yet. Finished hands show up here.</p>;
  }
  const games = Map.groupBy(rows.slice(0, HANDS_SHOWN), (row) => row.gameId);

  return (
    <>
      <StatsTable stats={playerStats(rows.map((row) => row.hand))} hands={rows.length} />
      {[...games.values()].map((hands) => {
        const firstHand = hands[hands.length - 1]; // newest first, so the game's first hand is last
        const kind = { friends: "FRIEND TABLE", tournament: "TOURNAMENT", bots: "BOT MATCH" }[firstHand.hand.table ?? "bots"];
        const spends = hands.flatMap(({ hand }) => (hand.spend?.calls ? [hand.spend] : []));
        const gameSpend = spends.length ? sumSpend(spends) : null;
        return (
          <section key={hands[0].gameId} className="mb-10">
            <h2 className="mb-3 flex flex-wrap items-baseline gap-x-3 font-display text-lg tracking-wider text-gold">
              {kind} · {gameStart(firstHand.at).toUpperCase()}
              {gameSpend && <SpendNote spend={gameSpend} label="AI spend in these hands" />}
            </h2>
            <div className="space-y-2">
              {hands.map(({ hand, at }) => (
                <HandDetails key={hand.number} hand={hand} at={at} />
              ))}
            </div>
          </section>
        );
      })}
    </>
  );
}

const percent = (part: number, whole: number) => `${Math.round((part / whole) * 100)}%`;

/** VPIP, pots won and chips won for you, each bot model, and each friend, over your recent hands. */
function StatsTable({ stats, hands }: { stats: PlayerStats[]; hands: number }) {
  return (
    <section className="mb-10 overflow-x-auto rounded-2xl bg-black/35 p-4 ring-1 ring-gold/20" aria-label="Stats">
      <h2 className="mb-3 font-display text-lg tracking-wider text-gold">STATS · LAST {hands.toLocaleString("en")} {hands === 1 ? "HAND" : "HANDS"}</h2>
      <table className="w-full min-w-[32rem] text-sm">
        <thead>
          <tr className="text-left text-xs uppercase tracking-wider text-cream/50">
            <th className="pb-2 font-normal">Player</th>
            <th className="pb-2 text-right font-normal">Hands</th>
            <th className="pb-2 text-right font-normal" title="Voluntarily put chips in preflop: called, bet or raised (blinds don't count)">
              VPIP
            </th>
            <th className="pb-2 text-right font-normal" title="Hands where they won some or all of the pot">
              Won
            </th>
            <th className="pb-2 text-right font-normal">Net chips</th>
            <th className="pb-2 text-right font-normal" title="Net big blinds won per 100 hands">
              BB/100
            </th>
          </tr>
        </thead>
        <tbody>
          {stats.map((row) => (
            <tr key={row.key} className="border-t border-white/5">
              <td className="py-1.5">
                {row.label}
                {row.kind === "player" && <span className="text-cream/40"> · player</span>}
              </td>
              <td className="py-1.5 text-right tabular-nums">{row.hands.toLocaleString("en")}</td>
              <td className="py-1.5 text-right tabular-nums">{percent(row.vpip, row.hands)}</td>
              <td className="py-1.5 text-right tabular-nums">{percent(row.won, row.hands)}</td>
              <td className={`py-1.5 text-right font-display tabular-nums ${netColor(row.net)}`}>
                {row.net > 0 ? "+" : ""}
                {row.net.toLocaleString("en")}
              </td>
              <td className="py-1.5 text-right tabular-nums">{row.bbPer100 === undefined ? "-" : row.bbPer100.toFixed(1)}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-2 text-xs text-cream/50">
        Bots are grouped by model. VPIP = how often they chose to put chips in before the flop. Won = how often they took some or all of the pot.
      </p>
    </section>
  );
}

/** "AI ~$0.04", with tokens and any unpriced calls in the tooltip. */
function SpendNote({ spend, label }: { spend: Spend; label: string }) {
  return (
    <span className="font-sans text-xs tracking-normal text-cream/55" title={`${label}: ${describeSpend(spend)}`}>
      AI {spendCost(spend)}
    </span>
  );
}

/** One hand: board and result in the summary; who held what, their net, and the action log (with the AIs' reasons) when opened. */
function HandDetails({ hand, at }: { hand: HandRecord; at: Date }) {
  const isWinningCard = (card: string) => hand.winners.some((winner) => winner.cards.includes(card));
  const result = hand.winners
    .map((winner) => {
      const withHand = winner.hand ? ` · ${winner.hand}` : "";
      return `${winner.name} won ${winner.amount.toLocaleString()}${withHand}`;
    })
    .join(", ");

  const reasonByLine = new Map((hand.reasons ?? []).map((reason) => [reason.line, reason.why]));

  return (
    <details className="anim-rise group rounded-2xl bg-black/35 ring-1 ring-gold/20 open:bg-black/45">
      <summary className="flex cursor-pointer list-none flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3">
        <span className="w-24 font-display text-lg">Hand #{hand.number}</span>
        <span className="flex gap-1">
          {hand.board.length ? (
            hand.board.map((card) => <Card key={card} card={card} size="xs" win={isWinningCard(card)} />)
          ) : (
            <span className="text-sm text-cream/50">no flop</span>
          )}
        </span>
        <span className="flex-1 text-sm">{result}</span>
        {hand.spend?.calls ? <SpendNote spend={hand.spend} label="AI spend this hand" /> : null}
        <span className="text-xs text-cream/50">{at.toLocaleTimeString("en", { timeStyle: "short" })}</span>
      </summary>
      <div className="grid gap-5 border-t border-gold/15 px-4 py-4 md:grid-cols-[1fr_1.3fr]">
        <table className="h-fit w-full text-sm">
          <thead>
            <tr className="text-left text-xs uppercase tracking-wider text-cream/50">
              <th className="pb-2 font-normal">Player</th>
              <th className="pb-2 font-normal">Cards</th>
              <th className="pb-2 text-right font-normal">Net</th>
            </tr>
          </thead>
          <tbody>
            {hand.players.map((player) => (
              <tr key={player.name} className="border-t border-white/5">
                <td className="py-1.5">{player.name}</td>
                <td className="py-1.5">
                  <span className="flex gap-1">
                    {player.cards.length ? player.cards.map((card) => <Card key={card} card={card} size="xs" />) : <span className="text-cream/40">-</span>}
                  </span>
                </td>
                <td className={`py-1.5 text-right font-display ${netColor(player.delta)}`}>
                  {player.delta > 0 ? "+" : ""}
                  {player.delta.toLocaleString()}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="space-y-3">
          <HandReplay hand={hand} />
          <details className="text-sm">
            <summary className="cursor-pointer text-xs uppercase tracking-wider text-cream/50">Action log</summary>
            <ol className="mt-2 space-y-0.5 text-cream/85">
              {hand.history.map((line, k) => (
                <li key={k}>
                  {line}
                  {reasonByLine.has(k) && (
                    <span className="block pb-1 pl-3 text-xs text-cream/60">
                      <span className="uppercase tracking-wider text-gold/70">Why </span>
                      {reasonByLine.get(k)}
                    </span>
                  )}
                </li>
              ))}
            </ol>
          </details>
        </div>
      </div>
    </details>
  );
}
