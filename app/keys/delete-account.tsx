"use client";

// Delete your account for good: settings, saved keys, hand history and built agents go with it.
import { useRouter } from "next/navigation";
import { useState, type FormEvent } from "react";
import { authClient } from "@/lib/auth-client";

export function DeleteAccount() {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const deleteAccount = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError("");
    const { error: failed } = await authClient.deleteUser({ password });
    if (failed) {
      setError(failed.message ?? "Could not delete your account.");
      setBusy(false);
      return;
    }
    router.push("/login");
  };

  return (
    <section aria-labelledby="delete-account-title" className="panel mt-8 p-5 sm:p-8">
      <h2 id="delete-account-title" className="font-display text-2xl tracking-wide text-white">
        DELETE ACCOUNT
      </h2>
      <p className="mt-1 text-sm text-cream/70">
        Removes your account with its settings, saved keys, hand history and agents. This can&apos;t be undone.
      </p>
      {!open && (
        <button
          type="button"
          onClick={() => setOpen(true)}
          className="mt-3 rounded-lg px-3 py-1.5 text-sm text-red-200 ring-1 ring-red-200/40 transition-colors hover:bg-red-900/40"
        >
          Delete my account
        </button>
      )}
      {open && (
        <form onSubmit={deleteAccount} className="mt-3 flex flex-wrap gap-2">
          <input
            type="password"
            autoComplete="current-password"
            required
            aria-label="Your password"
            placeholder="your password, to confirm"
            className="field min-w-0 flex-1"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          <button
            disabled={busy || !password}
            className="rounded-lg bg-red-800 px-4 py-2 font-bold text-white transition-colors hover:bg-red-700 disabled:opacity-50"
          >
            DELETE FOR GOOD
          </button>
          <button type="button" onClick={() => setOpen(false)} className="px-3 text-sm text-cream/70 underline hover:text-cream">
            Cancel
          </button>
        </form>
      )}
      {error && (
        <p role="alert" className="mt-3 text-sm text-red-200">
          {error}
        </p>
      )}
    </section>
  );
}
