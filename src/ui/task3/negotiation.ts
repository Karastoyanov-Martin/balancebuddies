/*
 * Task 3 state. Live negotiations run on the dev server when it has a key (src/negotiation/live-runs.ts, wired in
 * vite.config.ts): the page asks for a batch — one negotiation or many, at the same time or one after another — and
 * reads the runs back as they go, one JSON line per message. Without the dev server (GitHub Pages) the same batch runs
 * in this browser with the key entered on the Overview page (src/negotiation/live-core.ts), with the same messages;
 * its records stay in the page (Download keeps them). Saved runs (.jsonl from the CLI, or from runs/ui where the dev
 * server keeps every run started here) open in the same results view. Nothing here is persisted: a record with every
 * prompt is large.
 */
import { create } from 'zustand';
import { setupAssistant } from '../../agents/analysis';
import { parseCsv } from '../../agents/preprocess';
import { baselineData } from '../../data';
import { SCENARIOS as BOARDS } from '../../mock/proposals';
import { evaluateRecord, type GateResult } from '../../negotiation/evaluate';
import { liveNegotiationClients, runBatch, type LiveMessage } from '../../negotiation/live-core';
import { applyChanges, describeChanges } from '../../negotiation/params';
import { SCENARIOS } from '../../negotiation/scenarios';
import { setupFromBrief, setupProblems, type BriefInput, type Strategy } from '../../negotiation/template';
import { PROMPT_VERSION } from '../../negotiation/roles';
import type { CallLog, CandidateOutcome, NegEvent, NegotiationRecord, NegotiationSetup } from '../../negotiation/types';
import { deriveViews } from '../../negotiation/views';
import { useProject } from '../../store/project';
import { browserKey, KEY_WHERE, liveState, onKeyChange, UNCHECKED, type LiveState } from '../apiKey';
import { download } from '../common';
import { clock, dayClock, doingText, money, outcomeOf, strategyName, tally } from './format';

/** the most negotiations one batch may run (the dev server checks it too) */
export const MAX_RUNS = 30;

export interface RunEntry {
  run: number;
  seed: number;
  status: 'queued' | 'running' | 'done' | 'failed' | 'stopped';
  /** latest round seen while it runs */
  round: number;
  /** what it is doing now, or how it ended */
  doing: string;
  record: NegotiationRecord | null;
  error: string | null;
  /** while it runs: the events and model calls so far (the page builds the run's views from them, round by round) */
  events: NegEvent[];
  calls: CallLog[];
}

export interface Batch {
  id: string;
  source: 'live' | 'file';
  name: string;
  /** the strategy (live), or the scenario id every saved run shares */
  strategy: string | null;
  startedAt: number;
  finishedAt: number | null;
  status: 'running' | 'done' | 'stopped' | 'error';
  error: string | null;
  /** where the dev server saved the records (live batches) */
  file: string | null;
  agents: string | null;
  /** the setup a live batch was started with (each run adds its own seed) */
  setup: NegotiationSetup | null;
  runs: RunEntry[];
}

export type Overlay =
  | { kind: 'community'; id: string; round: number | null }
  | { kind: 'option'; label: string }
  | { kind: 'drafter'; round: number }
  | null;

interface NegState {
  view: 'setup' | 'results';
  strategy: Strategy;
  count: number;
  parallel: boolean;
  live: LiveState;
  batches: Batch[];
  /** the run the results view shows */
  open: { batch: string; run: number } | null;
  /** the round gallery's position (0 = Start) */
  slide: number;
  overlay: Overlay;
  set: (p: Partial<NegState>) => void;
}

export const useNegotiation = create<NegState>()((set) => ({
  view: 'setup',
  strategy: 'flexible',
  count: 1,
  parallel: true,
  live: UNCHECKED,
  batches: [],
  open: null,
  slide: 0,
  overlay: null,
  set: (p) => set(p),
}));

/** What Tasks 1–2 hand to the negotiation: the selected issue, the communities (Task 2's, or the suggestion for the issue), priorities, limits, rounds. */
export function briefFromProject(strategy: Strategy): { brief: BriefInput | null; communitiesFrom: 'task2' | 'suggested'; approved: boolean } {
  const p = useProject.getState();
  const issue = p.issues.find((i) => i.id === p.selectedIssueId) ?? null;
  if (!issue) return { brief: null, communitiesFrom: 'suggested', approved: false };
  const fromTask2 = p.communities.length > 0;
  const communities = fromTask2
    ? p.communities
    : setupAssistant(
        issue,
        p.sources.flatMap((x) => x.posts ?? []),
        p.sources.filter((x) => x.type === 'stats' && x.text).map((x) => ({ ...parseCsv(x.text!, x.name), note: x.note })),
      );
  return {
    brief: {
      issue,
      communities,
      priorities: p.priorities,
      limits: p.limits,
      maxRounds: p.format.maxRounds,
      stopRulesOff: p.format.stopRulesOff,
      strategy,
    },
    communitiesFrom: fromTask2 ? 'task2' : 'suggested',
    approved: p.briefApproved,
  };
}

/** The negotiation setup for the current Tasks 1–2 and strategy (null: no issue selected yet), and what keeps it from running. */
export function setupNow(strategy: Strategy): { setup: NegotiationSetup | null; problems: string[]; communitiesFrom: 'task2' | 'suggested'; approved: boolean } {
  const { brief, communitiesFrom, approved } = briefFromProject(strategy);
  if (!brief) return { setup: null, problems: ['Select an issue in Task 1 first.'], communitiesFrom, approved };
  const data = baselineData();
  const setup = setupFromBrief(brief, data);
  return { setup, problems: setupProblems(setup, data), communitiesFrom, approved };
}

/** Can this page start live negotiations? On the dev server with a key (or the test agents), or with the key from the Overview page. */
export async function checkLive(): Promise<void> {
  const live = await liveState('/api/negotiate/status');
  useNegotiation.getState().set({ live: live.available ? live : { ...live, reason: `${live.reason} This page can still open saved runs.` } });
}

// a key entered, changed or removed on the Overview page: check again whether negotiations can run
onKeyChange(() => useNegotiation.getState().set({ live: UNCHECKED }));

// ── live batches: a working copy per running batch, written to the store a few times a second ──
const work = new Map<string, Batch>();
const controllers = new Map<string, AbortController>();
let timer: ReturnType<typeof setTimeout> | null = null;
const copy = (b: Batch): Batch => ({ ...b, runs: b.runs.map((r) => ({ ...r })) });

function flush(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  useNegotiation.setState((s) => ({ batches: s.batches.map((b) => (work.has(b.id) ? copy(work.get(b.id)!) : b)) }));
}
const schedule = () => {
  if (!timer) timer = setTimeout(flush, 200);
};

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

function apply(b: Batch, m: LiveMessage): void {
  const run = (n: number) => b.runs.find((r) => r.run === n);
  switch (m.type) {
    case 'start':
      b.file = m.file;
      b.agents = m.agents;
      for (const x of m.runs) {
        const r = run(x.run);
        if (r) r.seed = x.seed;
      }
      break;
    case 'running': {
      const r = run(m.run);
      if (r) Object.assign(r, { status: 'running', doing: 'Each community is looking at the issue on its own…' });
      break;
    }
    case 'event': {
      const r = run(m.run);
      if (r) {
        r.events.push(m.event);
        Object.assign(r, { round: Math.max(r.round, m.event.round), doing: doingText(m.event) });
      }
      break;
    }
    case 'call': {
      run(m.run)?.calls.push(m.call);
      break;
    }
    case 'done': {
      const r = run(m.run);
      // the finished record replaces what was built from the stream
      if (r) Object.assign(r, { status: 'done', record: m.record, round: m.record.views.stop.rounds, doing: outcomeOf(m.record).title, events: [], calls: [] });
      break;
    }
    case 'failed': {
      const r = run(m.run);
      if (r) Object.assign(r, { status: 'failed', error: m.message, doing: m.message });
      break;
    }
    case 'end':
      b.status = m.stopped ? 'stopped' : 'done';
      break;
    case 'error':
      b.status = 'error';
      b.error = m.message;
      break;
  }
  schedule();
}

const records = (b: Batch) => b.runs.flatMap((r) => (r.record ? [r.record] : []));

/**
 * A running negotiation as a record, built from the events and calls streamed so far: the same views the finished
 * record will have, up to the latest round (no stop reason yet, no summary).
 */
export function liveRecord(b: Batch, r: RunEntry): NegotiationRecord | null {
  if (!b.setup || !r.events.length) return null;
  const setup: NegotiationSetup = { ...b.setup, protocol: { ...b.setup.protocol, seed: r.seed } };
  const cost = r.calls.reduce<number | null>((a, c) => (c.usage.cost != null ? (a ?? 0) + c.usage.cost : a), null);
  return {
    schema: 'balancebuddies.negotiation-record/draft-0.2',
    runId: `${b.id}-${r.run}`,
    scenarioId: setup.scenarioId,
    startedAt: new Date(b.startedAt).toISOString(),
    finishedAt: new Date().toISOString(),
    config: { client: 'live', model: b.agents ?? '', temperature: 0, seed: r.seed, promptVersion: PROMPT_VERSION, protocol: setup.protocol },
    setup,
    events: r.events,
    calls: r.calls,
    usage: {
      calls: r.calls.length,
      inputTokens: r.calls.reduce((a, c) => a + c.usage.input, 0),
      outputTokens: r.calls.reduce((a, c) => a + c.usage.output, 0),
      cost,
    },
    views: deriveViews(setup, r.events),
  };
}
const firstDone = (b: Batch) => b.runs.find((r) => r.record)?.run ?? 1;

/** Start a batch of live negotiations with the chosen strategy and Task 2's weights. */
export async function startBatch(): Promise<void> {
  const st = useNegotiation.getState();
  if (!st.live.available || st.batches.some((b) => b.source === 'live' && b.status === 'running')) return;
  const count = Math.max(1, Math.min(MAX_RUNS, Math.round(st.count) || 1));
  const parallel = count > 1 && st.parallel;
  const { setup, problems } = setupNow(st.strategy);
  if (!setup || problems.length) return;
  const startedAt = Date.now();
  const b: Batch = {
    id: `live-${startedAt}`,
    source: 'live',
    name: `${count === 1 ? '1 negotiation' : `${count} negotiations`} · ${clock(startedAt)}`,
    strategy: st.strategy,
    startedAt,
    finishedAt: null,
    status: 'running',
    error: null,
    file: null,
    agents: st.live.agents,
    runs: Array.from({ length: count }, (_, i) => ({
      run: i + 1,
      seed: i + 1,
      status: 'queued' as const,
      round: 0,
      doing: parallel || i === 0 ? 'Starting…' : 'Waits for the one before it…',
      record: null,
      error: null,
      events: [],
      calls: [],
    })),
    setup,
  };
  work.set(b.id, b);
  const ctrl = new AbortController();
  controllers.set(b.id, ctrl);
  useNegotiation.setState((s) => ({ batches: [copy(b), ...s.batches] }));
  // watch the first negotiation round by round while the batch runs
  openRun(b.id, 1);
  try {
    if (st.live.mode === 'browser') {
      // GitHub Pages: the same batch, here in the browser, with the key from the Overview page (records stay in the page)
      const stopped = () => ctrl.signal.aborted;
      const clients = await liveNegotiationClients(browserKey(), stopped, KEY_WHERE);
      await runBatch({ setup, key: SCENARIOS[setup.scenarioId]?.key ?? null, runs: count, parallel, seed: 1 }, { ...clients, agents: st.live.agents, file: null }, (m) => apply(b, m), stopped);
      if (stopped()) throw new Error('stopped');
    } else {
      const res = await fetch('/api/negotiate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ setup, runs: count, parallel }),
        signal: ctrl.signal,
      });
      if (!res.ok || !res.body) {
        const j = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
        throw new Error(j?.error?.message ?? `The dev server answered HTTP ${res.status}.`);
      }
      for await (const line of readLines(res.body)) apply(b, JSON.parse(line) as LiveMessage);
    }
    if (b.status === 'running') {
      b.status = 'error';
      b.error = st.live.mode === 'browser' ? 'The negotiations ended early.' : 'The dev server ended the connection early.';
    }
  } catch (e) {
    if (ctrl.signal.aborted) b.status = 'stopped';
    else {
      b.status = 'error';
      b.error = (e as Error).message;
    }
  }
  for (const r of b.runs)
    if (r.status === 'queued' || r.status === 'running')
      Object.assign(r, b.status === 'stopped' ? { status: 'stopped', error: 'Stopped before it finished; not saved.', doing: 'Stopped.' } : { status: 'failed', error: 'Did not finish.', doing: 'Did not finish.' });
  b.finishedAt = Date.now();
  flush();
  work.delete(b.id);
  controllers.delete(b.id);
  const recs = records(b);
  if (recs.length) {
    const cost = recs.reduce((a, r) => a + (r.usage.cost ?? 0), 0);
    useProject.getState().remember('T3', `Negotiation: ${strategyName(b.strategy)} · ${b.name}`, `${tally(recs)}${cost ? ` · ${money(cost)}` : ''}${b.file ? `\nSaved to ${b.file}` : ''}`);
  }
  // straight to the results when the designer is still watching this batch
  const now = useNegotiation.getState();
  if (b.status === 'done' && recs.length && now.view === 'setup' && now.batches[0]?.id === b.id && useProject.getState().step === 't3') openRun(b.id, firstDone(b));
}

/** Stop a running batch: no new model calls go out; unfinished runs are not saved. */
export function stopBatch(id: string): void {
  controllers.get(id)?.abort();
}

export function openRun(batch: string, run: number): void {
  useNegotiation.setState({ view: 'results', open: { batch, run }, slide: 0, overlay: null });
  document.querySelector('main')?.scrollTo({ top: 0 });
}

/** Saved runs: one record per line (.jsonl, as the CLI and the dev server write them); a single record (.json) works too. */
export function parseRecords(text: string): { records: NegotiationRecord[]; bad: number } {
  const recs: NegotiationRecord[] = [];
  let bad = 0;
  const take = (x: unknown) => {
    const r = x as NegotiationRecord;
    if (r && typeof r === 'object' && r.schema?.startsWith('balancebuddies.negotiation-record') && r.views && r.events) recs.push(r);
    else bad++;
  };
  const trimmed = text.trim();
  if (trimmed.startsWith('{') && !trimmed.includes('\n{')) {
    try {
      take(JSON.parse(trimmed));
      return { records: recs, bad };
    } catch {
      /* fall through to lines */
    }
  }
  for (const line of trimmed.split(/\r?\n/)) {
    if (!line.trim()) continue;
    try {
      take(JSON.parse(line));
    } catch {
      bad++;
    }
  }
  return { records: recs, bad };
}

/** Open saved runs: each file becomes a batch; the first run of the first file opens. */
export async function openFiles(list: FileList | File[]): Promise<void> {
  const added: Batch[] = [];
  for (const f of Array.from(list)) {
    const { records: recs, bad } = parseRecords(await f.text());
    recs.sort((a, b) => a.config.seed - b.config.seed || a.startedAt.localeCompare(b.startedAt));
    const ids = new Set(recs.map((r) => r.scenarioId));
    added.push({
      id: `file-${Date.now()}-${added.length}-${Math.random().toString(36).slice(2, 6)}`,
      source: 'file',
      name: recs.length ? `${recs.length === 1 ? '1 negotiation' : `${recs.length} negotiations`} · ${dayClock(new Date(recs[0].startedAt).getTime())}` : f.name,
      strategy: ids.size === 1 ? recs[0].scenarioId : null,
      startedAt: recs.length ? new Date(recs[0].startedAt).getTime() : Date.now(),
      finishedAt: recs.length ? new Date(recs[recs.length - 1].finishedAt).getTime() : null,
      status: recs.length ? 'done' : 'error',
      error: !recs.length ? 'No negotiation records in this file.' : bad ? `${bad} line(s) could not be read.` : null,
      file: f.name,
      agents: recs[0]?.config.model ?? null,
      setup: null,
      runs: recs.map((rec, i) => ({ run: i + 1, seed: rec.config.seed, status: 'done' as const, round: rec.views.stop.rounds, doing: outcomeOf(rec).title, record: rec, error: null, events: [], calls: [] })),
    });
  }
  useNegotiation.setState((s) => ({ batches: [...added, ...s.batches] }));
  const first = added.find((b) => b.runs.length);
  if (first) openRun(first.id, 1);
}

export function downloadBatch(b: Batch): void {
  const name = b.source === 'file' ? b.name : `${b.strategy ?? 'negotiation'}-${new Date(b.startedAt).toISOString().replace(/[:.]/g, '-')}.jsonl`;
  download(name, records(b).map((r) => JSON.stringify(r)).join('\n') + '\n', 'application/x-ndjson');
}

/** The strategy's gates for a record: stored with each saved run; computed for older ones. */
export function gatesOf(rec: NegotiationRecord): GateResult[] | null {
  const stored = (rec as NegotiationRecord & { gates?: GateResult[] }).gates;
  if (stored) return stored;
  const key = SCENARIOS[rec.scenarioId]?.key;
  return key ? evaluateRecord(rec, key, baselineData()) : null;
}

/** Carry a negotiated option into the Task 4 sandbox. */
export function testInSandbox(rec: NegotiationRecord, o: CandidateOutcome): void {
  const p = useProject.getState();
  // the board preset that plays the most of the units and traits on the table
  const targets = new Set(rec.setup.params.map((x) => x.target));
  const data = baselineData();
  const score = (b: (typeof BOARDS)[number]) => b.placements.filter((pl) => targets.has(pl.unitId) || data.units[pl.unitId]?.traits.some((t) => targets.has(t))).length;
  const board = BOARDS.find((b) => b.id === SCENARIOS[rec.scenarioId]?.board) ?? [...BOARDS].sort((a, b) => score(b) - score(a))[0];
  const text = describeChanges(o.changes, rec.setup.params);
  const name = (id: string) => rec.setup.communities.find((c) => c.id === id)?.name ?? id;
  const who = (ids: string[]) => ids.map(name).join(', ') || 'none';
  p.set({
    working: applyChanges(baselineData(), rec.setup.params, o.changes),
    placements: board.placements.map((x) => ({ ...x, hex: { ...x.hex } })),
    scenarioName: board.name,
    proposal: {
      id: `${rec.runId}-${o.label}`,
      title: `Negotiated option ${o.label}: ${text}`,
      origin: 'negotiation',
      rationale: `Accepted by ${who(o.accepting)}; opposed by ${who(o.opposing)}${o.conditional.length ? `; conditional for ${who(o.conditional)}` : ''}.`,
    },
  });
  p.remember('T3', `Negotiated option ${o.label} chosen for testing`, `${text}\nAccepted by: ${who(o.accepting)}\nOpposed by: ${who(o.opposing)}`);
  useNegotiation.setState({ overlay: null });
  p.go('t4');
}
