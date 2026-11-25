/*
 * Task 1 page state for the three agents. The live agents run on the dev server when it has a key
 * (src/agents/investigate/server.ts: the page posts the evidence and reads each agent's progress back as JSON lines),
 * else in this browser with the key entered on the Overview page (GitHub Pages). Without either, or when the designer
 * asks for it, the rule-based agents run in the page at once.
 */
import { create } from 'zustand';
import { applyNotes, qualAgent } from '../../agents/analysis';
import type { Role } from '../../agents/investigate/common';
import type { InvestigationInput } from '../../agents/investigate/pools';
import { ANALYST_REASONING, liveClients } from '../../agents/investigate/live';
import { investigateNow, runInvestigation, type InvestigationEvent, type InvestigationRun } from '../../agents/investigate/run';
import { baselineData } from '../../data';
import type { ReasoningEffort } from '../../negotiation/llm';
import { useProject, type InvestigationView } from '../../store/project';
import { browserKey, KEY_WHERE, liveState, onKeyChange, UNCHECKED, type LiveState } from '../apiKey';

export interface AgentProgress {
  state: 'waiting' | 'start' | 'thinking' | 'checking' | 'sent_back' | 'done' | 'failed';
  text: string;
  /** when it started (ms), for the timer */
  since: number | null;
  sentBack: boolean;
}

interface InvestigateState {
  status: 'idle' | 'running' | 'error';
  /** Collect asked for a fresh run: start it when the analysis step opens */
  pending: boolean;
  code: string;
  agents: Record<Role, AgentProgress>;
  startedAt: number | null;
  error: string | null;
  live: LiveState;
  /** the Synthesizing Agent's reasoning (the analysts stay on medium) */
  reasoning: ReasoningEffort;
  set: (p: Partial<InvestigateState>) => void;
}

const fresh = (): Record<Role, AgentProgress> => ({
  quant: { state: 'waiting', text: '', since: null, sentBack: false },
  qual: { state: 'waiting', text: '', since: null, sentBack: false },
  synth: { state: 'waiting', text: '', since: null, sentBack: false },
});

export const useInvestigate = create<InvestigateState>()((set) => ({
  status: 'idle',
  pending: false,
  code: '',
  agents: fresh(),
  startedAt: null,
  error: null,
  live: UNCHECKED,
  reasoning: 'medium',
  set: (p) => set(p),
}));

/** Every evidence source of step 1, as the agents read them. */
export function inputFromSources(): InvestigationInput {
  const p = useProject.getState();
  return {
    posts: p.sources.flatMap((x) => x.posts ?? []),
    tables: p.sources.filter((x) => x.type === 'stats' && x.text).map((x) => ({ name: x.name, text: x.text!, ...(x.note ? { note: x.note } : {}) })),
  };
}

export async function checkLive(): Promise<LiveState> {
  const live = await liveState('/api/investigate/status');
  useInvestigate.getState().set({ live });
  return live;
}

// a key entered, changed or removed on the Overview page: check again which agents can run
onKeyChange(() => useInvestigate.getState().set({ live: UNCHECKED }));

/** The run without its prompts and answers (those stay in the saved file). */
export function toView(run: InvestigationRun, meta: Pick<InvestigationView, 'run' | 'origin' | 'agents' | 'file' | 'why'>): InvestigationView {
  const strip = <T extends { calls: unknown }>(p: T): Omit<T, 'calls'> => {
    const { calls: _c, ...rest } = p;
    void _c;
    return rest;
  };
  return { ...run, quant: strip(run.quant), qual: strip(run.qual), synth: strip(run.synth), ...meta };
}

/** Put a finished investigation on the page: its issues become the report (the designer's revision notes still apply). */
export function applyInvestigation(view: InvestigationView): void {
  const p = useProject.getState();
  const posts = p.sources.flatMap((x) => x.posts ?? []);
  const issues = p.notes.length ? applyNotes(view.synth.issues, p.notes, qualAgent(posts)) : view.synth.issues;
  const keep = issues.some((i) => i.id === p.selectedIssueId);
  p.set({
    investigation: view,
    issues,
    reportVersion: Math.max(1, p.reportVersion),
    dismissed: [],
    ...(keep ? {} : { selectedIssueId: null }),
  });
  const v = Math.max(1, useProject.getState().reportVersion);
  p.remember(
    'T1',
    `Balance report v${v}: ${issues.length} issue candidate${issues.length === 1 ? '' : 's'} (${view.origin === 'agent' ? 'live agents' : 'rule-based agents'})`,
    `${issues.map((i) => `• ${i.title}`).join('\n')}\nFrom ${view.quant.findings.length} statistics findings and ${view.qual.themes.length} feedback themes${view.file ? `\nSaved to ${view.file}` : ''}`,
  );
}

/** The rule-based agents, in the page (no model). */
export function runRuleBasedNow(why: string): void {
  const run = investigateNow(inputFromSources(), baselineData());
  applyInvestigation(toView(run, { run: useProject.getState().analysisRun, origin: 'rule-based', agents: 'Rule-based Task 1 agents', file: null, why }));
  useInvestigate.getState().set({ status: 'idle', pending: false, error: null, agents: fresh(), startedAt: null, code: '' });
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

function onEvent(e: InvestigationEvent): void {
  const role = e.agent;
  if (role === 'code') return useInvestigate.getState().set({ code: e.text });
  useInvestigate.setState((s) => {
    const a = s.agents[role];
    return {
      agents: {
        ...s.agents,
        [role]: { state: e.state, text: e.text, since: a.since ?? Date.now(), sentBack: a.sentBack || e.state === 'sent_back' },
      },
    };
  });
}

/**
 * Ask the live agents to analyse every evidence source: on the dev server when it has a key (it saves the run under
 * runs/analysis), else here in the browser with the key from the Overview page.
 */
export async function runLive(): Promise<void> {
  const st = useInvestigate.getState();
  if (st.status === 'running') return;
  const run = useProject.getState().analysisRun;
  st.set({ status: 'running', pending: false, error: null, agents: fresh(), code: 'Sending the evidence to the agents…', startedAt: Date.now() });
  const ctrl = (controller = new AbortController());
  try {
    if (st.live.mode === 'browser') {
      const stopped = () => ctrl.signal.aborted;
      const clients = await liveClients(browserKey(), st.reasoning, stopped, KEY_WHERE);
      const result = await runInvestigation(inputFromSources(), clients, { data: baselineData(), reasoning: { quant: ANALYST_REASONING, qual: ANALYST_REASONING, synth: st.reasoning }, onEvent });
      if (stopped()) throw new Error('stopped');
      applyInvestigation(toView(result, { run, origin: 'agent', agents: useInvestigate.getState().live.agents, file: null }));
    } else {
      const res = await fetch('/api/investigate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ...inputFromSources(), reasoning: st.reasoning }),
        signal: ctrl.signal,
      });
      if (!res.ok || !res.body) {
        const j = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
        throw new Error(j?.error?.message ?? `The dev server answered HTTP ${res.status}.`);
      }
      let done = false;
      for await (const line of readLines(res.body)) {
        const m = JSON.parse(line) as { type: 'event'; event: InvestigationEvent } | { type: 'done'; run: InvestigationRun; file: string } | { type: 'error'; message: string };
        if (m.type === 'event') onEvent(m.event);
        else if (m.type === 'error') throw new Error(m.message);
        else {
          done = true;
          const origin = m.run.synth.agent.name === 'rule-based' ? 'rule-based' : 'agent';
          applyInvestigation(toView(m.run, { run, origin, agents: useInvestigate.getState().live.agents, file: m.file }));
        }
      }
      if (!done) throw new Error('The dev server ended the connection before the agents finished.');
    }
    useInvestigate.getState().set({ status: 'idle', startedAt: null });
  } catch (e) {
    if (ctrl.signal.aborted) useInvestigate.getState().set({ status: 'idle', error: 'Stopped.', startedAt: null });
    else useInvestigate.getState().set({ status: 'error', error: (e as Error).message, startedAt: null });
  } finally {
    if (controller === ctrl) controller = null;
  }
}

export function stopInvestigation(): void {
  controller?.abort();
}

/** Collect's "Analyze": a new run, started when the analysis step opens. */
export function requestInvestigation(): void {
  const p = useProject.getState();
  p.set({ t1Stage: 'analyze', analysisRun: p.analysisRun + 1 });
  useInvestigate.getState().set({ pending: true, error: null });
}

let starting: number | null = null;

/** When the analysis step opens with a pending run: the live agents if the dev server has a key, else the rule-based ones. */
export async function startIfPending(): Promise<void> {
  const st = useInvestigate.getState();
  const run = useProject.getState().analysisRun;
  // StrictMode runs the page's effect twice in development: start once per run
  if (!st.pending || st.status === 'running' || starting === run) return;
  starting = run;
  try {
    const live = st.live.checked ? st.live : await checkLive();
    if (live.available) await runLive();
    else runRuleBasedNow(live.reason);
  } finally {
    starting = null;
  }
}
