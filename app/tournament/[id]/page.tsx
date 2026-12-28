import { Suspense } from "react";
import { TournamentWatch } from "./watch";

// The page reads the match id from the URL, so it renders at request time inside a Suspense boundary.
export default function TournamentPage() {
  return (
    <Suspense fallback={<main className="grid min-h-dvh place-items-center font-display text-2xl text-gold">Shuffling…</main>}>
      <TournamentWatch />
    </Suspense>
  );
}
