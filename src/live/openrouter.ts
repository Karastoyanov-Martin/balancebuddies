/*
 * What every live agent shares, in Node (the dev server, the CLIs) and in the browser (GitHub Pages, with the key the
 * designer enters on the Overview page): OpenRouter's address, the model, a free key check before any agent is asked,
 * and a fetch that sends no new request once the run is stopped.
 */
export const OPENROUTER = 'https://openrouter.ai/api/v1';
/** every live agent of the prototype runs on GPT-6 Luna */
export const LUNA = 'openai/gpt-6-luna';

/** What OpenRouter reports for a key (GET /key, free); amounts in USD, null when not reported. */
export interface KeyInfo {
  label: string | null;
  usage: number | null;
  limit: number | null;
  limitRemaining: number | null;
}

/**
 * A free call first: a refused key or no connection fails here, before any agent is asked. `where` says where the key
 * comes from, for the message ("OPENROUTER_API_KEY", "the key on the Overview page").
 */
export async function checkKey(apiKey: string, where = 'OPENROUTER_API_KEY'): Promise<KeyInfo> {
  let res: Response;
  try {
    res = await fetch(`${OPENROUTER}/key`, { headers: { Authorization: `Bearer ${apiKey}` } });
  } catch (e) {
    throw new Error(`OpenRouter could not be reached: ${(e as Error).message}`);
  }
  if (res.status === 401 || res.status === 403) throw new Error(`OpenRouter refused the API key: check ${where}.`);
  if (!res.ok) throw new Error(`OpenRouter answered HTTP ${res.status} to the key check.`);
  const d = ((await res.json().catch(() => ({}))) as { data?: Record<string, unknown> }).data ?? {};
  const num = (k: string) => (typeof d[k] === 'number' ? (d[k] as number) : null);
  return { label: typeof d.label === 'string' ? d.label : null, usage: num('usage'), limit: num('limit'), limitRemaining: num('limit_remaining') };
}

/** fetch that refuses new requests once `stopped()` (requests already on their way finish) */
export const stoppableFetch =
  (stopped: () => boolean): typeof fetch =>
  (input, init) =>
    stopped() ? Promise.reject(new Error('stopped')) : fetch(input, init);
