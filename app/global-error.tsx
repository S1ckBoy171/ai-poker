"use client"; // error boundaries must be Client Components

import { useEffect } from "react";
import "./globals.css";

/**
 * Shown when the root layout itself fails, in place of it, so it brings its own <html> and <body>. Kept to plain
 * markup (no fonts or shared components) since whatever broke the layout may break those too.
 */
export default function GlobalError({ error, retry }: { error: unknown; retry: () => void }) {
  useEffect(() => console.error(error), [error]);
  return (
    <html lang="en">
      <body className="grid min-h-screen place-items-center p-6">
        <title>Something went wrong · Agent Hold&apos;em</title>
        <div className="panel w-full max-w-md p-8 text-center">
          <h1 className="mb-3 text-3xl font-bold">Something went wrong</h1>
          <p className="mb-8">The app hit an error while loading. Try again in a moment.</p>
          <div className="flex flex-wrap justify-center gap-3">
            <button onClick={() => retry()} className="btn-gold">
              Try again
            </button>
            {/* A plain link on purpose: a full page load starts over even if client navigation is what broke. */}
            {/* eslint-disable-next-line @next/next/no-html-link-for-pages */}
            <a href="/" className="btn-gold">
              Back to the lobby
            </a>
          </div>
        </div>
      </body>
    </html>
  );
}
