/*
 * Core Task 1 · collecting evidence: the designer's settings, their defaults, and a check that makes whatever the
 * page or a saved project sends safe to run (sizes, known values).
 */
import { REASONING_EFFORTS, type ReasoningEffort } from '../../negotiation/llm';
import { cleanSubreddit } from './crawl';
import { calendarDates, DEFAULT_PATCH, DEFAULT_SKIP_DAYS, normPatch } from './patch';
import { COLLECTORS, type AgentSetting, type CollectMode, type CollectorId, type CollectSettings, type MetaRanks } from './types';

/** two different model families by default, so the two collectors of a pair do not share the same blind spots */
export const DEFAULT_MODEL_A = 'openai/gpt-6-luna';
export const DEFAULT_MODEL_B = 'anthropic/claude-haiku-5.5';

/** models offered first on the page (all take structured outputs; prices per million tokens, Dec 2026) */
export const SUGGESTED_MODELS: { id: string; label: string; note: string }[] = [
  { id: 'openai/gpt-6-luna', label: 'GPT-6 Luna', note: '$0.10 / $0.50 · the prototype’s other agents' },
  { id: 'anthropic/claude-haiku-5.5', label: 'Claude Haiku 5.5', note: '$0.10 / $0.50 · another model family' },
  { id: 'qwen/qwen4-35b-a3b', label: 'Qwen 4 35B', note: '$0.02 / $0.14 · cheapest' },
  { id: 'deepseek/deepseek-v4.1-flash-1017', label: 'DeepSeek V4.1 Flash', note: '$0.002 / $0.33' },
  { id: 'google/gemini-4-hydrogen', label: 'Gemini 4 Hydrogen', note: '$1.50 / $7.50' },
  { id: 'openai/gpt-6.1-terra', label: 'GPT-6.1 Terra', note: '$1 / $5 · stronger' },
];

export const DEFAULT_SITES = ['reddit.com', 'metatft.com', 'tactics.tools', 'metabot.gg', 'lolchess.gg', 'op.gg', 'mobalytics.gg', 'blitz.gg'];
export const DEFAULT_SUBREDDITS = ['CompetitiveTFT', 'TeamfightTactics'];
export const DEFAULT_KEYWORDS = ['Riftbeast', 'Elder Dragon', 'Azir', 'Sentinel', 'Brambleback', "Kha'Zix", 'Mama Beak'];
export const COLLECT_REASONING: ReasoningEffort[] = ['none', 'low', 'medium', 'high'];
export const MODES: { id: CollectMode; label: string; text: string }[] = [
  { id: 'crawler+agents', label: 'Crawler + agents', text: 'The crawler reads the subreddits; each agent reads what it found and runs its own searches (Reddit through the archive, and the web).' },
  { id: 'agents', label: 'Agents only', text: 'No crawler: each agent finds everything with its own searches — Reddit through the archive (the posts and comments its queries match), statistics and articles on the web.' },
  { id: 'crawler', label: 'Crawler only', text: 'No model and no key: the keyword-matching posts and comments themselves (and MetaTFT’s numbers, if that source is on).' },
];

export function defaultSettings(): CollectSettings {
  const d = calendarDates(DEFAULT_PATCH)!;
  const a: AgentSetting = { model: DEFAULT_MODEL_A, reasoning: 'low' };
  const b: AgentSetting = { model: DEFAULT_MODEL_B, reasoning: 'low' };
  return {
    patch: DEFAULT_PATCH,
    start: d.start,
    end: d.end,
    datesHow: 'calendar',
    skipDays: DEFAULT_SKIP_DAYS,
    keywords: [...DEFAULT_KEYWORDS],
    subreddits: [...DEFAULT_SUBREDDITS],
    sitesOnly: false,
    sites: [...DEFAULT_SITES],
    mode: 'crawler+agents',
    agents: { quantA: { ...a }, quantB: { ...b }, qualA: { ...a }, qualB: { ...b } },
    referee: { model: DEFAULT_MODEL_A, reasoning: 'low' },
    refereeOn: true,
    searches: 3,
    metatft: true,
    metaRanks: 'platinum',
  };
}

const text = (x: unknown, max: number) => (typeof x === 'string' ? x.trim().slice(0, max) : '');
const list = (x: unknown, max: number, each: number) => (Array.isArray(x) ? [...new Set(x.map((v) => text(v, each)).filter(Boolean))].slice(0, max) : []);
const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);
const domain = (s: string) => s.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '');

/** Whatever arrives (page, saved project, request) → settings code can run; unknown values fall back to the defaults. */
export function readSettings(raw: unknown): CollectSettings {
  const d = defaultSettings();
  const r = (raw ?? {}) as Record<string, unknown>;
  const patch = normPatch(text(r.patch, 20)) ?? d.patch;
  const cal = calendarDates(patch);
  const start = isDate(text(r.start, 10)) ? text(r.start, 10) : cal?.start || d.start;
  const end = isDate(text(r.end, 10)) ? text(r.end, 10) : cal?.end || d.end;
  const agentsRaw = (r.agents ?? {}) as Record<string, unknown>;
  const agentOf = (raw: unknown, fallback: AgentSetting): AgentSetting => {
    const x = (raw ?? {}) as Record<string, unknown>;
    const model = text(x.model, 120);
    return {
      model: /^[a-z0-9._-]+\/[a-z0-9._:-]+$/i.test(model) ? model : fallback.model,
      reasoning: REASONING_EFFORTS.includes(x.reasoning as ReasoningEffort) ? (x.reasoning as ReasoningEffort) : fallback.reasoning,
    };
  };
  const agents = {} as Record<CollectorId, AgentSetting>;
  for (const id of COLLECTORS) agents[id] = agentOf(agentsRaw[id], d.agents[id]);
  const mode = (['crawler+agents', 'agents', 'crawler'] as CollectMode[]).includes(r.mode as CollectMode) ? (r.mode as CollectMode) : d.mode;
  const how = ['calendar', 'estimate', 'reddit', 'designer'].includes(r.datesHow as string) ? (r.datesHow as CollectSettings['datesHow']) : 'designer';
  return {
    patch,
    start,
    end,
    datesHow: how,
    skipDays: Math.max(0, Math.min(14, Math.round(Number(r.skipDays ?? d.skipDays)) || 0)),
    keywords: Array.isArray(r.keywords) ? list(r.keywords, 20, 40) : d.keywords,
    subreddits: Array.isArray(r.subreddits) ? list(r.subreddits, 6, 40).map(cleanSubreddit).filter(Boolean) : d.subreddits,
    sitesOnly: typeof r.sitesOnly === 'boolean' ? r.sitesOnly : d.sitesOnly,
    sites: Array.isArray(r.sites) ? list(r.sites, 15, 80).map(domain).filter((x) => /^[a-z0-9.-]+\.[a-z]{2,}$/.test(x)) : d.sites,
    mode,
    agents,
    referee: agentOf(r.referee, d.referee),
    refereeOn: typeof r.refereeOn === 'boolean' ? r.refereeOn : d.refereeOn,
    searches: Math.max(0, Math.min(5, Math.round(Number(r.searches ?? d.searches)) || 0)),
    metatft: typeof r.metatft === 'boolean' ? r.metatft : d.metatft,
    metaRanks: (['all', 'platinum', 'diamond', 'master'] as MetaRanks[]).includes(r.metaRanks as MetaRanks) ? (r.metaRanks as MetaRanks) : d.metaRanks,
  };
}

/** what a run will cost at most, roughly (searches $0.007 each with Exa, plus tokens) — for the page */
export function costHint(s: CollectSettings): string {
  if (s.mode === 'crawler') return 'free';
  // web searches cost about $0.008 each; Reddit searches run on the archive and are free (mostly the feedback
  // collectors'), so about 2½ of every 4 agents' searches are paid
  const searches = Math.round(s.searches * 2.5);
  const effort = { none: 1, minimal: 1, low: 1, medium: 2, high: 4 } as Record<string, number>;
  const tokens = Math.max(...Object.values(s.agents).map((a) => effort[a.reasoning] ?? 1));
  const low = searches * 0.008 + 0.02 * tokens;
  const high = searches * 0.008 + 0.12 * tokens;
  return `about $${low.toFixed(2)}–${high.toFixed(2)}`;
}
