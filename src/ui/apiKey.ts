/*
 * The designer's OpenRouter API key for the live agents when the prototype runs as a static site (GitHub Pages): kept
 * in this browser's localStorage under its own name — never in the project state, so Export and Reset never touch it
 * — and sent only to openrouter.ai.
 *
 * Which agents run: the dev server when it has a key (npm run dev with OPENROUTER_API_KEY; it saves every run under
 * runs/), else the key entered here (the agents run in this browser), else the rule-based agents.
 */
import { create } from 'zustand';
import { checkKey, type KeyInfo } from '../live/openrouter';

const STORE = 'balancebuddies-openrouter-key';
/** where the key comes from, for OpenRouter's refusal message */
export const KEY_WHERE = 'the key on the Overview page';
export const LUNA_AGENTS = 'GPT-6 Luna via OpenRouter';
export const BROWSER_AGENTS = 'GPT-6 Luna via OpenRouter (your key, in this browser)';
export const NEEDS_KEY = 'To run the live agents, enter your OpenRouter API key on the Overview page (or start the prototype with npm run dev and OPENROUTER_API_KEY).';

const read = (): string => {
  try {
    return localStorage.getItem(STORE) ?? '';
  } catch {
    return '';
  }
};

export interface KeyCheck {
  status: 'idle' | 'checking' | 'ok' | 'bad';
  info: KeyInfo | null;
  message: string;
}
const IDLE: KeyCheck = { status: 'idle', info: null, message: '' };

interface ApiKeyState {
  key: string;
  check: KeyCheck;
  /** keep a key in this browser and check it with OpenRouter (free) */
  save: (key: string) => Promise<void>;
  /** forget the key in this browser */
  remove: () => void;
  /** ask OpenRouter whether the key works and what it has left (free) */
  verify: () => Promise<void>;
}

export const useApiKey = create<ApiKeyState>()((set, get) => ({
  key: read(),
  check: IDLE,
  async save(key) {
    const k = key.trim();
    if (!k) return get().remove();
    try {
      localStorage.setItem(STORE, k);
    } catch {
      /* private mode: kept for this page only */
    }
    set({ key: k, check: IDLE });
    await get().verify();
  },
  remove() {
    try {
      localStorage.removeItem(STORE);
    } catch {
      /* nothing stored */
    }
    set({ key: '', check: IDLE });
  },
  async verify() {
    const k = get().key;
    if (!k) return set({ check: IDLE });
    set({ check: { status: 'checking', info: null, message: '' } });
    try {
      const info = await checkKey(k, KEY_WHERE);
      if (get().key === k) set({ check: { status: 'ok', info, message: '' } });
    } catch (e) {
      if (get().key === k) set({ check: { status: 'bad', info: null, message: (e as Error).message } });
    }
  },
}));

/** the key entered in this browser ('' = none) */
export const browserKey = (): string => useApiKey.getState().key;

/** a key shown without giving it away: "sk-or-v1-…a3f9" */
export const maskKey = (k: string): string => (k.length > 14 ? `${k.slice(0, 9)}…${k.slice(-4)}` : '••••');

/** Call `cb` whenever the key is entered, changed or removed (each task then checks again which agents it can use). */
export const onKeyChange = (cb: () => void): (() => void) => useApiKey.subscribe((s, prev) => s.key !== prev.key && cb());

export interface LiveState {
  checked: boolean;
  available: boolean;
  agents: string;
  reason: string;
  /** server: the dev server runs the agents (and saves the runs); browser: this page runs them with the key above */
  mode: 'server' | 'browser' | null;
}

export const UNCHECKED: LiveState = { checked: false, available: false, agents: LUNA_AGENTS, reason: '', mode: null };

/** Which live agents a task can use: the dev server's (asked at `statusUrl`), else the key in this browser, else none. */
export async function liveState(statusUrl: string): Promise<LiveState> {
  try {
    const r = await fetch(statusUrl, { headers: { Accept: 'application/json' } });
    if (r.ok && (r.headers.get('content-type') ?? '').includes('json')) {
      const d = (await r.json()) as { live?: boolean; agents?: string };
      if (d.live) return { checked: true, available: true, agents: d.agents ?? LUNA_AGENTS, reason: '', mode: 'server' };
    }
  } catch {
    /* no dev server (a static site) */
  }
  if (browserKey()) return { checked: true, available: true, agents: BROWSER_AGENTS, reason: '', mode: 'browser' };
  return { checked: true, available: false, agents: LUNA_AGENTS, reason: NEEDS_KEY, mode: null };
}

/** Does the dev server run the live agents itself (npm run dev with OPENROUTER_API_KEY, or the test agents)? */
export async function devServerLive(): Promise<{ live: boolean; agents: string }> {
  try {
    const r = await fetch('/api/negotiate/status', { headers: { Accept: 'application/json' } });
    if (!r.ok || !(r.headers.get('content-type') ?? '').includes('json')) return { live: false, agents: '' };
    const d = (await r.json()) as { live?: boolean; agents?: string };
    return { live: !!d.live, agents: d.agents ?? LUNA_AGENTS };
  } catch {
    return { live: false, agents: '' };
  }
}

