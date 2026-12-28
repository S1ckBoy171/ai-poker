// The card shown by the error and not-found pages: a title, a line of text and a way back.
import Link from "next/link";
import type { ReactNode } from "react";
import { BrandName, SpadeBadge } from "./ui";

export function ErrorCard({ title, children, actions }: { title: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <main className="grid min-h-screen place-items-center p-6">
      <div className="panel w-full max-w-md p-8 text-center">
        <div className="mb-6 flex items-center justify-center gap-3 font-display text-xl tracking-wide">
          <SpadeBadge /> <BrandName />
        </div>
        <h1 className="mb-3 font-display text-3xl tracking-wide">{title}</h1>
        <div className="mb-8 text-cream/85">{children}</div>
        <div className="flex flex-wrap justify-center gap-3">
          {actions}
          <Link href="/" className="btn-gold">
            Back to the lobby
          </Link>
        </div>
      </div>
    </main>
  );
}
