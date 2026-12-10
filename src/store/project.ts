/*
 * Single project store (zustand). Persisted to localStorage so a designer can close the
 * tab and continue later — fully offline. "Shared memory" is the `memory` log: every
 * decision across tasks is appended there so later tasks (and later iterations) can
 * compare expectations with outcomes.
 */
import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import type { Community, IssueCandidate } from '../agents/analysis';
import type { SetupCheck } from '../agents/setup/assistant';
import type { InvestigationRun } from '../agents/investigate/run';
import { defaultSettings, readSettings } from '../agents/collect/settings';
import type { CollectionRun, CollectorId, CollectorPart, CollectSettings, CrawlReport, RefereePart, SourceItem } from '../agents/collect/types';
import { DEFAULT_FORMAT, type NegotiationBrief, type NegotiationFormat, type Priority } from '../agents/brief';
import { alignToBaseline, baselineData } from '../data';
import type { FeedbackPost } from '../mock/feedback';
import type { BatchSummary } from '../sim/batch';
import type { Change } from '../sim/patch';
import type { GameData, Placement, SimRules } from '../sim/types';

export type StepId = 'home' | 't1' | 't2' | 't3' | 't4';

export interface Source {
  id: string;
  name: string;
  kind: 'upload' | 'crawl' | 'sample';
  type: 'stats' | 'feedback' | 'other';
  size: number;
  addedAt: string;
  text?: string; // csv text for stats
  posts?: FeedbackPost[];
  note?: string;
}

export interface MemoryEntry {
  id: string;
  at: string;
  task: 'T1' | 'T2' | 'T3' | 'T4';
  title: string;
  detail?: string;
}

export interface TestRecord {
  id: string;
  at: string;
  label: string;
  runs: number;
  scenario: string;
  baseline: BatchSummary;
  proposed: BatchSummary;
  changes: Change[];
  expected: { min: number; max: number } | null;
  /** first seed used; fights used seeds seedStart … seedStart+runs-1 on BOTH sides (older records: 1) */
  seedStart?: number;
}

export interface Decision {
  id: string;
  at: string;
  testId: string | null;
  choice: 'keep' | 'investigate' | 'reopen';
  note: string;
}

/** The Persona Creator's last run for the selected issue (Task 2), for the page: who suggested the communities, from what, and what code checked. */
export interface SetupRunMeta {
  issueId: string;
  origin: 'agent' | 'rule-based';
  /** e.g. "GPT-6 Luna via OpenRouter" or "Rule-based Persona Creator" */
  agents: string;
  model: string;
  reasoning: string | null;
  at: string;
  cost: number | null;
  calls: number;
  /** how long the run took (live runs) */
  seconds?: number;
  /** where the dev server saved the run (live runs) */
  file: string | null;
  posts: number;
  stats: number;
  left: { postsOffIssue: number; postsShortOrDuplicate: number; rowsOffIssue: number; tablesUnread: string[] };
  /** names of the issue's units and traits the evidence had to name */
  names: string[];
  checks: SetupCheck[];
  note: string;
  /** why the rule-based Persona Creator was used (no dev server, no key, the designer's choice) */
  why?: string;
}

type Part<K extends 'quant' | 'qual' | 'synth'> = Omit<InvestigationRun[K], 'calls'>;
/**
 * The Task 1 agents' last investigation, for the page (the run record without its prompts and answers, which the dev
 * server saves under runs/analysis/): the two analysts' checked reports and the synthesis.
 */
export type InvestigationView = Omit<InvestigationRun, 'quant' | 'qual' | 'synth'> & {
  quant: Part<'quant'>;
  qual: Part<'qual'>;
  synth: Part<'synth'>;
  /** the analysis run (analysisRun) it belongs to */
  run: number;
  origin: 'agent' | 'rule-based';
  /** e.g. "GPT-6 Luna via OpenRouter" or "Rule-based Task 1 agents" */
  agents: string;
  /** where the dev server saved the full record (live runs) */
  file: string | null;
  /** why the rule-based agents were used (no dev server, no key, the demo, the designer's choice) */
  why?: string;
};

/**
 * Task 1's last evidence collection, for the page: the run record without its prompts and answers (the dev server
 * saves those under runs/collect/), plus where it ran. It fills while the run goes on (state 'running'): the
 * crawler's items as it finds them, and each pair's cross-check after every part the collectors read.
 */
export type CollectionView = Omit<CollectionRun, 'agents' | 'crawl' | 'referee'> & {
  agents: Partial<Record<CollectorId, Omit<CollectorPart, 'calls' | 'web'> & { web: number }>>;
  crawl: (Omit<CrawlReport, 'items'> & { items: number }) | null;
  /** the crawler's items in the order it found them (text trimmed), for the Crawler tab and adding by hand */
  crawlItems: SourceItem[];
  referee: Omit<RefereePart, 'calls'> | null;
  /** the dev server or this browser */
  where: 'server' | 'browser';
  /** live agents, the rule-based test collectors, or the crawler alone */
  origin: 'agents' | 'test' | 'crawler';
  /** where the dev server saved the full record */
  file: string | null;
  /** still running (what was found so far), or stopped / failed before the end (what was found until then) */
  state?: 'running' | 'stopped' | 'failed';
};

export interface Proposal {
  id: string;
  title: string;
  origin: 'placeholder' | 'designer' | 'negotiation';
  rationale: string;
  expected?: { min: number; max: number };
}

interface State {
  step: StepId;
  sources: Source[];
  /** Task 1 step 1: the designer's collection settings, the last collection and the items the designer removed */
  collectSettings: CollectSettings;
  collection: CollectionView | null;
  collectRemoved: string[];
  /** what the designer added by hand: not-confirmed ids, and crawl:<key> for the crawler's items */
  collectAdded: string[];
  /** where the two collectors' values differ: whose value the designer adds */
  collectChoice: Record<string, CollectorId>;
  t1Stage: 'collect' | 'analyze' | 'review';
  analysisRun: number; // increments each time agents run
  investigation: InvestigationView | null;
  notes: string[];
  reportVersion: number;
  issues: IssueCandidate[];
  dismissed: string[];
  selectedIssueId: string | null;

  communities: Community[];
  setupRun: SetupRunMeta | null;
  priorities: Priority[];
  limits: string[];
  format: NegotiationFormat;
  brief: NegotiationBrief | null;
  briefApproved: boolean;
  t2Stage: 'perspectives' | 'priorities' | 'brief';

  proposal: Proposal | null;
  working: GameData;
  placements: Placement[];
  scenarioName: string;
  rules: Partial<SimRules>;
  tests: TestRecord[];
  decisions: Decision[];

  memory: MemoryEntry[];
  memoryOpen: boolean;
}

interface Actions {
  set: (p: Partial<State>) => void;
  go: (s: StepId) => void;
  remember: (task: MemoryEntry['task'], title: string, detail?: string) => void;
  resetAll: () => void;
  setWorking: (fn: (d: GameData) => void) => void;
  resetWorking: () => void;
}

export const uid = () => Math.random().toString(36).slice(2, 10);

const initial = (): State => ({
  step: 'home',
  sources: [],
  collectSettings: defaultSettings(),
  collection: null,
  collectRemoved: [],
  collectAdded: [],
  collectChoice: {},
  t1Stage: 'collect',
  analysisRun: 0,
  investigation: null,
  notes: [],
  reportVersion: 0,
  issues: [],
  dismissed: [],
  selectedIssueId: null,
  communities: [],
  setupRun: null,
  priorities: [
    { id: 'p1', text: 'Reduce the dominance of the top composition in high-rank lobbies' },
    { id: 'p2', text: 'Keep at least three viable compositions across all ranks' },
    { id: 'p3', text: 'Protect beginner accessibility (comps copied from guides should stay playable)' },
  ],
  limits: ['Keep every numeric change within ±10%', 'No new mechanics this patch', 'Do not change Elder Dragon base stats'],
  format: DEFAULT_FORMAT,
  brief: null,
  briefApproved: false,
  t2Stage: 'perspectives',
  proposal: null,
  working: baselineData(),
  placements: [],
  scenarioName: '',
  rules: {},
  tests: [],
  decisions: [],
  memory: [],
  memoryOpen: false,
});

/**
 * Upgrade data saved by older builds: the saved working data is re-shaped to the current
 * baseline (new stats such as AP appear, removed trait fields disappear) while the
 * designer's edited numbers are kept.
 */
export function migrateProject(persisted: unknown, _from?: number): State {
  void _from;
  const st = (persisted ?? {}) as State;
  if (st.working) st.working = alignToBaseline(st.working);
  if (st.collectSettings) st.collectSettings = readSettings(st.collectSettings);
  if (st.collection) {
    // older builds kept no crawler items, no Referee and no MetaTFT; a run the page was closed during ended there
    const c = st.collection as Partial<CollectionView> & CollectionView;
    st.collection = { ...c, crawlItems: c.crawlItems ?? [], referee: c.referee ?? null, metatft: c.metatft ?? null, notConfirmed: c.notConfirmed ?? [], ...(c.state === 'running' ? { state: 'stopped' as const } : {}) };
  }
  return st;
}

export const useProject = create<State & Actions>()(
  persist(
    (set) => ({
      ...initial(),
      set: (p) => set(p),
      go: (step) => set({ step }),
      remember: (task, title, detail) =>
        set((s) => ({ memory: [...s.memory, { id: uid(), at: new Date().toISOString(), task, title, detail }] })),
      resetAll: () => set({ ...initial() }),
      setWorking: (fn) =>
        set((s) => {
          const next = JSON.parse(JSON.stringify(s.working)) as GameData;
          fn(next);
          return { working: next };
        }),
      resetWorking: () => set({ working: baselineData() }),
    }),
    {
      name: 'balancebuddies-prototype-v1',
      storage: createJSONStorage(() => {
        try {
          const k = '__bb_probe__';
          localStorage.setItem(k, '1');
          localStorage.removeItem(k);
          // a full storage must not break the page: the state stays in memory, the last save stays on disk
          let warned = false;
          return {
            getItem: (k: string) => localStorage.getItem(k),
            removeItem: (k: string) => localStorage.removeItem(k),
            setItem: (k: string, v: string) => {
              try {
                localStorage.setItem(k, v);
              } catch (e) {
                if (!warned) console.warn('BalanceBuddies: the browser storage is full; recent changes are kept only until the page closes.', e);
                warned = true;
              }
            },
          };
        } catch {
          // private mode / blocked storage: fall back to memory only
          const mem = new Map<string, string>();
          return { getItem: (k) => mem.get(k) ?? null, setItem: (k, v) => void mem.set(k, v), removeItem: (k) => void mem.delete(k) };
        }
      }),
      partialize: (s) => {
        const { memoryOpen: _m, ...rest } = s;
        void _m;
        return rest;
      },
      version: 3,
      migrate: (persisted, from) => migrateProject(persisted, from),
      // runs on every load, so data saved before a baseline update always matches the current shape
      merge: (persisted, current) => ({ ...current, ...migrateProject(persisted) }),
    },
  ),
);
