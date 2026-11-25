/*
 * Live negotiations for the prototype's Task 3 page on the dev server (npm run dev; wired in vite.config.ts). The
 * batch itself is live-core.ts (it runs in the browser too); here the API key comes from the terminal's environment,
 * and each finished record is saved the way the CLI saves it (runs/ui/<scenario>-<client>-<time>.jsonl, with its
 * gates), so a live run started from the page is never lost and opens again under "Open saved runs".
 *
 * BB_TEST_AGENTS=1 npm run dev swaps GPT-6 Luna for the rule-based test agents (free, a short pause per answer), for
 * working on the page itself; the page shows which agents ran.
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import type { LlmClient } from './llm';
import { liveNegotiationClients, runBatch, type LiveMessage, type LiveRequest } from './live-core';
import { MockNegotiator } from './mock';

export { LIVE_MODEL, MAX_RUNS, readRequest, runBatch, type LiveMessage, type LiveRequest } from './live-core';

export interface LiveEnv {
  apiKey: string;
  /** BB_TEST_AGENTS: the rule-based test agents instead of the live model */
  testAgents: boolean;
  /** the project folder; records go to runs/ui under it */
  root: string;
}

export function liveStatus(env: LiveEnv): { live: boolean; agents: string; reason: string } {
  if (env.testAgents) return { live: true, agents: 'Rule-based test agents (BB_TEST_AGENTS)', reason: '' };
  if (!env.apiKey) return { live: false, agents: 'GPT-6 Luna via OpenRouter', reason: 'Set OPENROUTER_API_KEY in this terminal, then start npm run dev again.' };
  return { live: true, agents: 'GPT-6 Luna via OpenRouter', reason: '' };
}

const sleep = (ms: number) => new Promise<void>((r) => setTimeout(r, ms));

/** the test agents answer at once; a short pause per answer lets the page show the runs as they go */
function slowed(client: LlmClient, stopped: () => boolean): LlmClient {
  return {
    name: client.name,
    model: client.model,
    async complete(req) {
      // BB_TEST_DELAY_MS: slow the test agents down further, e.g. to watch the rounds fill in
      const extra = Number(process.env.BB_TEST_DELAY_MS) || 0;
      await sleep(120 + Math.random() * 380 + extra);
      if (stopped()) throw new Error('stopped');
      return client.complete(req);
    },
  };
}

/** Run the requested negotiations on the dev server and save each finished record under runs/ui. */
export async function runLive(req: LiveRequest, env: LiveEnv, send: (m: LiveMessage) => void, stopped: () => boolean): Promise<void> {
  const clients = env.testAgents ? { client: slowed(new MockNegotiator(), stopped) } : await liveNegotiationClients(env.apiKey, stopped);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const dir = join(env.root, 'runs', 'ui');
  mkdirSync(dir, { recursive: true });
  const name = `${req.setup.scenarioId.replace(/[^\w.-]+/g, '_')}-${clients.client.name}-${stamp}.jsonl`;
  await runBatch(req, { ...clients, agents: liveStatus(env).agents, file: `runs/ui/${name}`, stamp, save: (record) => appendFileSync(join(dir, name), JSON.stringify(record) + '\n') }, send, stopped);
}
