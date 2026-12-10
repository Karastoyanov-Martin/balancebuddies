/*
 * Core Task 1 · collecting evidence: the shapes every part shares (settings, the items code and the agents read, what
 * each collector finds, what both collectors of a pair confirm, and the run record).
 */
import type { LlmUsage, ReasoningEffort } from '../../negotiation/llm';
import type { AgentCall, Check } from '../investigate/common';
import type { Mode, RankBand } from '../setup/evidence';
import type { CollectWindow } from './patch';

/** crawler + agents: the crawler's Reddit posts plus each agent's own web searches; agents: web searches only; crawler: Reddit only, no model */
export type CollectMode = 'crawler+agents' | 'agents' | 'crawler';
export type CollectorId = 'quantA' | 'quantB' | 'qualA' | 'qualB';
export type Pair = 'quant' | 'qual';
export const COLLECTORS: CollectorId[] = ['quantA', 'quantB', 'qualA', 'qualB'];
export const PAIR_OF: Record<CollectorId, Pair> = { quantA: 'quant', quantB: 'quant', qualA: 'qual', qualB: 'qual' };
export const COLLECTOR_NAME: Record<CollectorId, string> = {
  quantA: 'Quantitative Collector A',
  quantB: 'Quantitative Collector B',
  qualA: 'Qualitative Collector A',
  qualB: 'Qualitative Collector B',
};
export const SHORT: Record<CollectorId, string> = { quantA: 'A', quantB: 'B', qualA: 'A', qualB: 'B' };

export interface AgentSetting {
  /** OpenRouter model id, e.g. openai/gpt-6-luna */
  model: string;
  reasoning: ReasoningEffort;
}

export interface CollectSettings {
  patch: string;
  /** the patch's live day (YYYY-MM-DD) */
  start: string;
  /** the next patch's live day (YYYY-MM-DD) */
  end: string;
  /** where the dates came from (shown on the page) */
  datesHow: 'calendar' | 'estimate' | 'reddit' | 'designer';
  /** days after the live day that do not count yet */
  skipDays: number;
  keywords: string[];
  /** subreddit names without r/ */
  subreddits: string[];
  /** only search these websites (the filter is on) */
  sitesOnly: boolean;
  sites: string[];
  mode: CollectMode;
  agents: Record<CollectorId, AgentSetting>;
  /** the Referee: a third agent that decides whether two statistics the code could not match are the same one */
  referee: AgentSetting;
  refereeOn: boolean;
  /** web searches each agent may run (0 = none) */
  searches: number;
  /** code reads MetaTFT's statistics for the patch (src/agents/collect/metatft.ts) */
  metatft: boolean;
  /** the ranks MetaTFT counts */
  metaRanks: MetaRanks;
}

/** MetaTFT's rank filters: every rank, or Platinum (its default), Diamond or Master and above */
export type MetaRanks = 'all' | 'platinum' | 'diamond' | 'master';

/** One row of MetaTFT's tables: a unit (its forms counted together), a trait level, or a cost tier's mean (code). */
export interface MetaRow {
  /** unit:<MetaTFT unit id> · trait:<trait id>_<level> · tier:<cost> */
  id: string;
  kind: 'unit' | 'trait' | 'tier';
  /** Azir · Riftbeast (7) · 3-cost units */
  name: string;
  /** the unit's or trait's own name (what keywords are matched against) */
  base: string;
  /** catalog ids it is about */
  about: string[];
  cost?: number;
  /** a trait level: 1, 2… and the units it needs */
  level?: number;
  need?: number;
  /** comps by final placement, 1st to 8th (units and traits) */
  places?: number[];
  /** comps it was in; a tier: the units averaged */
  games: number;
  /** the comps counted (what `pick` is a share of) */
  of: number;
  /** average placement */
  avg: number;
  /** top-4, win and pick rates (% of its comps; pick: % of all comps) */
  top4: number;
  win: number;
  pick: number;
  /** fewer games than code trusts: not passed on unless the designer adds it */
  few?: boolean;
  /** the designer's keywords that name it (a tier: those that name one of its units) */
  keywords: string[];
  /** MetaTFT's ids counted in it (a unit's forms) */
  ids?: string[];
}

/** what code read from MetaTFT for one run */
export interface MetaReport {
  patch: string;
  ranks: MetaRanks;
  /** Platinum+ · all ranks… */
  rankLabel: string;
  /** the patch versions read (18.7; or 19.1, 19.1b, 19.1c added together) and their comps */
  versions: { version: string; comps: number }[];
  /** ranked comps of the patch in the days read */
  comps: number;
  /** units: from this day (the window's first) to the patch's end, `days` counted back from the run */
  from: string;
  days: number;
  /** traits: the days asked (MetaTFT keeps about a week), their comps, and whether they were passed on */
  traits: { days: number; from: string; comps: number; used: boolean; why?: string };
  /** MetaTFT's set id (TFTSet18) */
  set: string | null;
  /** when MetaTFT last updated the numbers (ISO) */
  updated: string | null;
  rows: MetaRow[];
  requests: number;
  /** what code noticed on the way */
  notes: string[];
  /** why nothing could be passed on */
  failed?: string;
}

/** Something code or an agent can cite: a Reddit post or comment, or a web page a search returned. */
export interface SourceItem {
  /** R1… (the crawler's, shared by all agents) or W1… (one agent's own web search) */
  id: string;
  /** who the item is, across agents: reddit:t3_<post>, reddit:t1_<comment>, url:<address> */
  key: string;
  origin: 'crawler' | 'web';
  kind: 'post' | 'comment' | 'page';
  /** reddit/r/CompetitiveTFT, or the website's domain */
  site: string;
  url: string;
  /** the post's title (posts and their comments) or the page's title */
  title: string;
  author: string | null;
  flair: string | null;
  rank: RankBand | 'unknown';
  mode: Mode | 'unknown';
  /** YYYY-MM-DD (UTC) when code knows it */
  date: string | null;
  /** Reddit score (the archive reports 0–1 for some posts) */
  score: number | null;
  /** the text code checks quotes and numbers against */
  text: string;
  /** keywords the item itself contains */
  keywords: string[];
  /** keywords of the thread it sits in (comments) */
  threadKeywords?: string[];
  /** archive = the text came from the Reddit archive; search = the text the search engine returned */
  verified: 'archive' | 'search';
  /** inside the patch window (null = the date is unknown) */
  inWindow: boolean | null;
  /** the search query that found it (web items) */
  query?: string;
}

/** a qualitative agent's item after code's checks */
export interface QualFind {
  agent: CollectorId;
  /** which part it was read in: c0, c1… (the crawler's items, 40 at a time) or web (its own search results) */
  chunk: string;
  source: SourceItem;
  quote: string;
  /** where the quote sits in the source text (normalised), for the overlap check */
  span: [number, number] | null;
  tone: Tone;
  why: string;
}

export type Tone = 'complaint' | 'praise' | 'mixed' | 'neutral';

export type Metric = 'avg_place' | 'top4_rate' | 'win_rate' | 'pick_rate' | 'play_rate' | 'games' | 'other';
export const METRIC_LABEL: Record<Metric, string> = {
  avg_place: 'average placement',
  top4_rate: 'top-4 rate',
  win_rate: 'win rate',
  pick_rate: 'pick rate',
  play_rate: 'play rate',
  games: 'games',
  other: 'other',
};

/** a quantitative agent's statistic after code's checks */
export interface QuantFind {
  agent: CollectorId;
  chunk: string;
  source: SourceItem;
  subject: string;
  /** the subject's game-data id when code recognises it, else its name in lower case */
  subjectKey: string;
  metric: Metric;
  /** the metric as the source names it (for "other") */
  metricLabel: string;
  value: number;
  /** a rank band, 'all' or 'unknown' */
  rank: string;
  patch: string;
  quote: string;
}

/** who put an item in the evidence: the collectors, the crawler (crawler only), or the designer */
export type Finder = CollectorId | 'crawler' | 'designer';

/** player feedback both qualitative collectors found (or, crawler only, a post the crawler found) */
export interface CollectedFeedback {
  /** the source's key (stable across updates) */
  id: string;
  key: string;
  kind: SourceItem['kind'];
  site: string;
  url: string;
  title: string;
  author: string;
  rank: RankBand | 'unknown';
  mode: Mode | 'unknown';
  date: string;
  upvotes: number;
  /** the text passed on: the whole post or comment, or the part of a page both quotes cover */
  text: string;
  keywords: string[];
  /** unit and trait ids the text names */
  about: string[];
  tone: Tone | null;
  /** the collectors that found it, the crawler (crawler only), and the designer when they added it by hand */
  by: Finder[];
  quotes: Partial<Record<CollectorId, string>>;
  why: Partial<Record<CollectorId, string>>;
  /** the designer added it (from Not confirmed or the crawler's items) */
  added?: boolean;
}

/** a statistic both quantitative collectors found with values that agree */
export interface CollectedStat {
  /** stat:<subject>|<metric>|<rank>|<value> (stable across updates) */
  id: string;
  subject: string;
  /** how each collector named it, when the names differ ("Azir Blackthorn" / "Azir") */
  names: Partial<Record<CollectorId, string>>;
  /** same: one source row, one metric, one value · code: names code recognises as the same · referee: the Referee
   *  agent judged two names to be the same statistic · designer: added by hand · metatft: read by code from MetaTFT's
   *  data (no agent involved) */
  matchedBy: 'same' | 'code' | 'referee' | 'designer' | 'metatft';
  /** MetaTFT: the row it comes from (MetaRow.id) */
  meta?: string;
  /** what the number rests on, in words ("1,340,667 comps", "mean of 13 units") */
  sample?: string;
  /** the Referee's reason */
  why?: string;
  added?: boolean;
  subjectKey: string;
  about: string[];
  metric: Metric;
  metricLabel: string;
  rank: string;
  patch: string;
  /** the value passed on (the mean of the agreeing values, rounded as written) */
  value: number;
  values: Partial<Record<CollectorId, number>>;
  /** where it was read: a collector's page and quote, or MetaTFT's data (code) */
  sources: { agent: CollectorId | 'metatft'; url: string; site: string; title: string; quote: string; date: string | null }[];
}

/** what did not make it, with why (shown to the designer; passed on only if the designer adds it) */
export interface NotConfirmed {
  /** stable across updates */
  id: string;
  pair: Pair;
  why: 'one_agent' | 'conflict' | 'left_out';
  by: CollectorId[];
  /** what it is, in words */
  text: string;
  detail: string;
  url: string | null;
  site: string | null;
  date: string | null;
  /** what the designer can add: the feedback item, the statistic, or (values differ) one option per collector */
  feedback?: CollectedFeedback;
  stat?: CollectedStat;
  options?: CollectedStat[];
}

export interface SearchRecord {
  query: string;
  /** archive: a Reddit-only query, matched by code against the patch's posts in the Reddit archive (the web search
   *  engine returns no Reddit pages); otherwise a web search (Exa via OpenRouter) */
  via?: 'archive';
  hits: { url: string; title: string; site: string; kept: boolean; why?: string }[];
  /** comments read from the threads of the posts found (Reddit archive searches) */
  comments?: number;
  /** subreddits the archive was too busy to list for this search */
  missed?: string[];
  /** a Reddit search the archive did not answer the first time, run again after the others */
  retried?: boolean;
  usage: LlmUsage;
  error?: string;
}

export interface CollectorPart {
  agent: { name: string; model: string; reasoning: string | null };
  startedAt: string;
  finishedAt: string;
  queries: string[];
  searches: SearchRecord[];
  /** the agent's own web items it could cite (crawler items are in the crawl report) */
  web: SourceItem[];
  read: { crawler: number; web: number };
  /** parts read (40 items each) */
  chunks: number;
  finds: number;
  note: string;
  checks: Check[];
  calls: AgentCall[];
  usage: { calls: number; input: number; output: number; cost: number | null };
  failed?: string;
}

export interface CrawlReport {
  subreddits: { name: string; posts: number; matched: number; threads: number; comments: number; pages: number; failed?: string }[];
  /** every item the crawler kept (R1…, in the order it found them; the agents read the first ones) */
  items: SourceItem[];
  /** items left out because of the limit */
  cut: number;
  matchedPosts: number;
  comments: number;
  /** ids of the posts whose comment threads were read */
  threads: string[];
  requests: number;
  failures: string[];
  midPatch: { date: string; title: string }[];
}

export interface PairResult {
  pair: Pair;
  confirmed: number;
  oneAgent: number;
  conflicts: number;
  leftOut: number;
  /** statistics the Referee matched */
  refereed?: number;
}

/** the Referee's part of a run (statistics only) */
export interface RefereePart {
  agent: { name: string; model: string; reasoning: string | null };
  candidates: number;
  matched: number;
  note: string;
  calls: AgentCall[];
  usage: { calls: number; input: number; output: number; cost: number | null };
  failed?: string;
}

export interface CollectionRun {
  schema: 'balancebuddies.collection/0.1';
  promptVersion: string;
  settings: CollectSettings;
  window: CollectWindow;
  startedAt: string;
  finishedAt: string;
  crawl: CrawlReport | null;
  /** MetaTFT's statistics for the patch (null: that source was off) */
  metatft: MetaReport | null;
  agents: Partial<Record<CollectorId, CollectorPart>>;
  referee: RefereePart | null;
  pairs: Partial<Record<Pair, PairResult>>;
  feedback: CollectedFeedback[];
  stats: CollectedStat[];
  notConfirmed: NotConfirmed[];
  usage: { calls: number; input: number; output: number; cost: number | null; searches: number; archiveRequests: number };
}

/** what changed during a run, so the page can show results as they come */
export type CollectDelta =
  | { type: 'crawl'; items: SourceItem[] }
  | { type: 'crawlReport'; report: Omit<CrawlReport, 'items'> }
  | { type: 'metatft'; report: MetaReport }
  | { type: 'agent'; id: CollectorId; read: number; chunks: number; finds: number }
  | { type: 'pair'; pair: Pair; result: PairResult; feedback?: CollectedFeedback[]; stats?: CollectedStat[]; notConfirmed: NotConfirmed[]; done: boolean };

export type CollectEvent = {
  who: 'crawler' | 'metatft' | 'code' | 'referee' | CollectorId | Pair;
  state: 'start' | 'working' | 'searching' | 'thinking' | 'checking' | 'sent_back' | 'done' | 'failed' | 'waiting';
  text: string;
};
