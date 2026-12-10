/*
 * The Task 1 agents on the dev server (npm run dev only; wired in vite.config.ts), like Task 2's Persona Creator and
 * Task 3's live runs: the page posts the evidence sources, the three agents run here in Node with the key from the
 * terminal's OPENROUTER_API_KEY (or LLM_API_KEY), progress streams back as JSON lines, and every run is saved under
 * runs/analysis/ with its prompts, answers and checks. BB_TEST_AGENTS=1 uses the rule-based agents instead (free).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { baselineData } from '../../data';
import type { FeedbackPost } from '../../mock/feedback';
import { REASONING_EFFORTS, type ReasoningEffort } from '../../negotiation/llm';
import type { AgentClient } from './common';
import { ANALYST_REASONING, liveClients, SYNTH_REASONING } from './live';
import type { InvestigationInput } from './pools';
import { RuleBasedInvestigationClient } from './rulebased';
import { runInvestigation, type InvestigationEvent, type InvestigationRun } from './run';

export { agentClientFrom, ANALYST_REASONING, INVESTIGATE_MODEL, liveClients, SYNTH_REASONING } from './live';

export interface InvestigateEnv {
  apiKey: string;
  testAgents: boolean;
  /** the project folder; records go to runs/analysis under it */
  root: string;
}

export function investigateStatus(env: InvestigateEnv): { live: boolean; agents: string; reason: string } {
  if (env.testAgents) return { live: true, agents: 'Rule-based Task 1 agents (BB_TEST_AGENTS)', reason: '' };
  if (!env.apiKey) return { live: false, agents: 'GPT-6 Luna via OpenRouter', reason: 'Set OPENROUTER_API_KEY in this terminal, then start npm run dev again.' };
  return { live: true, agents: 'GPT-6 Luna via OpenRouter', reason: '' };
}

export interface InvestigateLiveRequest {
  input: InvestigationInput;
  /** the Synthesizing Agent's reasoning (the analysts stay on medium) */
  reasoning: ReasoningEffort;
}

const text = (x: unknown, max: number) => (typeof x === 'string' ? x.slice(0, max) : x == null ? '' : String(x).slice(0, max));

/** The page's request, checked and trimmed to sane sizes. */
export function readInvestigateRequest(body: unknown): InvestigateLiveRequest {
  const b = (body ?? {}) as Record<string, unknown>;
  const posts: FeedbackPost[] = (Array.isArray(b.posts) ? b.posts.slice(0, 3000) : []).map((x, k) => {
    const p = (x ?? {}) as Record<string, unknown>;
    return {
      id: text(p.id ?? `post-${k}`, 120),
      source: text(p.source ?? 'upload', 80) as FeedbackPost['source'],
      author: text(p.author ?? 'anonymous', 80),
      rank: text(p.rank ?? 'unknown', 40) as FeedbackPost['rank'],
      mode: text(p.mode ?? 'unknown', 40) as FeedbackPost['mode'],
      date: text(p.date, 40),
      text: text(p.text, 4000),
      upvotes: Number(p.upvotes) || 0,
      ...(p.url ? { url: text(p.url, 400) } : {}),
      ...(p.thread ? { thread: text(p.thread, 300) } : {}),
    };
  });
  const tables = (Array.isArray(b.tables) ? b.tables.slice(0, 20) : []).map((x) => {
    const t = (x ?? {}) as Record<string, unknown>;
    return { name: text(t.name ?? 'table.csv', 200), text: text(t.text, 3_000_000), ...(t.note ? { note: text(t.note, 200) } : {}) };
  });
  if (!posts.length && !tables.length) throw new Error('The page sent no evidence: add statistics or feedback in step 1.');
  const reasoning = REASONING_EFFORTS.includes(b.reasoning as ReasoningEffort) ? (b.reasoning as ReasoningEffort) : SYNTH_REASONING;
  return { input: { posts, tables }, reasoning };
}

export type InvestigateMessage = { type: 'event'; event: InvestigationEvent } | { type: 'done'; run: InvestigationRun; file: string } | { type: 'error'; message: string };

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Save a run under runs/analysis/ and return its path (relative to the project). */
export function saveInvestigation(run: InvestigationRun, root: string): string {
  const dir = join(root, 'runs', 'analysis');
  mkdirSync(dir, { recursive: true });
  const name = `task1-${run.synth.agent.name}-${run.startedAt.replace(/[:.]/g, '-')}.json`;
  writeFileSync(join(dir, name), JSON.stringify(run, null, 1));
  return `runs/analysis/${name}`;
}

export function testClients(delayMs = 0): Record<'quant' | 'qual' | 'synth', AgentClient> {
  const rb = new RuleBasedInvestigationClient();
  const c: AgentClient = { name: rb.name, model: rb.model, complete: async (r) => (await sleep(500 + delayMs), rb.answer(r)) };
  return { quant: c, qual: c, synth: c };
}

/** Run the three agents once and report through `send`; `stopped()` = the page went away (no new model call). */
export async function runInvestigationLive(req: InvestigateLiveRequest, env: InvestigateEnv, send: (m: InvestigateMessage) => void, stopped: () => boolean): Promise<void> {
  const clients = env.testAgents ? testClients(Number(process.env.BB_TEST_DELAY_MS) || 0) : await liveClients(env.apiKey, req.reasoning, stopped);
  const reasoning = env.testAgents ? undefined : { quant: ANALYST_REASONING, qual: ANALYST_REASONING, synth: req.reasoning };
  const run = await runInvestigation(req.input, clients, { data: baselineData(), reasoning, onEvent: (event) => send({ type: 'event', event }) });
  if (stopped()) return;
  const file = saveInvestigation(run, env.root);
  send({ type: 'done', run, file });
}
