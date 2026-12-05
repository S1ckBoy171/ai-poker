"use client";

import { useState, type FormEvent } from "react";
import { CHAT_MAX_LENGTH, REACTIONS, type ChatMessage, type Reaction } from "@/lib/table-chat";

type ChatPanelProps = {
  messages: ChatMessage[];
  me: number;
  colorOf: (seat: number) => string; // a player's color, as on their avatar
  onSay: (text: string) => Promise<boolean>; // true once it's sent (the box clears)
  onReact: (emoji: Reaction) => void;
  error?: string;
  className?: string; // where it sits: floating over the table, or in the lobby card
};

/** Friend-table chat: the messages, newest at the bottom, a row of quick reactions, and a box to type in. */
export function ChatPanel({ messages, me, colorOf, onSay, onReact, error, className = "" }: ChatPanelProps) {
  const [draft, setDraft] = useState("");
  const [sending, setSending] = useState(false);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (!draft.trim() || sending) {
      return;
    }
    setSending(true);
    if (await onSay(draft)) {
      setDraft("");
    }
    setSending(false);
  };

  return (
    <section aria-label="Table chat" className={`flex flex-col gap-2 rounded-2xl bg-black/75 p-3 text-left text-sm ring-1 ring-gold/25 backdrop-blur ${className}`}>
      <ol aria-live="polite" aria-relevant="additions" className="flex max-h-[30vh] min-h-16 flex-col-reverse overflow-y-auto">
        {messages.length === 0 && <li className="py-1 text-cream/55">No messages yet. Say hi.</li>}
        {messages.toReversed().map((message) => (
          <li key={message.id} className="break-words py-0.5 text-cream/90">
            <span className="font-bold" style={{ color: message.seat >= 0 ? colorOf(message.seat) : undefined }}>
              {message.seat === me ? "You" : message.name}
            </span>{" "}
            {message.text}
          </li>
        ))}
      </ol>
      <div role="group" aria-label="React" className="flex flex-wrap gap-1">
        {REACTIONS.map((emoji) => (
          <button
            key={emoji}
            type="button"
            onClick={() => onReact(emoji)}
            aria-label={`React ${emoji}`}
            className="grid h-8 w-8 place-items-center rounded-full bg-white/5 text-lg transition-transform hover:scale-110 hover:bg-white/15"
          >
            {emoji}
          </button>
        ))}
      </div>
      <form onSubmit={submit} className="flex gap-2">
        <input
          aria-label="Message"
          placeholder="Say something…"
          maxLength={CHAT_MAX_LENGTH}
          className="field w-full"
          value={draft}
          onChange={(e) => setDraft(e.target.value)}
        />
        <button disabled={sending || !draft.trim()} className="rounded-full bg-gold px-3 font-display text-wine disabled:opacity-50">
          SEND
        </button>
      </form>
      {error && (
        <p role="alert" className="text-red-200">
          {error}
        </p>
      )}
    </section>
  );
}
