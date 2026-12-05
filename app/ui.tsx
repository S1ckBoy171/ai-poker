// Small presentational pieces shared by the pages, the table and the settings modal (no hooks, server-safe).
import type { CSSProperties } from "react";
import { AVATARS } from "@/lib/avatars";
import type { Card as CardCode } from "@/lib/poker";

const PATHS = {
  x: "M18 6 6 18M6 6l12 12",
  check: "M20 6 9 17l-5-5",
  up: "m5 12 7-7 7 7M12 19V5",
  play: "M7 4v16l13-8z",
  pause: "M7 4h3v16H7zM14 4h3v16h-3z",
  restart: "M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8M3 3v5h5",
  sliders: "M21 4h-7M10 4H3M21 12h-9M8 12H3M21 20h-5M12 20H3M14 2v4M8 10v4M16 18v4",
  chat: "M21 15a2 2 0 0 1-2 2H7l-4 4V5a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2z",
  list: "M8 6h13M8 12h13M8 18h13M3 6h.01M3 12h.01M3 18h.01",
  user: "M12 13a5 5 0 1 0 0-10 5 5 0 0 0 0 10zM20 21a8 8 0 0 0-16 0",
  timer: "M10 2h4M12 14l3-3M12 22a8 8 0 1 0 0-16 8 8 0 0 0 0 16z",
  sound: "M4 9h4l5-4v14l-5-4H4zM16.5 9a4 4 0 0 1 0 6M19 6.5a8 8 0 0 1 0 11",
  muted: "M4 9h4l5-4v14l-5-4H4zM17 9.5l5 5M22 9.5l-5 5",
  music: "M9 18V5l12-2v13M3 18a3 3 0 1 0 6 0 3 3 0 1 0-6 0M15 16a3 3 0 1 0 6 0 3 3 0 1 0-6 0",
  musicOff: "M9 18V5l12-2v13M3 18a3 3 0 1 0 6 0 3 3 0 1 0-6 0M15 16a3 3 0 1 0 6 0 3 3 0 1 0-6 0M2 2l20 20",
  history: "M12 22a10 10 0 1 0 0-20 10 10 0 0 0 0 20zM12 7v5l3.5 2",
  stats: "M3 3v18h18M8 17v-5M13 17V8M18 17v-9",
  stand: "M9 21H5a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h4M16 17l5-5-5-5M21 12H9",
  link: "M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71",
};

export type IconName = keyof typeof PATHS;

export function Icon({ name, className = "h-6 w-6" }: { name: IconName; className?: string }) {
  return (
    <svg
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={2.4}
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden
    >
      <path d={PATHS[name]} />
    </svg>
  );
}

/** The red ♠ badge of the logo. */
export function SpadeBadge({ className = "h-8 w-8" }: { className?: string }) {
  return <span className={`grid ${className} place-items-center rounded-full bg-[#c4202c] text-white shadow ring-2 ring-gold/60`}>♠</span>;
}

/** "AGENT HOLD'EM", for use next to the badge. */
export function BrandName() {
  return (
    <>
      AGENT <span className="text-gold">HOLD&apos;EM</span>
    </>
  );
}

/** Green for chips won, red for chips lost, muted when even. */
export function netColor(amount: number) {
  if (amount > 0) {
    return "text-emerald-300";
  }
  if (amount < 0) {
    return "text-red-300";
  }
  return "text-cream/60";
}

export const DIMS = {
  xs: "h-8 w-[23px] text-[10px]",
  sm: "h-9 w-[26px] text-[10px]",
  md: "h-[52px] w-9 text-sm sm:h-[78px] sm:w-14 sm:text-xl",
  lg: "h-[70px] w-12 text-lg sm:h-[84px] sm:w-[60px] sm:text-xl",
};
const SUITS: Record<string, string> = { s: "♠︎", h: "♥︎", d: "♦︎", c: "♣︎" };

type CardProps = {
  card?: CardCode; // missing (or "") = face down
  size: keyof typeof DIMS;
  win?: boolean; // lifted as part of the winning five
  dim?: boolean; // faded: not part of the winning five
  delay?: number; // ms before the deal animation starts
};

/** A card face, or its back when `card` is missing. */
export function Card({ card, size, win, dim, delay = 0 }: CardProps) {
  const style: CSSProperties = { animationDelay: `${delay}ms` };
  if (!card) {
    return <div className={`card-back ${DIMS[size]}`} style={style} />;
  }
  const rank = card[0] === "T" ? "10" : card[0];
  const suit = card[1];
  const color = suit === "h" || suit === "d" ? "text-[#c8102e]" : "text-zinc-900";
  return (
    <div
      role="img"
      aria-label={rank + suit}
      style={style}
      className={`card ${DIMS[size]} ${win ? "card-win" : ""} ${dim ? "card-dim" : ""} ${color}`}
    >
      <span className="absolute left-[10%] top-[7%] flex flex-col items-center">
        {rank}
        <span>{SUITS[suit]}</span>
      </span>
      <span className="absolute bottom-[5%] right-[9%] text-[1.7em]">{SUITS[suit]}</span>
    </div>
  );
}

/** Pick a seat avatar; the ones already at the table are dimmed but can still be picked. */
export function AvatarPicker({ value, taken = [], onPick }: { value: string; taken?: readonly string[]; onPick: (avatar: string) => void }) {
  return (
    <div role="radiogroup" aria-label="Your avatar" className="flex flex-wrap justify-center gap-1.5">
      {AVATARS.map((avatar) => (
        <button
          key={avatar}
          type="button"
          role="radio"
          aria-checked={value === avatar}
          aria-label={`Avatar ${avatar}`}
          onClick={() => onPick(avatar)}
          className={`grid h-10 w-10 place-items-center rounded-full text-xl transition ${
            value === avatar ? "bg-gold/30 ring-2 ring-gold" : "bg-black/30 ring-1 ring-gold/20 hover:bg-black/50"
          } ${taken.includes(avatar) && value !== avatar ? "opacity-40" : ""}`}
        >
          {avatar}
        </button>
      ))}
    </div>
  );
}
