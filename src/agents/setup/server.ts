/*
 * The Persona Creator on the dev server (npm run dev only; wired in vite.config.ts), like Task 3's live runs: the page
 * posts the selected issue and the evidence sources, the assistant runs here in Node with the key from the terminal's
 * OPENROUTER_API_KEY (or LLM_API_KEY), progress streams back as JSON lines, and every run is saved under runs/setup/
 * with its prompts, answers and checks. BB_TEST_AGENTS=1 uses the rule-based Persona Creator instead (free).
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { baselineData } from '../../data';
import type { FeedbackPost } from '../../mock/feedback';
import { REASONING_EFFORTS, type ReasoningEffort } from '../../negotiation/llm';
import { runSetupAssistant, type SetupClient, type SetupInput, type SetupIssue, type SetupRun } from './assistant';
import { liveSetupClient, SETUP_REASONING } from './live';
import { RuleBasedSetupClient } from './rulebased';

export { SETUP_MODEL, SETUP_REASONING, setupClientFrom } from './live';

export interface SetupEnv {
  apiKey: string;
  testAgents: boolean;
  /** the project folder; records go to runs/setup under it */
  root: string;
}

export function setupStatus(env: SetupEnv): { live: boolean; agents: string; reason: string } {
  if (env.testAgents) return { live: true, agents: 'Rule-based Persona Creator (BB_TEST_AGENTS)', reason: '' };
  if (!env.apiKey) return { live: false, agents: 'GPT-6 Luna via OpenRouter', reason: 'Set OPENROUTER_API_KEY in this terminal, then start npm run dev again.' };
  return { live: true, agents: 'GPT-6 Luna via OpenRouter', reason: '' };
}

export interface SetupLiveRequest {
  input: SetupInput;
  reasoning: ReasoningEffort;
}

const text = (x: unknown, max: number) => (typeof x === 'string' ? x.slice(0, max) : x == null ? '' : String(x).slice(0, max));
const texts = (x: unknown, n: number, max: number) => (Array.isArray(x) ? x.slice(0, n).map((y) => text(y, max)) : []);

/** The page's request, checked and trimmed to sane sizes; anything that cannot run is refused with a message. */
export function readSetupRequest(body: unknown): SetupLiveRequest {
  const b = (body ?? {}) as Record<string, unknown>;
  const i = (b.issue ?? {}) as Record<string, unknown>;
  if (typeof i.id !== 'string' || !i.id || typeof i.title !== 'string' || !Array.isArray(i.affected)) throw new Error('The page sent no issue the Persona Creator can read (select one in Task 1).');
  const issue: SetupIssue = {
    id: text(i.id, 120),
    title: text(i.title, 400),
    summary: text(i.summary, 2000),
    affected: texts(i.affected, 30, 60),
    ...(i.conditions != null ? { conditions: text(i.conditions, 1000) } : {}),
    quant: texts(i.quant, 40, 1000),
    qual: texts(i.qual, 40, 1000),
    suggestedCommunities: texts(i.suggestedCommunities, 12, 60),
    ...(typeof i.agreementNote === 'string' ? { agreementNote: text(i.agreementNote, 1000) } : {}),
    ...(typeof i.confidence === 'number' && Number.isFinite(i.confidence) ? { confidence: i.confidence } : {}),
  };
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
  const reasoning = REASONING_EFFORTS.includes(b.reasoning as ReasoningEffort) ? (b.reasoning as ReasoningEffort) : SETUP_REASONING;
  return { input: { issue, posts, tables }, reasoning };
}

export type SetupMessage = { type: 'step'; text: string } | { type: 'done'; run: SetupRun; file: string } | { type: 'error'; message: string };

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** Save a run under runs/setup/ and return its path (relative to the project). */
export function saveSetupRun(run: SetupRun, root: string): string {
  const dir = join(root, 'runs', 'setup');
  mkdirSync(dir, { recursive: true });
  const name = `${run.issueId.replace(/[^\w.-]+/g, '_')}-${run.agent.name}-${run.startedAt.replace(/[:.]/g, '-')}.json`;
  writeFileSync(join(dir, name), JSON.stringify(run, null, 1));
  return `runs/setup/${name}`;
}

/** Run the Persona Creator once and report through `send`; `stopped()` = the page went away (no new model call). */
export async function runSetupLive(req: SetupLiveRequest, env: SetupEnv, send: (m: SetupMessage) => void, stopped: () => boolean): Promise<void> {
  let client: SetupClient;
  let reasoning: string | null = req.reasoning;
  if (env.testAgents) {
    const rb = new RuleBasedSetupClient();
    const extra = Number(process.env.BB_TEST_DELAY_MS) || 0;
    client = { name: rb.name, model: rb.model, complete: async (r) => (await sleep(400 + extra), rb.complete(r)) };
    reasoning = null;
  } else {
    client = await liveSetupClient(env.apiKey, req.reasoning, stopped);
  }
  const run = await runSetupAssistant(req.input, client, { data: baselineData(), reasoning, onStep: (t) => send({ type: 'step', text: t }) });
  if (stopped()) return;
  const file = saveSetupRun(run, env.root);
  send({ type: 'done', run, file });
}
