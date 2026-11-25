/*
 * The live Persona Creator, the part that runs anywhere: in Node on the dev server (server.ts: the key from the
 * terminal, every run saved under runs/setup) and in the browser (GitHub Pages: the key the designer entered on the
 * Overview page).
 */
import { checkKey, LUNA, stoppableFetch } from '../../live/openrouter';
import { OpenAiCompatibleClient, type LlmClient, type ReasoningEffort } from '../../negotiation/llm';
import type { SetupClient } from './assistant';

export const SETUP_MODEL = LUNA;
/** the user's starting point (23 Nov): Luna with high reasoning; the page and the CLI can try other levels */
export const SETUP_REASONING: ReasoningEffort = 'high';

/** An OpenAI-compatible client as a Persona Creator client (it sends only the prompts, schema and token limit). */
export function setupClientFrom(client: LlmClient): SetupClient {
  return {
    name: client.name,
    model: client.model,
    complete: (r) =>
      // role and context are what the negotiation's rule-based agents read; a real model never sees them
      client.complete({ role: 'checker', agent: 'setup-assistant', system: r.system, user: r.user, schemaName: r.schemaName, schema: r.schema, temperature: r.temperature, maxTokens: r.maxTokens, context: { role: 'checker' } }),
  };
}

/** GPT-6 Luna as the Persona Creator, after a free key check; no new call once `stopped()`. */
export async function liveSetupClient(apiKey: string, reasoning: ReasoningEffort, stopped: () => boolean, where?: string): Promise<SetupClient> {
  await checkKey(apiKey, where);
  const oc = new OpenAiCompatibleClient({ apiKey, model: SETUP_MODEL, reasoning, probe: true, fetchImpl: stoppableFetch(stopped), timeoutMs: 240_000 });
  await oc.prepare();
  return setupClientFrom(oc);
}
