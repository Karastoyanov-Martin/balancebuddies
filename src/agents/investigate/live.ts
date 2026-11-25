/*
 * The live Task 1 agents, the part that runs anywhere: in Node on the dev server and the CLI (server.ts: the key from
 * the terminal, every run saved under runs/analysis) and in the browser (GitHub Pages: the key the designer entered on
 * the Overview page).
 */
import { checkKey, LUNA, stoppableFetch } from '../../live/openrouter';
import { OpenAiCompatibleClient, type LlmClient, type ReasoningEffort } from '../../negotiation/llm';
import type { AgentClient, Role } from './common';

export const INVESTIGATE_MODEL = LUNA;
/** the user's choice (24 Nov): both analysts on Luna, reasoning medium */
export const ANALYST_REASONING: ReasoningEffort = 'medium';
/** the Synthesizing Agent's default; the page and the CLI can try other levels */
export const SYNTH_REASONING: ReasoningEffort = 'medium';

/** An OpenAI-compatible client as a Task 1 agent client (it sends only the prompts, schema and token limit). */
export function agentClientFrom(client: LlmClient): AgentClient {
  return {
    name: client.name,
    model: client.model,
    complete: (r) => client.complete({ role: 'checker', agent: `task1-${r.role}`, system: r.system, user: r.user, schemaName: r.schemaName, schema: r.schema, temperature: r.temperature, maxTokens: r.maxTokens, context: { role: 'checker' } }),
  };
}

/** Live clients for the three agents, after a free key check; no new call once `stopped()`. */
export async function liveClients(apiKey: string, synthReasoning: ReasoningEffort, stopped: () => boolean = () => false, where?: string): Promise<Record<Role, AgentClient>> {
  await checkKey(apiKey, where);
  const make = async (reasoning: ReasoningEffort) => {
    const oc = new OpenAiCompatibleClient({ apiKey, model: INVESTIGATE_MODEL, reasoning, probe: true, fetchImpl: stoppableFetch(stopped), timeoutMs: 240_000 });
    await oc.prepare();
    return agentClientFrom(oc);
  };
  const analysts = await make(ANALYST_REASONING);
  const synth = synthReasoning === ANALYST_REASONING ? analysts : await make(synthReasoning);
  return { quant: analysts, qual: analysts, synth };
}
