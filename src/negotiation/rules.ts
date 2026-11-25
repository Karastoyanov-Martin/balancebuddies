/*
 * Deterministic negotiation rules: agenda order, caucus merge, concession checks,
 * aggregation and stopping. No LLM is involved in anything in this file.
 */
import { allConditionsHold, STANCE_SCORE } from './params';
import type {
  CandidateOutcome,
  CommunitySpec,
  CommunityStance,
  ConcernSpec,
  ParamChange,
  ReasonCode,
  Severity,
  StanceLabel,
  StopReason,
  StopRuleId,
} from './types';
import { OPTIONAL_STOP_RULES } from './types';

export const SEVERITY_VALUE: Record<Severity, number> = { minor: 1, major: 2, red_line: 3 };

/** Community weights normalised to sum to 1 (equal weights if all are 0). */
export function normaliseWeights(communities: Pick<CommunitySpec, 'id' | 'weight'>[]): Record<string, number> {
  const total = communities.reduce((a, c) => a + Math.max(0, c.weight), 0);
  const out: Record<string, number> = {};
  for (const c of communities) out[c.id] = total > 0 ? Math.max(0, c.weight) / total : 1 / communities.length;
  return out;
}

// ───────────────────────── agenda (weight shapes the conversation) ─────────────────────────

export interface AgendaItem {
  concern: ConcernSpec;
  community: string;
  severity: Severity;
  priority: number;
}

/**
 * Open concerns in the order the drafter must address them: community weight × severity.
 * This is how a heavier community influences the conversation most without a casting vote.
 * The drafter receives the order, never the numbers.
 */
export function buildAgenda(items: { concern: ConcernSpec; community: string; severity: Severity }[], weights: Record<string, number>): AgendaItem[] {
  return items
    .map((i) => ({ ...i, priority: Math.round((weights[i.community] ?? 0) * SEVERITY_VALUE[i.severity] * 1e9) / 1e9 })) // rounded so float noise cannot break ties
    .sort((a, b) => b.priority - a.priority || SEVERITY_VALUE[b.severity] - SEVERITY_VALUE[a.severity] || a.concern.id.localeCompare(b.concern.id));
}

// ───────────────────────── caucus (several representatives, one bloc) ─────────────────────────

export interface RepAssessment {
  agent: string;
  concerns: { concern: string; severity: Severity }[];
}

export interface CommunityPosition {
  community: string;
  severities: Record<string, Severity>;
  minorityNote: string | null;
}

/**
 * Merge a community's representatives into one position. Severity per concern = sub-weighted
 * plurality (ties go to the more severe rating). Any dissent becomes a minority note that the
 * community's spokesperson must voice.
 */
export function mergeAssessments(community: CommunitySpec, assessments: RepAssessment[]): CommunityPosition {
  const subWeight = (agent: string) => community.representatives.find((r) => r.id === agent)?.subWeight ?? 1;
  const repName = (agent: string) => community.representatives.find((r) => r.id === agent)?.name ?? agent;
  const ids = [...new Set([...community.concerns.map((c) => c.id), ...assessments.flatMap((a) => a.concerns.map((c) => c.concern))])];
  const severities: Record<string, Severity> = {};
  const notes: string[] = [];
  for (const id of ids) {
    const votes = assessments.flatMap((a) => {
      const sev = a.concerns.find((c) => c.concern === id)?.severity;
      return sev ? [{ agent: a.agent, sev }] : [];
    });
    const seeded = community.concerns.find((c) => c.id === id)?.severity;
    if (!votes.length) {
      if (seeded) severities[id] = seeded;
      continue;
    }
    const tally = new Map<Severity, number>();
    for (const v of votes) tally.set(v.sev, (tally.get(v.sev) ?? 0) + subWeight(v.agent));
    const merged = [...tally.entries()].sort((a, b) => b[1] - a[1] || SEVERITY_VALUE[b[0]] - SEVERITY_VALUE[a[0]])[0][0];
    severities[id] = merged;
    const dissent = votes.filter((v) => v.sev !== merged);
    if (dissent.length) notes.push(`${id}: ${dissent.map((d) => `${repName(d.agent)} rates it ${d.sev.replace('_', ' ')}`).join(', ')} (merged as ${merged.replace('_', ' ')})`);
  }
  return { community: community.id, severities, minorityNote: notes.length ? notes.join('; ') : null };
}

// ───────────────────────── concessions (reasons, not quotas) ─────────────────────────

export const STANCE_RANK: Record<StanceLabel, number | null> = { block: 0, oppose: 1, conditional: 2, accept: 3, endorse: 4, no_stake: null };

export function stanceDelta(prev: StanceLabel | undefined, next: StanceLabel): 'up' | 'down' | 'same' | 'n/a' {
  if (!prev) return 'n/a';
  const a = STANCE_RANK[prev];
  const b = STANCE_RANK[next];
  if (a == null || b == null) return 'n/a';
  return b > a ? 'up' : b < a ? 'down' : 'same';
}

export interface ConcessionInput {
  reasonCode: ReasonCode;
  citedConcerns: string[];
  citedEvidence: string[];
  citedEvents: string[];
}

export interface ConcessionContext {
  finalRound: boolean;
  ownConcerns: Record<string, Severity>;
  /** the candidate changed since this community's last stance on it */
  versionChanged: boolean;
  /** evidence this agent had seen before this round */
  previouslySeen: Set<string>;
  /** event ids of valid concessions by other communities in earlier rounds */
  otherConcessions: Set<string>;
  designerChanged: boolean;
}

/** Why a stance improvement is not justified, or null when the reason checks out. */
export function checkConcession(s: ConcessionInput, ctx: ConcessionContext): string | null {
  const own = s.citedConcerns.filter((c) => c in ctx.ownConcerns);
  switch (s.reasonCode) {
    case 'NONE':
      return 'stance improved without a reason code';
    case 'ADDRESSED':
      // whether the revision really meets the concern is a judgement (or the sandbox's job); the drafter's own
      // `addresses` list is bookkeeping that a model can forget, so it is not required here
      if (!ctx.versionChanged) return 'ADDRESSED cited, but the candidate has not changed since the last stance';
      if (!own.length) return 'ADDRESSED must cite one of the community’s own concerns';
      return null;
    case 'NEW_EVIDENCE':
      return s.citedEvidence.some((e) => !ctx.previouslySeen.has(e)) ? null : 'NEW_EVIDENCE must cite evidence the agent had not seen before';
    case 'ERROR_CORRECTION':
      return s.citedEvidence.length ? null : 'ERROR_CORRECTION must cite the evidence that corrects the earlier claim';
    case 'TRADE': {
      if (own.length < 2) return 'TRADE must cite two own concerns: the one given up and the one secured';
      const sev = own.map((c) => SEVERITY_VALUE[ctx.ownConcerns[c]]);
      return Math.max(...sev) > Math.min(...sev) ? null : 'TRADE must give ground on a lower-priority concern to secure a higher-priority one';
    }
    case 'RECIPROCAL':
      return s.citedEvents.some((e) => ctx.otherConcessions.has(e)) ? null : 'RECIPROCAL must cite another community’s recorded concession';
    case 'DEADLINE':
      if (!ctx.finalRound) return 'DEADLINE is only allowed in the final round';
      return own.some((c) => ctx.ownConcerns[c] === 'red_line') ? 'DEADLINE cannot relax a red line' : null;
    case 'DESIGNER_CHANGE':
      return ctx.designerChanged ? null : 'the designer has not changed weights, priorities or limits';
  }
}

/**
 * Is an oppose/block grounded in the community's own brief? (Code can only check seeded `acceptIf` concerns.)
 * - 'off_role': it cites none of the community's own concerns — it objects on someone else's behalf
 * - 'unfounded': every concern code could check is met — for oppose, all of the community's checkable concerns hold
 *   and it cites no uncheckable one; for block, none of its checkable red lines is broken and it cites no
 *   uncheckable red line
 * - 'ok': grounded, or resting on something code cannot check
 */
export function objectionGrounding(args: {
  stance: StanceLabel;
  citedConcerns: string[];
  ownConcerns: (ConcernSpec & { severity: Severity })[];
  changes: ParamChange[];
}): 'ok' | 'off_role' | 'unfounded' {
  if (args.stance !== 'oppose' && args.stance !== 'block') return 'ok';
  const own = new Map(args.ownConcerns.map((c) => [c.id, c]));
  const cited = args.citedConcerns.filter((id) => own.has(id)).map((id) => own.get(id)!);
  if (!cited.length) return 'off_role';
  const block = args.stance === 'block';
  const pool = block ? args.ownConcerns.filter((c) => c.severity === 'red_line') : args.ownConcerns;
  const citedPool = block ? cited.filter((c) => c.severity === 'red_line') : cited;
  if (citedPool.some((c) => !c.acceptIf?.length)) return 'ok';
  const broken = pool.some((c) => c.acceptIf?.length && !allConditionsHold(args.changes, c.acceptIf));
  return broken ? 'ok' : 'unfounded';
}

// ───────────────────────── aggregation (no weighted verdict) ─────────────────────────

export function outcomeFor(args: {
  label: string;
  version: number;
  changes: ParamChange[];
  hard: string[];
  soft: string[];
  stances: Record<string, CommunityStance | null>;
  weights: Record<string, number>;
  maxOpposing: number;
}): CandidateOutcome {
  const accepting: string[] = [];
  const conditional: string[] = [];
  const opposing: string[] = [];
  const noStake: string[] = [];
  const missing: string[] = [];
  let overrideCost = 0;
  let conditionalWeight = 0;
  let weightedScore = 0;
  let worst: { c: string; score: number; w: number } | null = null;
  for (const [c, s] of Object.entries(args.stances)) {
    const w = args.weights[c] ?? 0;
    if (!s) {
      missing.push(c);
      continue;
    }
    weightedScore += w * s.score;
    if (s.stance === 'endorse' || s.stance === 'accept') accepting.push(c);
    else if (s.stance === 'conditional') {
      conditional.push(c);
      conditionalWeight += w;
    } else if (s.stance === 'no_stake') noStake.push(c);
    else {
      opposing.push(c);
      overrideCost += w;
    }
    if (!worst || s.score < worst.score || (s.score === worst.score && w > worst.w)) worst = { c, score: s.score, w };
  }
  const r = (x: number) => Math.round(x * 1000) / 1000;
  return {
    label: args.label,
    version: args.version,
    changes: args.changes,
    hard: args.hard,
    soft: args.soft,
    stances: args.stances,
    accepting,
    conditional,
    opposing,
    noStake,
    missing,
    overrideCost: r(overrideCost),
    conditionalWeight: r(conditionalWeight),
    weightedScore: r(weightedScore),
    worstOff: worst && worst.score < STANCE_SCORE.accept ? worst.c : null,
    viable: args.hard.length === 0 && opposing.length <= args.maxOpposing && missing.length === 0,
  };
}

// ───────────────────────── stopping rules ─────────────────────────

export interface StopState {
  round: number;
  maxRounds: number;
  outcomes: CandidateOutcome[];
  stanceChanges: number;
  newVersions: number;
  newConcerns: number;
  tokensUsed: number;
  tokenBudget: number;
  deadlockAttempted: boolean;
  /** stopping rules switched off (only OPTIONAL_STOP_RULES count) */
  off?: StopRuleId[];
}

export type StopDecision = { stop: false; deadlock: boolean } | { stop: true; reason: StopReason; detail: string };

export function decideStop(s: StopState): StopDecision {
  // a rule the designer switched off (Task 3) is skipped; the round limit, no valid option and the budget always hold
  const on = (r: StopRuleId) => !(OPTIONAL_STOP_RULES.includes(r) && s.off?.includes(r));
  const live = s.outcomes.filter((o) => o.hard.length === 0);
  if (!live.length) return { stop: true, reason: 'no_valid_candidate', detail: 'no live candidate passes the hard limits' };
  // several options every community accepts: the one that fits the stated limits best (the designer's priorities)
  // a community with no stake agrees only if the option leaves none of its own concerns unmet (noStakeOpen)
  const agreed = live
    .filter((o) => o.opposing.length === 0 && o.conditional.length === 0 && o.missing.length === 0 && !o.noStakeOpen?.length)
    .reduce<CandidateOutcome | undefined>((best, o) => (!best || (o.fit ?? -1) > (best.fit ?? -1) ? o : best), undefined);
  if (agreed && on('consensus'))
    return {
      stop: true,
      reason: 'consensus',
      detail: agreed.noStake.length
        ? `every community accepts ${agreed.label} v${agreed.version} or has no stake in it with its own concerns met`
        : `every community accepts ${agreed.label} v${agreed.version}`,
    };
  // deadlock: every live candidate breaks someone's red line → one package attempt, then stop
  const blocked = live.every((o) => Object.values(o.stances).some((st) => st?.stance === 'block'));
  if (blocked && on('deadlock')) {
    if (!s.deadlockAttempted && s.round < s.maxRounds) return { stop: false, deadlock: true };
    return {
      stop: true,
      reason: 'deadlock',
      detail: s.deadlockAttempted ? 'every live candidate is still blocked by a red line after one package attempt' : `every live candidate is blocked by a red line at the round cap (${s.maxRounds})`,
    };
  }
  const quiet = s.stanceChanges === 0 && s.newVersions === 0 && s.newConcerns === 0;
  if (s.round >= 2 && quiet && on('stable')) return { stop: true, reason: 'stable', detail: 'a full round changed no stance, candidate or concern' };
  if (s.round >= s.maxRounds) return { stop: true, reason: 'cap', detail: `reached the round cap (${s.maxRounds})` };
  if (s.tokensUsed >= s.tokenBudget) return { stop: true, reason: 'budget', detail: `token budget used (${s.tokensUsed})` };
  return { stop: false, deadlock: false };
}

/** There is no speaking order (orchestrator: critiques run in parallel; each community gets its own shuffled order). */
export const TURN_ORDER_IN_WORDS = 'There is no speaking order: every community answers at the same time, and each sees the options in its own random order, so no option or community comes first.';

/** decideStop's rules for the designer: name, what it means, and why it cannot be switched off (if it cannot). */
export const STOP_RULES: { id: StopRuleId; name: string; text: (maxRounds: number) => string; locked?: string; whenOff?: string }[] = [
  {
    id: 'consensus',
    name: 'Agreement',
    text: () => 'every community at the table accepts the same option (a community with no stake counts only when its own concerns are met).',
    whenOff: 'Without it the communities keep negotiating after they agree, until another rule holds.',
  },
  {
    id: 'deadlock',
    name: 'Deadlock',
    text: () => 'every option is blocked by a red line, even after one round in which the drafter must try a package.',
    whenOff: 'Without it blocked options are negotiated on, without the package push, until another rule holds.',
  },
  {
    id: 'stable',
    name: 'Nothing moves',
    text: () => 'from round 2 on, a whole round changes no answer, no option and no concern, or the drafter finds nothing left to revise.',
    whenOff: 'Without it the communities judge unchanged options again, round after round, up to the round limit (each round costs more).',
  },
  { id: 'cap', name: 'Round limit', text: (n) => `after ${n} round${n === 1 ? '' : 's'}.`, locked: 'Always on, so every negotiation ends. Set its number next to Negotiations.' },
  { id: 'no_valid_candidate', name: 'No valid option', text: () => 'no option stays within your hard limits.', locked: 'Always on: with no option inside your hard limits there is nothing left to negotiate.' },
  { id: 'budget', name: 'Safety cap', text: () => 'one negotiation used up its token budget.', locked: 'Always on: it caps what one negotiation can cost.' },
];

/** The rules that are on, in words, one per line (Task 3's Run section and the Task 2 brief). */
export function stopRulesInWords(maxRounds: number, off: StopRuleId[] = []): string[] {
  return STOP_RULES.filter((r) => r.locked || !off.includes(r.id)).map((r) => `${r.name} — ${r.text(maxRounds)}`);
}
