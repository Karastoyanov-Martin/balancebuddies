/*
 * Core Task 1 · collecting evidence: what the collection hands to the analysis step. The evidence is what both
 * collectors of a pair confirmed, plus MetaTFT's numbers for the units and traits the keywords name (read by code),
 * minus what the designer removed, plus what the designer added by hand (a find of one collector, one collector's
 * value where the two differ, a post or comment of the crawler's, or any MetaTFT row). The feedback goes on as feedback
 * posts (Task 1's Qualitative Agent reads them), the statistics as a CSV table (the Quantitative Agent reads each row
 * in words).
 */
import { mentionsIn, type CatalogEntry } from '../investigate/pools';
import type { FeedbackPost } from '../../mock/feedback';
import { chosenMetaRows, metaAddId, metaDefault, metaStats } from './metatft';
import type { CollectedFeedback, CollectedStat, CollectorId, MetaReport, NotConfirmed, SourceItem } from './types';
import { METRIC_LABEL } from './types';

/** one crawler item as feedback to pass on (crawler only, or added by the designer) */
export function crawlItemFeedback(i: SourceItem, catalog: CatalogEntry[], by: CollectedFeedback['by']): CollectedFeedback {
  const text = i.text.length > 1500 ? `${i.text.slice(0, 1500)} …` : i.text;
  return {
    id: i.key,
    key: i.key,
    kind: i.kind,
    site: i.site,
    url: i.url,
    title: i.title,
    author: i.author ?? i.site,
    rank: i.rank,
    mode: i.mode,
    date: i.date ?? '',
    upvotes: Math.max(0, i.score ?? 0),
    text,
    keywords: [...new Set([...i.keywords, ...(i.threadKeywords ?? [])])],
    about: mentionsIn(text, catalog),
    tone: null,
    by,
    quotes: {},
    why: {},
  };
}

/** crawler only: the keyword-matched posts and comments themselves (real, dated; no model read them) */
export function crawlerFeedback(items: SourceItem[], catalog: CatalogEntry[]): CollectedFeedback[] {
  return items.filter((i) => i.keywords.length || i.threadKeywords?.length).map((i) => crawlItemFeedback(i, catalog, ['crawler']));
}

/** the id under which the designer adds a crawler item */
export const crawlAddId = (key: string) => `crawl:${key}`;

/** what a collection holds (the page's view of a run, finished or not) */
export interface EvidenceInput {
  feedback: CollectedFeedback[];
  stats: CollectedStat[];
  notConfirmed: NotConfirmed[];
  crawlItems: SourceItem[];
  /** MetaTFT's tables (code); older collections have none */
  metatft?: MetaReport | null;
}

/** Every MetaTFT statistic of the rows in the evidence (named by a keyword, or added), removed ones included. */
export function metaEvidenceStats(c: Pick<EvidenceInput, 'metatft'>, added: Set<string>): CollectedStat[] {
  const rep = c.metatft;
  if (!rep) return [];
  return chosenMetaRows(rep, added).flatMap((r) => metaStats(r, rep).map((x) => (!metaDefault(r) && added.has(metaAddId(r.id)) ? { ...x, added: true } : x)));
}

/** the designer's choices: confirmed items removed, items added by hand, and whose value to add where they differ */
export interface EvidencePicks {
  removed: string[];
  added: string[];
  choice: Record<string, CollectorId>;
}

/** the conflict option the designer picked (one per collector), else the first */
export function chosenOption(n: NotConfirmed, choice: Record<string, CollectorId>): CollectedStat | null {
  if (!n.options?.length) return n.stat ?? null;
  const who = choice[n.id];
  return n.options.find((o) => who && o.values[who] != null) ?? n.options[0];
}

/** The evidence passed on: confirmed − removed + added (each source once, each statistic once). */
export function evidenceOf(c: EvidenceInput, p: EvidencePicks, catalog: CatalogEntry[]): { feedback: CollectedFeedback[]; stats: CollectedStat[] } {
  const removed = new Set(p.removed);
  const added = new Set(p.added);
  const feedback: CollectedFeedback[] = [];
  const keys = new Set<string>();
  const put = (f: CollectedFeedback) => {
    if (keys.has(f.key)) return;
    keys.add(f.key);
    feedback.push(f);
  };
  for (const f of c.feedback) if (!removed.has(f.id)) put(f);
  for (const n of c.notConfirmed) if (n.feedback && added.has(n.id)) put({ ...n.feedback, by: [...n.feedback.by.filter((b) => b !== 'designer'), 'designer'], added: true });
  for (const i of c.crawlItems) if (added.has(crawlAddId(i.key))) put({ ...crawlItemFeedback(i, catalog, ['crawler', 'designer']), added: true });
  const stats: CollectedStat[] = [];
  const ids = new Set<string>();
  const putStat = (x: CollectedStat) => {
    if (ids.has(x.id)) return;
    ids.add(x.id);
    stats.push(x);
  };
  // MetaTFT's numbers first: whole populations counted by code, the frame the collectors' finds are read against
  for (const x of metaEvidenceStats(c, added)) if (!removed.has(x.id)) putStat(x);
  for (const x of c.stats) if (!removed.has(x.id)) putStat(x);
  for (const n of c.notConfirmed) {
    if (!added.has(n.id) || n.pair !== 'quant') continue;
    const pick = chosenOption(n, p.choice);
    if (pick) putStat({ ...pick, matchedBy: 'designer', added: true });
  }
  return { feedback, stats };
}

export function feedbackPosts(items: CollectedFeedback[]): FeedbackPost[] {
  return items.map((f) => ({
    id: f.key,
    source: f.site,
    author: f.author,
    rank: f.rank,
    mode: f.mode,
    date: f.date,
    text: f.text,
    upvotes: f.upvotes,
    url: f.url,
    ...(f.kind === 'comment' && f.title ? { thread: f.title } : {}),
  }));
}

const cell = (x: string | number) => {
  const s = String(x);
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** who vouches for a statistic, in words (the table's checked_by column) */
export function checkedBy(s: Pick<CollectedStat, 'matchedBy' | 'added' | 'meta'>): string {
  if (s.matchedBy === 'metatft') return `${s.meta?.startsWith('tier:') ? 'computed by code from MetaTFT’s data' : 'MetaTFT’s data, read by code'}${s.added ? ' (added by the designer)' : ''}`;
  return s.matchedBy === 'designer' ? 'one collector, added by the designer' : s.matchedBy === 'referee' ? 'both Quantitative Collectors (names matched by the Referee)' : 'both Quantitative Collectors';
}

/** one row per statistic passed on (MetaTFT's, confirmed by both quantitative collectors, or added by the designer) */
export function statsCsv(stats: CollectedStat[]): string {
  const head = ['subject', 'metric', 'value', 'rank_band', 'patch', 'source', 'checked_by', 'sample'];
  const rows = stats.map((s) => [
    s.subject,
    s.metric === 'other' ? s.metricLabel : METRIC_LABEL[s.metric],
    s.value,
    s.rank,
    s.patch,
    [...new Set(s.sources.map((x) => x.site))].join(' + '),
    checkedBy(s),
    s.sample ?? '',
  ]);
  return [head, ...rows].map((r) => r.map(cell).join(',')).join('\n');
}
