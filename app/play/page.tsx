"use client";

import { useRouter } from "next/navigation";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { authClient } from "@/lib/auth-client";
import { AI_CALL_MS, PROVIDERS, type Config, type MyAgent } from "@/lib/config";
import { fetchJson } from "@/lib/fetch-json";
import {
  act,
  describe,
  handRecord,
  houseBot,
  legalize,
  newGame,
  parseReply,
  playersWithChips,
  startHand,
  type Action,
  type AgentReply,
  viewFor,
  type Game,
  type MoveReason,
} from "@/lib/poker";
import type { StrictTurnResult } from "@/lib/strict-turn";
import { timeoutMove, turnOptions } from "@/lib/turn-rules";
import { play } from "@/lib/sound";
import { NO_SPEND, addSpend, describeSpend, spendCost, type Spend, type Usage } from "@/lib/usage";
import type { AgentTurnResponse } from "../api/agent/route";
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
  type LogEntry,
} from "../table";
import { Icon } from "../ui";

type Entry = LogEntry & { hand: number; seat?: number; line?: number }; // line: the action's index in that hand's history
type Decision = AgentReply & { error?: string; usage?: Usage };
/** Who just acted, and what came with it, for the table log. */
type TurnNote = { seat?: number; say?: string; why?: string; error?: string };
/** What AI turns have cost: in the hand being played, and in the whole match. */
type MatchSpend = { hand: Spend; match: Spend };
const NO_MATCH_SPEND: MatchSpend = { hand: NO_SPEND, match: NO_SPEND };

const IDLE_MS = 5 * 60_000; // while you play: no clicks/keys for this long = you're away, stop paying for AI turns
const WATCH_HANDS = 100; // an AI vs AI match stops after this many hands, until you choose to keep watching
const AI_REPLY_GRACE_MS = 10_000; // the server gives up on an AI turn after AI_CALL_MS; the page waits this much longer
const TURN_MS = { fast: 15_000, normal: 30_000 }; // your time to act before an automatic check (or fold)
const NEXT_HAND_MS = { fast: 3000, normal: 5500 }; // the result stays up this long
const MIN_AI_TURN_MS = { fast: 400, normal: 1200 }; // even instant answers take this long, so the table is readable
const LOG_LIMIT = 200;
const YOUR_COLOR = "#e8c27a";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Your seat (seat 1) is played by your saved agent when one is chosen, otherwise by you. */
const myAgentAt = (config: Config, seat: number): MyAgent | null => (config.playing && seat === 0 ? config.myAgent : null);

const isHuman = (config: Config, seat: number) => config.playing && seat === 0 && !config.myAgent;

/**
 * Only a table you sit at yourself can be paused. When only AIs play (you watch, or your agent plays for you),
 * nobody's turn waits on you, so the match runs on, stopping only every WATCH_HANDS hands for you to choose to
 * keep watching.
 */
const canPause = (config: Config) => isHuman(config, 0);

/** Names at the table; you are "Human", because "You" would read as the AI itself in its prompts. */
function seatNames(config: Config) {
  const names: string[] = [];
  for (let seat = 0; seat < config.seats; seat++) {
    const name = isHuman(config, seat) ? "Human" : (myAgentAt(config, seat)?.name ?? config.agents[seat].name);
    names.push(name);
  }
  return names;
}

/** The settings that need a new game when they change. */
const tableShape = (config: Config) => [config.seats, config.stack, config.bb, config.playing, config.myAgent?.id ?? ""].join("|");

const freshGame = (config: Config) => startHand(newGame(seatNames(config), config.stack, config.bb));

const isGameOver = (game: Game, config: Config) => game.street === "done" && !config.rebuy && playersWithChips(game) < 2;

/** The match in progress, kept in this browser per account, so a reload or a reopened tab carries on with it. */
type SavedMatch = { shape: string; game: Game; log: Entry[]; spend?: MatchSpend };
const savedMatchKey = (userId: string) => `agent-holdem-match:${userId}`;

function readSavedMatch(userId: string, config: Config): SavedMatch | null {
  try {
    const saved = JSON.parse(localStorage.getItem(savedMatchKey(userId)) ?? "null") as SavedMatch | null;
    return saved?.shape === tableShape(config) ? saved : null; // the table settings changed since: start afresh
  } catch {
    return null;
  }
}

function writeSavedMatch(userId: string, match: SavedMatch | null) {
  try {
    if (match) {
      localStorage.setItem(savedMatchKey(userId), JSON.stringify(match));
    } else {
      localStorage.removeItem(savedMatchKey(userId));
    }
  } catch {
    // storage blocked: a reload starts a new game, nothing else breaks
  }
}

/** Deal the next hand, first applying renamed seats and the auto rebuy / top-off settings. */
function dealNextHand(game: Game, config: Config): Game {
  const next = structuredClone(game);
  const names = seatNames(config);
  next.players.forEach((player, seat) => {
    player.name = names[seat];
    if (player.stack === 0 && config.rebuy) {
      player.rebuys++;
      player.buyIn += config.stack;
      player.stack = config.stack;
    } else if (player.stack > 0 && config.topOff && player.stack < config.stack) {
      player.buyIn += config.stack - player.stack;
      player.stack = config.stack;
    }
  });
  return startHand(next);
}

/** Append the history lines `next` added on top of `previous` (plus who said what) to the table log. */
function appendToLog(log: Entry[], previous: Game | null, next: Game, turn: TurnNote): Entry[] {
  let id = log.at(-1)?.id ?? 0;
  const added: Entry[] = [];
  const newHand = !previous || previous.hand !== next.hand;
  if (newHand) {
    added.push({ id: ++id, hand: next.hand, text: `Hand #${next.hand}`, kind: "hand" });
  }
  // The same failure on every turn of a seat is logged once.
  const lastErrorForSeat = log.findLast((entry) => entry.kind === "error" && entry.seat === turn.seat)?.text;
  if (turn.error && lastErrorForSeat !== turn.error) {
    added.push({ id: ++id, hand: next.hand, seat: turn.seat, text: turn.error, kind: "error" });
  }
  const firstNewLine = newHand ? 0 : previous.history.length;
  next.history.slice(firstNewLine).forEach((text, k) => {
    const entry: Entry = { id: ++id, hand: next.hand, text };
    if (k === 0) {
      entry.seat = turn.seat; // the first new line is the action that seat just took
      entry.say = turn.say;
      if (turn.why) {
        entry.why = turn.why;
        entry.line = firstNewLine;
      }
    }
    added.push(entry);
  });
  return [...log, ...added].slice(-LOG_LIMIT);
}

/** Ask the seat's AI for its move; if that fails, the house bot moves for it (unless the request was cancelled). */
async function decide(game: Game, signal: AbortSignal): Promise<Decision> {
  try {
    const { text, usage } = await fetchJson<AgentTurnResponse>("/api/agent", {
      method: "POST",
      signal: AbortSignal.any([signal, AbortSignal.timeout(AI_CALL_MS + AI_REPLY_GRACE_MS)]),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ seat: game.turn, prompt: describe(game) }),
    });
    const reply = parseReply(text);
    if (!reply) {
      // the call was still paid for, so its usage stays with the house bot's move
      const name = game.players[game.turn].name;
      return { action: houseBot(game), usage, error: `${name}: unreadable reply "${String(text).slice(0, 60)}" - house bot is playing for them.` };
    }
    return { ...reply, usage };
  } catch (e) {
    if (signal.aborted) {
      throw e;
    }
    const name = game.players[game.turn].name;
    return { action: houseBot(game), error: `${name}: ${(e as Error).message} - house bot is playing for them.` };
  }
}

/** Why a strict turn ended without a clean answer, for the table log; nothing when the agent answered first time. */
function turnTrouble(result: StrictTurnResult, name: string): string | undefined {
  const rejected = result.attempts.filter((attempt) => attempt.verdict !== "accepted");
  if (result.end === "answered" || result.end === "only move") {
    if (!rejected.length) {
      return undefined;
    }
    const last = rejected.at(-1)?.reason ?? "";
    return `${name}: ${rejected.length} answer${rejected.length > 1 ? "s" : ""} rejected before a legal move (last: ${last})`;
  }
  return `${name}: ${result.message}`;
}

/**
 * Your saved agent plays your seat under the strict-turn rules: the server gets the hand as that seat sees it, and
 * asks the agent until it answers legally or its turn time runs out. With no move (a key problem, or the server
 * can't be reached), it checks if that is free and otherwise folds, like a player whose clock runs out.
 */
async function decideForMyAgent(game: Game, agent: MyAgent, signal: AbortSignal): Promise<Decision> {
  const fallback = timeoutMove(turnOptions(game));
  try {
    const result = await fetchJson<StrictTurnResult>(`/api/agents/${encodeURIComponent(agent.id)}/turn`, {
      method: "POST",
      signal: AbortSignal.any([signal, AbortSignal.timeout(agent.turnSeconds * 1000 + AI_REPLY_GRACE_MS)]),
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ game: viewFor(game, game.turn), turnSeconds: agent.turnSeconds }),
    });
    return { action: result.move ?? fallback, say: result.say, why: result.why || undefined, error: turnTrouble(result, agent.name) };
  } catch (e) {
    if (signal.aborted) {
      throw e;
    }
    return { action: fallback, error: `${agent.name}: ${(e as Error).message} - ${fallback.type} this turn.` };
  }
}

/** The AIs' reasons for their moves in this game's current hand, from the table log. */
function handReasons(log: Entry[], game: Game): MoveReason[] {
  return log.flatMap(({ hand, seat, line, why }) => {
    const isReason = hand === game.hand && why && line !== undefined && seat !== undefined;
    return isReason ? [{ line, name: game.players[seat].name, why }] : [];
  });
}

/** Reasons stay hidden while their hand is being played, so they can't tip off the other players. */
const hideLiveReasons = (log: Entry[], game: Game): Entry[] =>
  game.street === "done" ? log : log.map((entry) => (entry.why && entry.hand === game.hand ? { ...entry, why: undefined } : entry));

function saveFinishedHand(game: Game, config: Config, reasons: MoveReason[], spend: Spend) {
  const hand = { ...handRecord(game, config.playing ? 0 : -1, reasons), spend };
  // Each bot's model, for the per-model stats on the history page.
  hand.players = hand.players.map((player) => {
    const seat = player.seat ?? -1;
    return isHuman(config, seat) || !config.agents[seat] ? player : { ...player, model: config.agents[seat].model };
  });
  fetch("/api/hands", {
    method: "POST",
    keepalive: true,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ gameId: game.id, hand }),
  }).catch(() => {}); // history is best-effort; the game goes on
}

export default function PlayPage() {
  const router = useRouter();
  const [userId, setUserId] = useState("");
  const [standing, setStanding] = useState(false); // the stand-up prompt is open
  const [cfg, setCfg] = useState<Config | null>(null);
  const [hints, setHints] = useState<Record<string, string>>({});
  const [game, setGame] = useState<Game | null>(null);
  const [turnAt, setTurnAt] = useState(0); // when the current turn started
  const [now, setNow] = useState(0);
  const [log, setLog] = useState<Entry[]>([]);
  const [spend, setSpend] = useState<MatchSpend>(NO_MATCH_SPEND);
  const [paused, setPaused] = useState<string | null>(null); // why the game is paused ("" = by hand), null = running
  const [watchFrom, setWatchFrom] = useState(0); // an AI vs AI match: the first hand of this stretch of watching
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [showLog, setShowLog] = useState(false);
  const [showStats, setShowStats] = useState(false);
  const [muted, toggleMute] = useMuted();
  const [loadError, setLoadError] = useState("");
  const lastActive = useRef(0);

  /** Every game change goes through here: table log, turn clock, AI spend, and saving finished hands. */
  const commit = (previous: Game | null, next: Game, turn: TurnNote = {}, usage?: Usage) => {
    setGame(next);
    setTurnAt(Date.now());
    const newHand = !previous || previous.hand !== next.hand;
    let handSpend = newHand ? NO_SPEND : spend.hand;
    let matchSpend = previous ? spend.match : NO_SPEND;
    if (usage) {
      handSpend = addSpend(handSpend, usage);
      matchSpend = addSpend(matchSpend, usage);
    }
    setSpend({ hand: handSpend, match: matchSpend });
    const handJustFinished = previous !== null && !newHand && previous.street !== "done" && next.street === "done";
    setLog((current) => {
      const log = appendToLog(current, previous, next, turn);
      if (!handJustFinished || !handSpend.calls) {
        return log;
      }
      const id = (log.at(-1)?.id ?? 0) + 1;
      return [...log, { id, hand: next.hand, text: `AI spend this hand: ${describeSpend(handSpend)}`, kind: "spend" as const }].slice(-LOG_LIMIT);
    });
    if (cfg && handJustFinished) {
      saveFinishedHand(next, cfg, handReasons(appendToLog(log, previous, next, turn), next), handSpend);
    }
  };
  const restart = (config: Config) => {
    const game = freshGame(config);
    setLog([]);
    setWatchFrom(game.hand);
    commit(null, game);
  };
  const resume = () => {
    setPaused(null);
    setTurnAt(Date.now()); // the clock restarts for whoever is to act
    if (game) {
      setWatchFrom(game.hand + 1); // watching: another WATCH_HANDS hands, from the next deal, before the next stop
    }
  };
  const humanAct = (action: Action) => {
    if (game) {
      commit(game, act(game, legalize(game, action)), { seat: 0 });
    }
  };

  const commitFromEffect = useEffectEvent(commit);
  // Out of time = you're away: check (legalize makes it a fold when you owe chips), then stop the AIs, whose turns cost money, until you resume.
  const timeUp = useEffectEvent(() => {
    humanAct({ type: "check" });
    setPaused("You ran out of time");
  });

  useEffect(() => {
    Promise.all([fetchJson<SettingsResponse>("/api/settings"), authClient.getSession()])
      .then(([{ config, keys }, session]) => {
        const account = session.data?.user.id ?? "";
        setUserId(account);
        setCfg(config);
        setHints(keys);
        const saved = account ? readSavedMatch(account, config) : null;
        if (!saved) {
          const game = freshGame(config);
          setWatchFrom(game.hand);
          commitFromEffect(null, game);
          return;
        }
        setWatchFrom(saved.game.hand);
        setGame(saved.game);
        setLog(saved.log);
        setSpend(saved.spend ?? NO_MATCH_SPEND);
        setTurnAt(Date.now()); // whoever is to act gets a fresh clock
      })
      .catch((e) => setLoadError(`Could not load settings: ${e.message}`));
  }, []);

  // Keep the match in this browser after every change, so a reload or a reopened tab resumes it.
  useEffect(() => {
    if (userId && cfg && game) {
      writeSavedMatch(userId, { shape: tableShape(cfg), game, log, spend });
    }
  }, [userId, cfg, game, log, spend]);

  // Seated at a match, you leave with the Stand button only.
  useLeaveGuard(!!game && !standing, () => setStanding(true));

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

  // Game loop: deal the next hand, or ask the AI whose turn it is.
  useEffect(() => {
    if (!game || !cfg || paused !== null) {
      return;
    }

    if (game.street === "done") {
      if (isGameOver(game, cfg)) {
        return;
      }
      const timer = setTimeout(() => {
        if (canPause(cfg) && Date.now() - lastActive.current > IDLE_MS) {
          setPaused(`No activity for ${IDLE_MS / 60_000} minutes`);
          return;
        }
        const handsWatched = game.hand - watchFrom + 1;
        if (!canPause(cfg) && handsWatched >= WATCH_HANDS) {
          setPaused(`${WATCH_HANDS} hands played. Resume to keep watching (every AI turn is a paid call)`);
          return;
        }
        commitFromEffect(game, dealNextHand(game, cfg));
      }, NEXT_HAND_MS[cfg.speed]);
      return () => clearTimeout(timer);
    }

    if (isHuman(cfg, game.turn)) {
      return;
    }
    const request = new AbortController();
    const startedAt = Date.now();
    const myAgent = myAgentAt(cfg, game.turn);
    const decision = myAgent ? decideForMyAgent(game, myAgent, request.signal) : decide(game, request.signal);
    decision
      .then(async (decision) => {
        const elapsed = Date.now() - startedAt;
        await sleep(Math.max(0, MIN_AI_TURN_MS[cfg.speed] - elapsed));
        if (request.signal.aborted) {
          return;
        }
        const turn = { seat: game.turn, say: decision.say, why: decision.why, error: decision.error };
        commitFromEffect(game, act(game, legalize(game, decision.action)), turn, decision.usage);
      })
      .catch(() => {}); // aborted: settings changed, paused, or unmounted
    return () => request.abort();
  }, [game, cfg, paused, watchFrom]);

  // Your turn runs out: act for you and pause.
  useEffect(() => {
    if (!game || !cfg || paused !== null || !isHuman(cfg, game.turn)) {
      return;
    }
    const timer = setTimeout(() => timeUp(), turnAt + TURN_MS[cfg.speed] - Date.now());
    return () => clearTimeout(timer);
  }, [game, cfg, paused, turnAt]);

  // A clock for the AI "thinking" seconds; runs only while someone is to act.
  const ticking = !!game && game.turn >= 0 && paused === null;
  useEffect(() => {
    if (!ticking) {
      return;
    }
    const clock = setInterval(() => setNow(Date.now()), 250);
    return () => clearInterval(clock);
  }, [ticking]);

  const me = cfg?.playing ? 0 : -1; // your seat, whether you or your agent plays it
  const humanSeat = cfg && isHuman(cfg, 0) ? 0 : -1;
  useTableSounds(game, humanSeat, muted); // no "your turn" chime when your agent is the one to act

  if (!cfg || !game) {
    return <main className="grid min-h-dvh place-items-center px-4 text-center font-display text-2xl text-gold">{loadError || "Shuffling…"}</main>;
  }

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
    if (tableShape(reply.config) !== tableShape(cfg)) {
      restart(reply.config);
    }
    if (!canPause(reply.config)) {
      setPaused(null); // switched to watching: an AI vs AI match can't be paused
    }
    setCfg(reply.config);
    setHints(reply.keys);
    setSettingsOpen(false);
  };

  /** Leave the table: the match ends and is forgotten, and you go home. */
  const standUp = () => {
    writeSavedMatch(userId, null);
    router.push("/");
  };

  /** Your own rebuy, when auto re-buy is off and you're out of chips. */
  const rebuy = () => {
    const players = game.players.map((player, seat) => {
      if (seat !== 0) {
        return player;
      }
      return { ...player, stack: cfg.stack, buyIn: player.buyIn + cfg.stack, rebuys: player.rebuys + 1 };
    });
    setGame({ ...game, players });
  };

  const yourAgent = myAgentAt(cfg, 0);
  const labels = game.players.map((player, seat) => (isHuman(cfg, seat) ? "You" : player.name));
  const colors = game.players.map((_, seat) => (seat === me ? YOUR_COLOR : PROVIDERS[cfg.agents[seat].provider].color));
  const myTurn = isHuman(cfg, game.turn) && paused === null;
  const aiTurn = game.turn >= 0 && !isHuman(cfg, game.turn);
  const thinkingSecs = Math.floor(Math.max(0, now - turnAt) / 1000);
  // speech bubbles: the last three things said this hand, one per seat
  const saidThisHand = log.filter((entry) => entry.hand === game.hand && entry.say).slice(-3);
  const bubbles = new Map(saidThisHand.map((entry) => [entry.seat, entry.say]));
  const gameOver = isGameOver(game, cfg);
  const mine = game.players[0];
  const busted = cfg.playing && mine.stack === 0 && (!mine.cards.length || game.street === "done");
  const winnerSeat = game.players.findIndex((player) => player.stack > 0); // -1 when nobody has chips
  const winnerLabel = labels[winnerSeat] ?? "Nobody";
  const togglePause = () => {
    if (paused === null) {
      setPaused("");
    } else {
      resume();
    }
  };
  const tick = () => {
    if (!muted) {
      play("tick");
    }
  };

  return (
    <main className="flex min-h-dvh flex-col">
      <TableHeader
        onHome={() => setStanding(true)}
        stack={cfg.playing ? mine.stack.toLocaleString() : "Spectating"}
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
        {canPause(cfg) && (
          <HeaderButton
            label={paused === null ? "Pause" : "Resume"}
            icon={paused === null ? "pause" : "play"}
            onClick={togglePause}
          />
        )}
        <HeaderButton label="New game" icon="restart" onClick={() => restart(cfg)} />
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

      <section className="table-stage">
        <TableView
          game={game}
          me={me}
          labels={labels}
          colors={colors}
          reveal={cfg.reveal}
          thinking={aiTurn ? { seat: game.turn, secs: thinkingSecs } : undefined}
          timer={myTurn ? { id: String(turnAt), seat: 0, limitMs: TURN_MS[cfg.speed], elapsedMs: 0 } : null}
          bubbles={bubbles}
          paused={paused}
          onResume={resume}
        />
      </section>

      {(myTurn || busted) && (
        <div className="fixed bottom-3 right-3 z-30 flex flex-col items-end gap-3 sm:bottom-5 sm:right-6">
          {busted && (
            <button className="btn-gold anim-pop" onClick={rebuy}>
              REBUY {cfg.stack.toLocaleString()}
            </button>
          )}
          {myTurn && (
            <ActionBar game={game} deadline={turnAt + TURN_MS[cfg.speed]} onAct={humanAct} onTick={tick} hotkeys={!settingsOpen && !standing} />
          )}
        </div>
      )}

      {showStats && <StatsPanel game={game} labels={labels} />}
      <LogPanel
        entries={hideLiveReasons(log, game)}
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
            <button className="btn-gold mt-8" onClick={() => restart(cfg)}>
              NEW GAME
            </button>
          </div>
        </div>
      )}

      {standing && (
        <StandDialog
          detail="This match ends for good and can't be resumed."
          onStand={standUp}
          onStay={() => setStanding(false)}
        />
      )}

      {settingsOpen && <SettingsModal cfg={cfg} hints={hints} onSave={save} onClose={() => setSettingsOpen(false)} />}
    </main>
  );
}
