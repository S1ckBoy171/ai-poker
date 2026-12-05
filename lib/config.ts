// Table + agent settings shared by the UI and the API routes. API keys are not in here: they live only in the DB.

export type Provider = "anthropic" | "openai" | "openrouter";
export type Effort = "default" | "low" | "medium" | "high";
export type Agent = { name: string; provider: Provider; model: string; effort: Effort };
/** One of your saved agents (Build Your Agent), playing your seat under the strict-turn rules. */
export type MyAgent = { id: string; name: string; provider: Provider; turnSeconds: number };

export type Config = {
  seats: number; // players at the table, 2-9: you (when playing) plus 1-8 bots
  speed: "fast" | "normal";
  stack: number; // every player starts with this many chips
  bb: number;
  rebuy: boolean;
  topOff: boolean;
  playing: boolean; // you sit in seat 1 (index 0)
  myAgent: MyAgent | null; // when set (and playing), your saved agent plays seat 1 for you
  reveal: boolean;
  agents: Agent[]; // one per seat (9); seat 0 is only used when you're not playing
};

export const PROVIDERS: Record<Provider, { label: string; color: string; models: string[] }> = {
  anthropic: {
    label: "Anthropic",
    color: "#d97757",
    models: ["claude-opus-5-5", "claude-sonnet-5-5", "claude-haiku-5-5", "claude-fable-5-1"],
  },
  openai: {
    label: "OpenAI",
    color: "#10a37f",
    models: ["gpt-6.1-sol", "gpt-6-sol", "gpt-6-luna", "gpt-6-astra"],
  },
  openrouter: {
    label: "OpenRouter",
    color: "#7c7ff5",
    models: ["google/gemini-3.8-flash", "x-ai/grok-4.7", "deepseek/deepseek-v4.1-flash", "qwen/qwen3.8-max-prime", "anthropic/claude-sonnet-5.5", "openai/gpt-6.1-sol"],
  },
};
export const PROVIDER_IDS = Object.keys(PROVIDERS) as Provider[];

export const isProvider = (value: unknown): value is Provider => typeof value === "string" && Object.hasOwn(PROVIDERS, value);

/** Guess the provider from the key's prefix. */
export function guessProvider(key: string): Provider | null {
  if (key.startsWith("sk-ant-")) {
    return "anthropic";
  }
  if (key.startsWith("sk-or-")) {
    return "openrouter";
  }
  if (key.startsWith("sk-")) {
    return "openai";
  }
  return null;
}

/** A model an API key can use, as /api/models lists it. */
export type ModelOption = {
  id: string;
  name: string;
  effort?: boolean; // whether its reasoning effort can be set; missing when the provider doesn't say
};
export const MIN_SEATS = 2;
export const MAX_SEATS = 9;
export const EFFORTS: Effort[] = ["default", "low", "medium", "high"];

/** The turn-time choices for a match, in seconds: 5 s (quick match) up to 5 minutes. */
/** The longest one bot-table AI turn may take on the server, its one retry included; then the house bot plays it. */
export const AI_CALL_MS = 60_000;
export const TURN_SECONDS = [5, 10, 15, 30, 60, 90, 120, 180, 300];
export const isTurnSeconds = (value: unknown): value is number => typeof value === "number" && TURN_SECONDS.includes(value);
export const DEFAULT_AGENT_TURN_SECONDS = 15;

const agent = (name: string, provider: Provider, model: string): Agent => ({ name, provider, model, effort: "low" });

export const DEFAULTS: Config = {
  seats: 5,
  speed: "normal",
  stack: 1000,
  bb: 20,
  rebuy: false,
  topOff: false,
  playing: true,
  myAgent: null,
  reveal: false,
  agents: [
    agent("Haiku", "anthropic", "claude-haiku-5-5"),
    agent("Opus", "anthropic", "claude-opus-5-5"),
    agent("Sol", "openai", "gpt-6.1-sol"),
    agent("Gemini", "openrouter", "google/gemini-3.8-flash"),
    agent("Grok", "openrouter", "x-ai/grok-4.7"),
    agent("Sonnet", "anthropic", "claude-sonnet-5-5"),
    agent("Luna", "openai", "gpt-6-luna"),
    agent("DeepSeek", "openrouter", "deepseek/deepseek-v4.1-flash"),
    agent("Qwen", "openrouter", "qwen/qwen3.8-max-prime"),
  ],
};

/** Fill gaps and clamp anything untrusted (old DB rows, request bodies) into a valid Config. */
export function normalize(raw: unknown): Config {
  const fields = raw && typeof raw === "object" ? raw : {};
  // Typed as a Config only so each field can be read; every value is still checked below.
  const merged = { ...DEFAULTS, ...fields } as Config;
  const bb = Math.max(2, wholeNumber(merged.bb, DEFAULTS.bb));
  const seats = Math.min(MAX_SEATS, Math.max(MIN_SEATS, wholeNumber(merged.seats, DEFAULTS.seats)));
  const savedAgents = Array.isArray(merged.agents) ? merged.agents : [];
  return {
    seats,
    speed: merged.speed === "fast" ? "fast" : "normal",
    bb,
    stack: Math.max(bb, wholeNumber(merged.stack, DEFAULTS.stack)),
    rebuy: Boolean(merged.rebuy),
    topOff: Boolean(merged.topOff),
    playing: Boolean(merged.playing),
    myAgent: normalizeMyAgent(merged.myAgent),
    reveal: Boolean(merged.reveal),
    agents: DEFAULTS.agents.map((fallback, seat) => normalizeAgent(savedAgents[seat], fallback)),
  };
}

/** `value` rounded to a whole number, or `fallback` when that is 0 or not a number. */
function wholeNumber(value: unknown, fallback: number): number {
  return Math.round(Number(value)) || fallback;
}

/** A saved agent's id is checked against the account when it plays; here only its shape is. */
function normalizeMyAgent(saved: unknown): MyAgent | null {
  if (!saved || typeof saved !== "object") {
    return null;
  }
  const { id, name, provider, turnSeconds } = saved as Record<string, unknown>;
  const validId = typeof id === "string" && id.length > 0 && id.length <= 64;
  const validName = typeof name === "string" && name.trim().length > 0;
  if (!validId || !validName || !isProvider(provider)) {
    return null;
  }
  return { id, name: name.trim().slice(0, 24), provider, turnSeconds: isTurnSeconds(turnSeconds) ? turnSeconds : DEFAULT_AGENT_TURN_SECONDS };
}

function normalizeAgent(saved: Agent | undefined, fallback: Agent): Agent {
  const merged = { ...fallback, ...saved };
  return {
    name: String(merged.name).slice(0, 24) || fallback.name,
    provider: merged.provider in PROVIDERS ? merged.provider : fallback.provider,
    model: String(merged.model).trim().slice(0, 120) || fallback.model,
    effort: EFFORTS.includes(merged.effort) ? merged.effort : fallback.effort,
  };
}

/** DB ids for API keys: one per provider, plus optional per-seat overrides. */
export const KEY_ID = /^(anthropic|openai|openrouter|seat:[0-8])$/;
