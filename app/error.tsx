"use client"; // error boundaries must be Client Components

import { useEffect } from "react";
import { ErrorCard } from "./error-card";

/** Shown in place of a page that crashed; the root layout (and the music button) stay. */
export default function Error({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => console.error(error), [error]);
  const digest = error instanceof Error && "digest" in error ? String(error.digest) : undefined;
  return (
    <ErrorCard
      title="Something went wrong"
      actions={
        <button onClick={() => retry()} className="btn-gold">
          Try again
        </button>
      }
    >
      <p>This page hit an error. Your chips and saved agents are safe.</p>
      {digest && <p className="mt-2 text-sm text-cream/60">Error code {digest}</p>}
    </ErrorCard>
  );
}
