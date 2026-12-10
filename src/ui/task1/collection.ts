/*
 * Task 1 · step 1 page state: the evidence collection. It runs on the dev server when the server can (npm run dev:
 * with OPENROUTER_API_KEY for the agents; "Crawler only" needs no key; every run saved under runs/collect/), else in
 * this browser (GitHub Pages: the key from the Overview page; the Reddit archive, MetaTFT and OpenRouter all answer
 * browsers).
 *
 * The page's collection fills while the run goes on: the crawler's items as it finds them, and each pair's
 * cross-check after every part the collectors read (updates are gathered and applied a few times a second). The
 * evidence passed on is what both collectors of a pair confirmed, minus what the designer removed, plus what the
 * designer added by hand (src/agents/collect/evidence.ts); it becomes two evidence sources (feedback posts, a
 * statistics table) that "Send to agents" passes on, kept up to date with every change.
 */
import { create } from 'zustand';
import { ArchiveClient } from '../../agents/collect/archive';
import { detectPatchDates } from '../../agents/collect/detect';
import { COLLECT_PROMPT_VERSION } from '../../agents/collect/agents';
import { crawlAddId, crawlerFeedback, evidenceOf, feedbackPosts, metaEvidenceStats, statsCsv } from '../../agents/collect/evidence';
import { liveCollectClients } from '../../agents/collect/live';
import { metaAddId, metaDefault, metaStatIds, readMetaTFT } from '../../agents/collect/metatft';
import { calendarDates, windowLabel, windowOf, type PatchDates } from '../../agents/collect/patch';
import { runCollection } from '../../agents/collect/run';
import { readSettings, SUGGESTED_MODELS } from '../../agents/collect/settings';
import { COLLECTORS, type CollectDelta, type CollectedFeedback, type CollectedStat, type CollectEvent, type CollectionRun, type CollectorId, type CollectSettings, type MetaReport, type Pair, type SourceItem } from '../../agents/collect/types';
import { catalogOf } from '../../agents/investigate/pools';
import { baselineData } from '../../data';
import { OPENROUTER } from '../../live/openrouter';
import { useProject, type CollectionView, type Source } from '../../store/project';
import { browserKey, KEY_WHERE, onKeyChange } from '../apiKey';

export type Who = 'crawler' | 'metatft' | CollectorId | Pair | 'code' | 'referee';
export interface Progress {
  state: CollectEvent['state'] | 'idle';
  text: string;
  since: number | null;
  sentBack: boolean;
  /** the model a collector runs on (from its first event) */
  model?: string;
  /** when it last changed (ms) */
  at?: number;
  /** a collector so far: items read, parts read, finds that passed code's checks */
  read?: number;
  chunks?: number;
  finds?: number;
}

export interface CollectLive {
  checked: boolean;
  /** the dev server answers (it can run "Crawler only" without a key) */
  server: boolean;
  /** live agents available, and where */
  agents: 'server' | 'browser' | null;
  agentsLine: string;
  reason: string;
}

export interface ModelOption {
  id: string;
  name: string;
  /** USD per million tokens */
  input: number | null;
  output: number | null;
}

interface CollectState {
  status: 'idle' | 'running' | 'error';
  error: string | null;
  startedAt: number | null;
  progress: Record<Who, Progress>;
  live: CollectLive;
  models: ModelOption[] | null;
  modelsError: string | null;
  dates: { checking: boolean; result: PatchDates | null; error: string | null };
  set: (p: Partial<CollectState>) => void;
}

const IDLE: Progress = { state: 'idle', text: '', since: null, sentBack: false };
const fresh = (): Record<Who, Progress> => ({ crawler: { ...IDLE }, metatft: { ...IDLE }, quantA: { ...IDLE }, quantB: { ...IDLE }, qualA: { ...IDLE }, qualB: { ...IDLE }, quant: { ...IDLE }, qual: { ...IDLE }, code: { ...IDLE }, referee: { ...IDLE } });
const UNCHECKED: CollectLive = { checked: false, server: false, agents: null, agentsLine: '', reason: '' };

export const useCollect = create<CollectState>()((set) => ({
  status: 'idle',
  error: null,
  startedAt: null,
  progress: fresh(),
  live: UNCHECKED,
  models: null,
  modelsError: null,
  dates: { checking: false, result: null, error: null },
  set: (p) => set(p),
}));

onKeyChange(() => useCollect.getState().set({ live: UNCHECKED }));

/** Which runner can collect: the dev server (it saves the runs; agents only with its key), the browser key, or neither. */
export async function checkCollectLive(): Promise<CollectLive> {
  let live: CollectLive = { checked: true, server: false, agents: null, agentsLine: '', reason: '' };
  try {
    const r = await fetch('/api/collect/status', { headers: { Accept: 'application/json' } });
    if (r.ok && (r.headers.get('content-type') ?? '').includes('json')) {
      const d = (await r.json()) as { live?: boolean; crawler?: boolean; agents?: string; reason?: string };
      live = { ...live, server: !!d.crawler || !!d.live, agents: d.live ? 'server' : null, agentsLine: d.agents ?? '', reason: d.reason ?? '' };
    }
  } catch {
    /* a static site: no dev server */
  }
  if (!live.agents && browserKey()) live = { ...live, agents: 'browser', agentsLine: 'Your chosen models via OpenRouter (your key, in this browser)', reason: '' };
  if (!live.agents && !live.reason) live.reason = 'The agents need an OpenRouter key: enter it on the Overview page (or start npm run dev with OPENROUTER_API_KEY). "Crawler only" needs no key.';
  useCollect.getState().set({ live });
  return live;
}

// ───────────────────────── models ─────────────────────────

const MODELS_CACHE = 'balancebuddies-openrouter-models';

/** OpenRouter's model list (public, no key), only models that answer in a JSON schema; cached for a day. */
export async function loadModels(): Promise<ModelOption[]> {
  const st = useCollect.getState();
  if (st.models) return st.models;
  try {
    const cached = JSON.parse(localStorage.getItem(MODELS_CACHE) ?? 'null') as { at: number; models: ModelOption[] } | null;
    if (cached && Date.now() - cached.at < 86_400_000 && cached.models.length) {
      st.set({ models: cached.models });
      return cached.models;
    }
  } catch {
    /* no cache */
  }
  try {
    const r = await fetch(`${OPENROUTER}/models`);
    if (!r.ok) throw new Error(`HTTP ${r.status}`);
    const d = (await r.json()) as { data?: { id: string; name?: string; pricing?: { prompt?: string; completion?: string }; supported_parameters?: string[] }[] };
    const per = (x?: string) => (x != null && Number.isFinite(Number(x)) ? Math.round(Number(x) * 1e6 * 1000) / 1000 : null);
    const models = (d.data ?? [])
      .filter((m) => m.id && !m.id.endsWith(':batch') && (m.supported_parameters ?? []).some((p) => p === 'structured_outputs' || p === 'response_format'))
      .map((m) => ({ id: m.id, name: m.name ?? m.id, input: per(m.pricing?.prompt), output: per(m.pricing?.completion) }))
      .sort((a, b) => a.id.localeCompare(b.id));
    useCollect.getState().set({ models, modelsError: null });
    try {
      localStorage.setItem(MODELS_CACHE, JSON.stringify({ at: Date.now(), models }));
    } catch {
      /* storage full or blocked */
    }
    return models;
  } catch (e) {
    const fallback = SUGGESTED_MODELS.map((m) => ({ id: m.id, name: m.label, input: null, output: null }));
    useCollect.getState().set({ models: fallback, modelsError: `OpenRouter's model list could not be loaded (${(e as Error).message}); showing the suggested models.` });
    return fallback;
  }
}

// ───────────────────────── settings and dates ─────────────────────────

export const settings = () => useProject.getState().collectSettings;
export function setSettings(p: Partial<CollectSettings>): void {
  const st = useProject.getState();
  st.set({ collectSettings: readSettings({ ...st.collectSettings, ...p }) });
}

/** A new patch number: the calendar's dates at once, then a check against the patch-notes posts on Reddit. */
export async function choosePatch(patch: string, check = true): Promise<void> {
  const cal = calendarDates(patch);
  if (!cal || !cal.start) {
    setSettings({ patch, datesHow: 'designer' });
    useCollect.getState().set({ dates: { checking: false, result: cal, error: null } });
    return;
  }
  setSettings({ patch: cal.patch, start: cal.start, end: cal.end, datesHow: cal.how });
  useCollect.getState().set({ dates: { checking: check, result: cal, error: null } });
  if (check) await checkDates();
}

let datesRun = 0;
export async function checkDates(): Promise<void> {
  const run = ++datesRun;
  const s = settings();
  useCollect.getState().set({ dates: { ...useCollect.getState().dates, checking: true, error: null } });
  try {
    const d = await detectPatchDates(s.patch, new ArchiveClient({ minIntervalMs: 600, retries: 2 }));
    if (run !== datesRun) return;
    if (d && d.start && settings().patch === d.patch) setSettings({ start: d.start, end: d.end, datesHow: d.how });
    useCollect.getState().set({ dates: { checking: false, result: d, error: null } });
  } catch (e) {
    if (run !== datesRun) return;
    useCollect.getState().set({ dates: { ...useCollect.getState().dates, checking: false, error: `Reddit could not be checked (${(e as Error).message}); the calendar's dates stay.` } });
  }
}

export const CATALOG = catalogOf(baselineData());

/** the crawler's items the page keeps: their text trimmed, at most this many (the agents read the first 200) */
const VIEW_TEXT = 1200;
const VIEW_ITEMS = 800;
const trimItem = (i: SourceItem): SourceItem => (i.text.length > VIEW_TEXT ? { ...i, text: `${i.text.slice(0, VIEW_TEXT)} …` } : i);

/** The run record without what the page does not need (prompts, answers, each agent's own search results). */
export function toCollectionView(run: CollectionRun, meta: Pick<CollectionView, 'where' | 'origin' | 'file'>): CollectionView {
  const agents: CollectionView['agents'] = {};
  for (const id of COLLECTORS) {
    const p = run.agents[id];
    if (!p) continue;
    const { calls: _c, web, ...rest } = p;
    void _c;
    agents[id] = { ...rest, web: web.length };
  }
  const crawlItems = (run.crawl?.items ?? []).slice(0, VIEW_ITEMS).map(trimItem);
  let referee: CollectionView['referee'] = null;
  if (run.referee) {
    const { calls: _r, ...rest } = run.referee;
    void _r;
    referee = rest;
  }
  return { ...run, agents, crawl: run.crawl ? { ...run.crawl, items: run.crawl.items.length } : null, crawlItems, referee, ...meta };
}

/** An empty collection the run fills. */
export function startView(s: CollectSettings, where: CollectionView['where'], origin: CollectionView['origin'], now = new Date()): CollectionView {
  const at = now.toISOString();
  return {
    schema: 'balancebuddies.collection/0.1',
    promptVersion: COLLECT_PROMPT_VERSION,
    settings: s,
    window: windowOf(s.start, s.end, s.skipDays, now),
    startedAt: at,
    finishedAt: at,
    crawl: null,
    crawlItems: [],
    metatft: null,
    agents: {},
    referee: null,
    pairs: {},
    feedback: [],
    stats: [],
    notConfirmed: [],
    usage: { calls: 0, input: 0, output: 0, cost: null, searches: 0, archiveRequests: 0 },
    where,
    origin,
    file: null,
    state: 'running',
  };
}

/** One update of a running collection (pure). */
export function applyDelta(c: CollectionView, d: CollectDelta): CollectionView {
  switch (d.type) {
    case 'crawl': {
      const crawlItems = [...c.crawlItems, ...d.items.slice(0, Math.max(0, VIEW_ITEMS - c.crawlItems.length)).map(trimItem)];
      return { ...c, crawlItems, crawl: c.crawl ? { ...c.crawl, items: crawlItems.length } : c.crawl, ...(c.origin === 'crawler' ? { feedback: crawlerFeedback(crawlItems, CATALOG) } : {}) };
    }
    case 'crawlReport':
      return { ...c, crawl: { ...d.report, items: Math.max(c.crawlItems.length, c.crawl?.items ?? 0) } };
    case 'metatft':
      return { ...c, metatft: d.report };
    case 'pair':
      return {
        ...c,
        pairs: { ...c.pairs, [d.pair]: d.result },
        ...(d.pair === 'qual' ? { feedback: d.feedback ?? [] } : { stats: d.stats ?? [] }),
        notConfirmed: [...c.notConfirmed.filter((n) => n.pair !== d.pair), ...d.notConfirmed],
      };
    default:
      return c;
  }
}

// ───────────────────────── the evidence passed on ─────────────────────────

const FEEDBACK_ID = 'collect-feedback';
const STATS_ID = 'collect-stats';

/** the evidence of a collection with the designer's picks (confirmed − removed + added) */
export function evidence(c: CollectionView | null = useProject.getState().collection): { feedback: CollectedFeedback[]; stats: CollectedStat[] } {
  if (!c) return { feedback: [], stats: [] };
  const p = useProject.getState();
  return evidenceOf(c, { removed: p.collectRemoved, added: p.collectAdded, choice: p.collectChoice }, CATALOG);
}

/** The collection's evidence sources for a collection (replacing the previous collection's and any old simulated crawl). */
function sourcesFor(c: CollectionView | null): Source[] {
  const st = useProject.getState();
  const others = st.sources.filter((x) => x.id !== FEEDBACK_ID && x.id !== STATS_ID && x.kind !== 'crawl');
  if (!c) return others;
  const { feedback: fb, stats } = evidence(c);
  const now = new Date().toISOString();
  const label = windowLabel(c.window);
  const test = c.origin === 'test' ? ' (rule-based test collectors)' : '';
  const running = c.state === 'running' ? ' · the collection is still running' : '';
  const addedFb = fb.filter((f) => f.added).length;
  const addedStats = stats.filter((x) => x.added).length;
  const add: Source[] = [];
  if (fb.length) {
    const posts = feedbackPosts(fb);
    add.push({
      id: FEEDBACK_ID,
      name: `player-feedback ${c.settings.patch} (${label}).json`,
      kind: 'crawl',
      type: 'feedback',
      size: JSON.stringify(posts).length,
      addedAt: now,
      posts,
      note: `${c.origin === 'crawler' ? 'Reddit archive crawl · real posts and comments with a keyword' : `Found by both Qualitative Collectors${test} · real posts, comments and pages`}${addedFb ? ` · ${addedFb} added by you` : ''}${running}`,
    });
  }
  if (stats.length) {
    const text = statsCsv(stats);
    const meta = stats.filter((x) => x.matchedBy === 'metatft' && !x.added).length;
    const both = stats.filter((x) => x.matchedBy !== 'metatft' && !x.added).length;
    const parts = [meta ? `${meta} from MetaTFT (read by code, ${c.metatft?.rankLabel ?? ''} ranked games)` : '', both ? `${both} found by both Quantitative Collectors with matching values${test}` : '', addedStats ? `${addedStats} added by you` : ''].filter(Boolean);
    add.push({ id: STATS_ID, name: `${meta ? 'statistics' : 'web-statistics'} ${c.settings.patch}.csv`, kind: 'crawl', type: 'stats', size: text.length, addedAt: now, text, note: `${parts.join(' · ')}${running}` });
  }
  return [...others, ...add];
}

/** The collection and its evidence sources, in one update. */
function setCollection(c: CollectionView | null, extra: Partial<Pick<ReturnType<typeof useProject.getState>, 'collectRemoved' | 'collectAdded' | 'collectChoice'>> = {}): void {
  const st = useProject.getState();
  if (Object.keys(extra).length) st.set(extra);
  st.set({ collection: c, sources: sourcesFor(c) });
}

export function syncCollectionSources(): void {
  setCollection(useProject.getState().collection);
}

/** leave confirmed items out of what is passed on (they can be restored) */
export function removeItems(ids: string[]): void {
  const st = useProject.getState();
  setCollection(st.collection, { collectRemoved: [...new Set([...st.collectRemoved, ...ids])] });
}

export function restoreItems(ids: string[] | 'all'): void {
  const st = useProject.getState();
  setCollection(st.collection, { collectRemoved: ids === 'all' ? [] : st.collectRemoved.filter((x) => !ids.includes(x)) });
}

/** add items by hand: not-confirmed ids, or crawl:<key> for the crawler's items (see crawlAddId) */
export function addItems(ids: string[], choice?: Record<string, CollectorId>): void {
  const st = useProject.getState();
  setCollection(st.collection, { collectAdded: [...new Set([...st.collectAdded, ...ids])], ...(choice ? { collectChoice: { ...st.collectChoice, ...choice } } : {}) });
}

export function unaddItems(ids: string[]): void {
  const st = useProject.getState();
  setCollection(st.collection, { collectAdded: st.collectAdded.filter((x) => !ids.includes(x)) });
}

/** take a whole kind out of the evidence: every confirmed item removed, every added one taken back */
export function clearEvidence(kind: 'feedback' | 'stats'): void {
  const st = useProject.getState();
  const c = st.collection;
  if (!c) return;
  const ids = kind === 'feedback' ? c.feedback.map((f) => f.id) : [...c.stats.map((x) => x.id), ...metaEvidenceStats(c, new Set(st.collectAdded)).map((x) => x.id)];
  const handAdded = new Set(kind === 'feedback' ? [...c.notConfirmed.filter((n) => n.feedback).map((n) => n.id), ...c.crawlItems.map((i) => crawlAddId(i.key))] : [...c.notConfirmed.filter((n) => n.pair === 'quant').map((n) => n.id), ...(c.metatft?.rows ?? []).map((r) => metaAddId(r.id))]);
  setCollection(c, { collectRemoved: [...new Set([...st.collectRemoved, ...ids])], collectAdded: st.collectAdded.filter((x) => !handAdded.has(x)) });
}

export const addCrawlItems = (keys: string[]) => addItems(keys.map(crawlAddId));
export const unaddCrawlItems = (keys: string[]) => unaddItems(keys.map(crawlAddId));

/** MetaTFT rows into the evidence: added by hand (or, named by a keyword, their removed numbers restored) */
export function addMetaRows(rowIds: string[]): void {
  const st = useProject.getState();
  const rows = (st.collection?.metatft?.rows ?? []).filter((r) => rowIds.includes(r.id));
  if (!rows.length) return;
  const back = new Set(rows.flatMap((r) => metaStatIds(r)));
  setCollection(st.collection, { collectAdded: [...new Set([...st.collectAdded, ...rows.filter((r) => !metaDefault(r)).map((r) => metaAddId(r.id))])], collectRemoved: st.collectRemoved.filter((x) => !back.has(x)) });
}

/** MetaTFT rows out of the evidence: what was added taken back, what a keyword named removed (it can be restored) */
export function takeOutMetaRows(rowIds: string[]): void {
  const st = useProject.getState();
  const rows = (st.collection?.metatft?.rows ?? []).filter((r) => rowIds.includes(r.id));
  if (!rows.length) return;
  const unadd = new Set(rows.map((r) => metaAddId(r.id)));
  const out = rows.filter((r) => metaDefault(r)).flatMap((r) => metaStatIds(r));
  setCollection(st.collection, { collectAdded: st.collectAdded.filter((x) => !unadd.has(x)), collectRemoved: [...new Set([...st.collectRemoved, ...out])] });
}

/** A finished collection: kept with the designer's picks so far (made while it ran). */
export function applyCollection(view: CollectionView, keepPicks = false): void {
  setCollection(view, keepPicks ? {} : { collectRemoved: [], collectAdded: [], collectChoice: {} });
  const s = view.settings;
  const { feedback, stats } = evidence(view);
  useProject.getState().remember(
    'T1',
    `Evidence collected for patch ${s.patch} (${windowLabel(view.window)})`,
    `${feedback.length} feedback items and ${stats.length} statistics passed on${view.origin === 'crawler' ? ' (crawler only)' : ' (found by both collectors of a pair, plus any you added)'}${stats.some((x) => x.matchedBy === 'metatft') ? `, ${stats.filter((x) => x.matchedBy === 'metatft').length} of them MetaTFT's (${view.metatft?.rankLabel} ranked games)` : ''}; ${view.notConfirmed.length} not confirmed.\nKeywords: ${s.keywords.join(', ')} · ${s.subreddits.map((x) => `r/${x}`).join(', ')}${view.file ? `\nSaved to ${view.file}` : ''}`,
  );
}

// ───────────────────────── live updates ─────────────────────────

let queue: CollectDelta[] = [];
let timer: ReturnType<typeof setTimeout> | null = null;
const FLUSH_MS = 350;

function flush(): void {
  if (timer) clearTimeout(timer);
  timer = null;
  const ds = queue;
  queue = [];
  let c = useProject.getState().collection;
  if (!c || !ds.length) return;
  for (const d of ds) c = applyDelta(c, d);
  setCollection(c);
}

function onDelta(d: CollectDelta): void {
  if (d.type === 'agent') {
    useCollect.setState((s) => ({ progress: { ...s.progress, [d.id]: { ...s.progress[d.id], read: d.read, chunks: d.chunks, finds: d.finds } } }));
    return;
  }
  queue.push(d);
  if (!timer) timer = setTimeout(flush, FLUSH_MS);
}

/** the run ended early: keep what was found, marked as stopped or failed */
function endEarly(state: 'stopped' | 'failed'): void {
  flush();
  const c = useProject.getState().collection;
  if (c?.state === 'running') setCollection({ ...c, state, finishedAt: new Date().toISOString() });
}

// ───────────────────────── the run ─────────────────────────

let controller: AbortController | null = null;

function onEvent(e: CollectEvent): void {
  useCollect.setState((s) => {
    const p = s.progress[e.who];
    // a collector's first event names its model: "Quantitative Collector A · openai/gpt-6-luna"
    const model = e.state === 'start' && COLLECTORS.includes(e.who as CollectorId) ? e.text.split(' · ').slice(1).join(' · ') : p.model;
    return { progress: { ...s.progress, [e.who]: { ...p, state: e.state, text: e.state === 'start' && model ? 'Starting…' : e.text, since: p.since ?? Date.now(), at: Date.now(), sentBack: p.sentBack || e.state === 'sent_back', ...(model ? { model } : {}) } } };
  });
}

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

/** Start a collection with the current settings; its results appear on the page as they come. */
export async function runCollect(): Promise<void> {
  const st = useCollect.getState();
  if (st.status === 'running') return;
  const s = settings();
  const live = st.live.checked ? st.live : await checkCollectLive();
  const crawlerOnly = s.mode === 'crawler';
  if (!crawlerOnly && !live.agents) {
    useCollect.getState().set({ status: 'error', error: live.reason });
    return;
  }
  const useServer = crawlerOnly ? live.server : live.agents === 'server';
  let view: CollectionView;
  try {
    view = startView(s, useServer ? 'server' : 'browser', crawlerOnly ? 'crawler' : 'agents');
  } catch (e) {
    useCollect.getState().set({ status: 'error', error: (e as Error).message });
    return;
  }
  useCollect.getState().set({ status: 'running', error: null, progress: fresh(), startedAt: Date.now() });
  queue = [];
  setCollection(view, { collectRemoved: [], collectAdded: [], collectChoice: {} });
  const ctrl = (controller = new AbortController());
  const stopped = () => ctrl.signal.aborted;
  const finish = (v: CollectionView) => {
    if (timer) clearTimeout(timer);
    timer = null;
    queue = [];
    applyCollection(v, true);
  };
  try {
    if (useServer) {
      const res = await fetch('/api/collect', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ settings: s }), signal: ctrl.signal });
      if (!res.ok || !res.body) {
        const j = (await res.json().catch(() => null)) as { error?: { message?: string } } | null;
        throw new Error(j?.error?.message ?? `The dev server answered HTTP ${res.status}.`);
      }
      let done = false;
      // MetaTFT answers browsers too: if the dev server cannot reach it, this page asks it instead
      let fromPage: Promise<MetaReport | null> | null = null;
      const metaFromPage = (failed: string) => {
        onEvent({ who: 'metatft', state: 'working', text: 'The dev server could not reach MetaTFT: this browser asks it…' });
        fromPage = readMetaTFT({ patch: s.patch, window: view.window, keywords: s.keywords, ranks: s.metaRanks, catalog: CATALOG, stopped })
          .then((r) => (r.failed ? null : { ...r, notes: [`Read by this browser: on the dev server, “${failed}”. The record the dev server saved has no MetaTFT numbers.`, ...r.notes] }))
          .catch(() => null);
        void fromPage.then((r) => {
          if (r) onDelta({ type: 'metatft', report: r });
          onEvent({ who: 'metatft', state: r ? 'done' : 'failed', text: r ? 'Read by this browser instead of the dev server.' : failed });
        });
      };
      for await (const line of readLines(res.body)) {
        const m = JSON.parse(line) as { type: 'event'; event: CollectEvent } | { type: 'delta'; delta: CollectDelta } | { type: 'done'; run: CollectionRun; file: string } | { type: 'error'; message: string };
        if (m.type === 'event') onEvent(m.event);
        else if (m.type === 'delta') {
          onDelta(m.delta);
          const f = m.delta.type === 'metatft' ? m.delta.report.failed : undefined;
          if (f && !fromPage && /could not be reached|answered HTTP|other than JSON/.test(f)) metaFromPage(f);
        } else if (m.type === 'error') throw new Error(m.message);
        else {
          done = true;
          const test = Object.values(m.run.agents).some((p) => p?.agent.name === 'rule-based');
          const v = toCollectionView(m.run, { where: 'server', origin: crawlerOnly ? 'crawler' : test ? 'test' : 'agents', file: m.file });
          const mine = fromPage ? await fromPage : null;
          finish(mine ? { ...v, metatft: mine } : v);
        }
      }
      if (!done) throw new Error('The dev server ended the connection before the collection finished.');
    } else {
      const { clients, referee } = crawlerOnly ? { clients: {}, referee: null } : await liveCollectClients(browserKey(), s, stopped, KEY_WHERE);
      const archive = new ArchiveClient({ stopped, onWait: (text) => onEvent({ who: 'crawler', state: 'waiting', text }) });
      const reasoning = { ...Object.fromEntries(COLLECTORS.map((id) => [id, s.agents[id].reasoning])), referee: s.referee.reasoning };
      const run = await runCollection(s, { archive, clients, referee, catalog: CATALOG, stopped, reasoning, onEvent, onDelta });
      if (stopped()) throw new Error('stopped');
      lastRecord = run;
      finish(toCollectionView(run, { where: 'browser', origin: crawlerOnly ? 'crawler' : 'agents', file: null }));
    }
    useCollect.getState().set({ status: 'idle', startedAt: null });
  } catch (e) {
    if (ctrl.signal.aborted) {
      endEarly('stopped');
      useCollect.getState().set({ status: 'idle', error: 'Stopped. What was found until then is kept.', startedAt: null });
    } else {
      endEarly('failed');
      useCollect.getState().set({ status: 'error', error: (e as Error).message, startedAt: null });
    }
  } finally {
    if (controller === ctrl) controller = null;
  }
}

export function stopCollect(): void {
  controller?.abort();
}

/** the full record of the last run in this browser (the dev server saves its own under runs/collect/) */
let lastRecord: CollectionRun | null = null;
export function downloadRecord(): void {
  if (!lastRecord) return;
  const blob = new Blob([JSON.stringify(lastRecord, null, 1)], { type: 'application/json' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = `collect-${lastRecord.settings.patch}-${lastRecord.startedAt.replace(/[:.]/g, '-')}.json`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 1000);
}
export const hasRecord = () => !!lastRecord;
