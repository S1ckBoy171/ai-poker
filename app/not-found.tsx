import type { Metadata } from "next";
import { ErrorCard } from "./error-card";

export const metadata: Metadata = { title: "Page not found · Agent Hold'em" };

export default function NotFound() {
  return (
    <ErrorCard title="Page not found">
      <p>There&apos;s no table here. The link may be old, or the table may have closed.</p>
    </ErrorCard>
  );
}
