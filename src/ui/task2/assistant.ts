/*
 * Task 2 page state for the Persona Creator. The live agent runs on the dev server when it has a key
 * (src/agents/setup/server.ts: the page posts the issue and the evidence and reads the progress back as JSON lines),
 * else in this browser with the key entered on the Overview page (GitHub Pages). Without either, or when the designer
 * asks for it, the rule-based Persona Creator runs in the page at once.
 */
import { create } from 'zustand';
import type { SetupInput, SetupRun } from '../../agents/setup/assistant';
import { buildContext, runSetupAssistant } from '../../agents/setup/assistant';
import { liveSetupClient } from '../../agents/setup/live';
import { suggestCommunitiesNow } from '../../agents/setup/rulebased';
import { baselineData } from '../../data';
import type { ReasoningEffort } from '../../negotiation/llm';
import { useProject, type SetupRunMeta } from '../../store/project';
import { browserKey, KEY_WHERE, liveState, onKeyChange, UNCHECKED, type LiveState } from '../apiKey';
import { fitToBudget } from './weights';


interface AssistantState {
  status: 'idle' | 'running' | 'error';
  steps: string[];
  error: string | null;
  live: LiveState;
  reasoning: ReasoningEffort;
  set: (p: Partial<AssistantState>) => void;
}

export const useAssistant = create<AssistantState>()((set) => ({
  status: 'idle',
  steps: [],
  error: null,
  live: UNCHECKED,
  reasoning: 'high',
  set: (p) => set(p),
}));

/** The selected issue and every evidence source of Task 1, as the assistant reads them (null: no issue selected). */
export function inputFromProject(): SetupInput | null {
  const p = useProject.getState();
  const issue = p.issues.find((i) => i.id === p.selectedIssueId);
  if (!issue) return null;
  return {
    issue,
    posts: p.sources.flatMap((x) => x.posts ?? []),
    tables: p.sources.filter((x) => x.type === 'stats' && x.text).map((x) => ({ name: x.name, text: x.text!, ...(x.note ? { note: x.note } : {}) })),
  };
}

export async function checkAssistant(): Promise<AssistantState['live']> {
  const live = await liveState('/api/setup-assistant/status');
  useAssistant.getState().set({ live });
  return live;
}

// a key entered, changed or removed on the Overview page: check again which Persona Creator can run
onKeyChange(() => useAssistant.getState().set({ live: UNCHECKED }));

function apply(suggested: SetupRun['communities'], meta: SetupRunMeta): void {
  const p = useProject.getState();
  // the communities at the table share 100 points (step 2): scale the suggested weights to fit
  const communities = fitToBudget(suggested);
  p.set({ communities, setupRun: meta, brief: null, briefApproved: false });
  const inc = communities.filter((c) => c.included);
  p.remember(
    'T2',
    `${meta.origin === 'agent' ? 'Persona Creator' : 'Rule-based Persona Creator'} suggested ${communities.length} communities (${inc.length} included)`,
    `${inc.map((c) => `• ${c.name}: ${c.concerns[0] ?? ''}`).join('\n')}\nEvidence: ${meta.posts} posts and ${meta.stats} statistics rows that name ${meta.names.join(', ')}${meta.file ? `\nSaved to ${meta.file}` : ''}`,
  );
}

/** The rule-based suggestion, in the page (no model). */
export function runRuleBased(why: string): void {
  const input = inputFromProject();
  if (!input) return;
  const data = baselineData();
  const ctx = buildContext(input, data);
  const r = suggestCommunitiesNow(input, data);
  const posts = ctx.pool.items.filter((x) => x.kind === 'feedback').length;
  apply(r.communities, {
    issueId: input.issue.id,
    origin: 'rule-based',
    agents: 'Rule-based Persona Creator',
    model: 'rule-based-setup',
    reasoning: null,
    at: new Date().toISOString(),
    cost: null,
    calls: 0,
    file: null,
    posts,
    stats: ctx.pool.items.length - posts,
    left: ctx.pool.left,
    names: ctx.pool.entities.filter((e) => e.direct).map((e) => e.name),
    checks: r.checks,
    note: r.note,
    why,
  });
  useAssistant.getState().set({ status: 'idle', steps: [], error: null });
}

let controller: AbortController | null = null;

async function* readLines(body: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = body.getReader();
  const dec = new TextDecoder();
  let buf = '';
  for (;;) {
    const { value, done } = await reader.read();
    if (done) break;
    buf += dec.decode(value, { stream: true });
    for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
      const line = buf.slice(0, i).trim();
      buf = buf.slice(i + 1);
      if (line) yield line;
    }
  }
  const rest = (buf + dec.decode()).trim();
  if (rest) yield rest;
}

/** A finished live run: its communities replace the page's (unless the designer picked another issue meanwhile). */
function finishRun(run: SetupRun, file: string | null): void {
  if (useProject.getState().selectedIssueId !== run.issueId) return;
  const posts = run.pool.items.filter((x) => x.kind === 'feedback').length;
  apply(run.communities, {
    issueId: run.issueId,
    origin: run.agent.name === 'rule-based' ? 'rule-based' : 'agent',
    agents: useAssistant.getState().live.agents,
    model: run.agent.model,
    reasoning: run.agent.reasoning,
    at: run.finishedAt,
    cost: run.usage.cost,
    calls: run.usage.calls,
    seconds: Math.round((new Date(run.finishedAt).getTime() - new Date(run.startedAt).getTime()) / 1000),
    file,
    posts,
    stats: run.pool.items.length - posts,
    left: run.pool.left,
    names: run.pool.entities.filter((e) => e.direct).map((e) => e.name),
    checks: run.checks,
    note: run.note,
  });
}

/**
 * Ask the live Persona Creator for the selected issue's communities: on the dev server when it has a key (it saves
 * the run under runs/setup), else here in the browser with the key from the Overview page.
 */
export async function runAssistant(): Promise<void> {
  const st = useAssistant.getState();
  const input = inputFromProject();
  if (!input || st.status === 'running') return;
  st.set({ status: 'running', steps: ['Sending the issue and the evidence sources to the Persona Creator…'], error: null });
  const ctrl = (controller = new AbortController());
  const step = (t: string) => useAssistant.setState((s) => ({ steps: [...s.steps, t] }));
  try {
    if (st.live.mode === 'browser') {
      const stopped = () => ctrl.signal.aborted;
      const client = await liveSetupClient(browserKey(), st.reasoning, stopped, KEY_WHERE);
      const run = await runSetupAssistant(input, client, { data: baselineData(), reasoning: st.reasoning, onStep: step });
      if (stopped()) throw new Error('stopped');
      finishRun(run, null);
    } else {
      const res = await fetch('/api/setup-assistant', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...input, reasoning: st.reasoning }),
        signal: ctrl.signal,
      });
      if (!res.ok || !res.body) {
        const j = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
        throw new Error(j?.error?.message ?? `The dev server answered HTTP ${res.status}.`);
      }
      let done = false;
      for await (const line of readLines(res.body)) {
        const m = JSON.parse(line) as { type: 'step'; text: string } | { type: 'done'; run: SetupRun; file: string } | { type: 'error'; message: string };
        if (m.type === 'step') step(m.text);
        else if (m.type === 'error') throw new Error(m.message);
        else {
          done = true;
          finishRun(m.run, m.file);
        }
      }
      if (!done) throw new Error('The dev server ended the connection before the assistant finished.');
    }
    useAssistant.getState().set({ status: 'idle', steps: [] });
  } catch (e) {
    if (ctrl.signal.aborted) useAssistant.getState().set({ status: 'idle', steps: [], error: 'Stopped.' });
    else useAssistant.getState().set({ status: 'error', error: (e as Error).message });
  } finally {
    if (controller === ctrl) controller = null;
  }
}

export function stopAssistant(): void {
  controller?.abort();
}

/**
 * When Task 2 opens with no communities for the selected issue: the live assistant if the dev server has a key, else
 * the rule-based one (static build, no key).
 */
let starting: string | null = null;

export async function startForIssue(): Promise<void> {
  const st = useAssistant.getState();
  const issueId = useProject.getState().selectedIssueId;
  // StrictMode runs the page's effect twice in development: start once per issue
  if (st.status === 'running' || !issueId || starting === issueId) return;
  starting = issueId;
  try {
    const live = st.live.checked ? st.live : await checkAssistant();
    if (useProject.getState().selectedIssueId !== issueId || useProject.getState().communities.length) return;
    if (live.available) await runAssistant();
    else runRuleBased(live.reason);
  } finally {
    starting = null;
  }
}
