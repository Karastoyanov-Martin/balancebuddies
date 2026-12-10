/*
 * Core Task 1 · collecting evidence: the cross-check (conventional code, no model).
 *
 * The two collectors of a pair worked alone. Only what both found is passed on:
 *  - Feedback: both picked the same post or comment (for a long web page: quotes that overlap). The text passed on is
 *    the player's own text from the source, never an agent's words.
 *  - Statistics: both reported it with values that agree (average placement within 0.05, a rate within 1 point, games
 *    within 2%) for the same metric and compatible ranks, and
 *      · same — from the same source row (the same item, the same value), however each collector named it
 *        ("Azir Blackthorn" / "Azir"), or
 *      · code — under names code recognises as the same (one name's units and traits are part of the other's), or
 *      · referee — the Referee agent judged the two names to be the same statistic (referee.ts; only for what code
 *        could not match). Values that do not agree are a conflict.
 * Everything else is "not confirmed", with who found it and why — and with what the designer can add by hand.
 * While a run is going, a find of one collector is listed as not confirmed only once the other collector has read
 * the same part (`final`), so nothing is called unconfirmed that is still being checked.
 */
import { mentionsIn, type CatalogEntry } from '../investigate/pools';
import { nameWords, normText, rankKey, subjectKey } from './agents';
import { COLLECTOR_NAME, METRIC_LABEL, type CollectedFeedback, type CollectedStat, type CollectorId, type Metric, type NotConfirmed, type QualFind, type QuantFind, type SourceItem, type Tone } from './types';

const TOL: Record<Metric, (a: number, b: number) => boolean> = {
  avg_place: (a, b) => Math.abs(a - b) <= 0.05 + 1e-9,
  top4_rate: (a, b) => Math.abs(a - b) <= 1 + 1e-9,
  win_rate: (a, b) => Math.abs(a - b) <= 1 + 1e-9,
  pick_rate: (a, b) => Math.abs(a - b) <= 1 + 1e-9,
  play_rate: (a, b) => Math.abs(a - b) <= 1 + 1e-9,
  games: (a, b) => Math.abs(a - b) <= 0.02 * Math.max(Math.abs(a), Math.abs(b)) + 1e-9,
  other: (a, b) => Math.abs(a - b) <= 0.02 * Math.max(Math.abs(a), Math.abs(b)) + 1e-9,
};
export const agrees = (metric: Metric, a: number, b: number) => TOL[metric](a, b);

/** ranks two stats may share: the same band, or one of them says "all" or does not say */
export const ranksFit = (a: string, b: string) => {
  const x = rankKey(a);
  const y = rankKey(b);
  return x === y || x === 'all' || y === 'all' || x === 'unknown' || y === 'unknown';
};

const decimals = (v: number) => (String(v).split('.')[1] ?? '').length;
const roundTo = (v: number, d: number) => Math.round(v * 10 ** d) / 10 ** d;

/** words of a text as a set (for the overlap of two quotes) */
const wordSet = (s: string) => new Set(normText(s).split(/[^a-z0-9%']+/).filter((w) => w.length > 2));
export function quoteOverlap(a: string, b: string): number {
  const A = wordSet(a);
  const B = wordSet(b);
  if (!A.size || !B.size) return 0;
  let hit = 0;
  for (const w of A) if (B.has(w)) hit++;
  return hit / Math.min(A.size, B.size);
}

const spansMeet = (a: [number, number] | null, b: [number, number] | null) => !!a && !!b && a[0] <= b[1] && b[0] <= a[1];

/** the text passed on for a source: the whole post/comment (cut around the quotes if very long), or the quoted part of a page */
export function sharedText(src: SourceItem, finds: Pick<QualFind, 'span' | 'quote'>[]): string {
  const t = src.text.trim();
  if (src.kind !== 'page' && t.length <= 1500) return t;
  const norm = normText(t);
  const spans = finds.map((f) => f.span).filter((s): s is [number, number] => !!s);
  if (!spans.length || norm.length !== t.toLowerCase().replace(/\s+/g, ' ').trim().length) {
    // positions do not map back reliably: the longer quote
    return finds.map((f) => f.quote).sort((a, b) => b.length - a.length)[0] ?? t.slice(0, 600);
  }
  const flatT = t.replace(/\s+/g, ' ').trim();
  const a = Math.max(0, Math.min(...spans.map((s) => s[0])) - (src.kind === 'page' ? 60 : 300));
  const b = Math.min(flatT.length, Math.max(...spans.map((s) => s[1])) + (src.kind === 'page' ? 60 : 300));
  const start = a === 0 ? 0 : flatT.lastIndexOf(' ', a) + 1;
  const endSpace = flatT.indexOf(' ', b);
  const end = b >= flatT.length || endSpace < 0 ? flatT.length : endSpace;
  return `${start > 0 ? '… ' : ''}${flatT.slice(start, end).trim()}${end < flatT.length ? ' …' : ''}`;
}

const toneOf = (finds: QualFind[]): Tone | null => {
  const ts = [...new Set(finds.map((f) => f.tone))];
  return ts.length === 1 ? ts[0] : ts.length ? 'mixed' : null;
};

const describe = (i: SourceItem) => `${i.kind === 'page' ? i.title : `${i.author ?? 'a player'} on ${i.site}`}${i.date ? ` (${i.date})` : ''}`;

/** a source as feedback to pass on, from the finds that picked it */
export function feedbackFrom(src: SourceItem, finds: QualFind[], catalog: CatalogEntry[]): CollectedFeedback {
  const text = sharedText(src, finds);
  return {
    id: src.key,
    key: src.key,
    kind: src.kind,
    site: src.site,
    url: src.url,
    title: src.title,
    author: src.author ?? src.site,
    rank: src.rank,
    mode: src.mode,
    date: src.date ?? '',
    upvotes: Math.max(0, src.score ?? 0),
    text,
    keywords: [...new Set([...src.keywords, ...(src.threadKeywords ?? [])])],
    about: mentionsIn(text, catalog),
    tone: toneOf(finds),
    by: finds.map((f) => f.agent),
    quotes: Object.fromEntries(finds.map((f) => [f.agent, f.quote])),
    why: Object.fromEntries(finds.map((f) => [f.agent, f.why])),
  };
}

export interface CrossOptions {
  /** a find of one collector counts as not confirmed only when this says so (the other collector has read its part) */
  final?: (f: QualFind | QuantFind) => boolean;
}

export interface QualCross {
  feedback: CollectedFeedback[];
  notConfirmed: NotConfirmed[];
}

/** Feedback both qualitative collectors found. `catalog` names the units and traits each text is about. */
export function crossCheckQual(a: QualFind[], b: QualFind[], catalog: CatalogEntry[], opts: CrossOptions = {}): QualCross {
  const final = opts.final ?? (() => true);
  const feedback: CollectedFeedback[] = [];
  const notConfirmed: NotConfirmed[] = [];
  const byKeyB = new Map<string, QualFind[]>();
  for (const f of b) byKeyB.set(f.source.key, [...(byKeyB.get(f.source.key) ?? []), f]);
  const usedB = new Set<QualFind>();
  const seen = new Set<string>();
  const single = (f: QualFind, otherQuotedPage: boolean): NotConfirmed => ({
    id: `nc:${f.agent}:${f.source.key}`,
    pair: 'qual',
    why: 'one_agent',
    by: [f.agent],
    text: `“${f.quote}” — ${describe(f.source)}`,
    detail: otherQuotedPage ? 'The other collector quoted another part of this page.' : `Only ${COLLECTOR_NAME[f.agent]} picked it.`,
    url: f.source.url,
    site: f.source.site,
    date: f.source.date,
    feedback: feedbackFrom(f.source, [f], catalog),
  });
  for (const fa of a) {
    const cands = byKeyB.get(fa.source.key) ?? [];
    const fb = cands.find((x) => !usedB.has(x) && (fa.source.kind !== 'page' || spansMeet(fa.span, x.span) || quoteOverlap(fa.quote, x.quote) >= 0.5));
    if (!fb) {
      if (final(fa)) notConfirmed.push(single(fa, cands.length > 0));
      continue;
    }
    usedB.add(fb);
    if (seen.has(fa.source.key)) continue;
    seen.add(fa.source.key);
    feedback.push(feedbackFrom(fa.source, [fa, fb], catalog));
  }
  for (const fb of b) if (!usedB.has(fb) && !seen.has(fb.source.key) && final(fb)) notConfirmed.push(single(fb, a.some((x) => x.source.key === fb.source.key)));
  return { feedback, notConfirmed };
}

export interface QuantCross {
  stats: CollectedStat[];
  notConfirmed: NotConfirmed[];
  conflicts: number;
  /** finds of each collector that nothing matched yet (the Referee may still pair them) */
  leftA: QuantFind[];
  leftB: QuantFind[];
}

const metricName = (f: Pick<QuantFind, 'metric' | 'metricLabel'>) => (f.metric === 'other' ? f.metricLabel : METRIC_LABEL[f.metric]);
const statLine = (f: QuantFind) => `${f.subject} · ${metricName(f)} ${f.value}${/rate/.test(f.metric) ? '%' : ''}${rankKey(f.rank) !== 'unknown' && rankKey(f.rank) !== 'all' ? ` · ${f.rank}` : ''}`;
const sameMetric = (x: QuantFind, y: QuantFind) => x.metric === y.metric && (x.metric !== 'other' || normText(x.metricLabel) === normText(y.metricLabel));

const subset = <T>(a: Set<T>, b: Set<T>) => [...a].every((x) => b.has(x));

/** the same number at the finer of the two precisions (4.51 = 4.510; 4.5 ≠ 4.45) */
export const sameNumber = (x: number, y: number) => Math.abs(x - y) <= 1e-9 + 0.5 * 10 ** -Math.max(decimals(x), decimals(y));

/** two names share a unit, a trait or a word */
function sharesName(x: string, y: string, catalog: CatalogEntry[]): boolean {
  const ex = mentionsIn(x, catalog);
  if (ex.some((id) => mentionsIn(y, catalog).includes(id))) return true;
  const wy = nameWords(y);
  return [...nameWords(x)].some((w) => wy.has(w));
}

/** do two names refer to the same thing as far as code can tell: equal keys, or one name's units/traits (or words) are part of the other's */
export function sameSubject(x: string, y: string, catalog: CatalogEntry[]): boolean {
  if (subjectKey(x, catalog) === subjectKey(y, catalog)) return true;
  const ex = new Set(mentionsIn(x, catalog));
  const ey = new Set(mentionsIn(y, catalog));
  if (ex.size && ey.size) return subset(ex, ey) || subset(ey, ex);
  const wx = nameWords(x);
  const wy = nameWords(y);
  return wx.size > 0 && wy.size > 0 && (subset(wx, wy) || subset(wy, wx));
}

/** a statistic as passed on; from two finds (confirmed) or one (what the designer can add) */
export function statFrom(fs: QuantFind[], catalog: CatalogEntry[], matchedBy: CollectedStat['matchedBy'], name?: string, why?: string): CollectedStat {
  const [x] = fs;
  const d = Math.max(...fs.map((f) => decimals(f.value)));
  const value = roundTo(fs.reduce((s, f) => s + f.value, 0) / fs.length, d);
  // the more specific name ("Azir Blackthorn" over "Azir"), unless the Referee named it
  const subject = name?.trim() || [...fs].sort((p, q) => q.subject.length - p.subject.length)[0].subject;
  const ranked = fs.find((f) => rankKey(f.rank) !== 'unknown' && rankKey(f.rank) !== 'all') ?? fs.find((f) => rankKey(f.rank) === 'all') ?? x;
  const metricOf = fs.find((f) => f.metric !== 'other') ?? x;
  const names = new Set(fs.map((f) => f.subject));
  return {
    id: `stat:${subjectKey(subject, catalog)}|${metricOf.metric}|${rankKey(ranked.rank)}|${value}`,
    subject,
    names: names.size > 1 ? Object.fromEntries(fs.map((f) => [f.agent, f.subject])) : {},
    matchedBy,
    ...(why ? { why } : {}),
    subjectKey: subjectKey(subject, catalog),
    about: mentionsIn(subject, catalog),
    metric: metricOf.metric,
    metricLabel: metricOf.metricLabel,
    rank: ranked.rank,
    patch: fs.find((f) => f.patch)?.patch ?? '',
    value,
    values: Object.fromEntries(fs.map((f) => [f.agent, f.value])),
    sources: fs.map((f) => ({ agent: f.agent, url: f.source.url, site: f.source.site, title: f.source.title, quote: f.quote, date: f.source.date })),
  };
}

/** Statistics both quantitative collectors found with values that agree (the Referee is not asked here). */
export function crossCheckQuant(a: QuantFind[], b: QuantFind[], catalog: CatalogEntry[], opts: CrossOptions = {}): QuantCross {
  const final = opts.final ?? (() => true);
  const stats: CollectedStat[] = [];
  const notConfirmed: NotConfirmed[] = [];
  const usedA = new Set<QuantFind>();
  const usedB = new Set<QuantFind>();
  const seen = new Set<string>();
  const take = (x: QuantFind, y: QuantFind, by: CollectedStat['matchedBy']) => {
    usedA.add(x);
    usedB.add(y);
    const st = statFrom([x, y], catalog, by);
    if (!seen.has(st.id)) {
      seen.add(st.id);
      stats.push(st);
    }
  };
  // 1. the same source row: same item, same metric, the same number as written, quoting the same row (or names that
  //    share a word) — however each collector named it
  const rows: { x: QuantFind; y: QuantFind; d: number }[] = [];
  for (const x of a)
    for (const y of b)
      if (x.source.key === y.source.key && sameMetric(x, y) && sameNumber(x.value, y.value) && ranksFit(x.rank, y.rank) && (quoteOverlap(x.quote, y.quote) >= 0.6 || sharesName(x.subject, y.subject, catalog)))
        rows.push({ x, y, d: Math.abs(x.value - y.value) });
  rows.sort((p, q) => p.d - q.d);
  for (const { x, y } of rows) if (!usedA.has(x) && !usedB.has(y)) take(x, y, 'same');
  // 2. names code recognises as the same, agreeing values (from the same or two different sources)
  const pairs: { x: QuantFind; y: QuantFind; d: number }[] = [];
  for (const x of a) for (const y of b) if (!usedA.has(x) && !usedB.has(y) && sameMetric(x, y) && ranksFit(x.rank, y.rank) && agrees(x.metric, x.value, y.value) && sameSubject(x.subject, y.subject, catalog)) pairs.push({ x, y, d: Math.abs(x.value - y.value) });
  pairs.sort((p, q) => p.d - q.d);
  for (const { x, y } of pairs) if (!usedA.has(x) && !usedB.has(y)) take(x, y, 'code');
  // 3. the same statistic with values that do not agree: a conflict
  let conflicts = 0;
  const conflictKeys = new Set<string>();
  for (const x of a) {
    if (usedA.has(x)) continue;
    const y = b.find((z) => !usedB.has(z) && sameMetric(x, z) && ranksFit(x.rank, z.rank) && sameSubject(x.subject, z.subject, catalog));
    if (!y) continue;
    usedA.add(x);
    usedB.add(y);
    const k = `${subjectKey(x.subject, catalog)}|${x.metric}`;
    if (conflictKeys.has(k)) continue;
    conflictKeys.add(k);
    conflicts++;
    notConfirmed.push({
      id: `nc:conflict:${k}:${x.value}:${y.value}`,
      pair: 'quant',
      why: 'conflict',
      by: [x.agent, y.agent],
      text: `${x.subject} · ${metricName(x)}`,
      detail: `The values do not agree: ${x.value} (${COLLECTOR_NAME[x.agent]}, ${x.source.site}) and ${y.value} (${COLLECTOR_NAME[y.agent]}, ${y.source.site}).`,
      url: x.source.url,
      site: x.source.site,
      date: x.source.date,
      options: [statFrom([x], catalog, 'designer'), statFrom([y], catalog, 'designer')],
    });
  }
  const leftA = a.filter((x) => !usedA.has(x));
  const leftB = b.filter((y) => !usedB.has(y));
  for (const f of [...leftA, ...leftB])
    if (final(f))
      notConfirmed.push({
        id: `nc:${f.agent}:${f.source.key}:${f.subjectKey}:${f.metric}:${f.value}`,
        pair: 'quant',
        why: 'one_agent',
        by: [f.agent],
        text: statLine(f),
        detail: `Only ${COLLECTOR_NAME[f.agent]} reported it (“${f.quote}”).`,
        url: f.source.url,
        site: f.source.site,
        date: f.source.date,
        stat: statFrom([f], catalog, 'designer'),
      });
  return { stats, notConfirmed, conflicts, leftA, leftB };
}

/** remove the one-collector entries of finds the Referee matched */
export function withoutFinds(nc: NotConfirmed[], finds: QuantFind[]): NotConfirmed[] {
  const ids = new Set(finds.map((f) => `nc:${f.agent}:${f.source.key}:${f.subjectKey}:${f.metric}:${f.value}`));
  return nc.filter((n) => !ids.has(n.id));
}

export type { CollectorId };
