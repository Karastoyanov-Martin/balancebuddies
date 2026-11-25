/* Display helpers for Task 3: strategies, stances, concerns and outcomes in plain words — no IDs from the code. */
import { allConditionsHold, describeLimit } from '../../negotiation/params';
import { SCENARIOS } from '../../negotiation/scenarios';
import { strategyOf, type Strategy } from '../../negotiation/template';
import type {
  CallLog,
  CandidateOutcome,
  ConcernStatus,
  NegEvent,
  NegotiationRecord,
  NegotiationSetup,
  ParamChange,
  ParamCondition,
  Severity,
  StanceLabel,
} from '../../negotiation/types';

export type Tone = 'good' | 'warn' | 'bad' | '';

/**
 * The negotiation strategies a designer picks from: how firmly each community holds its concerns. Its agent states
 * what each concern means in numbers at the start — a range, a target, or a red line (template.ts, roles.ts).
 */
export const STRATEGIES: { id: Strategy; name: string; tag: string; text: string }[] = [
  {
    id: 'flexible',
    name: 'Flexible limits',
    tag: 'Compromise first',
    text: 'Each community says what it wants and the least it can live with. The agents look for one change inside everyone’s range, as close to your priorities as they can get.',
  },
  {
    id: 'standing',
    name: 'Standing ground',
    tag: 'May compromise',
    text: 'Each community states the change it needs and argues for it. It can still accept an option that falls short, with conditions — only red lines are never crossed.',
  },
  {
    id: 'strict',
    name: 'Strict limits',
    tag: 'Red lines hold',
    text: 'Each community’s main concern is a red line. Any option that crosses one is blocked, so the result shows where communities clash instead of forcing a deal.',
  },
];

/** a strategy's name, from a strategy id or a record's scenario id */
export const strategyName = (id: string | null | undefined) => {
  const s = id ? (STRATEGIES.find((x) => x.id === id) ?? STRATEGIES.find((x) => x.id === strategyOf(id))) : null;
  return s?.name ?? (id ? 'Other setup' : 'Mixed strategies');
};

export const STANCE: Record<StanceLabel, { icon: string; word: string; tone: Tone }> = {
  endorse: { icon: '✓✓', word: 'Supports', tone: 'good' },
  accept: { icon: '✓', word: 'Accepts', tone: 'good' },
  conditional: { icon: '~', word: 'Accepts with conditions', tone: 'warn' },
  no_stake: { icon: '·', word: 'No stake', tone: '' },
  oppose: { icon: '✗', word: 'Opposes', tone: 'bad' },
  block: { icon: '⛔', word: 'Blocks (red line)', tone: 'bad' },
};

/** how a stance counts in the community view's filters */
export type StanceGroup = 'agreed' | 'compromised' | 'opposed' | 'no_stake';
export const groupOf = (s: StanceLabel): StanceGroup =>
  s === 'endorse' || s === 'accept' ? 'agreed' : s === 'conditional' ? 'compromised' : s === 'oppose' || s === 'block' ? 'opposed' : 'no_stake';

export const SEVERITY: Record<Severity, { word: string; tone: Tone }> = {
  red_line: { word: 'Red line', tone: 'bad' },
  major: { word: 'Important', tone: 'warn' },
  minor: { word: 'Minor', tone: '' },
};

export const CONCERN_STATUS: Record<ConcernStatus, { word: string; tone: Tone }> = {
  accepted: { word: 'Satisfied', tone: 'good' },
  addressed: { word: 'Addressed', tone: 'good' },
  open: { word: 'Still open', tone: 'warn' },
  unresolved: { word: 'Unresolved', tone: 'warn' },
  withdrawn: { word: 'Withdrawn', tone: '' },
  overruled: { word: 'Overruled', tone: 'bad' },
};

/** a signed percentage with a real minus sign */
export const pct = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(Math.round(v * 10) / 10)}%`;

/** a parameter's name without its explanation in brackets: "Riftbeast 7+ trait growth" */
export const paramName = (setup: NegotiationSetup, id: string) => (setup.params.find((p) => p.id === id)?.label ?? id).replace(/\s*\([^()]*\)\s*$/, '');

/** a change in words: "Riftbeast 7+ trait growth −7% · Riftbeast 10 trait growth −5%" */
export const changeText = (setup: NegotiationSetup, changes: ParamChange[]) =>
  changes.length ? changes.map((c) => `${paramName(setup, c.param)} ${pct(c.changePct)}`).join(' · ') : 'No change';

export const communityName = (setup: NegotiationSetup, id: string) => setup.communities.find((c) => c.id === id)?.name ?? id;

const names = (setup: NegotiationSetup, ids: string[]) => ids.map((i) => communityName(setup, i)).join(', ');

/** a concern's limit in short words, without the engine's boilerplate */
export function limitWords(setup: NegotiationSetup, conds: ParamCondition[] | null | undefined): string {
  if (!conds?.length) return 'No number attached: judged from the text.';
  let t = describeLimit(conds, setup.params).replace(/\s*An unchanged parameter counts as 0%\.?/g, '').replace(/\s*Other parameters are not part of this concern\.?/g, '');
  for (const p of setup.params) t = t.split(p.label).join(paramName(setup, p.id));
  return t.trim();
}

/** A short name for a concern an agent raised: its first clause, or its first words. */
export function shortTitle(text: string): string {
  const t = text.trim().replace(/\s+/g, ' ');
  const cut = t.search(/[.;:—]/);
  const first = cut > 12 && cut <= 72 ? t.slice(0, cut) : t;
  if (first.length <= 72) return first;
  let out = '';
  for (const w of first.split(' ')) {
    if (`${out} ${w}`.trim().length > 60) break;
    out = `${out} ${w}`.trim();
  }
  return `${out}…`;
}

export interface ConcernInfo {
  id: string;
  community: string;
  title: string;
  text: string;
  severity: Severity;
  limit: ParamCondition[] | null;
  /** at the end of the run */
  status: ConcernStatus | null;
  seeded: boolean;
  /** the limit came from the community's own agent at the start (the concern was in plain words) */
  stated: boolean;
}

const concernCache = new WeakMap<NegotiationRecord, Map<string, ConcernInfo>>();

/** Every concern of a run by ID, with a plain title (saved runs without titles get them from the strategy's setup). */
export function concerns(rec: NegotiationRecord): Map<string, ConcernInfo> {
  const hit = concernCache.get(rec);
  if (hit) return hit;
  const known = new Map<string, string>();
  for (const c of SCENARIOS[rec.scenarioId]?.setup.communities ?? []) for (const k of c.concerns) if (k.title) known.set(k.id, k.title);
  const m = new Map<string, ConcernInfo>();
  for (const c of rec.setup.communities)
    for (const k of c.concerns)
      m.set(k.id, { id: k.id, community: c.id, title: k.title ?? known.get(k.id) ?? shortTitle(k.text), text: k.text, severity: k.severity, limit: k.acceptIf ?? null, status: null, seeded: true, stated: false });
  for (const v of rec.views.concerns) {
    const before = m.get(v.id);
    m.set(v.id, { id: v.id, community: v.community, title: before?.title ?? shortTitle(v.text), text: v.text, severity: v.severity, limit: v.limit, status: v.status, seeded: v.seeded, stated: !!before && !before.limit && !!v.limit });
  }
  concernCache.set(rec, m);
  return m;
}

export const concernTitle = (rec: NegotiationRecord, id: string) => concerns(rec).get(id)?.title ?? id;

/**
 * communities with no stake in an option whose own concerns it leaves unmet (they do not count towards an agreement);
 * records saved before the engine computed it are worked out from their final concerns the same way
 */
export const noStakeOpenOf = (rec: NegotiationRecord, o: CandidateOutcome): string[] =>
  o.noStakeOpen ??
  o.noStake.filter((cid) => rec.views.concerns.some((k) => k.community === cid && k.status !== 'withdrawn' && !(k.limit ? allConditionsHold(o.changes, k.limit) : k.status === 'accepted')));

/** options every community accepts or has no stake in with its own concerns met (none opposes, sets conditions or is missing) */
export const agreedOptions = (rec: NegotiationRecord) =>
  rec.views.outcomes.filter((o) => !o.hard.length && !o.opposing.length && !o.conditional.length && !o.missing.length && !noStakeOpenOf(rec, o).length);

/** options all communities accept, but some only by having no stake while their own concern is still open */
const openNoStakeOptions = (rec: NegotiationRecord) =>
  rec.views.outcomes.filter((o) => !o.hard.length && !o.opposing.length && !o.conditional.length && !o.missing.length && noStakeOpenOf(rec, o).length);

/** "All 3 communities accept option B" or "Option D agreed: Competitive and Beginners accept, Casual has no stake" */
function agreedTitle(rec: NegotiationRecord, agreed: CandidateOutcome[]): string {
  const n = rec.setup.communities.length;
  const label = agreed.length > 1 ? `${agreed.length} options` : `option ${agreed[0]?.label ?? ''}`;
  if (agreed.every((o) => o.accepting.length === n)) return `All ${n} communities accept ${label}`;
  if (agreed.length > 1) return `${agreed.length} options agreed; some communities have no stake in them`;
  const o = agreed[0];
  return `Option ${o.label} agreed: ${names(rec.setup, o.accepting)} ${o.accepting.length === 1 ? 'accepts' : 'accept'}, ${names(rec.setup, o.noStake)} ${o.noStake.length === 1 ? 'has' : 'have'} no stake`;
}

/**
 * final options, the best supported first — by the communities' answers, never by summing weights: an option a
 * community blocks comes after the others, then agreed options first, then fewer objections, fewer conditions, more
 * acceptances; options that break a hard limit last. Weights only order options every community accepts (the one
 * closest to what the communities ideally want, weighted by the designer's priorities, first).
 */
export const orderedOutcomes = (rec: NegotiationRecord): CandidateOutcome[] => {
  const agreed = new Set(agreedOptions(rec).map((o) => o.label));
  const blocked = (o: CandidateOutcome) => (o.opposing.some((c) => o.stances[c]?.stance === 'block') ? 1 : 0);
  return [...rec.views.outcomes].sort(
    (a, b) =>
      (a.hard.length ? 1 : 0) - (b.hard.length ? 1 : 0) ||
      blocked(a) - blocked(b) ||
      (agreed.has(b.label) ? 1 : 0) - (agreed.has(a.label) ? 1 : 0) ||
      a.opposing.length - b.opposing.length ||
      a.conditional.length - b.conditional.length ||
      b.accepting.length - a.accepting.length ||
      (b.fit ?? -1) - (a.fit ?? -1) ||
      a.label.localeCompare(b.label),
  );
};

/** the agreed option the chair named as closest to the designer's priorities, when more than one is agreed */
export const closestAgreed = (rec: NegotiationRecord): string | null => {
  const agreed = agreedOptions(rec);
  return agreed.length > 1 ? orderedOutcomes(rec).find((o) => agreed.includes(o))!.label : null;
};

/** "3 of 5 accept · Competitive with conditions · Riftbeast enjoyers block (red line)" */
export function supportLine(rec: NegotiationRecord, o: CandidateOutcome): string {
  const s = rec.setup;
  const n = s.communities.length;
  if (o.accepting.length === n) return 'Every community accepts';
  const parts: string[] = [];
  if (o.accepting.length) parts.push(`${o.accepting.length} of ${n} accept`);
  if (o.conditional.length) parts.push(`${names(s, o.conditional)} with conditions`);
  const open = noStakeOpenOf(rec, o);
  const settled = o.noStake.filter((c) => !open.includes(c));
  if (settled.length) parts.push(`${names(s, settled)} no stake`);
  if (open.length) parts.push(`${names(s, open)} no stake, but ${open.length === 1 ? 'its concern is' : 'their concerns are'} still open`);
  const blocks = o.opposing.filter((c) => o.stances[c]?.stance === 'block');
  const opposes = o.opposing.filter((c) => !blocks.includes(c));
  if (opposes.length) parts.push(`${names(s, opposes)} ${opposes.length === 1 ? 'opposes' : 'oppose'}`);
  if (blocks.length) parts.push(`${names(s, blocks)} ${blocks.length === 1 ? 'blocks' : 'block'} (red line)`);
  if (o.missing.length) parts.push(`${o.missing.length} did not answer`);
  return parts.join(' · ');
}

export interface Outcome {
  tone: 'good' | 'warn' | 'bad';
  /** for counts: "agreed", "no agreement", … */
  word: string;
  title: string;
  detail: string;
}

/** How a run ended, as the designer reads it first. */
export function outcomeOf(rec: NegotiationRecord): Outcome {
  const v = rec.views;
  const s = v.stop;
  const agreed = agreedOptions(rec);
  const best = orderedOutcomes(rec).find((o) => !o.hard.length);
  const closest = best ? `Closest to agreement: option ${best.label}, ${changeText(rec.setup, best.changes)} (${supportLine(rec, best)}).` : '';
  switch (s.reason) {
    case 'consensus': {
      if (!agreed.length) {
        // saved before a community with no stake had to have its own concerns met: the run stopped too early
        const o = openNoStakeOptions(rec)[0];
        const open = o ? noStakeOpenOf(rec, o) : [];
        return {
          tone: 'warn',
          word: 'no agreement',
          title: `Not agreed: ${names(rec.setup, open) || 'a community'} had no stake in option ${o?.label ?? ''}, but ${open.length > 1 ? 'their concerns are' : 'its concern is'} still open`,
          detail: o
            ? `Option ${o.label}, ${changeText(rec.setup, o.changes)}: ${supportLine(rec, o)}. This run stopped here as an agreement; a community with no stake now counts only when its own concerns are met, so new runs keep negotiating.`
            : '',
        };
      }
      return {
        tone: 'good',
        word: 'agreed',
        title: agreedTitle(rec, agreed),
        detail: agreed.length > 1 ? `Agreed in round ${s.rounds}. They are listed with the one closest to your priorities first; the choice is yours.` : `Agreed in round ${s.rounds}.`,
      };
    }
    case 'deadlock': {
      const blockers = [...new Set(v.outcomes.flatMap((o) => o.opposing.filter((c) => o.stances[c]?.stance === 'block')))];
      return {
        tone: 'bad',
        word: 'deadlock',
        title: 'Deadlock: every option crosses a red line',
        detail: `${blockers.length ? `Red lines held by ${names(rec.setup, blockers)}. ` : ''}The drafter tried one compromise package before the negotiation stopped.`,
      };
    }
    case 'stable':
      return { tone: 'warn', word: 'no agreement', title: 'No agreement: positions stopped moving', detail: closest };
    case 'cap':
      return { tone: 'warn', word: 'no agreement', title: `No agreement after ${s.rounds} rounds`, detail: closest };
    case 'no_valid_candidate':
      return { tone: 'bad', word: 'no valid option', title: 'No option stayed within your hard limits', detail: '' };
    case 'budget':
      return { tone: 'warn', word: 'stopped', title: 'Stopped: the run used its token budget', detail: closest };
    default:
      return { tone: 'bad', word: 'unfinished', title: 'The negotiation did not finish', detail: s.detail };
  }
}

/** why a run stopped, in one plain sentence */
export function stopWords(rec: NegotiationRecord): string {
  const s = rec.views.stop;
  switch (s.reason) {
    case 'consensus': {
      const agreed = agreedOptions(rec);
      if (!agreed.length) return 'Stopped as an agreement, but a community with no stake still had an open concern (a rule that no longer stops a run).';
      const which = agreed.map((o) => `option ${o.label}`).join(' and ');
      return agreed.every((o) => !o.noStake.length) ? `Every community accepts ${which}.` : `Every community accepts ${which} or has no stake in it with its own concerns met.`;
    }
    case 'deadlock':
      return 'Every option crosses at least one community’s red line, even after a compromise attempt.';
    case 'stable':
      return 'A whole round changed nothing: no stance, option or concern moved.';
    case 'cap':
      return `The round limit (${rec.setup.protocol.maxRounds}) was reached.`;
    case 'no_valid_candidate':
      return 'No option stayed within your hard limits.';
    case 'budget':
      return 'The run used its token budget.';
    default:
      return s.detail;
  }
}

/** "8 agreed · 2 no agreement" */
export function tally(recs: NegotiationRecord[]): string {
  const c = new Map<string, number>();
  for (const r of recs) {
    const w = outcomeOf(r).word;
    c.set(w, (c.get(w) ?? 0) + 1);
  }
  return [...c].map(([w, k]) => `${k} ${w}`).join(' · ');
}

/** "Every community said it can live with Riftbeast 7+ trait growth between −7% and −6%." (null: no such range) */
export function rangeLine(rec: NegotiationRecord): string | null {
  const z = rec.views.zone;
  if (!z?.feasible || !z.best?.length) return null;
  const params = new Set(z.best.map((c) => c.param));
  const parts = z.ranges
    .filter((r) => params.has(r.param))
    .map((r) => (r.min === r.max ? `${paramName(rec.setup, r.param)} at ${pct(r.min)}` : `${paramName(rec.setup, r.param)} between ${pct(r.min)} and ${pct(r.max)}`));
  return parts.length ? `Every community said it can live with ${parts.join('; ')}.` : null;
}

/** the rounds of a run, 0 = each community's first take */
export const roundsOf = (rec: NegotiationRecord) => [...new Set(rec.events.map((e) => e.round))].sort((a, b) => a - b);
export const roundName = (r: number) => (r === 0 ? 'Start' : `Round ${r}`);

/** the option's changes as they stood in a round */
export function changesAt(rec: NegotiationRecord, label: string, round: number): ParamChange[] {
  let found: ParamChange[] = [];
  for (const e of rec.events) if (e.type === 'candidate' && e.data.label === label && e.round <= round) found = e.data.changes;
  return found;
}

/** what a running negotiation is doing, from its latest event */
export function doingText(e: NegEvent): string {
  switch (e.type) {
    case 'assessment':
    case 'concern_raised':
    case 'concern_limit':
    case 'idea':
      return 'Each community is looking at the issue on its own…';
    case 'caucus':
    case 'agenda':
      return 'The drafter is writing the first options…';
    case 'candidate':
    case 'limit_check':
    case 'stance':
    case 'concern_status':
    case 'suggested_edit':
    case 'trade_offer':
      return `Round ${e.round}: the communities are judging the options…`;
    case 'round_end':
    case 'protected':
      return `The drafter is revising the options for round ${e.round + 1}…`;
    case 'flag':
      return `Round ${e.round}: the chair is checking the answers…`;
    case 'stop':
    case 'effect':
      return 'The rapporteur is writing the summary…';
    case 'summary':
      return 'Finishing…';
    default:
      return 'Working…';
  }
}

/** a model call in plain words: "judging the options · correction after a fact check" */
export function callWord(c: CallLog): string {
  const role: Record<string, string> = { round0: 'first take on the issue', critique: 'judging the options', drafter: 'writing the options', rapporteur: 'writing the summary', checker: 'fact check' };
  const kind = c.kind === 'correction' ? ' · correction after a fact check' : c.kind === 'redo' ? ' · asked again' : '';
  return `${role[c.role] ?? c.role}${kind}${c.attempt > 1 ? ` · attempt ${c.attempt}` : ''}`;
}

export const money = (x: number | null | undefined) => (x == null ? '–' : `$${x.toFixed(x < 0.1 ? 3 : 2)}`);

export function duration(a: string | number, b: string | number): string {
  const s = Math.max(0, Math.round((new Date(b).getTime() - new Date(a).getTime()) / 1000));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`;
}

export const clock = (t: number) => new Date(t).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
export const dayClock = (t: number) => new Date(t).toLocaleString([], { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });

export const weightPct = (rec: NegotiationRecord, id: string) => `${Math.round((rec.views.weights[id] ?? 0) * 100)}%`;

/**
 * each community's agent colour, in the order Task 2 lists them — never green, amber or red, which mean answers
 * (accepts, with conditions, against)
 */
export const AGENT_COLORS = ['#3b6fd8', '#7b4fd6', '#c2418f', '#1a8fb0', '#8d5a3b', '#4a50c2', '#5d6778', '#b0559f'];
export const agentColor = (setup: NegotiationSetup, id: string) => AGENT_COLORS[Math.max(0, setup.communities.findIndex((c) => c.id === id)) % AGENT_COLORS.length];

/** a community's share of the designer's weight (Task 2), 0–1: drawn as a width, never added up into support */
export const weightOf = (rec: NegotiationRecord, id: string) => {
  const total = rec.setup.communities.reduce((a, c) => a + (rec.views.weights[c.id] ?? 0), 0) || 1;
  return (rec.views.weights[id] ?? 0) / total;
};

/** the communities, heaviest first (the designer's weights from Task 2); ties keep Task 2's order */
export const byWeight = (rec: NegotiationRecord) =>
  rec.setup.communities.map((c, i) => ({ c, i })).sort((a, b) => (rec.views.weights[b.c.id] ?? 0) - (rec.views.weights[a.c.id] ?? 0) || a.i - b.i).map((x) => x.c);

/**
 * Options the communities answered exactly alike (each community the same stance on both) whose order the fit decided:
 * the first of each such group, when its fit is higher than the next one's. Shown as "Closest to your priorities".
 */
export function closestAmongEquals(rec: NegotiationRecord): Set<string> {
  const outs = orderedOutcomes(rec);
  // accepts and supports count as the same answer here
  const group = (st: StanceLabel | undefined) => (st === 'endorse' ? 'accept' : st ?? '-');
  const sig = (o: CandidateOutcome) => rec.setup.communities.map((c) => group(o.stances[c.id]?.stance)).join('|') + (noStakeOpenOf(rec, o).length ? '|open' : '');
  const firsts = new Set<string>();
  const seen = new Set<string>();
  for (const o of outs) {
    const k = sig(o);
    if (seen.has(k)) continue;
    seen.add(k);
    const next = outs.find((x) => x !== o && sig(x) === k);
    if (next && o.fit != null && (next.fit == null || o.fit > next.fit)) firsts.add(o.label);
  }
  return firsts;
}

const markCache = new WeakMap<NegotiationSetup, Map<string, string>>();
/** a one- or two-letter mark per community for its agent icon ("Competitive / high-rank" → CH), unique in the setup */
export function agentMarks(setup: NegotiationSetup): Map<string, string> {
  const hit = markCache.get(setup);
  if (hit) return hit;
  const m = marksFor(setup.communities);
  markCache.set(setup, m);
  return m;
}

/** the same marks for any list of communities (Task 2's persona cards use it, so an agent looks the same in Tasks 2 and 3) */
export function marksFor(communities: { id: string; name: string }[]): Map<string, string> {
  const m = new Map<string, string>();
  const used = new Set<string>();
  for (const c of communities) {
    const words = c.name.replace(/\([^)]*\)/g, ' ').split(/[\s/–—-]+/).filter((w) => /[\p{L}\p{N}]/u.test(w));
    const letters = (words.length > 1 ? [words[0][0], words[1][0]] : [(words[0] ?? c.id)[0], (words[0] ?? c.id)[1] ?? '']).join('');
    let mark = words.length > 1 ? letters.toUpperCase() : letters.charAt(0).toUpperCase() + letters.slice(1).toLowerCase();
    for (let i = 2; used.has(mark); i++) mark = `${mark.charAt(0)}${i}`;
    used.add(mark);
    m.set(c.id, mark);
  }
  return m;
}
