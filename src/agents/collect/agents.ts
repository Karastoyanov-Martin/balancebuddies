/*
 * Core Task 1 · collecting evidence: the four collector agents — two Quantitative Collectors (statistics) and two
 * Qualitative Collectors (player feedback). Each works alone: it plans its own web searches, then reads the crawler's
 * Reddit items and its own search results and copies out what the designer needs, citing every item by its ID and
 * quoting it word for word. Code checks every answer (the item exists, lies in the patch window, the quote is in the
 * item, the number is in the quote) and sends it back once with the problems named, like every other agent of the
 * prototype; what still fails is left out. Which finds survive is decided afterwards, by the cross-check (both
 * collectors of a pair must have found it).
 */
import type { LlmResponse } from '../../negotiation/llm';
import { arr, ids, num, obj, str, type JsonSchema } from '../../negotiation/schema';
import { readJson, retryPrompt, type AgentCall, type Check } from '../investigate/common';
import { mentionsIn, numbersIn, type CatalogEntry } from '../investigate/pools';
import { nameRegex } from '../setup/evidence';
import { addDays, patchRegex, type CollectWindow } from './patch';
import { COLLECTOR_NAME, METRIC_LABEL, PAIR_OF, SHORT, type CollectSettings, type CollectorId, type Metric, type QualFind, type QuantFind, type SourceItem, type Tone } from './types';

export const COLLECT_PROMPT_VERSION = 'bb-task1-collect/0.1';

export interface CollectRequest {
  collector: CollectorId | 'referee';
  step: 'plan' | 'extract' | 'referee';
  system: string;
  user: string;
  schemaName: string;
  schema: JsonSchema;
  maxTokens: number;
  /** what the rule-based collectors read (a real model never sees it) */
  context: CollectContext;
  attempt: number;
}

export interface CollectContext {
  step: 'plan' | 'extract' | 'referee';
  collector: CollectorId | 'referee';
  settings: CollectSettings;
  window: CollectWindow;
  items: SourceItem[];
  searches: number;
  /** the game's units and traits (the rule-based collectors use them to name a statistic's subject) */
  catalog?: CatalogEntry[];
  /** the Referee's candidate pairs (what the rule-based Referee reads) */
  candidates?: { id: string; a: QuantFind; b: QuantFind }[];
}

/** what a collector talks to: a model for its answers and the web search it runs its queries with */
export interface CollectClient {
  readonly name: string;
  readonly model: string;
  complete(req: CollectRequest): Promise<LlmResponse>;
  search(req: { collector: CollectorId; query: string; sites: string[] | null; maxResults: number }): Promise<{ hits: { url: string; title: string; content: string }[]; text: string; usage: LlmResponse['usage'] }>;
}

const plural = (n: number, w: string, ws = `${w}s`) => `${n} ${n === 1 ? w : ws}`;
const lastDay = (w: CollectWindow) => addDays(w.to, -1);

function settingsLines(s: CollectSettings, w: CollectWindow, crawlerOn: boolean): string {
  const sites = s.sitesOnly && s.sites.length ? `only ${s.sites.join(', ')} (the designer's website filter)` : 'the whole web — prefer Reddit for player feedback';
  return [
    `Patch: ${s.patch} (live ${s.start}; the next patch on ${s.end})`,
    `Collect from: ${w.from} to ${lastDay(w)}${s.skipDays ? ` (the first ${plural(s.skipDays, 'day')} after the patch went live are skipped, so players have played it before they judge it)` : ''}${w.ongoing ? ' — the patch is still live' : ''}`,
    `Keywords: ${s.keywords.join(', ') || '(none)'}`,
    `Websites: ${sites}`,
    crawlerOn ? `A crawler is also reading ${s.subreddits.map((x) => `r/${x}`).join(' and ')} for these keywords in this window; its items are given to you as R… when you read.` : 'No crawler runs: what you read comes from your own searches.',
  ].join('\n');
}

// ───────────────────────── 1. plan the searches ─────────────────────────

export interface PlanAnswer {
  queries: { query: string; reddit: boolean }[];
}

const planSchema: JsonSchema = obj({
  queries: arr(obj({ query: str('a web search query, 3–12 words'), reddit: { type: 'boolean', description: 'true: search Reddit only' } })),
});

export function planPrompt(collector: CollectorId, s: CollectSettings, w: CollectWindow, crawlerOn: boolean, searches: number): { system: string; user: string } {
  const quant = PAIR_OF[collector] === 'quant';
  const system = `You are ${COLLECTOR_NAME[collector]} in BalanceBuddies, a design-review tool for Teamfight Tactics (TFT). A game designer is investigating balance in patch ${s.patch} and needs ${quant ? 'gameplay statistics' : 'player feedback'} from the days that patch was live. Another collector does the same task on its own, and code keeps only what you both find, so search where the evidence really is.

Plan up to ${plural(searches, 'search', 'searches')} before you read anything. There are two kinds:
- Reddit ("reddit": true): code matches the query against every post of the patch's days in ${s.subreddits.length ? s.subreddits.map((x) => `r/${x}`).join(', ') : 'the subreddits'} and reads the comments of the best matches. Write the words players use: a unit, trait, composition or augment name (required) plus opinion words such as "too strong", "nerf", "unfun". Dates, the patch number and the word "Reddit" do not help here.
- Web ("reddit": false): a web search engine; it returns no Reddit pages. Put the patch number and a name in the query.
${quant ? `Aim at pages and posts that publish statistics for this patch: average placement, top-4 rate, win rate, pick or play rate for units, traits, compositions, augments or items — mostly web searches, at most one Reddit search for posts sharing stats. Stats dashboards such as MetaTFT, Mobalytics or Blitz show their numbers only after their JavaScript runs, and show the current patch: a search engine cannot read their numbers for patch ${s.patch}. Look instead for pages that write the numbers in their text and name patch ${s.patch}: patch reports and recaps, tier lists with numbers, comp pages for that patch.${s.metatft ? ` Code already reads MetaTFT's own numbers for every unit (and trait, while MetaTFT still has them) of patch ${s.patch}, so do not search MetaTFT: what adds most is numbers MetaTFT does not show — compositions, augments, items, other ranks or other sites' samples.` : ''}` : 'Aim at players discussing the patch: mostly Reddit searches, one per unit, trait or composition the designer asks about, and a web search for other forums if you have one left. Look for opinions on how strong or weak things feel and what players ask for.'}`;
  const user = `${settingsLines(s, w, crawlerOn)}\n\nAnswer with your queries (at most ${searches}).`;
  return { system, user };
}

export function planSchemaFor(): JsonSchema {
  return planSchema;
}

/** the queries code runs: trimmed, de-duplicated, at most `max` */
export function readPlan(a: PlanAnswer, max: number): { query: string; reddit: boolean }[] {
  const seen = new Set<string>();
  return (a.queries ?? [])
    .map((q) => ({ query: String(q.query ?? '').replace(/\s+/g, ' ').trim().slice(0, 160), reddit: !!q.reddit }))
    .filter((q) => q.query.length >= 3 && !seen.has(q.query.toLowerCase()) && (seen.add(q.query.toLowerCase()), true))
    .slice(0, max);
}

/** Statistics are published on stats sites, which only web searches reach: a statistics collector gets one Reddit search. */
export function planProblems(a: PlanAnswer, max: number, quant: boolean): string[] {
  const qs = readPlan(a, max);
  if (!qs.length) return ['Give at least one search query.'];
  if (quant && qs.length > 1 && qs.filter((q) => q.reddit).length > 1) return ['Statistics are published on stats sites and in tier lists, which only web searches reach; a Reddit search finds discussion. Make at most one search a Reddit search ("reddit": false for the others), and put the patch number and a unit, trait or composition name in each web query.'];
  return [];
}

/** what code runs when a statistics collector still plans several Reddit searches: the first stays, the rest go to the web */
export function settlePlan(qs: { query: string; reddit: boolean }[], quant: boolean, patch: string): { query: string; reddit: boolean }[] {
  if (!quant) return qs;
  let kept = 0;
  return qs.map((q) => {
    if (!q.reddit || kept++ === 0) return q;
    return { query: q.query.includes(patch) ? q.query : `TFT ${patch} ${q.query}`, reddit: false };
  });
}

// ───────────────────────── 2. read and copy out ─────────────────────────

const clip = (t: string, n: number) => (t.length > n ? `${t.slice(0, n)}…` : t);
const flat = (t: string) => t.replace(/\s*\n+\s*/g, ' / ');

/** one item as the agents read it */
export function itemLine(i: SourceItem, patch: string): string {
  const where = i.kind === 'page' ? `page “${clip(i.title, 90)}”` : i.kind === 'post' ? 'post' : `comment in “${clip(i.title, 70)}”`;
  const when = i.date ? i.date : patchRegex(patch).test(`${i.title} ${i.text}`) ? `no date; names patch ${patch}` : 'no date';
  const who = [i.author, i.flair ? `flair “${clip(i.flair.replace(/:[a-z0-9_]+:/gi, '').trim(), 30)}”` : '', i.score != null && i.score > 1 ? `score ${i.score}` : ''].filter(Boolean).join(' · ');
  return `${i.id} · ${i.site} · ${where} · ${when}${who ? ` · ${who}` : ''}\n${flat(clip(i.text, i.kind === 'page' ? 1800 : 900))}`;
}

/** statistics-like text: a number next to a stats word */
const STATSY = /(avg|average|placement|top ?4|win ?rate|winrate|pick ?rate|play ?rate|games|%|\b\d\.\d{1,2}\b)/i;
export const hasNumbers = (i: SourceItem) => /\d/.test(i.text) && STATSY.test(i.text);

export interface QualAnswer {
  items: { source: string; quote: string; tone: Tone; why: string }[];
  note: string;
}

export interface QuantAnswer {
  stats: { source: string; subject: string; metric: Metric; metricLabel: string; value: number; rank: string; patch: string; quote: string }[];
  note: string;
}

const TONES: Tone[] = ['complaint', 'praise', 'mixed', 'neutral'];
const METRICS = Object.keys(METRIC_LABEL) as Metric[];

export function qualSchema(itemIds: string[]): JsonSchema {
  return obj({
    items: arr(obj({ source: ids(itemIds, 'the item ID (R… or W…)'), quote: str("the player's words, copied exactly"), tone: str(undefined, TONES), why: str('one short sentence: what the player says') })),
    note: str(),
  });
}

export function quantSchema(itemIds: string[]): JsonSchema {
  return obj({
    stats: arr(
      obj({
        source: ids(itemIds, 'the item ID (R… or W…)'),
        subject: str('unit, trait, composition, augment or item, as the source names it'),
        metric: str(undefined, METRICS),
        metricLabel: str('the metric in the source’s words'),
        value: num('the number exactly as written (54.2 for 54.2%)'),
        rank: str("Iron–Gold, Plat–Emerald, Diamond, Master+, 'all', 'unknown', or the source's own rank split"),
        patch: str("the patch the source says the number is for, '' if it does not say"),
        quote: str('the sentence or table row with the number, copied exactly'),
      }),
    ),
    note: str(),
  });
}

export function extractPrompt(collector: CollectorId, s: CollectSettings, w: CollectWindow, items: SourceItem[], crawlerOn: boolean): { system: string; user: string } {
  const quant = PAIR_OF[collector] === 'quant';
  const kw = s.keywords.length ? s.keywords.join(', ') : 'any unit or trait';
  const system = quant
    ? `You are ${COLLECTOR_NAME[collector]} in BalanceBuddies, a design-review tool for Teamfight Tactics (TFT). A game designer is investigating balance in patch ${s.patch} (live ${w.from} to ${lastDay(w)}) and needs gameplay statistics: average placement, top-4 rate, win rate, pick or play rate and games for units, traits, compositions, augments or items — especially ${kw}. Another collector does the same task on its own; code keeps only the statistics you both report with matching values, so copy exactly what the sources say.

From the items below, copy every statistic that is about patch ${s.patch}.
- source: the item's ID (R… or W…). Use only the items listed.
- subject: the unit, trait, composition, augment or item, named as the source names it.
- metric: avg_place, top4_rate, win_rate, pick_rate, play_rate, games, or other (then name it in metricLabel).
- value: the number exactly as written (54.2 for "54.2%", 4.45 for "4.45 avg"). Never compute, convert, round or estimate.
- rank: the rank band the number is for (Iron–Gold, Plat–Emerald, Diamond, Master+), 'all' when the source gives all ranks together, 'unknown' when it does not say; the source's own words if it splits ranks another way ("Diamond+").
- patch: the patch the source says the number is for ('' if it does not say).
- quote: the sentence or table row with the number, copied exactly (up to 250 characters). Code checks that the quote is in the item and the number is in the quote.
Leave out numbers for other patches, the test server (PBE), predictions and numbers you would have to work out. At most 30 statistics, the most useful first; fewer is fine. note: one or two sentences for the designer (what you found, what was missing).`
    : `You are ${COLLECTOR_NAME[collector]} in BalanceBuddies, a design-review tool for Teamfight Tactics (TFT). A game designer is investigating balance in patch ${s.patch} and needs player feedback written while it was live (${w.from} to ${lastDay(w)}). Another collector does the same task on its own; code keeps only the feedback you both pick, so pick carefully and quote exactly.

From the items below, pick the player feedback that helps the designer judge balance in this patch: what players say about units, traits, compositions, augments or items — especially ${kw} — how strong or weak they feel, how they change games, who struggles with them, and what players ask for. Leave out memes, tournament news, bug reports that do not change balance, questions without an opinion, and anything about another patch or the next set.
- source: the item's ID (R… or W…). Use only the items listed.
- quote: the player's own words copied exactly from that item (up to 300 characters; "…" may skip words). Code checks every quote against the item.
- tone: complaint (too strong, too weak, frustrating), praise, mixed, or neutral.
- why: one short sentence, in your words, on what the player says.
At most 25 items, the most useful first; fewer is fine, do not pad. note: one or two sentences for the designer on what the feedback shows (or why there was little).`;
  const user = `${settingsLines(s, w, crawlerOn)}\n\n## Items (${items.length})\n${items.map((i) => itemLine(i, s.patch)).join('\n\n') || '(none)'}\n\nAnswer in the JSON format.`;
  return { system, user };
}

// ───────────────────────── 3. code's checks ─────────────────────────

/** text as code compares it: lower case, one kind of quote and dash, no markdown marks, single spaces */
export const normText = (s: string) =>
  s
    .toLowerCase()
    .replace(/[’‘`´]/g, "'")
    .replace(/[“”«»]/g, '"')
    .replace(/[–—−]/g, '-')
    .replace(/[*_~#>]/g, '')
    .replace(/\s+/g, ' ')
    .trim();

/** words and numbers ("4.45", "top-4"), without the punctuation around them */
const WORD = /[a-z0-9%'+]+(?:[.-][a-z0-9%'+]+)*/g;
const tokens = (s: string) => normText(s).match(WORD) ?? [];

/**
 * Where a quote sits in a text: exact (after normalising; "…" may skip words), else the closest run of words that shares
 * at least 85% of the quote's words in about the same length (a missing comma or a changed capital letter passes, an
 * invented sentence does not). Null = not in the text.
 */
export function locate(quote: string, text: string): [number, number] | null {
  const t = normText(text);
  const parts = normText(quote)
    .split(/\s*(?:\.\.\.|…)\s*/)
    .map((p) => p.replace(/^["'\s]+|["'\s]+$/g, ''))
    .filter((p) => p.length >= 3);
  if (!parts.length) return null;
  let pos = 0;
  let start = -1;
  let exact = true;
  for (const p of parts) {
    const i = t.indexOf(p, pos);
    if (i < 0) {
      exact = false;
      break;
    }
    if (start < 0) start = i;
    pos = i + p.length;
  }
  if (exact) return [start, pos];
  // near-exact: sliding window of words
  const q = tokens(parts.join(' '));
  if (q.length < 4) return null;
  const words: { w: string; at: number }[] = [];
  for (const m of t.matchAll(WORD)) words.push({ w: m[0], at: m.index ?? 0 });
  const need = new Map<string, number>();
  for (const w of q) need.set(w, (need.get(w) ?? 0) + 1);
  let best: { score: number; i: number; len: number } | null = null;
  for (const len of [q.length, q.length - 1, q.length + 1, q.length - 2, q.length + 2]) {
    if (len < 3 || len > words.length) continue;
    for (let i = 0; i + len <= words.length; i++) {
      const have = new Map<string, number>();
      for (let k = i; k < i + len; k++) have.set(words[k].w, (have.get(words[k].w) ?? 0) + 1);
      let hit = 0;
      for (const [w, c] of need) hit += Math.min(c, have.get(w) ?? 0);
      const score = hit / Math.max(q.length, len);
      if (!best || score > best.score) best = { score, i, len };
    }
  }
  if (!best || best.score < 0.85) return null;
  const a = words[best.i].at;
  const last = words[best.i + best.len - 1];
  return [a, last.at + last.w.length];
}

/** can code place the item in the patch? */
export function placement(i: SourceItem, patch: string): 'in' | 'outside' | 'unknown' {
  if (i.inWindow === true) return 'in';
  if (i.inWindow === false) return 'outside';
  return patchRegex(patch).test(`${i.title}\n${i.text}`) ? 'in' : 'unknown';
}

const decimalsOf = (v: number) => (String(v).split('.')[1] ?? '').length;
/** the same number at the finer of the two precisions (4.45 = "4.45", 54.2 = "54.2%"; 4.5 ≠ "4", 54 ≠ "54.2%") */
const sameNumber = (written: { value: number; decimals: number }, v: number) => Math.abs(written.value - Math.abs(v)) <= 0.5 * 10 ** -Math.max(0, written.decimals, decimalsOf(v)) + 1e-9;
/** is the value written in the quote, as written? */
export const valueIn = (value: number, quote: string) => numbersIn(quote).some((w) => w.decimals >= 0 && sameNumber(w, value));

const RANGE: Partial<Record<Metric, [number, number]>> = { avg_place: [1, 8], top4_rate: [0, 100], win_rate: [0, 100], pick_rate: [0, 100], play_rate: [0, 100] };

/** a rank as the cross-check compares it */
export function rankKey(rank: string): string {
  const r = normText(rank).replace(/[^a-z0-9+ ]/g, ' ').replace(/\s+/g, ' ').trim();
  if (!r || r === 'unknown' || r === 'not stated' || r === 'n a') return 'unknown';
  if (/^(all|all ranks|overall|every rank|any)$/.test(r)) return 'all';
  if (/\+|and above|plus|or higher/.test(r)) return r.replace(/ ?(and above|plus|or higher)/, '+').replace(/\s/g, '');
  if (/challenger|grandmaster|master/.test(r)) return 'Master+';
  if (/diamond/.test(r)) return 'Diamond';
  if (/emerald|plat/.test(r)) return 'Plat–Emerald';
  if (/iron|bronze|silver|gold/.test(r)) return 'Iron–Gold';
  return r;
}

/** the subject as the cross-check compares it: a game-data id when code recognises exactly one name, else the name */
export function subjectKey(subject: string, catalog: CatalogEntry[]): string {
  const hits = mentionsIn(subject, catalog);
  if (hits.length === 1) return hits[0];
  return normText(subject).replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();
}

export interface CheckContext {
  byId: Map<string, SourceItem>;
  patch: string;
  catalog: CatalogEntry[];
}

const where = (i: SourceItem) => (i.date ? `written on ${i.date}` : 'has no date');

function qualProblem(x: QualAnswer['items'][number], ctx: CheckContext): string | null {
  const src = ctx.byId.get(x.source);
  if (!src) return `${x.source} is not one of the items listed.`;
  const place = placement(src, ctx.patch);
  if (place === 'outside') return `${x.source} was ${where(src)}, outside the patch window: leave it out.`;
  if (place === 'unknown') return `${x.source} has no date and does not name patch ${ctx.patch}, so code cannot place it in the patch: leave it out.`;
  if ((x.quote ?? '').trim().length < 15) return `The quote for ${x.source} is too short: copy a whole sentence of the player's.`;
  if (!locate(x.quote, src.text)) return `The quote for ${x.source} is not in its text: copy the player's words exactly as they are written.`;
  return null;
}

/** words that do not tell two names apart ("Azir comp" is Azir) */
const NAME_NOISE = new Set(['comp', 'comps', 'composition', 'the', 'and', 'with', 'reroll', 'vertical', 'board', 'build', 'carry', 'unit', 'trait']);
/** the words of a name that matter, lower case: "Blackthorn Azir comp" → blackthorn, azir */
export const nameWords = (s: string) => new Set(normText(s).split(/[^a-z0-9]+/).filter((w) => w.length > 1 && !NAME_NOISE.has(w)));

/** the quote or the item's title names the subject: the name as written, or each word of it in any order */
function namesSubject(subject: string, quote: string, title: string): boolean {
  if (nameRegex(subject).test(quote) || nameRegex(subject).test(title)) return true;
  const words = [...nameWords(subject)];
  const hay = normText(`${quote} ${title}`);
  return words.length > 0 && words.every((w) => new RegExp(`(^|[^a-z0-9])${w}`).test(hay));
}

function quantProblem(x: QuantAnswer['stats'][number], ctx: CheckContext): string | null {
  const src = ctx.byId.get(x.source);
  if (!src) return `${x.source} is not one of the items listed.`;
  const place = placement(src, ctx.patch);
  const p = (x.patch ?? '').trim();
  const samePatch = !p || patchRegex(ctx.patch).test(p);
  if (!samePatch) return `${x.subject} ${METRIC_LABEL[x.metric] ?? x.metric} in ${x.source} is for patch ${p}, not ${ctx.patch}: leave it out.`;
  if (place === 'outside') return `${x.source} was ${where(src)}, outside the patch window: leave it out.`;
  if (place === 'unknown') return `${x.source} has no date and does not name patch ${ctx.patch}, so code cannot tell which patch its numbers are for: leave it out.`;
  if (!locate(x.quote, src.text)) return `The quote for ${x.subject} in ${x.source} is not in its text: copy the sentence or row exactly.`;
  if (!Number.isFinite(x.value) || !valueIn(x.value, x.quote)) return `The value ${x.value} for ${x.subject} is not written in its quote: write the number exactly as the quote has it.`;
  const r = RANGE[x.metric];
  if (r && (x.value < r[0] || x.value > r[1])) return `${x.value} is not a possible ${METRIC_LABEL[x.metric]} (${x.subject}, ${x.source}).`;
  if (!namesSubject(x.subject, x.quote, src.title)) return `The quote for ${x.subject} in ${x.source} does not name ${x.subject}: quote the row or sentence that names it.`;
  return null;
}

export function qualProblems(a: QualAnswer, ctx: CheckContext): string[] {
  return [...new Set(a.items.slice(0, 25).map((x) => qualProblem(x, ctx)).filter((p): p is string => !!p))];
}

export function quantProblems(a: QuantAnswer, ctx: CheckContext): string[] {
  return [...new Set(a.stats.slice(0, 30).map((x) => quantProblem(x, ctx)).filter((p): p is string => !!p))];
}

/** the items that pass code's checks, and what was left out (in words) */
export function qualFinds(a: QualAnswer, ctx: CheckContext, agent: CollectorId, chunk = 'c0'): { finds: QualFind[]; leftOut: Check[] } {
  const finds: QualFind[] = [];
  const leftOut: Check[] = [];
  const seen = new Set<string>();
  for (const x of a.items.slice(0, 25)) {
    const bad = qualProblem(x, ctx);
    if (bad) {
      leftOut.push({ kind: 'left_out', text: bad.replace(/: leave it out\.$|: copy.*$/, '.') });
      continue;
    }
    const src = ctx.byId.get(x.source)!;
    if (seen.has(src.key)) continue;
    seen.add(src.key);
    finds.push({ agent, chunk, source: src, quote: x.quote.trim(), span: locate(x.quote, src.text), tone: TONES.includes(x.tone) ? x.tone : 'neutral', why: (x.why ?? '').trim() });
  }
  return { finds, leftOut };
}

export function quantFinds(a: QuantAnswer, ctx: CheckContext, agent: CollectorId, chunk = 'c0'): { finds: QuantFind[]; leftOut: Check[] } {
  const finds: QuantFind[] = [];
  const leftOut: Check[] = [];
  const seen = new Set<string>();
  for (const x of a.stats.slice(0, 30)) {
    const bad = quantProblem(x, ctx);
    if (bad) {
      leftOut.push({ kind: 'left_out', text: bad.replace(/: leave it out\.$|: (copy|write|quote).*$/, '.') });
      continue;
    }
    const src = ctx.byId.get(x.source)!;
    const metric = METRICS.includes(x.metric) ? x.metric : 'other';
    const k = `${src.key}|${subjectKey(x.subject, ctx.catalog)}|${metric}|${rankKey(x.rank)}|${x.value}`;
    if (seen.has(k)) continue;
    seen.add(k);
    finds.push({ agent, chunk, source: src, subject: x.subject.trim(), subjectKey: subjectKey(x.subject, ctx.catalog), metric, metricLabel: (x.metricLabel || METRIC_LABEL[metric]).trim(), value: x.value, rank: (x.rank || 'unknown').trim(), patch: (x.patch || '').trim(), quote: x.quote.trim() });
  }
  return { finds, leftOut };
}

// ───────────────────────── the ask–check–send back loop ─────────────────────────

export interface CollectSpec<A> {
  step: 'plan' | 'extract' | 'referee';
  schemaName: string;
  schema: JsonSchema;
  maxTokens: number;
  prompt: { system: string; user: string };
  check: (a: A) => string[];
  context: CollectContext;
}

export interface CollectAsked<A> {
  answer: A;
  checks: Check[];
  calls: AgentCall[];
}

/** Ask, let code check, send back once with every problem named; the answer that holds best is kept. */
export async function askCollector<A>(client: CollectClient, collector: CollectorId | 'referee', spec: CollectSpec<A>, onState?: (state: 'thinking' | 'checking' | 'sent_back', text: string) => void, label?: string): Promise<CollectAsked<A>> {
  const calls: AgentCall[] = [];
  const who = collector === 'referee' ? 'The Referee' : COLLECTOR_NAME[collector];
  const ask = async (attempt: number, p: { system: string; user: string }) => {
    onState?.('thinking', spec.step === 'plan' ? 'Planning its searches…' : spec.step === 'referee' ? 'Comparing the names…' : attempt === 1 ? label ?? `Reading ${plural(spec.context.items.length, 'item')}…` : 'Answering again…');
    const res = await client.complete({ collector, step: spec.step, ...p, schemaName: spec.schemaName, schema: spec.schema, maxTokens: spec.maxTokens, context: spec.context, attempt });
    if (spec.step === 'extract') onState?.('checking', 'Code is checking every quote and number…');
    const call: AgentCall = { attempt, system: p.system, user: p.user, text: res.text, usage: res.usage, ...(res.truncated ? { truncated: true } : {}), ...(res.reasoning ? { reasoning: res.reasoning } : {}), problems: [] };
    calls.push(call);
    const read = res.truncated ? { answer: null as A | null, problems: ['The answer was cut off before it ended.'] } : readJson<A>(res.text, spec.schema);
    const problems = read.answer ? spec.check(read.answer) : read.problems;
    call.problems = problems;
    return { answer: read.answer, problems, text: res.text };
  };
  const first = await ask(1, spec.prompt);
  if (!first.problems.length && first.answer) return { answer: first.answer, checks: [], calls };
  onState?.('sent_back', `Code found ${plural(first.problems.length, 'problem')}; sent back once.`);
  const second = await ask(2, retryPrompt(spec.prompt, first.text, first.problems.slice(0, 20)));
  const checks: Check[] = first.problems.slice(0, 12).map((p) => ({ kind: 'sent_back', text: p }));
  if (second.answer) {
    const still = new Set(second.problems);
    checks.push({ kind: 'fixed', text: `The second answer fixed ${first.problems.filter((p) => !still.has(p)).length} of ${first.problems.length}${second.problems.length ? `; what still fails is left out` : ''}.` });
    return { answer: second.answer, checks, calls };
  }
  if (!first.answer) throw new Error(`${who}'s answer could not be read twice: ${second.problems[0] ?? first.problems[0]}`);
  checks.push({ kind: 'fixed', text: 'The second answer could not be read, so the first one is used; what fails is left out.' });
  return { answer: first.answer, checks, calls };
}

export const short = (c: CollectorId) => SHORT[c];
