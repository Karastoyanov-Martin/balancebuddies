/*
 * The live agents without the dev server (GitHub Pages): the key entered on the Overview page, kept in localStorage,
 * and the three tasks running GPT-6 Luna from the browser. OpenRouter is a fake fetch here.
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

// a browser's localStorage, before any module reads it
const storage = vi.hoisted(() => {
  const m = new Map<string, string>();
  const ls = { getItem: (k: string) => m.get(k) ?? null, setItem: (k: string, v: string) => void m.set(k, String(v)), removeItem: (k: string) => void m.delete(k), clear: () => m.clear(), key: () => null, length: 0 };
  (globalThis as { localStorage?: unknown }).localStorage = ls;
  return m;
});

import { investigateNow } from '../src/agents/investigate/run';
import { RuleBasedSetupClient } from '../src/agents/setup/rulebased';
import { runSetupAssistant } from '../src/agents/setup/assistant';
import { baselineData } from '../src/data';
import { SAMPLE_FEEDBACK } from '../src/mock/feedback';
import { COMP_BY_RANK_CSV, UNIT_STATS_CSV } from '../src/mock/stats';
import { runBatch, type LiveMessage } from '../src/negotiation/live-core';
import { MockNegotiator } from '../src/negotiation/mock';
import { SCENARIOS } from '../src/negotiation/scenarios';
import { useProject } from '../src/store/project';
import { ApiKeyCard } from '../src/ui/ApiKeyCard';
import { BROWSER_AGENTS, liveState, maskKey, NEEDS_KEY, useApiKey } from '../src/ui/apiKey';
import { checkLive as checkInvestigate, runLive as runInvestigateLive, useInvestigate } from '../src/ui/task1/investigate';
import { checkAssistant, runAssistant, useAssistant } from '../src/ui/task2/assistant';
import { checkLive as checkNegotiate, useNegotiation } from '../src/ui/task3/negotiation';

const GOOD = 'sk-or-v1-0123456789abcdef0123456789abcdef';
type Seen = { url: string; method: string; auth: string | null; body: Record<string, unknown> | null };

const json = (d: unknown, status = 200) => new Response(JSON.stringify(d), { status, headers: { 'content-type': 'application/json' } });

/** OpenRouter (and no dev server): the key check, the model's parameters, and an answer per schema name */
function fakeOpenRouter(answers: Record<string, string> = {}, server: { live: boolean } | null = null) {
  const seen: Seen[] = [];
  const f = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const headers = new Headers(init?.headers);
    const body = typeof init?.body === 'string' ? (JSON.parse(init.body) as Record<string, unknown>) : null;
    seen.push({ url, method: init?.method ?? 'GET', auth: headers.get('Authorization'), body });
    if (url.startsWith('/api/')) return server ? json({ live: server.live, agents: 'GPT-6 Luna via OpenRouter', reason: '' }) : new Response('<!doctype html>Not found', { status: 404, headers: { 'content-type': 'text/html' } });
    if (headers.get('Authorization') !== `Bearer ${GOOD}`) return json({ error: { message: 'No auth credentials found' } }, 401);
    if (url.endsWith('/key')) return json({ data: { label: 'grader key', usage: 0.012, limit: 2, limit_remaining: 1.988 } });
    if (url.includes('/endpoints')) return json({ data: { endpoints: [{ provider_name: 'OpenAI', supported_parameters: ['max_tokens', 'response_format', 'structured_outputs', 'reasoning'] }] } });
    if (url.endsWith('/chat/completions')) {
      const name = ((body?.response_format as { json_schema?: { name?: string } })?.json_schema?.name ?? '') as string;
      const text = answers[name] ?? answers['*'];
      if (!text) return json({ error: { message: `no answer for ${name}` } }, 500);
      return json({ choices: [{ finish_reason: 'stop', message: { content: text } }], usage: { prompt_tokens: 1000, completion_tokens: 400, cost: 0.0007 } });
    }
    return json({ error: { message: `unexpected ${url}` } }, 404);
  });
  vi.stubGlobal('fetch', f);
  return seen;
}

const tables = [
  { name: 'unit_stats_18.5.csv', text: UNIT_STATS_CSV, note: 'Real public snapshot' },
  { name: 'comp_by_rank_18.5.csv', text: COMP_BY_RANK_CSV, note: 'Simulated internal telemetry export' },
];

function seedProject() {
  const now = new Date().toISOString();
  useProject.getState().set({
    sources: [
      { id: 'a', name: tables[0].name, kind: 'sample', type: 'stats', size: 1, addedAt: now, text: tables[0].text, note: tables[0].note },
      { id: 'b', name: tables[1].name, kind: 'sample', type: 'stats', size: 1, addedAt: now, text: tables[1].text, note: tables[1].note },
      { id: 'c', name: 'crawl.json', kind: 'crawl', type: 'feedback', size: 1, addedAt: now, posts: SAMPLE_FEEDBACK },
    ],
    notes: [],
    analysisRun: 1,
  });
}

beforeEach(() => {
  storage.clear();
  useApiKey.getState().remove();
});
afterEach(() => vi.unstubAllGlobals());

describe('the API key on the Overview page', () => {
  it('is kept in this browser under its own name, checked with OpenRouter for free, and never part of the project state', async () => {
    const seen = fakeOpenRouter();
    await useApiKey.getState().save(`  ${GOOD} `);
    expect(storage.get('balancebuddies-openrouter-key')).toBe(GOOD);
    expect(useApiKey.getState().check).toMatchObject({ status: 'ok', info: { label: 'grader key', usage: 0.012, limit: 2, limitRemaining: 1.988 } });
    expect(seen.map((s) => s.url)).toEqual(['https://openrouter.ai/api/v1/key']);
    expect(JSON.stringify(useProject.getState())).not.toContain(GOOD);
    expect(maskKey(GOOD)).toBe('sk-or-v1-…cdef');
    useApiKey.getState().remove();
    expect(storage.has('balancebuddies-openrouter-key')).toBe(false);
    expect(useApiKey.getState().key).toBe('');
  });

  it('says so when OpenRouter refuses the key', async () => {
    fakeOpenRouter();
    await useApiKey.getState().save('sk-or-v1-wrong');
    expect(useApiKey.getState().check).toMatchObject({ status: 'bad', message: 'OpenRouter refused the API key: check the key on the Overview page.' });
  });

  it('shows a field for the key, then the key masked with what it has left', async () => {
    fakeOpenRouter();
    expect(renderToStaticMarkup(createElement(ApiKeyCard))).toMatch(/OpenRouter API key for the live agents.*type="password".*Save key/s);
    await useApiKey.getState().save(GOOD);
    // server rendering reads the store's first snapshot
    Object.assign(useApiKey.getInitialState(), useApiKey.getState());
    const html = renderToStaticMarkup(createElement(ApiKeyCard));
    expect(html).toContain('sk-or-v1-…cdef');
    expect(html).toContain('Works · grader key · $0.012 used · $1.99 left of $2.00 limit');
    expect(html).not.toContain(GOOD);
  });
});

describe('which live agents a task uses', () => {
  it('the dev server when it has a key; else the key in this browser; else none', async () => {
    fakeOpenRouter({}, { live: true });
    await useApiKey.getState().save(GOOD);
    expect(await liveState('/api/investigate/status')).toMatchObject({ available: true, mode: 'server' });
    fakeOpenRouter({}, null);
    expect(await liveState('/api/investigate/status')).toMatchObject({ available: true, mode: 'browser', agents: BROWSER_AGENTS });
    useApiKey.getState().remove();
    expect(await liveState('/api/investigate/status')).toMatchObject({ available: false, mode: null, reason: NEEDS_KEY });
  });

  it('each task checks again when the key changes', async () => {
    fakeOpenRouter();
    await checkNegotiate();
    expect(useNegotiation.getState().live).toMatchObject({ available: false, mode: null });
    expect(useNegotiation.getState().live.reason).toMatch(/Overview page.*can still open saved runs/);
    await useApiKey.getState().save(GOOD);
    // the key changed: every task's answer is cleared, so the page asks again
    expect([useNegotiation.getState().live.checked, useInvestigate.getState().live.checked, useAssistant.getState().live.checked]).toEqual([false, false, false]);
    await checkNegotiate();
    expect(useNegotiation.getState().live).toMatchObject({ available: true, mode: 'browser' });
  });
});

describe('the three tasks in the browser, with the key from the Overview page', () => {
  it('Task 1: the analysts and the synthesis run against OpenRouter directly; nothing goes to a dev server', async () => {
    seedProject();
    // what each agent answers: the rule-based answers, served by schema name
    const rb = investigateNow({ tables, posts: SAMPLE_FEEDBACK }, baselineData());
    const seen = fakeOpenRouter({ quant_findings: rb.quant.calls[0].text, qual_themes: rb.qual.calls[0].text, issue_candidates: rb.synth.calls[0].text });
    await useApiKey.getState().save(GOOD);
    await checkInvestigate();
    expect(useInvestigate.getState().live.mode).toBe('browser');
    await runInvestigateLive();
    expect(useInvestigate.getState()).toMatchObject({ status: 'idle', error: null });
    const inv = useProject.getState().investigation!;
    expect(inv).toMatchObject({ origin: 'agent', file: null, agents: BROWSER_AGENTS });
    expect(inv.synth.agent).toMatchObject({ name: 'openrouter', model: 'openai/gpt-6-luna', reasoning: 'medium' });
    expect(useProject.getState().issues.map((i) => i.id)).toEqual(['issue-riftbeast', 'issue-azir', 'issue-sentinel']);
    expect(inv.usage.cost).toBeCloseTo(0.0021);
    const chats = seen.filter((s) => s.url.endsWith('/chat/completions'));
    expect(chats).toHaveLength(3);
    expect(chats.every((c) => c.auth === `Bearer ${GOOD}` && (c.body!.reasoning as { effort: string }).effort === 'medium')).toBe(true);
    expect(seen.filter((s) => s.url.startsWith('/api/') && s.method === 'POST')).toEqual([]);
  });

  it('Task 2: the Persona Creator runs against OpenRouter directly', async () => {
    seedProject();
    const rb = investigateNow({ tables, posts: SAMPLE_FEEDBACK }, baselineData());
    useProject.getState().set({ issues: rb.synth.issues, selectedIssueId: 'issue-azir', communities: [] });
    const input = { issue: rb.synth.issues[1], posts: SAMPLE_FEEDBACK, tables };
    const answer = (await runSetupAssistant(input, new RuleBasedSetupClient(), { data: baselineData() })).calls[0].text;
    const seen = fakeOpenRouter({ '*': answer });
    await useApiKey.getState().save(GOOD);
    await checkAssistant();
    useAssistant.getState().set({ reasoning: 'medium' });
    await runAssistant();
    expect(useAssistant.getState()).toMatchObject({ status: 'idle', error: null });
    const p = useProject.getState();
    expect(p.setupRun).toMatchObject({ issueId: 'issue-azir', origin: 'agent', file: null, agents: BROWSER_AGENTS, reasoning: 'medium' });
    expect(p.communities.filter((c) => c.included).length).toBeGreaterThanOrEqual(2);
    expect(seen.filter((s) => s.url.endsWith('/chat/completions')).every((c) => c.auth === `Bearer ${GOOD}`)).toBe(true);
  });

  it('Task 3: a batch reports the same messages as on the dev server; the records stay in the page (no file)', async () => {
    const sc = SCENARIOS['riftbeast-main'];
    const msgs: LiveMessage[] = [];
    const saved: unknown[] = [];
    await runBatch({ setup: sc.setup, key: sc.key, runs: 2, parallel: true, seed: 1 }, { client: new MockNegotiator(), agents: BROWSER_AGENTS, file: null }, (m) => msgs.push(m), () => false);
    expect(msgs[0]).toMatchObject({ type: 'start', file: null, agents: BROWSER_AGENTS, runs: [{ run: 1, seed: 1 }, { run: 2, seed: 2 }] });
    expect(msgs.filter((m) => m.type === 'done')).toHaveLength(2);
    expect(msgs.at(-1)).toEqual({ type: 'end', stopped: false });
    // with an answer key, the gates come with each record
    expect(msgs.find((m) => m.type === 'done')).toMatchObject({ record: { gates: expect.any(Array) } });
    // the dev server keeps each record in a file; the browser passes no save
    await runBatch({ setup: sc.setup, key: null, runs: 1, parallel: false, seed: 1 }, { client: new MockNegotiator(), agents: 'x', file: 'runs/ui/x.jsonl', save: (r) => saved.push(r) }, () => {}, () => false);
    expect(saved).toHaveLength(1);
  });
});
