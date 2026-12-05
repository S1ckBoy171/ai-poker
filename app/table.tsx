"use client";

// The poker table UI shared by bot matches (/play) and friend tables (/t/[code]).
import Link from "next/link";
import { useEffect, useEffectEvent, useRef, useState, useSyncExternalStore, type CSSProperties, type MouseEvent, type ReactNode } from "react";
import { isShowdown, legal, potTotal, type Action, type Game, type LegalOptions, type Player, type Winner } from "@/lib/poker";
import { play, unlockAudio } from "@/lib/sound";
import { DEALER_SPOT, SEAT_SPOTS, SPOT_COUNT, railPoint, rimFacing, rimPoint, seatSpot, spotAngle, type Point } from "@/lib/table-shape";
import { DEAL_STEP_MS, holeCardCount, soundsForUpdate } from "@/lib/table-sounds";
import { BrandName, Card, DIMS, Icon, SpadeBadge, netColor, type IconName } from "./ui";

/** A running turn clock, drawn as a shrinking bar under that seat's name. */
export type Timer = { id: string; seat: number; limitMs: number; elapsedMs: number };
/** `why` is an AI's private reason for its move: pass it only once the hand is over. */
export type LogEntry = { id: number; text: string; say?: string; why?: string; kind?: "hand" | "error" | "spend" };

const POT: Point = { x: 50, y: 39 }; // where the pot pill sits
const BOARD_DELAY = [0, 110, 220, 0, 0]; // flop cards land one after another
const DEAL_FLIGHT_MS = 320; // a card's trip from the deck to a seat (matches .deal-fly in globals.css)
const FLICK_MS = 240; // one flick of the dealer's hand (matches .robot-flick in globals.css)

/** The robot dealer and its chip tray always stand at the top center (see SEAT_SPOTS in lib/table-shape.ts). */
const DEALER_ANGLE = spotAngle(DEALER_SPOT);

/** A cup holder in the rail between every two spots round the table. */
const CUP_HOLDER_ANGLES = Array.from({ length: SPOT_COUNT }, (_, spot) => spotAngle(spot + 0.5));

/**
 * The table box on narrow and wide screens (keep in step with .table-box in globals.css):
 * - aspect: its width / height;
 * - rail, trayGap: the padded rail's thickness, and the gap between it and the chip tray (room for the dealer's
 *   deck), both as a share of the box width;
 * - betRadius, winningsRadius: how far out from the center chips sit in front of a seat, clear of the name plate
 *   hanging under its avatar. The plate is a fixed size, so the smaller phone table keeps chips further in.
 */
const TABLE_SHAPES = {
  narrow: { aspect: 3 / 4, rail: 0.06, trayGap: 0.045, betRadius: 0.4, winningsRadius: 0.45 },
  wide: { aspect: 2, rail: 0.034, trayGap: 0.022, betRadius: 0.5, winningsRadius: 0.62 },
};
const WIDE_TABLE_QUERY = "(min-width: 640px)";

function subscribeToScreenWidth(listener: () => void) {
  const query = window.matchMedia(WIDE_TABLE_QUERY);
  query.addEventListener("change", listener);
  return () => query.removeEventListener("change", listener);
}

const isWideScreen = () => window.matchMedia(WIDE_TABLE_QUERY).matches;

/** The table box's shape for this screen: the wide table lies sideways, the narrow one stands up. */
function useTableShape() {
  const wide = useSyncExternalStore(subscribeToScreenWidth, isWideScreen, () => true);
  return wide ? TABLE_SHAPES.wide : TABLE_SHAPES.narrow;
}

const place = (point: Point): CSSProperties => ({ left: `${point.x}%`, top: `${point.y}%` });

/**
 * Style for a hole card flying from the dealer's deck to a seat. The deck is drawn with the robot, a fixed
 * distance below its spot on the rim (--deck-drop in globals.css), so the start is offset from `dealerSpot`.
 */
function flyFromDeck(dealerSpot: Point, to: Point, delay: number) {
  return {
    ...place(to),
    "--fx": `${dealerSpot.x}%`,
    "--fy": `calc(${dealerSpot.y}% + var(--deck-drop))`,
    "--tx": `${to.x}%`,
    "--ty": `${to.y}%`,
    animationDelay: `${delay}ms, ${delay + DEAL_FLIGHT_MS}ms`,
  } as CSSProperties;
}

/** Style for a `.fly` element: slides from one table point to another, resting at `to`. */
function fly(from: Point, to: Point) {
  return {
    ...place(to),
    "--fx": `${from.x}%`,
    "--fy": `${from.y}%`,
    "--tx": `${to.x}%`,
    "--ty": `${to.y}%`,
  } as CSSProperties;
}

/** A face-up card is dimmed when there are winning cards and it isn't one of them. */
const isDimmed = (card: string, winningCards: Set<string>) => winningCards.size > 0 && !winningCards.has(card);

export const clampTo = (options: LegalOptions, amount: number) => Math.min(options.maxTo, Math.max(options.minTo, amount));

const MUTE_KEY = "agent-holdem-muted";
const muteListeners = new Set<() => void>();

function readMuted() {
  try {
    return localStorage.getItem(MUTE_KEY) === "1";
  } catch {
    return false;
  }
}

function subscribeToMute(listener: () => void) {
  muteListeners.add(listener);
  return () => muteListeners.delete(listener);
}

/** Sound on/off, remembered in this browser (shared by every table page). */
export function useMuted(): [boolean, () => void] {
  const muted = useSyncExternalStore(subscribeToMute, readMuted, () => false);
  const toggle = () => {
    try {
      localStorage.setItem(MUTE_KEY, muted ? "0" : "1");
    } catch {
      // storage blocked: the change is lost on reload, nothing else breaks
    }
    muteListeners.forEach((listener) => listener());
  };
  return [muted, toggle];
}

/** Plays the table's sounds for whatever changed since the last game state. Browsers allow audio only after a click or key press. */
export function useTableSounds(game: Game | null, me: number, muted: boolean) {
  const previousGame = useRef<Game | null>(null);

  useEffect(() => {
    window.addEventListener("pointerdown", unlockAudio);
    window.addEventListener("keydown", unlockAudio);
    return () => {
      window.removeEventListener("pointerdown", unlockAudio);
      window.removeEventListener("keydown", unlockAudio);
    };
  }, []);

  useEffect(() => {
    const before = previousGame.current;
    previousGame.current = game;
    if (!before || !game || before === game || muted) {
      return;
    }
    for (const { sound, delayMs } of soundsForUpdate(before, game, me)) {
      setTimeout(() => play(sound), delayMs);
    }
  }, [game, me, muted]);
}

type TableViewProps = {
  game: Game;
  me: number;
  labels: string[];
  colors: string[];
  avatars?: string[]; // an emoji per seat (friend tables); initials where missing or ""
  reveal?: boolean;
  thinking?: { seat: number; secs?: number };
  timer?: Timer | null;
  bubbles?: Map<number | undefined, string | undefined>;
  paused?: string | null;
  onResume?: () => void;
};

/** Felt, board, pot, chips in motion, dealer button and seats. Seat `me` is drawn at the bottom (-1 = just watching). */
export function TableView({ game, me, labels, colors, avatars, reveal, thinking, timer, bubbles, paused, onResume }: TableViewProps) {
  const seatCount = game.players.length;
  const shape = useTableShape();
  /** Where something for `seat` sits, `radius` of the way out from the center, turned `rotation` past the seat. */
  const spotOf = (seat: number) => seatSpot(seat, me, seatCount);
  const seatPoint = (seat: number, radius: number, rotation = 0) => rimPoint(spotAngle(spotOf(seat)) + rotation, radius, shape.aspect);
  const takenSpots = new Set(game.players.map((_, seat) => spotOf(seat)));
  const openSpots = SEAT_SPOTS.filter((spot) => !takenSpots.has(spot));
  const dealerSpot = rimPoint(DEALER_ANGLE, 1, shape.aspect);
  const chipTray = {
    spot: railPoint(DEALER_ANGLE, shape.rail + shape.trayGap, shape.aspect),
    facing: rimFacing(DEALER_ANGLE, shape.aspect),
  };
  const dealtCards = holeCardCount(game);
  const holeCardsMs = dealtCards ? (dealtCards - 1) * DEAL_STEP_MS + DEAL_FLIGHT_MS : 0;
  // The dealer's hand flicks for as long as hole cards are going out, then once per board card.
  const flicks = { preflop: Math.ceil(holeCardsMs / FLICK_MS), flop: 3, turn: 1, river: 1, done: 0 }[game.street];
  const pot = potTotal(game);
  const showdown = isShowdown(game);
  const winningSeats = new Set(game.winners.map((winner) => winner.seat));
  const winningCards = new Set(game.winners.flatMap((winner) => winner.cards));
  // Hole cards go out one at a time starting left of the button, twice around.
  const dealDelay = (seat: number, round: number) => {
    const seatsPastButton = (seat - game.dealer - 1 + seatCount) % seatCount;
    return (round * seatCount + seatsPastButton) * DEAL_STEP_MS;
  };
  const winnerLine = (winner: Winner) => {
    const who = winner.seat === me ? "You win" : `${labels[winner.seat]} wins`;
    const withHand = winner.hand ? ` · ${winner.hand}` : "";
    return `${who} ${winner.amount.toLocaleString()}${withHand}`;
  };
  const thinkingText = thinking?.secs === undefined ? "thinking" : `thinking ${thinking.secs}s`;

  return (
    <div className="table-box" style={{ "--rail": `${shape.rail * 100}%` } as CSSProperties}>
      {/* drawn before the rail, so the table hides the dealer's lower half */}
      <RobotDealer hand={game.hand} style={place(dealerSpot)} />
      <div className="rail absolute inset-0 rounded-full">
        <div className="felt relative h-full w-full rounded-full">
          <div className="absolute inset-[6%] rounded-full border-2 border-[#ffd9a8]/15" />
          <div className="absolute left-1/2 top-[24%] -translate-x-1/2 select-none whitespace-nowrap font-display text-[clamp(12px,2.2vw,24px)] tracking-[.35em] text-black/25">
            AGENT HOLD&apos;EM
          </div>
        </div>
      </div>
      {CUP_HOLDER_ANGLES.map((angle) => (
        <div key={angle} className="cup-holder" style={place(railPoint(angle, shape.rail / 2, shape.aspect))} aria-hidden />
      ))}
      <ChipTray style={{ ...place(chipTray.spot), rotate: `${chipTray.facing}deg` }} />
      <RobotHands key={`${game.hand}-${game.street}`} flicks={flicks} style={place(dealerSpot)} />

      <div className="absolute left-1/2 top-1/2 z-[6] flex -translate-x-1/2 -translate-y-1/2 flex-col items-center gap-2 sm:gap-3">
        {game.winners.length > 0 && (
          <div
            key={`win-${game.hand}`}
            className="anim-pop whitespace-nowrap rounded-full bg-black/65 px-4 py-1 text-center font-display text-sm text-gold shadow-lg sm:text-lg"
          >
            {game.winners.map(winnerLine).join("   |   ")}
          </div>
        )}
        {game.winners.length === 0 && (
          <div className="flex items-center gap-2 rounded-full bg-black/50 px-4 py-1 font-display text-base sm:text-xl">
            <span className="chip" /> POT {pot.toLocaleString()}
          </div>
        )}
        <div className="flex gap-1 sm:gap-1.5">
          {[0, 1, 2, 3, 4].map((k) => {
            const card = game.board[k];
            if (!card) {
              return <div key={k} className={`slot ${DIMS.md}`} />;
            }
            return (
              <Card
                key={`${game.hand}-${card}`}
                card={card}
                size="md"
                delay={BOARD_DELAY[k]}
                win={winningCards.has(card)}
                dim={isDimmed(card, winningCards)}
              />
            );
          })}
        </div>
        {paused != null && (
          <button onClick={onResume} className="anim-pop rounded-2xl bg-black/70 px-4 py-1 text-center font-display tracking-widest text-gold hover:bg-black/85">
            PAUSED · RESUME
            {paused && <span className="block font-sans text-xs tracking-normal text-cream/75">{paused}</span>}
          </button>
        )}
      </div>

      {/* hole cards: the dealer sends them round the table from the deck, two each, starting left of the button */}
      {game.street === "preflop" &&
        game.players.flatMap((player, seat) =>
          player.cards.map((_, round) => {
            const delay = dealDelay(seat, round);
            return (
              <div
                key={`${game.hand}-deal-${seat}-${round}`}
                className="fly deal-fly z-[9]"
                style={flyFromDeck(dealerSpot, seatPoint(seat, 0.97), delay)}
              >
                <div className={`card-back ${DIMS.sm}`} />
              </div>
            );
          }),
        )}

      {/* chips: into a bet, bets into the pot at the end of a street, the pot out to the winners */}
      {game.players.map(
        (player, seat) =>
          player.bet > 0 && (
            <div key={`${game.hand}-${seat}-${player.bet}`} className="fly chips-in z-[5]" style={fly(seatPoint(seat, 0.84), seatPoint(seat, shape.betRadius))}>
              <Chips amount={player.bet} />
            </div>
          ),
      )}
      {game.swept.map((bet) => (
        <div key={`${game.hand}-${bet.street}-${bet.seat}`} className="fly chips-sweep z-[5]" style={fly(seatPoint(bet.seat, shape.betRadius), POT)}>
          <Chips amount={bet.amount} />
        </div>
      ))}
      {game.street === "done" &&
        game.winners.map((winner) => (
          <div key={`${game.hand}-won-${winner.seat}`} className="fly chips-win z-[7]" style={fly(POT, seatPoint(winner.seat, shape.winningsRadius))}>
            <Chips amount={winner.amount} plus />
          </div>
        ))}

      {game.hand > 0 && (
        <div
          className="dealer-btn absolute z-[5] grid h-6 w-6 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full bg-white text-xs font-black text-zinc-800 shadow-md ring-2 ring-zinc-300"
          style={place(seatPoint(game.dealer, 0.74, 0.3))}
        >
          D
        </div>
      )}

      {openSpots.map((spot) => (
        <OpenSeat key={spot} style={place(rimPoint(spotAngle(spot), 1, shape.aspect))} />
      ))}
      {game.players.map((player, seat) => {
        const avatarPoint = seatPoint(seat, 1);
        return (
          <Seat
            key={seat}
            player={player}
            label={labels[seat]}
            avatar={avatars?.[seat]}
            human={seat === me}
            color={colors[seat]}
            thinking={thinking?.seat === seat && paused == null ? thinkingText : undefined}
            won={winningSeats.has(seat)}
            bubble={bubbles?.get(seat)}
            faceUp={seat === me || !!reveal || (showdown && !player.folded)}
            winningCards={winningCards}
            hand={game.hand}
            dealDelay={(round) => dealDelay(seat, round) + DEAL_FLIGHT_MS}
            timer={timer?.seat === seat && paused == null ? timer : undefined}
            badgeSide={avatarPoint.x < 50 ? "right" : "left"}
            style={place(avatarPoint)}
          />
        );
      })}
    </div>
  );
}

// The dealer's chip tray: one groove per stack, in the colors of real casino chips.
const TRAY_STACKS = [
  { color: "#f1ece2", fill: 0.85 }, // white
  { color: "#f1ece2", fill: 0.6 },
  { color: "#c41d28", fill: 0.95 }, // red
  { color: "#c41d28", fill: 0.7 },
  { color: "#1f4fbf", fill: 0.8 }, // blue
  { color: "#17803d", fill: 0.9 }, // green
  { color: "#17803d", fill: 0.5 },
  { color: "#1d1d1f", fill: 0.75 }, // black
  { color: "#1d1d1f", fill: 0.45 },
  { color: "#6b2fb3", fill: 0.35 }, // purple
];

/** The chip tray set into the felt in front of the dealer. `style` puts its top edge against the rail. */
function ChipTray({ style }: { style: CSSProperties }) {
  return (
    <div className="chip-tray" style={style} aria-hidden>
      {TRAY_STACKS.map((stack, groove) => (
        <div key={groove} className="chip-groove">
          <div className="chip-stack" style={{ "--chip": stack.color, height: `${stack.fill * 100}%` } as CSSProperties} />
        </div>
      ))}
    </div>
  );
}

/** The robot dealer, dressed for the casino, standing behind the table at `style`'s point on the rim. Its eyes flash as each new hand is dealt. */
function RobotDealer({ hand, style }: { hand: number; style: CSSProperties }) {
  return (
    <div className="robot-dealer pointer-events-none absolute" style={style} aria-hidden>
      <svg viewBox="0 0 120 160" className="h-auto w-full">
        <defs>
          <linearGradient id="robot-metal" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0" stopColor="#f4efe6" />
            <stop offset="0.55" stopColor="#c9c2b6" />
            <stop offset="1" stopColor="#8d857a" />
          </linearGradient>
        </defs>
        <rect x="53" y="48" width="14" height="13" fill="#8d857a" stroke="#2a0a0c" strokeWidth="2" />
        {/* white shirt, black waistcoat with gold trim, bow tie and a gold name badge */}
        <path d="M8 160 C10 92 26 64 46 60 H74 C94 64 110 92 112 160 Z" fill="#f4efe6" stroke="#2a0a0c" strokeWidth="2.5" />
        <path d="M24 76 C30 66 38 62 46 60 L58 100 V160 H14 C14 120 17 92 24 76 Z" fill="#1c1517" stroke="#c99a4a" strokeWidth="1.5" />
        <path d="M96 76 C90 66 82 62 74 60 L62 100 V160 H106 C106 120 103 92 96 76 Z" fill="#1c1517" stroke="#c99a4a" strokeWidth="1.5" />
        <circle cx="60" cy="80" r="1.4" fill="#c9c2b6" />
        <circle cx="60" cy="90" r="1.4" fill="#c9c2b6" />
        <path d="M49 57 L60 65 L52 70 Z M71 57 L60 65 L68 70 Z" fill="#ffffff" stroke="#c9c2b6" strokeWidth="1" />
        <path d="M47 61 L60 66 L47 71 Z M73 61 L60 66 L73 71 Z" fill="#121012" />
        <rect x="56.5" y="63.5" width="7" height="5" rx="1.5" fill="#2b2326" />
        <rect x="76" y="73" width="18" height="6" rx="1.5" fill="#e8c27a" />
        <path d="M79 76h12" stroke="#7a5a26" strokeWidth="1.2" />
        <g className="robot-head">
          <line x1="60" y1="5" x2="60" y2="15" stroke="#8d857a" strokeWidth="3" strokeLinecap="round" />
          <circle className="robot-light" cx="60" cy="5" r="4.5" fill="#ffd27a" />
          <rect x="21" y="26" width="11" height="16" rx="4" fill="#8d857a" stroke="#2a0a0c" strokeWidth="2" />
          <rect x="88" y="26" width="11" height="16" rx="4" fill="#8d857a" stroke="#2a0a0c" strokeWidth="2" />
          <rect x="28" y="13" width="64" height="40" rx="16" fill="url(#robot-metal)" stroke="#2a0a0c" strokeWidth="2.5" />
          <rect x="36" y="21" width="48" height="19" rx="9.5" fill="#1a0508" />
          <g key={hand} className="robot-look">
            <rect className="robot-eye" x="44" y="25.5" width="10" height="10" rx="5" fill="#ffd27a" />
            <rect className="robot-eye" x="66" y="25.5" width="10" height="10" rx="5" fill="#ffd27a" />
          </g>
          <path d="M52 45 Q60 50 68 45" fill="none" stroke="#6b645b" strokeWidth="2.5" strokeLinecap="round" />
        </g>
      </svg>
    </div>
  );
}

type Joint = { x: number; y: number };

const SLEEVE = "#f4efe6";
const OUTLINE = "#2a0a0c";

/** A point `t` of the way from `a` to `b`. */
const between = (a: Joint, b: Joint, t: number): Joint => ({ x: a.x + (b.x - a.x) * t, y: a.y + (b.y - a.y) * t });

/** One sleeve segment, outlined, as thick round-ended strokes. */
function Sleeve({ from, to }: { from: Joint; to: Joint }) {
  return (
    <>
      <line x1={from.x} y1={from.y} x2={to.x} y2={to.y} stroke={OUTLINE} strokeWidth="16" strokeLinecap="round" />
      <line x1={from.x} y1={from.y} x2={to.x} y2={to.y} stroke={SLEEVE} strokeWidth="12" strokeLinecap="round" />
    </>
  );
}

type DealerArmProps = {
  shoulder: Joint;
  elbow: Joint; // out to the side, resting on the rail
  wrist: Joint; // on the felt, beside the deck
  dealing?: { flicks: number }; // the forearm swings out from the elbow this many times
};

/**
 * A casino dealer's arm: white shirt sleeve with a gold garter above the elbow, a black cuff, and a metal mitten
 * of a hand. The upper arm hangs from the shoulder, the forearm rests on the table, angled in toward the deck.
 */
function DealerArm({ shoulder, elbow, wrist, dealing }: DealerArmProps) {
  const garterFrom = between(shoulder, elbow, 0.45);
  const garterTo = between(shoulder, elbow, 0.62);
  const cuffFrom = between(elbow, wrist, 0.72);
  const handAngle = (Math.atan2(wrist.y - elbow.y, wrist.x - elbow.x) * 180) / Math.PI;
  const hand = between(elbow, wrist, 1.22);
  return (
    <>
      <Sleeve from={shoulder} to={elbow} />
      <line x1={garterFrom.x} y1={garterFrom.y} x2={garterTo.x} y2={garterTo.y} stroke="#c99a4a" strokeWidth="12" />
      <g
        className={dealing ? "robot-flick" : undefined}
        style={dealing ? { animationIterationCount: dealing.flicks, transformOrigin: `${elbow.x}px ${elbow.y}px` } : undefined}
      >
        <Sleeve from={elbow} to={wrist} />
        <line x1={cuffFrom.x} y1={cuffFrom.y} x2={wrist.x} y2={wrist.y} stroke="#121012" strokeWidth="12" strokeLinecap="round" />
        {/* covers where the forearm's outline crosses the upper sleeve, so the elbow bends smoothly */}
        <circle cx={elbow.x} cy={elbow.y} r="6" fill={SLEEVE} />
        {dealing && (
          <rect
            x={hand.x - 3}
            y={hand.y - 4}
            width="15"
            height="10"
            rx="2"
            fill="#a3182a"
            stroke="#f3dcb5"
            strokeWidth="1.5"
            transform={`rotate(${handAngle} ${hand.x} ${hand.y})`}
          />
        )}
        <ellipse
          cx={hand.x}
          cy={hand.y}
          rx="8"
          ry="6.5"
          fill="url(#robot-metal)"
          stroke={OUTLINE}
          strokeWidth="2"
          transform={`rotate(${handAngle} ${hand.x} ${hand.y})`}
        />
      </g>
    </>
  );
}

/**
 * The dealer's arms and hands, in front of the rail, either side of the deck it deals from. Same box as RobotDealer,
 * so they line up. The left forearm flicks `flicks` times as cards go out (remount it to deal again).
 */
function RobotHands({ flicks, style }: { flicks: number; style: CSSProperties }) {
  return (
    <div className="robot-hands pointer-events-none absolute z-[5]" style={style} aria-hidden>
      <svg viewBox="0 0 120 160" className="h-auto w-full">
        {/* the deck, lying on the felt */}
        <rect x="51" y="128" width="20" height="13" rx="2" fill="#6e0d18" stroke="#f3dcb5" strokeWidth="1.5" />
        <rect x="50" y="126" width="20" height="13" rx="2" fill="#a3182a" stroke="#f3dcb5" strokeWidth="1.5" />
        <DealerArm shoulder={{ x: 94, y: 70 }} elbow={{ x: 106, y: 101 }} wrist={{ x: 86, y: 122 }} />
        <DealerArm shoulder={{ x: 26, y: 70 }} elbow={{ x: 14, y: 101 }} wrist={{ x: 34, y: 122 }} dealing={{ flicks }} />
      </svg>
    </div>
  );
}

type SeatProps = {
  player: Player;
  label: string;
  avatar?: string; // an emoji, shown instead of the initials
  human: boolean; // your own seat: bigger cards, drawn differently
  color: string;
  thinking?: string; // badge text while this seat is deciding
  won: boolean;
  bubble?: string;
  faceUp: boolean;
  winningCards: Set<string>;
  hand: number;
  dealDelay: (round: number) => number;
  timer?: Timer;
  badgeSide: "left" | "right"; // the avatar side facing the table's middle
  style: CSSProperties;
};

function Seat({ player, label, avatar, human, color, thinking, won, bubble, faceUp, winningCards, hand, dealDelay, timer, badgeSide, style }: SeatProps) {
  const sittingOut = !player.cards.length;
  const faded = (player.folded && !won) || sittingOut;
  const badge = thinking ?? (player.sittingOut ? "Away" : player.last);
  const showCards = !player.folded && !sittingOut;
  const cardSpacing = human ? "gap-0.5" : "-space-x-3";
  const cardsHeight = human ? "h-[70px] sm:h-[84px]" : "h-9"; // kept when the cards are gone, so the name plate stays put
  const badgeColors = thinking ? "bg-cream text-wine" : "bg-gold text-wine";
  const badgePosition = badgeSide === "left" ? "right-[68%] origin-right" : "left-[68%] origin-left";
  const stackText = sittingOut && !player.stack ? "BUSTED" : player.stack.toLocaleString();
  /** Other players' two cards fan out slightly. */
  const cardTilt = (round: number) => {
    if (human) {
      return "";
    }
    return round ? "rotate-[10deg]" : "-rotate-[4deg]";
  };

  return (
    // `style` puts the avatar's center on the rail; the cards and name plate hang below it.
    <div
      className={`absolute z-10 flex w-24 -translate-x-1/2 -translate-y-6 flex-col items-center transition-opacity duration-300 sm:w-28 sm:-translate-y-8 ${faded ? "opacity-55" : ""}`}
      style={style}
    >
      {bubble && (
        <div
          key={bubble}
          className="anim-pop bubble absolute bottom-full z-20 mb-3 w-max max-w-44 origin-bottom rounded-xl bg-[#fff7e6] px-2.5 py-1.5 text-center text-xs font-bold text-zinc-900 shadow-lg"
        >
          {bubble}
        </div>
      )}
      <div className="relative">
        {thinking && <div className="turn-ring" />}
        <div
          className={`${won ? "winner" : "avatar"} grid h-12 w-12 place-items-center rounded-full font-display text-lg text-white sm:h-16 sm:w-16 sm:text-2xl`}
          style={{ background: `radial-gradient(circle at 35% 30%, ${color}, #1a0508 125%)` }}
        >
          {avatar || label.slice(0, 2).toUpperCase()}
        </div>
        {badge && (
          <span
            key={thinking ? "thinking" : badge}
            className={`anim-pop absolute top-0 whitespace-nowrap ${badgePosition} rounded-full px-2 py-0.5 text-[10px] font-black uppercase tracking-wide shadow ${badgeColors}`}
          >
            {badge}
          </span>
        )}
      </div>
      {/* the two cards overlap the lower part of the avatar, below the initials */}
      <div className={`relative z-10 -mt-3.5 flex justify-center sm:-mt-5 ${cardsHeight} ${cardSpacing}`}>
        {showCards &&
          player.cards.map((card, round) => (
            <div key={`${hand}-${round}-${faceUp && !!card}`} className={cardTilt(round)}>
              <Card
                card={faceUp ? card : undefined}
                size={human ? "lg" : "sm"}
                delay={faceUp && !human ? 0 : dealDelay(round)}
                win={faceUp && winningCards.has(card)}
                dim={faceUp && !!card && isDimmed(card, winningCards)}
              />
            </div>
          ))}
      </div>
      <div className="relative z-10 mt-1 w-full overflow-hidden rounded-lg bg-black/70 px-2 py-0.5 text-center shadow ring-1 ring-gold/30">
        <div className="truncate text-[11px] text-cream/80 sm:text-xs">{label}</div>
        <div className="font-display text-sm text-gold sm:text-base">{stackText}</div>
        {timer && (
          <div
            key={timer.id}
            className="timer-bar absolute inset-x-0 bottom-0"
            style={{ animationDuration: `${timer.limitMs}ms`, animationDelay: `-${timer.elapsedMs}ms` }}
          />
        )}
      </div>
    </div>
  );
}

/** A seat spot nobody sits in, so the table always shows its 9 seats. */
function OpenSeat({ style }: { style: CSSProperties }) {
  return (
    <div
      className="absolute z-[4] grid h-12 w-12 -translate-x-1/2 -translate-y-1/2 place-items-center rounded-full border-2 border-dashed border-gold/35 bg-black/30 text-[9px] font-bold uppercase tracking-wider text-cream/50 sm:h-16 sm:w-16 sm:text-[10px]"
      style={style}
      aria-hidden
    >
      Open
    </div>
  );
}

function Chips({ amount, plus }: { amount: number; plus?: boolean }) {
  return (
    <span
      className={`flex items-center gap-1 whitespace-nowrap rounded-full bg-black/60 py-0.5 pl-0.5 pr-2 font-display text-sm shadow-md sm:text-base ${plus ? "text-gold" : "text-cream"}`}
    >
      <span className="chip text-lg" />
      {plus && "+"}
      {amount.toLocaleString()}
    </span>
  );
}

type ActionBarProps = {
  game: Game;
  deadline: number; // epoch ms when your time runs out
  onAct: (action: Action) => void;
  onTick?: () => void; // each of the last five seconds
  hotkeys?: boolean;
};

/** Your controls when it's your turn: raise sizing, Fold / Check-Call / Raise (F, C, R on the keyboard) and the countdown. */
export function ActionBar({ game, deadline, onAct, onTick, hotkeys = true }: ActionBarProps) {
  const options = legal(game);
  const [raiseInput, setRaiseInput] = useState(0);
  const [now, setNow] = useState(0);
  const raiseTo = clampTo(options, raiseInput);
  const pot = potTotal(game);
  const quickSizes: [string, number][] = [
    ["Min", options.minTo],
    ["½ Pot", game.currentBet + Math.round((pot + options.owe) / 2)],
    ["Pot", game.currentBet + pot + options.owe],
    ["Max", options.maxTo],
  ];
  const secondsLeft = now ? Math.ceil(Math.max(0, deadline - now) / 1000) : null;
  const hurry = secondsLeft !== null && secondsLeft <= 5;
  const callOrCheck: Action = { type: options.owe ? "call" : "check" };
  const raise: Action = { type: "raise", amount: raiseTo };

  let raiseLabel = `${game.currentBet ? "Raise" : "Bet"} ${raiseTo.toLocaleString()}`;
  if (raiseTo === options.maxTo) {
    raiseLabel = "All-in";
  }

  const tick = useEffectEvent(() => onTick?.());
  const onKey = useEffectEvent((e: KeyboardEvent) => {
    if (!hotkeys || e.repeat || e.metaKey || e.ctrlKey || e.altKey) {
      return;
    }
    if (e.target instanceof Element && e.target.closest("input:not([type=range]), select, textarea")) {
      return; // typing somewhere else
    }
    const key = e.key.toLowerCase();
    if (key === "f" && options.owe > 0) {
      onAct({ type: "fold" });
    } else if (key === "c") {
      onAct(callOrCheck);
    } else if (key === "r" && options.canRaise) {
      onAct(raise);
    } else {
      return;
    }
    e.preventDefault();
  });

  useEffect(() => {
    const clock = setInterval(() => setNow(Date.now()), 250);
    const msLeft = deadline - Date.now();
    // a tick for each of the last five seconds
    const warnings: ReturnType<typeof setTimeout>[] = [];
    for (const seconds of [5, 4, 3, 2, 1]) {
      const msUntilWarning = msLeft - seconds * 1000;
      if (msUntilWarning > 0) {
        warnings.push(setTimeout(() => tick(), msUntilWarning));
      }
    }
    return () => {
      clearInterval(clock);
      warnings.forEach(clearTimeout);
    };
  }, [deadline]);

  useEffect(() => {
    const listener = (e: KeyboardEvent) => onKey(e);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  return (
    <>
      {options.canRaise && (
        <div className="anim-rise flex flex-wrap items-center justify-end gap-2 rounded-2xl bg-black/60 p-2 ring-1 ring-gold/30">
          {quickSizes.map(([text, amount]) => (
            <button
              key={text}
              onClick={() => setRaiseInput(amount)}
              className="rounded-full bg-wine px-3 py-1 text-sm ring-1 ring-gold/40 transition-colors hover:bg-[#5a121b]"
            >
              {text}
            </button>
          ))}
          <input
            type="range"
            aria-label="Raise amount"
            min={options.minTo}
            max={options.maxTo}
            value={raiseTo}
            onChange={(e) => setRaiseInput(Number(e.target.value))}
            className="w-36 accent-gold sm:w-48"
          />
        </div>
      )}
      <div className="anim-rise flex items-end gap-4 sm:gap-6">
        <div className="mb-2 flex min-w-10 flex-col items-center" aria-hidden>
          <span className={`font-display text-2xl tabular-nums transition-colors ${hurry ? "text-red-300" : "text-cream"}`}>
            {secondsLeft ?? ""}s
          </span>
          <span className="text-[10px] uppercase tracking-wider text-cream/50">to act</span>
        </div>
        {options.owe > 0 && <ActionButton label="Fold" hotkey="F" icon="x" onClick={() => onAct({ type: "fold" })} />}
        <ActionButton
          label={options.owe ? `Call ${options.owe.toLocaleString()}` : "Check"}
          hotkey="C"
          icon="check"
          onClick={() => onAct(callOrCheck)}
        />
        {options.canRaise && <ActionButton label={raiseLabel} hotkey="R" icon="up" onClick={() => onAct(raise)} />}
      </div>
    </>
  );
}

function ActionButton({ label, hotkey, icon, onClick }: { label: string; hotkey: string; icon: IconName; onClick: () => void }) {
  return (
    <button onClick={onClick} aria-keyshortcuts={hotkey} className="flex flex-col items-center gap-1.5">
      <span className="flex items-center gap-1.5 font-display text-lg tracking-wide drop-shadow sm:text-xl">
        {label}
        <kbd className="rounded border border-cream/30 px-1 font-sans text-[10px] leading-4 text-cream/60">{hotkey}</kbd>
      </span>
      <span className="round-btn">
        <Icon name={icon} className="h-7 w-7" />
      </span>
    </button>
  );
}

/** Who's up or down: chips now (counting chips in the pot) minus everything brought in, rebuys and top-offs included. */
export function StatsPanel({ game, labels }: { game: Game; labels: string[] }) {
  const netOf = (player: Player) => {
    const inPot = game.street === "done" ? 0 : player.committed;
    return player.stack + inPot - player.buyIn;
  };
  const unsorted = game.players.map((player, seat) => ({ player, seat, net: netOf(player) }));
  const rows = unsorted.toSorted((a, b) => b.net - a.net);

  return (
    <aside
      aria-label="Who's up"
      className="anim-rise fixed right-3 top-16 z-30 w-[min(22rem,calc(100vw-1.5rem))] rounded-2xl bg-black/75 p-4 text-sm ring-1 ring-gold/25 backdrop-blur sm:right-6"
    >
      <h2 className="mb-2 font-display tracking-wider text-gold">WHO&apos;S UP</h2>
      <table className="w-full">
        <thead>
          <tr className="text-left text-xs uppercase tracking-wider text-cream/50">
            <th className="pb-1 font-normal">Player</th>
            <th className="pb-1 text-right font-normal">Chips</th>
            <th className="pb-1 text-right font-normal">Net</th>
            <th className="pb-1 text-right font-normal">Rebuys</th>
          </tr>
        </thead>
        <tbody>
          {rows.map(({ player, seat, net }) => (
            <tr key={seat} className="border-t border-white/5">
              <td className="py-1.5">{labels[seat]}</td>
              <td className="py-1.5 text-right tabular-nums">{player.stack.toLocaleString()}</td>
              <td className={`py-1.5 text-right font-display tabular-nums ${netColor(net)}`}>
                {net > 0 ? "+" : ""}
                {net.toLocaleString()}
              </td>
              <td className="py-1.5 text-right tabular-nums">{player.rebuys}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <p className="mt-2 text-xs text-cream/50">Net = chips now (counting chips in this pot) minus everything brought in, rebuys and top-offs included.</p>
    </aside>
  );
}

const ENTRY_STYLES = {
  hand: "mt-3 font-display tracking-wider text-gold",
  error: "py-0.5 text-red-300",
  spend: "py-0.5 text-xs text-cream/55",
  line: "py-0.5 text-cream/90",
};

type LogPanelProps = {
  entries: LogEntry[];
  open: boolean;
  onToggle: () => void;
  hidden?: boolean; // hidden on phones (your action bar needs the room)
  yourTurn?: { key: string; text: string };
  spend?: string; // what AI turns have cost so far, shown on the button ("~$0.12")
};

/** "Table talk": the running log, newest at the bottom, and screen-reader announcements of each new line. */
export function LogPanel({ entries, open, onToggle, hidden, yourTurn, spend }: LogPanelProps) {
  return (
    <>
      <aside className={`fixed bottom-3 left-3 z-30 w-[min(22rem,calc(100vw-1.5rem))] sm:bottom-5 sm:left-6 ${hidden ? "hidden sm:block" : ""}`}>
        {open && (
          <ol
            aria-label="Table log"
            className="anim-rise mb-2 flex max-h-[30vh] flex-col-reverse overflow-y-auto rounded-2xl bg-black/65 p-3 text-sm ring-1 ring-gold/25 backdrop-blur"
          >
            {entries.toReversed().map((entry) => (
              <li key={entry.id} className={ENTRY_STYLES[entry.kind ?? "line"]}>
                {entry.text}
                {entry.say && <span className="block pl-3 italic text-cream/65">“{entry.say}”</span>}
                {entry.why && (
                  <span className="block pl-3 text-xs text-cream/60">
                    <span className="uppercase tracking-wider text-gold/70">Why </span>
                    {entry.why}
                  </span>
                )}
              </li>
            ))}
          </ol>
        )}
        <button
          onClick={onToggle}
          className="flex items-center gap-2 rounded-full bg-black/60 px-4 py-2 text-sm ring-1 ring-gold/30 transition-colors hover:bg-black/80"
          aria-expanded={open}
        >
          <Icon name="list" className="h-5 w-5" /> Table talk
          {spend && (
            <span className="text-xs text-cream/60" title="Estimated AI spend this match">
              · AI {spend}
            </span>
          )}
        </button>
      </aside>
      {/* screen readers hear each action as it happens, and when it's their turn */}
      <ol aria-live="polite" aria-relevant="additions" className="sr-only">
        {entries.slice(-6).map((entry) => (
          <li key={entry.id}>
            {entry.text}
            {entry.say && `. They say: ${entry.say}`}
            {entry.why && `. Their reason: ${entry.why}`}
          </li>
        ))}
        {yourTurn && <li key={yourTurn.key}>{yourTurn.text}</li>}
      </ol>
    </>
  );
}

export function HeaderButton({ label, icon, onClick, pressed }: { label: string; icon: IconName; onClick: () => void; pressed?: boolean }) {
  return (
    <button aria-label={label} title={label} onClick={onClick} aria-pressed={pressed} className="header-btn">
      <Icon name={icon} className="h-5 w-5" />
    </button>
  );
}

type TableHeaderProps = {
  stack: ReactNode; // shown in the chip pill
  status: ReactNode; // hand, blinds... (large screens only)
  children: ReactNode; // the header buttons
  onHome?: () => void; // while seated, the home link asks you to stand up instead of leaving
};

/** The bar above the table: home link, your chips, the hand status and the header buttons. */
export function TableHeader({ stack, status, children, onHome }: TableHeaderProps) {
  const askToStand = (e: MouseEvent) => {
    if (onHome) {
      e.preventDefault();
      onHome();
    }
  };
  return (
    <header className="flex items-center justify-between gap-2 border-b-2 border-[#c9965c]/60 bg-wine/90 px-3 py-2 sm:px-6">
      <Link href="/" aria-label="Home" onClick={askToStand} className="flex items-center gap-2 font-display text-lg tracking-wide sm:text-2xl">
        <SpadeBadge />
        <span className="hidden sm:inline">
          <BrandName />
        </span>
      </Link>
      <div className="hidden items-center gap-2 rounded-full border border-gold/40 bg-black/30 px-4 py-1 font-display text-lg md:flex">
        <span className="chip" /> {stack}
      </div>
      {/* the right margin leaves room for the music button fixed in the corner (app/music-button.tsx) */}
      <div className="mr-[2.625rem] flex items-center gap-1.5 sm:mr-12 sm:gap-2">
        <span className="mr-2 hidden text-sm text-cream/70 lg:block">{status}</span>
        {children}
      </div>
    </header>
  );
}

/** "Your turn. 40 to call. ..." for screen readers; a new key every turn so it is announced again. */
export function yourTurnLine(game: Game, me: number) {
  if (me < 0 || game.turn !== me || game.street === "done") {
    return undefined;
  }
  const { owe } = legal(game);
  const toCall = owe ? `${owe} to call.` : "You can check.";
  return {
    key: `${game.hand}-${game.history.length}`,
    text: `Your turn. ${toCall} Press F to fold, C to ${owe ? "call" : "check"}, R to raise.`,
  };
}

/**
 * While `seated`, the Stand button is the only way out: the browser asks before a reload or closing the tab (and a
 * reload resumes the same game), and Back opens the stand-up prompt instead of leaving the page.
 */
export function useLeaveGuard(seated: boolean, onLeaveAttempt: () => void) {
  const leaveAttempt = useEffectEvent(onLeaveAttempt);
  useEffect(() => {
    if (!seated) {
      return;
    }
    const askBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = ""; // older browsers need this to show the prompt
    };
    // An extra history entry for this page: Back only steps off it, so we stay here and put it back.
    const addGuardEntry = () => window.history.pushState({ ...window.history.state, standGuard: true }, "");
    if (!window.history.state?.standGuard) {
      addGuardEntry();
    }
    const onBack = () => {
      addGuardEntry();
      leaveAttempt();
    };
    window.addEventListener("beforeunload", askBeforeUnload);
    window.addEventListener("popstate", onBack);
    return () => {
      window.removeEventListener("beforeunload", askBeforeUnload);
      window.removeEventListener("popstate", onBack);
    };
  }, [seated]);
}

type StandDialogProps = {
  detail: string; // what standing up means at this table
  busy?: boolean;
  error?: string;
  onStand: () => void;
  onStay: () => void;
};

/** "Stand up and leave the table?" with Stand up and Stay buttons. */
export function StandDialog({ detail, busy, error, onStand, onStay }: StandDialogProps) {
  return (
    <div className="anim-fade fixed inset-0 z-50 grid place-items-center bg-black/60 p-4" onClick={onStay}>
      <div role="dialog" aria-modal aria-labelledby="stand-title" className="anim-modal panel max-w-md p-8 text-center" onClick={(e) => e.stopPropagation()}>
        <h2 id="stand-title" className="font-display text-3xl font-bold text-white">
          STAND UP?
        </h2>
        <p className="mt-3 text-cream/80">{detail}</p>
        {error && (
          <p role="alert" className="mt-3 text-red-200">
            {error}
          </p>
        )}
        <div className="mt-6 flex justify-center gap-3">
          <button autoFocus className="rounded-full px-5 py-2 ring-1 ring-gold/40 hover:bg-black/30" onClick={onStay}>
            STAY
          </button>
          <button className="btn-gold disabled:opacity-50" disabled={busy} onClick={onStand}>
            STAND UP
          </button>
        </div>
      </div>
    </div>
  );
}
