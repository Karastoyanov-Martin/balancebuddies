/*
 * LLM clients. The orchestrator only knows the `LlmClient` interface, so the same negotiation
 * runs against OpenRouter, any other OpenAI-compatible endpoint (OpenAI, a local LM Studio /
 * Ollama server) or the rule-based mock. Works in Node 18+ and in the browser (uses fetch).
 */
import type { RoleContext } from './roles';
import type { JsonSchema } from './schema';

export interface LlmRequest {
  role: RoleContext['role'] | 'checker';
  agent: string | null;
  system: string;
  user: string;
  schemaName: string;
  schema: JsonSchema;
  temperature: number;
  maxTokens: number;
  /** structured input the prompt was built from (used by the mock; ignored by real models) */
  context: RoleContext | { role: 'checker' };
  /** a free-text answer: no response_format (e.g. a web-search call that lists what it found) */
  plain?: boolean;
  /** more top-level request fields, e.g. OpenRouter's web-search plugin: { plugins: [{ id: 'web', … }] } */
  extra?: Record<string, unknown>;
}

/** a web page a search returned, as OpenRouter reports it (message.annotations, type url_citation) */
export interface WebAnnotation {
  url: string;
  title: string;
  /** the text the search engine returned for the page (Exa: highlights, joined by "[...]"); '' when not reported */
  content: string;
}

export interface LlmUsage {
  input: number;
  output: number;
  /** provider-reported cost in USD when available (OpenRouter), else null */
  cost: number | null;
  /** reasoning tokens inside `output`, when the provider reports them */
  reasoning?: number;
}

export interface LlmResponse {
  text: string;
  usage: LlmUsage;
  /** the answer hit max_tokens and was cut off */
  truncated?: boolean;
  /** the model's reasoning text, when the provider returns it (kept in the record) */
  reasoning?: string | null;
  /** web pages a search returned (OpenRouter web search) */
  annotations?: WebAnnotation[];
}

export interface LlmClient {
  readonly name: string;
  readonly model: string;
  complete(req: LlmRequest): Promise<LlmResponse>;
}

/** USD amounts reported by OpenRouter for one API key; null when not reported (limit null = no limit set). */
export interface KeyUsage {
  usage: number | null;
  usageDaily: number | null;
  usageMonthly: number | null;
  limit: number | null;
  limitRemaining: number | null;
}

/** OpenRouter's reasoning efforts; 'none' turns reasoning off where the model allows it */
export type ReasoningEffort = 'none' | 'minimal' | 'low' | 'medium' | 'high' | 'xhigh' | 'max';
export const REASONING_EFFORTS: ReasoningEffort[] = ['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max'];

/**
 * Room for hidden reasoning on top of the visible answer: reasoning tokens count against max_tokens on most
 * providers, so without this a reasoning model can spend the whole budget thinking and cut the JSON off.
 * Only tokens actually generated are billed, so a higher cap costs nothing by itself.
 */
export const REASONING_BUDGET: Record<ReasoningEffort, number> = { none: 0, minimal: 2000, low: 4000, medium: 8000, high: 16000, xhigh: 32000, max: 32000 };

/** What OpenRouter says the model's endpoints accept (GET /models/{id}/endpoints). */
export interface ModelCapabilities {
  /** parameters at least one endpoint accepts */
  params: Set<string>;
  /** parameter sets per endpoint (a request with require_parameters needs one endpoint that has them all) */
  endpoints: { provider: string; params: Set<string> }[];
}

export interface OpenAiCompatibleOptions {
  apiKey: string;
  /** default 'openai/gpt-4.1-mini' (OpenRouter model id) */
  model?: string;
  /** default 'https://openrouter.ai/api/v1' */
  baseUrl?: string;
  /** json_schema (strict structured output, default) · json_object · none */
  structured?: 'json_schema' | 'json_object' | 'none';
  timeoutMs?: number;
  /** retries on network errors, 429 and 5xx (default 2) */
  maxRetries?: number;
  appName?: string;
  /** reasoning effort to request (OpenRouter `reasoning`); unset = the model's default */
  reasoning?: ReasoningEffort;
  /** OpenRouter provider order (slugs), e.g. ['deepseek']; falls back to others if they fail */
  providerOrder?: string[];
  /** ask OpenRouter which parameters the model accepts before the first call, and drop the ones it does not */
  probe?: boolean;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
}

export class OpenAiCompatibleClient implements LlmClient {
  readonly name: string;
  readonly model: string;
  private readonly baseUrl: string;
  private readonly opts: OpenAiCompatibleOptions;
  /** set after the probe: what the model accepts (null = unknown, send everything) */
  private caps: ModelCapabilities | null = null;
  private prepared: Promise<void> | null = null;
  /** parameters left out because no endpoint of the model accepts them together with the rest */
  readonly dropped: string[] = [];
  /** notes for the terminal (from the probe) */
  readonly notes: string[] = [];

  constructor(opts: OpenAiCompatibleOptions) {
    if (!opts.apiKey) throw new Error('An API key is required (set OPENROUTER_API_KEY).');
    this.opts = opts;
    this.model = opts.model ?? 'openai/gpt-4.1-mini';
    this.baseUrl = (opts.baseUrl ?? 'https://openrouter.ai/api/v1').replace(/\/+$/, '');
    this.name = this.baseUrl.includes('openrouter.ai') ? 'openrouter' : 'openai-compatible';
  }

  private get openrouter(): boolean {
    return this.baseUrl.includes('openrouter.ai');
  }

  /** whether reasoning may be on for this model (configured, or the model accepts the parameter) */
  private reasoningMayRun(): boolean {
    if (this.opts.reasoning && !this.dropped.includes('reasoning')) return this.opts.reasoning !== 'none';
    return !!this.caps?.params.has('reasoning');
  }

  /**
   * OpenRouter only (with probe): read which parameters the model's endpoints accept, and drop what no endpoint
   * accepts together with the rest — e.g. GPT-6 Luna takes no temperature, and with require_parameters a request
   * that sends one would find no provider at all. Safe to call more than once.
   */
  prepare(): Promise<void> {
    if (!this.prepared) this.prepared = this.runProbe();
    return this.prepared;
  }

  private async runProbe(): Promise<void> {
    if (!this.opts.probe || !this.openrouter) return;
    const fetchImpl = this.opts.fetchImpl ?? fetch;
    try {
      const res = await fetchImpl(`${this.baseUrl}/models/${this.model}/endpoints`, { headers: { Authorization: `Bearer ${this.opts.apiKey}` } });
      if (!res.ok) {
        this.notes.push(`could not read the model's parameters (HTTP ${res.status}); sending them all`);
        return;
      }
      const d = ((await res.json()) as { data?: { endpoints?: { provider_name?: string; supported_parameters?: string[] }[] } }).data;
      const endpoints = (d?.endpoints ?? []).map((e) => ({ provider: e.provider_name ?? '?', params: new Set(e.supported_parameters ?? []) }));
      if (!endpoints.length) {
        this.notes.push("the model lists no endpoints; sending every parameter");
        return;
      }
      this.caps = { params: new Set(endpoints.flatMap((e) => [...e.params])), endpoints };
      // what we would send, minus what can go: first what no endpoint accepts at all (GPT-6 Luna: temperature;
      // a model without reasoning: reasoning), then, if no single endpoint takes the rest, temperature, then reasoning
      const want = this.wanted();
      const fits = (ps: string[]) => endpoints.some((e) => ps.every((p) => e.params.has(p)));
      for (const optional of ['temperature', 'reasoning']) if (want.includes(optional) && !this.caps.params.has(optional)) this.dropped.push(optional);
      for (const optional of ['temperature', 'reasoning']) {
        if (fits(want.filter((p) => !this.dropped.includes(p)))) break;
        if (want.includes(optional) && !this.dropped.includes(optional)) this.dropped.push(optional);
      }
      if (!fits(want.filter((p) => !this.dropped.includes(p))))
        this.notes.push(`no single endpoint takes all of ${want.filter((p) => !this.dropped.includes(p)).join(', ')}; requests may fail (try --structured json_object)`);
      if (this.dropped.length) this.notes.push(`not accepted by this model, so left out: ${this.dropped.join(', ')}`);
    } catch (e) {
      this.notes.push(`could not read the model's parameters (${(e as Error).message}); sending them all`);
    }
  }

  /** the request parameters we would send (OpenRouter names) */
  private wanted(): string[] {
    const structured = this.opts.structured ?? 'json_schema';
    return ['max_tokens', 'temperature', ...(structured !== 'none' ? ['response_format'] : []), ...(this.opts.reasoning ? ['reasoning'] : [])];
  }

  /** one line for the terminal: model, reasoning and what was left out */
  describe(): string {
    const r = this.opts.reasoning ? `reasoning ${this.opts.reasoning}` : this.caps?.params.has('reasoning') ? "reasoning: the model's default" : null;
    return [this.model, r, this.opts.providerOrder?.length ? `providers ${this.opts.providerOrder.join(' > ')}` : null, ...this.notes].filter(Boolean).join(' · ');
  }

  buildBody(req: LlmRequest): Record<string, unknown> {
    const structured = this.opts.structured ?? 'json_schema';
    const effort = this.dropped.includes('reasoning') ? undefined : this.opts.reasoning;
    const budget = effort ? REASONING_BUDGET[effort] : this.reasoningMayRun() ? REASONING_BUDGET.medium : 0;
    const body: Record<string, unknown> = {
      model: this.model,
      messages: [
        { role: 'system', content: req.system },
        { role: 'user', content: req.user },
      ],
      ...(this.dropped.includes('temperature') ? {} : { temperature: req.temperature }),
      max_tokens: req.maxTokens + budget,
    };
    if (!req.plain && structured === 'json_schema') body.response_format = { type: 'json_schema', json_schema: { name: req.schemaName, strict: true, schema: req.schema } };
    else if (!req.plain && structured === 'json_object') body.response_format = { type: 'json_object' };
    if (this.openrouter) {
      if (effort && !this.dropped.includes('reasoning')) body.reasoning = { effort };
      // only route to providers that support every parameter we send (structured output included)
      const provider: Record<string, unknown> = {};
      if (structured !== 'none' && !req.plain) provider.require_parameters = true;
      if (this.opts.providerOrder?.length) Object.assign(provider, { order: this.opts.providerOrder, allow_fallbacks: true });
      if (Object.keys(provider).length) body.provider = provider;
      body.usage = { include: true };
    }
    if (req.extra) Object.assign(body, req.extra);
    return body;
  }

  /**
   * OpenRouter only: what this API key has spent (USD) and, if the key has a spending limit, how much
   * of it is left (GET /key; free). The account balance itself needs a management key, so it is not here.
   */
  async keyUsage(): Promise<KeyUsage | null> {
    if (!this.openrouter) return null;
    const fetchImpl = this.opts.fetchImpl ?? fetch;
    try {
      const res = await fetchImpl(`${this.baseUrl}/key`, { headers: { Authorization: `Bearer ${this.opts.apiKey}` } });
      if (!res.ok) return null;
      const d = ((await res.json()) as { data?: Record<string, unknown> }).data ?? {};
      const n = (k: string) => (typeof d[k] === 'number' ? (d[k] as number) : null);
      return { usage: n('usage'), usageDaily: n('usage_daily'), usageMonthly: n('usage_monthly'), limit: n('limit'), limitRemaining: n('limit_remaining') };
    } catch {
      return null;
    }
  }

  async complete(req: LlmRequest): Promise<LlmResponse> {
    await this.prepare();
    const fetchImpl = this.opts.fetchImpl ?? fetch;
    const sleep = this.opts.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
    const maxRetries = this.opts.maxRetries ?? 2;
    const body = JSON.stringify(this.buildBody(req));
    let lastError = 'unknown error';
    for (let attempt = 0; attempt <= maxRetries; attempt++) {
      if (attempt > 0) await sleep(1000 * 3 ** (attempt - 1));
      const ctrl = new AbortController();
      const timer = setTimeout(() => ctrl.abort(), this.opts.timeoutMs ?? 90_000);
      try {
        const res = await fetchImpl(`${this.baseUrl}/chat/completions`, {
          method: 'POST',
          headers: {
            Authorization: `Bearer ${this.opts.apiKey}`,
            'Content-Type': 'application/json',
            'X-Title': this.opts.appName ?? 'BalanceBuddies',
          },
          body,
          signal: ctrl.signal,
        });
        const raw = await res.text();
        if (!res.ok) {
          lastError = `HTTP ${res.status}: ${raw.slice(0, 300)}`;
          if (res.status === 429 || res.status >= 500) continue;
          throw new Error(lastError);
        }
        const data = JSON.parse(raw) as {
          choices?: { finish_reason?: string | null; message?: { content?: string | null; refusal?: string | null; reasoning?: string | null; annotations?: unknown[] } }[];
          usage?: { prompt_tokens?: number; completion_tokens?: number; cost?: number; completion_tokens_details?: { reasoning_tokens?: number } };
          error?: { message?: string };
        };
        if (data.error) throw new Error(`provider error: ${data.error.message ?? 'unknown'}`);
        const choice = data.choices?.[0];
        const msg = choice?.message;
        if (msg?.refusal) throw new Error(`model refused: ${msg.refusal}`);
        const text = msg?.content ?? '';
        const reasoningTokens = data.usage?.completion_tokens_details?.reasoning_tokens;
        const usage: LlmUsage = {
          input: data.usage?.prompt_tokens ?? 0,
          output: data.usage?.completion_tokens ?? 0,
          cost: typeof data.usage?.cost === 'number' ? data.usage.cost : null,
          ...(reasoningTokens ? { reasoning: reasoningTokens } : {}),
        };
        const annotations = readAnnotations(msg?.annotations);
        const extra = { ...(msg?.reasoning ? { reasoning: msg.reasoning } : {}), ...(annotations.length ? { annotations } : {}) };
        // a cut-off answer (often: reasoning used the whole budget) is returned so the caller records what it cost
        if (choice?.finish_reason === 'length') return { text, usage, truncated: true, ...extra };
        if (!text && !annotations.length) {
          // an empty answer that was not cut off is usually a provider hiccup: try again
          lastError = 'empty response';
          continue;
        }
        return { text, usage, ...extra };
      } catch (e) {
        const err = e as Error;
        if (err.name === 'AbortError') lastError = 'request timed out';
        else if (err.message.startsWith('HTTP ') || err.message.startsWith('provider error') || err.message.startsWith('model refused')) throw err;
        else lastError = err.message;
      } finally {
        clearTimeout(timer);
      }
    }
    throw new Error(lastError);
  }
}

/** OpenRouter's url_citation annotations → pages (duplicates by address merged, their texts joined). */
export function readAnnotations(raw: unknown): WebAnnotation[] {
  if (!Array.isArray(raw)) return [];
  const out = new Map<string, WebAnnotation>();
  for (const a of raw) {
    const o = (a ?? {}) as Record<string, unknown>;
    const c = (o.url_citation ?? o) as Record<string, unknown>;
    const url = typeof c.url === 'string' ? c.url : '';
    if (!url) continue;
    const title = typeof c.title === 'string' ? c.title : '';
    const content = typeof c.content === 'string' ? c.content : '';
    const prev = out.get(url);
    if (!prev) out.set(url, { url, title, content });
    else if (content && !prev.content.includes(content)) prev.content = prev.content ? `${prev.content} [...] ${content}` : content;
  }
  return [...out.values()];
}
