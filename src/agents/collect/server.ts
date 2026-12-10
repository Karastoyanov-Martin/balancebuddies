/*
 * Task 1's evidence collection on the dev server (npm run dev only; wired in vite.config.ts), like the other live
 * agents: the page posts the designer's settings, the crawler and the four collectors run here in Node with the key
 * from the terminal's OPENROUTER_API_KEY (or LLM_API_KEY), progress streams back as JSON lines, and every run is saved
 * under runs/collect/ with its searches, prompts, answers and checks. "Crawler only" needs no key. BB_TEST_AGENTS=1
 * uses the rule-based test collectors (free; the crawler still reads the real Reddit archive). BB_ARCHIVE_URL points
 * the crawler at another copy of the archive's API (for offline tests), e.g. http://localhost:8787/api; likewise
 * BB_METATFT_API and BB_METATFT_DATA for MetaTFT's statistics and names.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { baselineData } from '../../data';
import { catalogOf } from '../investigate/pools';
import type { CollectClient } from './agents';
import { ArchiveClient } from './archive';
import { liveCollectClients } from './live';
import { RuleBasedCollectClient } from './rulebased';
import { runCollection } from './run';
import { readSettings } from './settings';
import type { CollectDelta, CollectEvent, CollectionRun, CollectorId, CollectSettings } from './types';

export interface CollectEnv {
  apiKey: string;
  testAgents: boolean;
  /** the project folder; records go to runs/collect under it */
  root: string;
}

export function collectStatus(env: CollectEnv): { live: boolean; crawler: boolean; agents: string; reason: string } {
  if (env.testAgents) return { live: true, crawler: true, agents: 'Rule-based test collectors (BB_TEST_AGENTS)', reason: '' };
  if (!env.apiKey) return { live: false, crawler: true, agents: 'Your chosen models via OpenRouter', reason: 'Set OPENROUTER_API_KEY in this terminal, then start npm run dev again (Crawler only needs no key).' };
  return { live: true, crawler: true, agents: 'Your chosen models via OpenRouter (key in the terminal)', reason: '' };
}

/** why this request cannot run here (null = it can) */
export function cannotRun(env: CollectEnv, s: CollectSettings): string | null {
  if (s.mode === 'crawler') return null;
  const st = collectStatus(env);
  return st.live ? null : st.reason;
}

export function readCollectRequest(body: unknown): { settings: CollectSettings } {
  const b = (body ?? {}) as Record<string, unknown>;
  return { settings: readSettings(b.settings) };
}

export type CollectMessage = { type: 'event'; event: CollectEvent } | { type: 'delta'; delta: CollectDelta } | { type: 'done'; run: CollectionRun; file: string } | { type: 'error'; message: string };

/** Save a run under runs/collect/ and return its path (relative to the project). */
export function saveCollection(run: CollectionRun, root: string): string {
  const dir = join(root, 'runs', 'collect');
  mkdirSync(dir, { recursive: true });
  const name = `collect-${run.settings.patch}-${run.settings.mode.replace('+', '-')}-${run.startedAt.replace(/[:.]/g, '-')}.json`;
  writeFileSync(join(dir, name), JSON.stringify(run, null, 1));
  return `runs/collect/${name}`;
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

export function testCollectClients(delayMs = 0): { clients: Record<CollectorId, CollectClient>; referee: CollectClient } {
  const wrap = (v: 'A' | 'B'): CollectClient => {
    const rb = new RuleBasedCollectClient(v);
    return { name: rb.name, model: rb.model, complete: async (r) => (await sleep(400 + delayMs), rb.answer(r)), search: async () => (await sleep(200 + delayMs), rb.search()) };
  };
  const a = wrap('A');
  const b = wrap('B');
  return { clients: { quantA: a, quantB: b, qualA: a, qualB: b }, referee: a };
}

/** One collection, reported through `send`; `stopped()` = the page went away (no new request goes out). */
export async function runCollectionLive(req: { settings: CollectSettings }, env: CollectEnv, send: (m: CollectMessage) => void, stopped: () => boolean): Promise<void> {
  const s = req.settings;
  const { clients, referee } = s.mode === 'crawler' ? { clients: {}, referee: null } : env.testAgents ? testCollectClients(Number(process.env.BB_TEST_DELAY_MS) || 0) : await liveCollectClients(env.apiKey, s, stopped);
  const archive = new ArchiveClient({ stopped, base: process.env.BB_ARCHIVE_URL || undefined, onWait: (text) => send({ type: 'event', event: { who: 'crawler', state: 'waiting', text } }) });
  const reasoning = { ...Object.fromEntries(Object.entries(s.agents).map(([k, v]) => [k, v.reasoning])), referee: s.referee.reasoning } as Record<CollectorId | 'referee', string>;
  const metatft = { api: process.env.BB_METATFT_API || undefined, data: process.env.BB_METATFT_DATA || undefined };
  const run = await runCollection(s, { archive, clients, referee: s.refereeOn ? referee : null, catalog: catalogOf(baselineData()), stopped, reasoning, metatft, onEvent: (event) => send({ type: 'event', event }), onDelta: (delta) => send({ type: 'delta', delta }) });
  if (stopped()) return;
  const file = saveCollection(run, env.root);
  send({ type: 'done', run, file });
}
