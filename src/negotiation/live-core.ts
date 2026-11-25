/*
 * Live negotiations, the part that runs anywhere: in Node on the dev server (live-runs.ts adds the key from the
 * terminal and saves every record under runs/ui) and in the browser (GitHub Pages: the key the designer entered on the
 * Overview page, records kept in the page and downloadable). The page posts — or passes — what to run: the setup it
 * built from Tasks 1–2 (template.ts) or a seeded scenario, how many negotiations, and whether they run at the same
 * time. Every step is reported as one message (LiveMessage), the same in both places.
 */
import { baselineData } from '../data';
import { checkKey, LUNA, stoppableFetch } from '../live/openrouter';
import { evaluateRecord, type AnswerKey, type GateResult } from './evaluate';
import { OpenAiCompatibleClient, type LlmClient } from './llm';
import { runNegotiation } from './orchestrator';
import { SCENARIOS } from './scenarios';
import { setupProblems } from './template';
import type { CallLog, NegEvent, NegotiationRecord, NegotiationSetup } from './types';

/** the live setup that held up in batches 10–11: GPT-6 Luna for every role, a little reasoning for advocates, more for the drafter */
export const LIVE_MODEL = LUNA;
export const MAX_RUNS = 30;

export interface LiveRequest {
  /** what to negotiate: a setup built from Tasks 1–2 (template.ts), or a seeded scenario with the designer's weights */
  setup: NegotiationSetup;
  /** the seeded scenario's answer key, for its gates (none for a setup built from Tasks 1–2) */
  key: AnswerKey | null;
  runs: number;
  /** all at once (true) or one after another */
  parallel: boolean;
  /** seed of run 1; run i uses seed + i − 1 (the code's own random choices; the model's sampling stays random) */
  seed: number;
}

export type LiveMessage =
  /** file: where the dev server saves the records (null in the browser: the page keeps them) */
  | { type: 'start'; runs: { run: number; seed: number }[]; agents: string; file: string | null }
  | { type: 'running'; run: number }
  | { type: 'event'; run: number; event: NegEvent }
  /** a model call as it is logged, so the page can show each agent's answer while the run goes on */
  | { type: 'call'; run: number; call: CallLog }
  | { type: 'done'; run: number; record: NegotiationRecord & { gates?: GateResult[] } }
  | { type: 'failed'; run: number; message: string }
  | { type: 'end'; stopped: boolean }
  /** the batch could not start (key refused, OpenRouter unreachable, …) */
  | { type: 'error'; message: string };

/**
 * The page's request, checked: a setup built from Tasks 1–2 ({ setup }) or a seeded scenario ({ scenarioId, weights });
 * anything that cannot run is refused with a message the page shows.
 */
export function readRequest(body: unknown): LiveRequest {
  const b = (body ?? {}) as Record<string, unknown>;
  const runs = Number(b.runs ?? 1);
  if (!Number.isInteger(runs) || runs < 1 || runs > MAX_RUNS) throw new Error(`The number of negotiations must be a whole number from 1 to ${MAX_RUNS}.`);
  const seed = Number(b.seed ?? 1);
  const common = { runs, parallel: b.parallel !== false, seed: Number.isInteger(seed) && seed > 0 ? seed : 1 };
  if (b.setup) {
    const setup = b.setup as NegotiationSetup;
    if (setup.schema !== 'balancebuddies.negotiation-setup/draft-0.2' || !Array.isArray(setup.communities) || !Array.isArray(setup.params))
      throw new Error('The page sent a setup this engine cannot read.');
    if (setup.communities.length > 12 || setup.params.length > 16) throw new Error('Too many communities or parameters for one negotiation.');
    const problems = setupProblems(setup, baselineData());
    if (problems.length) throw new Error(problems.join(' '));
    return { setup, key: SCENARIOS[setup.scenarioId]?.key ?? null, ...common };
  }
  const scenarioId = String(b.scenarioId ?? '');
  const sc = SCENARIOS[scenarioId];
  if (!sc) throw new Error(`Unknown scenario "${scenarioId}".`);
  const given = (b.weights ?? {}) as Record<string, unknown>;
  const setup: NegotiationSetup = {
    ...sc.setup,
    communities: sc.setup.communities.map((c) => {
      const w = given[c.id];
      return { ...c, weight: typeof w === 'number' && Number.isFinite(w) && w >= 0 && w <= 100 ? w : c.weight };
    }),
  };
  return { setup, key: sc.key, ...common };
}

/** The live clients: GPT-6 Luna for the advocates (reasoning low) and the drafter (medium), after a free key check. */
export async function liveNegotiationClients(apiKey: string, stopped: () => boolean, where?: string): Promise<{ client: LlmClient; drafterClient: LlmClient }> {
  await checkKey(apiKey, where);
  const fetchImpl = stoppableFetch(stopped);
  const make = (reasoning: 'low' | 'medium') => new OpenAiCompatibleClient({ apiKey, model: LIVE_MODEL, reasoning, probe: true, fetchImpl });
  const advocates = make('low');
  const drafter = make('medium');
  // ask OpenRouter what the model accepts before the first call (GPT-6 Luna takes no temperature)
  await advocates.prepare();
  await drafter.prepare();
  return { client: advocates, drafterClient: drafter };
}

export interface BatchOptions {
  client: LlmClient;
  drafterClient?: LlmClient;
  /** which agents ran, for the page */
  agents: string;
  /** where the records go (dev server), or null (browser) */
  file: string | null;
  /** keep a finished record (the dev server appends it to its file) */
  save?: (record: NegotiationRecord & { gates?: GateResult[] }) => void;
  stamp?: string;
}

/**
 * Run the requested negotiations and report every step through `send`. `stopped()` turns true when the page goes away
 * or presses Stop: from then on no new model call goes out, calls already on their way finish, and the unfinished runs
 * are reported as stopped and not saved.
 */
export async function runBatch(req: LiveRequest, o: BatchOptions, send: (m: LiveMessage) => void, stopped: () => boolean): Promise<void> {
  const base = req.setup;
  const stamp = o.stamp ?? new Date().toISOString().replace(/[:.]/g, '-');
  const runs = Array.from({ length: req.runs }, (_, i) => ({ run: i + 1, seed: req.seed + i }));
  send({ type: 'start', runs, agents: o.agents, file: o.file });
  const data = baselineData();
  const one = async ({ run, seed }: { run: number; seed: number }): Promise<void> => {
    if (stopped()) return send({ type: 'failed', run, message: 'Stopped before it started.' });
    send({ type: 'running', run });
    const setup: NegotiationSetup = { ...base, protocol: { ...base.protocol, seed } };
    try {
      const rec = await runNegotiation(setup, { client: o.client, drafterClient: o.drafterClient, data, runId: `${base.scenarioId}-ui-${stamp}-${run}`, onEvent: (event) => send({ type: 'event', run, event }), onCall: (call) => send({ type: 'call', run, call }) });
      if (stopped()) return send({ type: 'failed', run, message: 'Stopped: this run was not saved.' });
      // gates need an answer key: only the seeded scenarios have one
      const record = req.key ? { ...rec, gates: evaluateRecord(rec, req.key, data) } : rec;
      o.save?.(record);
      send({ type: 'done', run, record });
    } catch (e) {
      send({ type: 'failed', run, message: stopped() ? 'Stopped: this run was not saved.' : (e as Error).message });
    }
  };
  if (req.parallel) await Promise.all(runs.map(one));
  else for (const r of runs) await one(r);
  send({ type: 'end', stopped: stopped() });
}
