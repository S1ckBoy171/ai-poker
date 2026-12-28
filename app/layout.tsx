import type { Metadata } from "next";
import localFont from "next/font/local";
import "./globals.css";
import { MusicButton } from "./music-button";

// The fonts' latin files live in app/fonts (SIL Open Font License, see the .txt files there), so a build never has
// to download them from Google Fonts.
const lato = localFont({
  variable: "--font-lato",
  src: [
    { path: "./fonts/lato-latin-400-normal.woff2", weight: "400" },
    { path: "./fonts/lato-latin-700-normal.woff2", weight: "700" },
    { path: "./fonts/lato-latin-900-normal.woff2", weight: "900" },
  ],
});
const oswald = localFont({
  variable: "--font-oswald",
  src: [
    { path: "./fonts/oswald-latin-500-normal.woff2", weight: "500" },
    { path: "./fonts/oswald-latin-700-normal.woff2", weight: "700" },
  ],
});

export const metadata: Metadata = {
  title: "Agent Hold'em",
  description: "No-limit Texas Hold'em against AI agents from Anthropic, OpenAI and OpenRouter.",
};

export default function RootLayout({ children }: LayoutProps<"/">) {
  return (
    <html lang="en" className={`${lato.variable} ${oswald.variable} h-full antialiased`}>
      <body className="min-h-full">
        {children}
        <MusicButton />
      </body>
    </html>
  );
}
