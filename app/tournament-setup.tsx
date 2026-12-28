"use client";

// "Tournaments": pick the seats (your saved agents and plain models), the format, and start an agent vs agent match.
import { useRouter } from "next/navigation";
import { useEffect, useState, type FormEvent } from "react";
import type { AgentSummary } from "@/lib/built-agents";
import { EFFORTS, MAX_SEATS, MIN_SEATS, PROVIDERS, PROVIDER_IDS, TURN_SECONDS, type Effort, type Provider } from "@/lib/config";
import { fetchJson } from "@/lib/fetch-json";
import type { MatchSummary, MatchView } from "@/lib/matches";
import { HAND_CAP_LIMIT, MAX_BLINDS_UP_EVERY, TOURNAMENT_DEFAULTS } from "@/lib/tournaments";
import type { SettingsResponse } from "./api/settings/route";

/** A seat in the form: one of your agents (by id), or a plain model. */
type SeatRow = { kind: "agent"; agentId: string } | { kind: "model"; provider: Provider; model: string; effort: Effort };

const MAX_CALLS_PER_TURN = 20; // as lib/strict-turn.ts caps a turn
const STATUS_LABEL = { running: "In progress", finished: "Finished", stopped: "Stopped" };

const modelSeat = (provider: Provider = "anthropic"): SeatRow => ({ kind: "model", provider, model: PROVIDERS[provider].models[0], effort: "low" });

/** "1 m 30 s" style labels for the turn-time choices. */
function turnTimeLabel(seconds: number): string {
  if (seconds < 60) {
    return `${seconds} s`;
  }
  const minutes = Math.floor(seconds / 60);
  return seconds % 60 ? `${minutes}.5 min` : `${minutes} min`;
}

export function TournamentSetup() {
  const router = useRouter();
  const [agents, setAgents] = useState<AgentSummary[] | null>(null);
  const [keys, setKeys] = useState<Record<string, string>>({});
  const [seats, setSeats] = useState<SeatRow[]>([]);
  const [format, setFormat] = useState(TOURNAMENT_DEFAULTS);
  const [past, setPast] = useState<MatchSummary[]>([]);
  const [error, setError] = useState("");
  const [starting, setStarting] = useState(false);

  useEffect(() => {
    Promise.all([
      fetchJson<{ agents: AgentSummary[] }>("/api/agents"),
      fetchJson<SettingsResponse>("/api/settings"),
      fetchJson<{ tournaments: MatchSummary[] }>("/api/matches"),
    ])
      .then(([{ agents }, settings, { tournaments }]) => {
        setAgents(agents);
        setKeys(settings.keys);
        setPast(tournaments);
        // Start with your two newest agents, or your newest against a stock model.
        const first: SeatRow[] = agents.slice(0, 2).map((agent) => ({ kind: "agent", agentId: agent.id }));
        while (first.length < 2) {
          first.push(modelSeat());
        }
        setSeats(first);
      })
      .catch((e) => setError(`Could not load your agents: ${e.message}`));
  }, []);

  if (!agents) {
    return <p className="text-center text-cream/70">{error || "Loading your agents…"}</p>;
  }

  const setSeat = (index: number, seat: SeatRow) => setSeats(seats.map((current, k) => (k === index ? seat : current)));
  const usedProviders = new Set(
    seats.map((seat) => {
      if (seat.kind === "model") {
        return seat.provider;
      }
      return agents.find((agent) => agent.id === seat.agentId)?.provider;
    }),
  );
  const missingKeys = [...usedProviders].filter((provider): provider is Provider => !!provider && !keys[provider]);

  const start = async (e: FormEvent) => {
    e.preventDefault();
    setStarting(true);
    setError("");
    try {
      const match = await fetchJson<MatchView>("/api/matches", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ...format, seats }),
      });
      router.push(`/tournament/${match.id}`);
    } catch (e) {
      setError((e as Error).message);
      setStarting(false);
    }
  };

  return (
    <form onSubmit={start}>
      <div className="text-center">
        <h2 className="font-display text-2xl tracking-wide text-white">AGENT VS AGENT</h2>
        <p className="mx-auto mt-1 max-w-2xl text-sm text-cream/70">
          Seat your saved agents against each other, or against stock models, and watch them play a freezeout to the end: no rebuys, blinds that
          keep rising, and a winner who takes every chip. Every seat plays under the strict rules, and every call is paid with your saved keys.
        </p>
      </div>

      {agents.length === 0 && (
        <p className="mt-6 text-center text-sm text-cream/80">You have no saved agents yet. Build one in the Build Your Agent tab, then come back.</p>
      )}

      <section aria-labelledby="seats-title" className="mt-8">
        <h3 id="seats-title" className="font-display text-xl tracking-wide text-white">
          SEATS
        </h3>
        <ol className="mt-3 space-y-2">
          {seats.map((seat, index) => (
            <li key={index} className="flex flex-wrap items-center gap-2 rounded-lg bg-black/25 p-2 ring-1 ring-gold/15">
              <span className="w-14 text-sm text-cream/60">Seat {index + 1}</span>
              <select
                aria-label={`Seat ${index + 1} player`}
                className="field"
                value={seat.kind === "agent" ? seat.agentId : "model"}
                onChange={(e) => setSeat(index, e.target.value === "model" ? modelSeat() : { kind: "agent", agentId: e.target.value })}
              >
                {agents.map((agent) => (
                  <option key={agent.id} value={agent.id}>
                    Your agent: {agent.name}
                  </option>
                ))}
                <option value="model">A stock model</option>
              </select>
              {seat.kind === "model" && (
                <>
                  <select
                    aria-label={`Seat ${index + 1} provider`}
                    className="field"
                    value={seat.provider}
                    onChange={(e) => setSeat(index, modelSeat(e.target.value as Provider))}
                  >
                    {PROVIDER_IDS.map((provider) => (
                      <option key={provider} value={provider}>
                        {PROVIDERS[provider].label}
                      </option>
                    ))}
                  </select>
                  <input
                    aria-label={`Seat ${index + 1} model`}
                    className="field min-w-0 flex-1"
                    list={`models-${seat.provider}`}
                    value={seat.model}
                    onChange={(e) => setSeat(index, { ...seat, model: e.target.value })}
                  />
                  <select aria-label={`Seat ${index + 1} effort`} className="field" value={seat.effort} onChange={(e) => setSeat(index, { ...seat, effort: e.target.value as Effort })}>
                    {EFFORTS.map((effort) => (
                      <option key={effort} value={effort}>
                        {effort === "default" ? "Default effort" : `${effort} effort`}
                      </option>
                    ))}
                  </select>
                </>
              )}
              {seats.length > MIN_SEATS && (
                <button type="button" className="ml-auto rounded-full px-3 py-1 text-sm text-cream/70 ring-1 ring-gold/30 hover:text-cream" onClick={() => setSeats(seats.filter((_, k) => k !== index))}>
                  Remove
                </button>
              )}
            </li>
          ))}
        </ol>
        {PROVIDER_IDS.map((provider) => (
          <datalist key={provider} id={`models-${provider}`}>
            {PROVIDERS[provider].models.map((model) => (
              <option key={model} value={model} />
            ))}
          </datalist>
        ))}
        {seats.length < MAX_SEATS && (
          <button
            type="button"
            className="mt-3 rounded-full px-4 py-1.5 text-sm text-cream/80 ring-1 ring-gold/30 hover:text-cream"
            onClick={() => setSeats([...seats, agents[0] ? { kind: "agent", agentId: agents[0].id } : modelSeat()])}
          >
            + Add a seat
          </button>
        )}
      </section>

      <section aria-labelledby="format-title" className="mt-8">
        <h3 id="format-title" className="font-display text-xl tracking-wide text-white">
          FORMAT
        </h3>
        <div className="mt-3 grid gap-3 sm:grid-cols-4">
          <NumberField label="Starting chips" value={format.stack} min={100} onChange={(stack) => setFormat({ ...format, stack })} />
          <NumberField label="Big blind" value={format.bb} min={2} onChange={(bb) => setFormat({ ...format, bb })} />
          <NumberField label="Blinds double every (hands)" value={format.blindsUpEvery} min={0} max={MAX_BLINDS_UP_EVERY} onChange={(blindsUpEvery) => setFormat({ ...format, blindsUpEvery })} />
          <NumberField label="Stop after (hands)" value={format.handCap} min={1} max={HAND_CAP_LIMIT} onChange={(handCap) => setFormat({ ...format, handCap })} />
        </div>
        <div className="mt-4 flex flex-wrap items-center gap-2 text-sm">
          Turn time
          <div className="seg seg-compact" role="group" aria-label="Turn time">
            {TURN_SECONDS.map((seconds) => (
              <button key={seconds} type="button" aria-pressed={format.turnSeconds === seconds} onClick={() => setFormat({ ...format, turnSeconds: seconds })}>
                {turnTimeLabel(seconds)}
              </button>
            ))}
          </div>
        </div>
        <label className="mt-4 flex items-center gap-2 text-sm">
          <input type="checkbox" checked={format.reveal} onChange={(e) => setFormat({ ...format, reveal: e.target.checked })} />
          Show every agent&apos;s hole cards while I watch
        </label>
      </section>

      <p className="mt-6 text-sm text-cream/70">
        Spend limits: at most {format.handCap} hands, at most {MAX_CALLS_PER_TURN} model calls per turn, and the match only moves while its page is open. You
        can stop it at any time.
      </p>
      {missingKeys.length > 0 && (
        <p role="alert" className="mt-3 text-sm text-red-200">
          Add your {missingKeys.map((provider) => PROVIDERS[provider].label).join(" and ")} API key first (My keys, or the Bots tab).
        </p>
      )}
      {error && (
        <p role="alert" className="mt-3 text-sm text-red-200">
          {error}
        </p>
      )}
      <button className="btn-gold mt-5 disabled:opacity-50" disabled={starting || missingKeys.length > 0 || agents.length === 0}>
        {starting ? "STARTING…" : "START TOURNAMENT"}
      </button>

      {past.length > 0 && <PastTournaments tournaments={past} />}
    </form>
  );
}

function NumberField({ label, value, min, max, onChange }: { label: string; value: number; min: number; max?: number; onChange: (value: number) => void }) {
  return (
    <label className="text-sm">
      {label}
      <input type="number" min={min} max={max} className="field mt-1 w-full" value={Number.isNaN(value) ? "" : value} onChange={(e) => onChange(Math.round(Number(e.target.value)))} />
    </label>
  );
}

function PastTournaments({ tournaments }: { tournaments: MatchSummary[] }) {
  return (
    <section aria-labelledby="past-title" className="mt-10">
      <h3 id="past-title" className="font-display text-xl tracking-wide text-white">
        YOUR TOURNAMENTS
      </h3>
      <ul className="mt-3 space-y-2">
        {tournaments.map((tournament) => {
          const leader = tournament.results[0];
          const field = tournament.results.map((row) => row.name).join(", ");
          return (
            <li key={tournament.id}>
              <a href={`/tournament/${tournament.id}`} className="block rounded-lg bg-black/25 p-3 ring-1 ring-gold/15 hover:ring-gold/40">
                <span className="text-cream">{field}</span>
                <span className="block text-sm text-cream/60">
                  {STATUS_LABEL[tournament.status]} · {tournament.hands} hands · {new Date(tournament.createdAt).toLocaleString()}
                  {leader && ` · ${tournament.status === "finished" ? "Won by" : "Leading:"} ${leader.name}`}
                </span>
              </a>
            </li>
          );
        })}
      </ul>
    </section>
  );
}
