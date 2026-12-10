/*
 * Core Task 1 · one evidence collection: the crawler and the four collectors at once, results as they come.
 *
 *   crawler (code)            Reddit archive: every post of the patch window → keyword match → comment threads; each
 *                             item is handed on the moment it is found (R1, R2…)
 *   each collector (agent)    plans its own searches → web search (Exa via OpenRouter) → Reddit hits looked up in the
 *                             archive (W1…); reads the crawler's items 40 at a time as they arrive, and its own results
 *   code                      checks every answer (sent back once); after every part, each pair's cross-check is done
 *                             again and sent to the page, so confirmed evidence appears while the run goes on
 *   referee (agent)           at the end, decides whether statistics code could not match are the same one
 *   MetaTFT (code)            meanwhile, every unit's and trait's placements in the patch's ranked games from MetaTFT's
 *                             data service; the ones the keywords name are passed on as statistics (metatft.ts)
 *
 * Modes: crawler + agents (default), agents only (their own searches), crawler only (no model: the keyword-matched
 * posts and comments themselves). Every call, search and check is kept in the run record (saved by the dev server
 * under runs/collect/).
 */
import { usageOf, type AgentCall, type Check } from '../investigate/common';
import type { CatalogEntry } from '../investigate/pools';
import { askCollector, COLLECT_PROMPT_VERSION, extractPrompt, hasNumbers, planProblems, planPrompt, planSchemaFor, qualFinds, qualProblems, qualSchema, quantFinds, quantProblems, quantSchema, readPlan, settlePlan, type CheckContext, type CollectClient, type CollectContext, type PlanAnswer, type QualAnswer, type QuantAnswer } from './agents';
import type { ArchiveClient } from './archive';
import { cleanSubreddit, crawlReddit, type CrawlOptions } from './crawl';
import { crossCheckQual, crossCheckQuant, statFrom, withoutFinds } from './crosscheck';
import { crawlerFeedback } from './evidence';
import { chosenMetaRows, META_METRICS, META_RANKS, readMetaTFT, type MetaOptions } from './metatft';
import { windowOf, type CollectWindow } from './patch';
import { searchRedditArchive } from './redditSearch';
import { refereeCandidates, refereePrompt, refereeSchema, type RefereeAnswer } from './referee';
import { COLLECTOR_NAME, COLLECTORS, PAIR_OF, type CollectDelta, type CollectedFeedback, type CollectEvent, type CollectionRun, type CollectorId, type CollectorPart, type CollectSettings, type CrawlReport, type MetaReport, type NotConfirmed, type Pair, type PairResult, type QualFind, type QuantFind, type RefereePart, type SearchRecord, type SourceItem } from './types';
import { recordHits, resolveHits, SEARCH_SYSTEM, type SearchHit } from './web';

export interface CollectDeps {
  /** the Reddit archive (null: no crawler and no Reddit look-ups) */
  archive: ArchiveClient | null;
  clients: Partial<Record<CollectorId, CollectClient>>;
  /** the Referee (statistics only); none = names code cannot match stay unmatched */
  referee?: CollectClient | null;
  catalog: CatalogEntry[];
  onEvent?: (e: CollectEvent) => void;
  /** results as they come (crawler items, each pair's cross-check) */
  onDelta?: (d: CollectDelta) => void;
  now?: () => Date;
  stopped?: () => boolean;
  /** crawler limits (tests) */
  crawl?: Partial<Pick<CrawlOptions, 'threadBudget' | 'perThread' | 'maxItems'>>;
  /** reasoning per agent, for the record */
  reasoning?: Partial<Record<CollectorId | 'referee', string | null>>;
  /** items per part an agent reads at once; default 40 */
  chunkSize?: number;
  /** parts of the crawler's items each agent reads; default 5 (200 items) */
  maxChunks?: number;
  /** MetaTFT's services: a fake fetch or another address (tests, BB_METATFT_API), no pauses */
  metatft?: Partial<Pick<MetaOptions, 'fetchImpl' | 'api' | 'data' | 'gapMs' | 'sleep'>>;
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;
/** what one collector's own searches can add without the crawler (read 40 at a time; 45 with it) */
const MAX_WEB_ITEMS = 120;

/** the queries a collector runs when its plan could not be read: one per keyword, with the patch */
export function fallbackQueries(s: CollectSettings, pair: Pair, max: number): { query: string; reddit: boolean }[] {
  const kws = s.keywords.length ? s.keywords : ['meta'];
  return kws.slice(0, max).map((k) => (pair === 'qual' ? { query: `${k} TFT patch ${s.patch} reddit`, reddit: true } : { query: `TFT patch ${s.patch} ${k} stats average placement`, reddit: false }));
}

/** where a query may search: the designer's websites (filter on), Reddit only, or the whole web */
export function sitesFor(s: CollectSettings, reddit: boolean): string[] | null {
  if (s.sitesOnly && s.sites.length) {
    const hasReddit = s.sites.some((x) => /(^|\.)reddit\.com$/i.test(x.trim()));
    return reddit && hasReddit ? ['reddit.com'] : s.sites.map((x) => x.trim()).filter(Boolean);
  }
  return reddit ? ['reddit.com'] : null;
}

/** the crawler's items as they arrive, read by the agents in parts */
class ItemFeed {
  readonly items: SourceItem[] = [];
  readonly keys = new Set<string>();
  done = false;
  private waiters: (() => void)[] = [];
  push(xs: SourceItem[]) {
    for (const x of xs) {
      this.items.push(x);
      this.keys.add(x.key);
    }
    this.wake();
  }
  finish() {
    this.done = true;
    this.wake();
  }
  private wake() {
    const w = this.waiters;
    this.waiters = [];
    for (const f of w) f();
  }
  /** part k (size items), once that many have arrived or the crawler is done; null = no such part */
  async chunk(k: number, size: number): Promise<SourceItem[] | null> {
    for (;;) {
      const start = k * size;
      if (this.items.length >= start + size) return this.items.slice(start, start + size);
      if (this.done) return this.items.length > start ? this.items.slice(start) : null;
      await new Promise<void>((r) => this.waiters.push(r));
    }
  }
}

interface PairState {
  pair: Pair;
  ids: [CollectorId, CollectorId];
  finds: Record<string, (QualFind | QuantFind)[]>;
  /** parts each collector has read (c0, c1…) */
  read: Record<string, Set<string>>;
  /** each collector has read everything it will read */
  finished: Record<string, boolean>;
  leftOut: number;
  feedback: CollectedFeedback[];
  stats: CollectionRun['stats'];
  notConfirmed: NotConfirmed[];
  result: PairResult;
  left: { a: QuantFind[]; b: QuantFind[] };
}

const newPair = (pair: Pair): PairState => {
  const ids = (pair === 'quant' ? ['quantA', 'quantB'] : ['qualA', 'qualB']) as [CollectorId, CollectorId];
  return { pair, ids, finds: { [ids[0]]: [], [ids[1]]: [] }, read: { [ids[0]]: new Set(), [ids[1]]: new Set() }, finished: { [ids[0]]: false, [ids[1]]: false }, leftOut: 0, feedback: [], stats: [], notConfirmed: [], result: { pair, confirmed: 0, oneAgent: 0, conflicts: 0, leftOut: 0 }, left: { a: [], b: [] } };
};

/** the pair's cross-check again, with what both collectors have found so far */
function recheck(p: PairState, catalog: CatalogEntry[]): void {
  const [x, y] = p.ids;
  const other = (id: CollectorId) => (id === x ? y : x);
  // a find of one collector is "not confirmed" only once the other has read the same part (or everything)
  const final = (f: QualFind | QuantFind) => p.finished[other(f.agent)] || (f.chunk !== 'web' && p.read[other(f.agent)].has(f.chunk));
  if (p.pair === 'qual') {
    const r = crossCheckQual(p.finds[x] as QualFind[], p.finds[y] as QualFind[], catalog, { final });
    p.feedback = r.feedback;
    p.notConfirmed = r.notConfirmed;
    p.result = { pair: 'qual', confirmed: r.feedback.length, oneAgent: r.notConfirmed.length, conflicts: 0, leftOut: p.leftOut };
  } else {
    const r = crossCheckQuant(p.finds[x] as QuantFind[], p.finds[y] as QuantFind[], catalog, { final });
    p.stats = r.stats;
    p.notConfirmed = r.notConfirmed;
    p.left = { a: r.leftA, b: r.leftB };
    p.result = { pair: 'quant', confirmed: r.stats.length, oneAgent: r.notConfirmed.length - r.conflicts, conflicts: r.conflicts, leftOut: p.leftOut };
  }
}

const pairDone = (p: PairState) => p.finished[p.ids[0]] && p.finished[p.ids[1]];
const pairDelta = (p: PairState): CollectDelta => ({ type: 'pair', pair: p.pair, result: p.result, ...(p.pair === 'qual' ? { feedback: p.feedback } : { stats: p.stats }), notConfirmed: p.notConfirmed, done: pairDone(p) });

interface CollectorCtx {
  s: CollectSettings;
  w: CollectWindow;
  feed: ItemFeed;
  deps: CollectDeps;
  crawlerOn: boolean;
  pair: PairState;
  /** the page hears of the pair's cross-check again */
  publish: () => void;
}

async function runCollector(id: CollectorId, client: CollectClient, c: CollectorCtx): Promise<CollectorPart> {
  const { s, w, feed, deps, crawlerOn, pair } = c;
  const now = () => (deps.now ? deps.now() : new Date()).toISOString();
  const emit = (state: CollectEvent['state'], text: string) => deps.onEvent?.({ who: id, state, text });
  const stopped = () => !!deps.stopped?.();
  const size = deps.chunkSize ?? 40;
  const maxChunks = deps.maxChunks ?? 5;
  const kind = PAIR_OF[id];
  const calls: AgentCall[] = [];
  const checks: Check[] = [];
  const searches: SearchRecord[] = [];
  const startedAt = now();
  const part: CollectorPart = { agent: { name: client.name, model: client.model, reasoning: client.name === 'rule-based' ? null : deps.reasoning?.[id] ?? null }, startedAt, finishedAt: startedAt, queries: [], searches, web: [], read: { crawler: 0, web: 0 }, chunks: 0, finds: 0, note: '', checks, calls, usage: usageOf([]) };
  const base: Omit<CollectContext, 'step' | 'items'> = { collector: id, settings: s, window: w, searches: s.searches, catalog: deps.catalog };
  const seen = new Set<string>();
  const tellAgent = () => deps.onDelta?.({ type: 'agent', id, read: part.read.crawler + part.read.web, chunks: part.chunks, finds: part.finds });
  let failures = 0;

  /** set when one of its two readers fails for good, so the other stops before its next call */
  let halted: Error | null = null;
  /** what the collector said about each part it read */
  const notes: string[] = [];

  /** read one part: ask, check, keep the new finds, redo the pair's cross-check */
  const readPart = async (items: SourceItem[], chunk: string, label: string) => {
    if (stopped()) throw new Error('stopped');
    if (halted) throw halted;
    const partName = `${chunk === 'web' ? 'Its search results' : 'Crawler items'} ${items[0]?.id ?? ''}–${items[items.length - 1]?.id ?? ''}`;
    const ctx: CheckContext = { byId: new Map(items.map((i) => [i.id, i])), patch: s.patch, catalog: deps.catalog };
    const prompt = extractPrompt(id, s, w, items, crawlerOn);
    const context: CollectContext = { ...base, step: 'extract', items };
    const onState = (state: 'thinking' | 'checking' | 'sent_back', text: string) => emit(state, text);
    try {
      let fresh: (QualFind | QuantFind)[];
      if (kind === 'qual') {
        const asked = await askCollector<QualAnswer>(client, id, { step: 'extract', schemaName: 'qualitative_collection', schema: qualSchema(items.map((i) => i.id)), maxTokens: 5000, prompt, check: (a) => qualProblems(a, ctx), context }, onState, label);
        calls.push(...asked.calls);
        checks.push(...asked.checks);
        const r = qualFinds(asked.answer, ctx, id, chunk);
        checks.push(...r.leftOut);
        pair.leftOut += r.leftOut.length;
        fresh = r.finds.filter((f) => !seen.has(f.source.key) && (seen.add(f.source.key), true));
        if (asked.answer.note.trim()) notes.push(`${partName}: ${asked.answer.note.trim()}`);
      } else {
        const asked = await askCollector<QuantAnswer>(client, id, { step: 'extract', schemaName: 'quantitative_collection', schema: quantSchema(items.map((i) => i.id)), maxTokens: 5000, prompt, check: (a) => quantProblems(a, ctx), context }, onState, label);
        calls.push(...asked.calls);
        checks.push(...asked.checks);
        const r = quantFinds(asked.answer, ctx, id, chunk);
        checks.push(...r.leftOut);
        pair.leftOut += r.leftOut.length;
        fresh = r.finds.filter((f) => {
          const k = `${f.source.key}|${f.subjectKey}|${f.metric}|${f.value}`;
          return !seen.has(k) && (seen.add(k), true);
        });
        if (asked.answer.note.trim()) notes.push(`${partName}: ${asked.answer.note.trim()}`);
      }
      pair.finds[id].push(...fresh);
      part.finds += fresh.length;
    } catch (e) {
      if (stopped() || (e as Error).message === 'stopped') throw new Error('stopped');
      failures++;
      checks.push({ kind: 'open', text: `${label.replace(/…$/, '')}: ${(e as Error).message}` });
      // a refused key or a missing model will not get better on the next part
      if (/HTTP 40[0-4]|refused the API key|model refused/i.test((e as Error).message)) throw e;
    }
    part.chunks++;
    part.note = notes.join('\n');
    if (chunk !== 'web') pair.read[id].add(chunk);
    tellAgent();
    c.publish();
  };

  try {
    // 1. its own searches, while the crawler works
    const searched = (async (): Promise<SourceItem[]> => {
      if (s.searches <= 0) return [];
      emit('thinking', 'Planning its searches…');
      let queries: { query: string; reddit: boolean }[] = [];
      try {
        // with only Reddit allowed by the website filter, every search goes there anyway
        const quantRule = kind === 'quant' && !(s.sitesOnly && s.sites.length && s.sites.every((x) => /(^|\.)reddit\.com$/i.test(x.trim())));
        const plan = await askCollector<PlanAnswer>(client, id, { step: 'plan', schemaName: 'search_plan', schema: planSchemaFor(), maxTokens: 800, prompt: planPrompt(id, s, w, crawlerOn, s.searches), check: (a) => planProblems(a, s.searches, quantRule), context: { ...base, step: 'plan', items: [] } });
        calls.push(...plan.calls);
        checks.push(...plan.checks);
        queries = settlePlan(readPlan(plan.answer, s.searches), quantRule, s.patch);
      } catch (e) {
        if (stopped()) throw new Error('stopped');
        checks.push({ kind: 'note', text: `The search plan could not be read (${(e as Error).message}); code searched for each keyword instead.` });
      }
      if (!queries.length) queries = fallbackQueries(s, kind, s.searches);
      part.queries = queries.map((q) => q.query);
      const hits: (SearchHit & { query: string })[] = [];
      const fromReddit: Omit<SourceItem, 'id'>[] = [];
      const subs = s.subreddits.map(cleanSubreddit).filter(Boolean);
      const free = { input: 0, output: 0, cost: 0 };
      /** one Reddit search on the archive, into `fromReddit`; false when the archive did not answer */
      const searchReddit = async (rec: SearchRecord): Promise<boolean> => {
        try {
          const r = await searchRedditArchive(deps.archive!, rec.query, { subreddits: subs, window: w, keywords: s.keywords, catalog: deps.catalog });
          fromReddit.push(...r.items);
          Object.assign(rec, { hits: r.hits, comments: r.comments, error: undefined, missed: r.missed.length ? r.missed : undefined });
          return true;
        } catch (e) {
          if (stopped() || (e as Error).message === 'stopped') throw new Error('stopped');
          rec.error = (e as Error).message;
          return false;
        }
      };
      const again: SearchRecord[] = [];
      let k = 0;
      for (const q of queries) {
        if (stopped()) throw new Error('stopped');
        k++;
        const sites = sitesFor(s, q.reddit);
        // the web search engine returns no Reddit pages: a Reddit-only query runs on the Reddit archive instead
        if (sites?.length === 1 && sites[0] === 'reddit.com' && deps.archive && subs.length) {
          emit('searching', `Searching Reddit ${k}/${queries.length}: “${q.query}”`);
          const rec: SearchRecord = { query: q.query, via: 'archive', hits: [], usage: free };
          searches.push(rec);
          // not answered, or a subreddit missing: once more after the other searches
          if (!(await searchReddit(rec)) || rec.missed) again.push(rec);
          continue;
        }
        emit('searching', `Searching ${k}/${queries.length}: “${q.query}”`);
        try {
          const res = await client.search({ collector: id, query: q.query, sites, maxResults: 8 });
          calls.push({ attempt: 1, system: SEARCH_SYSTEM, user: `${q.query}${sites ? `\n[sites: ${sites.join(', ')}]` : ''}`, text: res.text, usage: res.usage, problems: [] });
          for (const h of res.hits) hits.push({ ...h, query: q.query });
          searches.push({ query: q.query, hits: [], usage: res.usage });
        } catch (e) {
          if (stopped()) throw new Error('stopped');
          searches.push({ query: q.query, hits: [], usage: { input: 0, output: 0, cost: null }, error: (e as Error).message });
        }
      }
      // the archive is often busy for a while, then answers: the Reddit searches it did not answer run once more
      for (const rec of again) {
        if (stopped()) throw new Error('stopped');
        emit('searching', `Searching Reddit again (the archive was busy): “${rec.query}”`);
        rec.retried = true;
        const first = { hits: rec.hits, comments: rec.comments, missed: rec.missed };
        // a second try that fails keeps what the first one found (the posts found twice are kept once)
        if (!(await searchReddit(rec)) && first.hits.length) Object.assign(rec, first, { error: undefined });
      }
      // what the agents read anyway: the crawler's first parts
      const readAnyway = new Set(feed.items.slice(0, size * maxChunks).map((i) => i.key));
      let fromWeb: SourceItem[] = [];
      if (hits.length) {
        emit('working', `Checking ${plural(hits.length, 'search result')} (Reddit links in the archive)…`);
        const resolved = await resolveHits(hits, deps.archive, { window: w, keywords: s.keywords, known: new Set(feed.keys), patch: s.patch });
        for (const rec of searches) if (rec.via !== 'archive') rec.hits = recordHits(hits.filter((h) => h.query === rec.query), resolved.notes);
        fromWeb = resolved.items;
      }
      // the Reddit archive's posts and comments after the web's pages, each once, numbered on
      const have = new Set([...readAnyway, ...fromWeb.map((i) => i.key)]);
      const more = fromReddit.filter((i) => !have.has(i.key) && (have.add(i.key), true));
      // with the crawler on, its items are what both collectors share: an agent's own finds add less
      return [...fromWeb, ...more.map((it, j) => ({ ...it, id: `W${fromWeb.length + j + 1}` }))].slice(0, crawlerOn ? 45 : MAX_WEB_ITEMS);
    })();
    // its searches failing does not end the collector: it still reads the crawler's items
    const web = searched.catch((e: Error) => {
      if (stopped() || e.message === 'stopped') throw new Error('stopped');
      checks.push({ kind: 'open', text: `Its searches failed: ${e.message}` });
      return [] as SourceItem[];
    });

    // 2. the crawler's items, a part at a time as they arrive
    const fromCrawler = (async () => {
      if (!crawlerOn) return;
      for (let k = 0; k < maxChunks; k++) {
        if (halted) throw halted;
        if (!part.chunks && !feed.items.length) emit('waiting', 'Waiting for the crawler’s first items…');
        const items = await feed.chunk(k, size);
        if (!items) break;
        const read = kind === 'quant' ? items.filter(hasNumbers) : items;
        part.read.crawler += read.length;
        if (read.length) await readPart(read, `c${k}`, `Reading the crawler’s items ${k * size + 1}–${k * size + items.length}…`);
        else {
          pair.read[id].add(`c${k}`);
          c.publish();
        }
      }
    })();

    // 3. what its own searches found
    const fromWeb = (async () => {
      const items = await web;
      part.web = items;
      part.read.web = items.length;
      for (let j = 0; j < items.length; j += size) await readPart(items.slice(j, j + size), 'web', `Reading what its searches found (${j + 1}–${Math.min(items.length, j + size)} of ${items.length})…`);
    })();

    // both readers end before the collector does; the first failure stops the other one
    const guard = (p: Promise<void>) => p.catch((e: Error) => {
      halted ??= e;
      throw e;
    });
    const ended = await Promise.allSettled([guard(fromCrawler), guard(fromWeb)]);
    const failed = ended.find((r): r is PromiseRejectedResult => r.status === 'rejected');
    if (failed) throw failed.reason;
    if (failures && !part.finds && failures >= part.chunks) part.failed = `None of its ${plural(failures, 'answer')} could be used.`;
    emit(part.failed ? 'failed' : 'done', part.failed ?? (kind === 'qual' ? `${plural(part.finds, 'feedback item')} passed code’s checks.` : `${plural(part.finds, 'statistic')} passed code’s checks.`));
  } catch (e) {
    if (stopped() || (e as Error).message === 'stopped') throw new Error('stopped');
    part.failed = (e as Error).message;
    checks.push({ kind: 'open', text: part.failed });
    emit('failed', part.failed);
  }
  pair.finished[id] = true;
  part.finishedAt = now();
  part.usage = usageOf(calls);
  c.publish();
  return part;
}

/** The Referee on the statistics code could not match: one call; joins only pairs whose values already agree. */
async function referee(p: PairState, client: CollectClient, s: CollectSettings, w: CollectWindow, deps: CollectDeps): Promise<RefereePart> {
  const cands = refereeCandidates(p.left.a, p.left.b, deps.catalog);
  const part: RefereePart = { agent: { name: client.name, model: client.model, reasoning: client.name === 'rule-based' ? null : deps.reasoning?.referee ?? null }, candidates: cands.length, matched: 0, note: '', calls: [], usage: usageOf([]) };
  if (!cands.length) return { ...part, note: 'None of the statistics left unmatched looked like the same one (different items, subjects or values), so the Referee was not asked.' };
  deps.onEvent?.({ who: 'referee', state: 'thinking', text: `Comparing ${plural(cands.length, 'pair')} of names code could not match…` });
  try {
    const ids = cands.map((c) => c.id);
    const asked = await askCollector<RefereeAnswer>(
      client,
      'referee',
      {
        step: 'referee',
        schemaName: 'referee',
        schema: refereeSchema(ids),
        maxTokens: 2500,
        prompt: refereePrompt(cands, s.patch),
        check: (a) => (a.pairs.some((x) => !ids.includes(x.id)) ? ['Answer only for the candidate IDs listed.'] : []),
        context: { step: 'referee', collector: 'referee', settings: s, window: w, items: [], searches: 0, catalog: deps.catalog, candidates: cands },
      },
      (state, text) => deps.onEvent?.({ who: 'referee', state, text }),
    );
    part.calls = asked.calls;
    part.note = asked.answer.note.trim();
    const usedA = new Set<QuantFind>();
    const usedB = new Set<QuantFind>();
    const joined: QuantFind[] = [];
    for (const d of asked.answer.pairs) {
      const c = cands.find((x) => x.id === d.id);
      if (!c || !d.same || usedA.has(c.a) || usedB.has(c.b)) continue;
      usedA.add(c.a);
      usedB.add(c.b);
      joined.push(c.a, c.b);
      p.stats.push(statFrom([c.a, c.b], deps.catalog, 'referee', d.name, d.why.trim()));
      part.matched++;
    }
    p.notConfirmed = withoutFinds(p.notConfirmed, joined);
    p.result = { ...p.result, confirmed: p.stats.length, oneAgent: p.notConfirmed.filter((n) => n.why === 'one_agent').length, refereed: part.matched };
    deps.onEvent?.({ who: 'referee', state: 'done', text: `${plural(part.matched, 'statistic')} matched of ${plural(cands.length, 'candidate')}.` });
  } catch (e) {
    if (deps.stopped?.() || (e as Error).message === 'stopped') throw new Error('stopped');
    part.failed = (e as Error).message;
    deps.onEvent?.({ who: 'referee', state: 'failed', text: part.failed });
  }
  part.usage = usageOf(part.calls);
  return part;
}

/** One collection. Throws when the window is empty or nothing can run. */
export async function runCollection(s: CollectSettings, deps: CollectDeps): Promise<CollectionRun> {
  const nowDate = () => (deps.now ? deps.now() : new Date());
  const emit = deps.onEvent ?? (() => {});
  const delta = deps.onDelta ?? (() => {});
  const stopped = () => !!deps.stopped?.();
  const startedAt = nowDate().toISOString();
  const window = windowOf(s.start, s.end, s.skipDays, nowDate());
  const subs = s.subreddits.filter(Boolean);
  const crawlerOn = s.mode !== 'agents' && subs.length > 0 && !!deps.archive;
  const agentsOn = s.mode !== 'crawler';
  if (s.mode === 'crawler' && !crawlerOn) throw new Error('Crawler only needs at least one subreddit.');
  if (agentsOn && !COLLECTORS.some((c) => deps.clients[c])) throw new Error('No collector agent can run: enter an OpenRouter key on the Overview page, or choose "Crawler only".');

  // the crawler hands its items on as it finds them; the agents read them from the feed
  const feed = new ItemFeed();
  const crawl: Promise<CrawlReport | null> = crawlerOn
    ? (async () => {
        emit({ who: 'crawler', state: 'start', text: `Reading ${subs.map((x) => `r/${x}`).join(', ')} from ${window.from}…` });
        try {
          const r = await crawlReddit(deps.archive!, {
            subreddits: subs,
            keywords: s.keywords,
            window,
            ...deps.crawl,
            onProgress: (text) => emit({ who: 'crawler', state: 'working', text }),
            onItems: (items) => {
              feed.push(items);
              delta({ type: 'crawl', items });
            },
            onReport: (report) => delta({ type: 'crawlReport', report }),
          });
          emit({ who: 'crawler', state: r.items.length || !r.failures.length ? 'done' : 'failed', text: r.items.length ? `${plural(r.items.length, 'Reddit item')} (${plural(r.matchedPosts, 'matching post')}, ${plural(r.comments, 'comment')})` : r.failures[0] ?? 'No post in the window names a keyword.' });
          return r;
        } catch (e) {
          if ((e as Error).message === 'stopped' || stopped()) throw new Error('stopped');
          emit({ who: 'crawler', state: 'failed', text: (e as Error).message });
          return { subreddits: subs.map((name) => ({ name, posts: 0, matched: 0, threads: 0, comments: 0, pages: 0, failed: (e as Error).message })), items: [...feed.items], cut: 0, matchedPosts: 0, comments: 0, threads: [], requests: deps.archive?.requests ?? 0, failures: [(e as Error).message], midPatch: [] };
        } finally {
          feed.finish();
        }
      })()
    : (feed.finish(), Promise.resolve(null));
  // the crawler's failure surfaces at the end; until then the agents read what it found
  crawl.catch(() => undefined);

  // MetaTFT's numbers, read by code while the others work (a failure is in the report, not thrown)
  const meta: Promise<MetaReport | null> = s.metatft
    ? (async () => {
        emit({ who: 'metatft', state: 'start', text: `Reading MetaTFT’s ${META_RANKS[s.metaRanks].label} statistics for patch ${s.patch}…` });
        const rep = await readMetaTFT({ patch: s.patch, window, keywords: s.keywords, ranks: s.metaRanks, catalog: deps.catalog, now: nowDate(), stopped, onProgress: (text) => emit({ who: 'metatft', state: 'working', text }), ...deps.metatft });
        delta({ type: 'metatft', report: rep });
        const units = rep.rows.filter((r) => r.kind === 'unit').length;
        const traits = rep.rows.filter((r) => r.kind === 'trait').length;
        const passed = chosenMetaRows(rep, new Set()).length;
        emit({ who: 'metatft', state: rep.failed ? 'failed' : 'done', text: rep.failed ?? `${plural(units, 'unit')}${traits ? ` and ${plural(traits, 'trait level')}` : ''} · ${passed ? `${plural(passed, 'row')} named by a keyword passed on (${plural(passed * META_METRICS.length, 'statistic')})` : 'no keyword names one of them'}` });
        return rep;
      })()
    : Promise.resolve(null);
  meta.catch(() => undefined);

  const pairs: Record<Pair, PairState> = { quant: newPair('quant'), qual: newPair('qual') };
  const publish = (p: PairState) => () => {
    recheck(p, deps.catalog);
    delta(pairDelta(p));
  };
  const parts: CollectionRun['agents'] = {};
  if (agentsOn) {
    for (const p of Object.values(pairs)) for (const id of p.ids) if (!deps.clients[id]) p.finished[id] = true;
    await Promise.all(
      COLLECTORS.map(async (id) => {
        const client = deps.clients[id];
        if (!client) return;
        emit({ who: id, state: 'start', text: `${COLLECTOR_NAME[id]} · ${client.model}` });
        const p = pairs[PAIR_OF[id]];
        parts[id] = await runCollector(id, client, { s, w: window, feed, deps, crawlerOn, pair: p, publish: publish(p) });
      }),
    );
  }
  const report = await crawl;
  const metatft = await meta;
  if (stopped()) throw new Error('stopped');

  // the Referee, on the statistics code could not match
  let refereePart: RefereePart | null = null;
  if (agentsOn && (parts.quantA || parts.quantB)) {
    recheck(pairs.quant, deps.catalog);
    if (s.refereeOn && deps.referee && pairs.quant.left.a.length && pairs.quant.left.b.length) refereePart = await referee(pairs.quant, deps.referee, s, window, deps);
    delta(pairDelta(pairs.quant));
  }
  if (agentsOn && (parts.qualA || parts.qualB)) {
    recheck(pairs.qual, deps.catalog);
    delta(pairDelta(pairs.qual));
  }
  if (agentsOn)
    for (const p of Object.values(pairs))
      emit({ who: p.pair, state: 'done', text: p.pair === 'quant' ? `${plural(p.result.confirmed, 'statistic')} both found${p.result.refereed ? ` (${p.result.refereed} matched by the Referee)` : ''} · ${p.result.oneAgent} by one only${p.result.conflicts ? ` · ${plural(p.result.conflicts, 'conflict')}` : ''}` : `${plural(p.result.confirmed, 'item')} both found · ${p.result.oneAgent} by one only` });

  const feedback = agentsOn ? pairs.qual.feedback : report ? crawlerFeedback(report.items, deps.catalog) : [];
  const stats = agentsOn ? pairs.quant.stats : [];
  const notConfirmed = agentsOn ? [...pairs.quant.notConfirmed, ...pairs.qual.notConfirmed] : [];
  const allCalls = [...Object.values(parts).flatMap((p) => p!.calls), ...(refereePart?.calls ?? [])];
  const finishedAt = nowDate().toISOString();
  const metaStats = chosenMetaRows(metatft, new Set()).length * META_METRICS.length;
  emit({ who: 'code', state: 'done', text: `${plural(feedback.length, 'feedback item')} and ${plural(stats.length + metaStats, 'statistic')} collected${metaStats ? ` (${metaStats} from MetaTFT)` : ''}.` });
  return {
    schema: 'balancebuddies.collection/0.1',
    promptVersion: COLLECT_PROMPT_VERSION,
    settings: s,
    window,
    startedAt,
    finishedAt,
    crawl: report,
    metatft,
    agents: parts,
    referee: refereePart,
    pairs: agentsOn ? { ...(parts.quantA || parts.quantB ? { quant: pairs.quant.result } : {}), ...(parts.qualA || parts.qualB ? { qual: pairs.qual.result } : {}) } : {},
    feedback,
    stats,
    notConfirmed,
    usage: { ...usageOf(allCalls), searches: Object.values(parts).reduce((n, p) => n + (p?.searches.length ?? 0), 0), archiveRequests: deps.archive?.requests ?? 0 },
  };
}
