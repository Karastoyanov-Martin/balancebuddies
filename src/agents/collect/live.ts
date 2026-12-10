/*
 * Core Task 1 · collecting evidence: the live collectors, the part that runs anywhere — in Node on the dev server (the
 * key from the terminal) and in the browser (GitHub Pages: the key the designer entered on the Overview page). Each
 * collector runs on the model the designer chose for it; its web searches go through OpenRouter's web search with the
 * Exa engine (every result comes back with the page text, and the website filter works with every model).
 */
import { checkKey, stoppableFetch } from '../../live/openrouter';
import { OpenAiCompatibleClient } from '../../negotiation/llm';
import type { CollectClient } from './agents';
import { COLLECTORS, type CollectorId, type CollectSettings } from './types';
import { hitsFrom, searchPlugin, SEARCH_SYSTEM } from './web';

/** An OpenAI-compatible client as a collector: its answers (JSON) and its web searches (free text + found pages). */
export function collectClientFrom(oc: OpenAiCompatibleClient): CollectClient {
  return {
    name: oc.name,
    model: oc.model,
    complete: (r) => oc.complete({ role: 'checker', agent: `collect-${r.collector}`, system: r.system, user: r.user, schemaName: r.schemaName, schema: r.schema, temperature: r.step === 'referee' ? 0 : 0.2, maxTokens: r.maxTokens, context: { role: 'checker' } }),
    async search(r) {
      const res = await oc.complete({
        role: 'checker',
        agent: `collect-${r.collector}-search`,
        system: SEARCH_SYSTEM,
        user: r.query,
        schemaName: 'search',
        schema: { type: 'object' },
        temperature: 0,
        maxTokens: 1500,
        context: { role: 'checker' },
        plain: true,
        extra: searchPlugin(r.sites, r.maxResults),
      });
      return { hits: hitsFrom(res.annotations ?? [], res.text), text: res.text, usage: res.usage };
    },
  };
}

/** Live clients for the four collectors and the Referee (one per distinct model and reasoning), after a free key check. */
export async function liveCollectClients(apiKey: string, s: CollectSettings, stopped: () => boolean = () => false, where?: string): Promise<{ clients: Partial<Record<CollectorId, CollectClient>>; referee: CollectClient | null }> {
  if (s.mode === 'crawler') return { clients: {}, referee: null };
  await checkKey(apiKey, where);
  const cache = new Map<string, CollectClient>();
  const make = async (a: CollectSettings['referee']) => {
    const k = `${a.model}|${a.reasoning}`;
    if (!cache.has(k)) {
      const oc = new OpenAiCompatibleClient({ apiKey, model: a.model, reasoning: a.reasoning, probe: true, fetchImpl: stoppableFetch(stopped), timeoutMs: 240_000 });
      await oc.prepare();
      cache.set(k, collectClientFrom(oc));
    }
    return cache.get(k)!;
  };
  const clients: Partial<Record<CollectorId, CollectClient>> = {};
  for (const id of COLLECTORS) clients[id] = await make(s.agents[id]);
  return { clients, referee: s.refereeOn ? await make(s.referee) : null };
}

/** "GPT-6 Luna (A) · Claude Haiku 5.5 (B)" style line for the page */
export function modelsLine(s: CollectSettings): string {
  const a = new Set([s.agents.quantA.model, s.agents.qualA.model]);
  const b = new Set([s.agents.quantB.model, s.agents.qualB.model]);
  return `A: ${[...a].join(', ')} · B: ${[...b].join(', ')}`;
}
