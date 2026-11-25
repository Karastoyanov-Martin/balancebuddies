/*
 * The fact-check step. Agents must show their working in structured fields; this file compares those
 * claims with the facts and returns problems. The chair sends an answer with problems back once,
 * naming each problem; whatever is still wrong in the second answer is recorded as a flag.
 *
 * Nothing here decides a stance for an agent: it only refuses claims that contradict the candidate,
 * the concern's own limit (its structure), or the IDs the agent was actually shown.
 */
import { allConditionsHold, briefChanges, changeOf, concernSatisfaction, describeChanges, describeLimit, hasRange, limitsToConditions, normaliseChanges } from './params';
import type { CritiqueOutput, DrafterOutput, LateConcernOut, StanceOut, StatedLimitOut } from './roles';
import { STANCE_RANK } from './rules';
import type { ConcernSpec, FlagKind, ParamChange, ParamSpec, ProblemNote, ReasonCode, Severity, StanceLabel } from './types';

/** Slips in the answer's shape rather than wrong facts: sent back the same way, but counted as retries, not fact checks. */
export const SLIP_KINDS: ReadonlySet<FlagKind> = new Set<FlagKind>(['missing_stance', 'duplicate_stance']);

/** Exactly one stance per candidate shown; a missing or doubled stance is sent back for that candidate only. */
export function checkStanceSlots(out: Pick<CritiqueOutput, 'stances'>, labels: Iterable<string>): Problem[] {
  const problems: Problem[] = [];
  for (const l of labels) {
    const mine = out.stances.filter((s) => s.candidate === l);
    if (!mine.length)
      problems.push({ kind: 'missing_stance', ref: l, message: `${l}: you gave no stance — every candidate needs exactly one (judged, checks, stance)`, short: `${l}: no stance` });
    else if (mine.length > 1) {
      const list = mine.map((s) => s.stance).join(', ');
      problems.push({
        kind: 'duplicate_stance',
        ref: l,
        message: `${l}: you gave ${mine.length} stances (${list}) — give exactly one; your view of your own counterproposal for ${l} goes with that counterproposal, not in a second stance`,
        short: `${l}: ${mine.length} stances (${list})`,
      });
    }
  }
  return problems;
}

export interface Problem {
  kind: FlagKind;
  /** the candidate (or concern) the problem is about, if any */
  ref?: string;
  /** the concern a check or response is wrong about (lets a correction target just that item) */
  concern?: string;
  /** what the agent is told (and what the record keeps) */
  message: string;
  /** one line for the terminal; falls back to message */
  short?: string;
  /** a full table: labels the drafter may withdraw to make room (see keepProblems) */
  droppable?: string[];
  /** for people (not sent to the agent): what it said, what the record shows, the stance it took */
  said?: string;
  truth?: string;
  values?: string;
  stance?: StanceLabel;
}

/** A problem as the record keeps it for people. */
export const noteOf = (p: Problem): ProblemNote => ({
  kind: p.kind,
  ...(p.ref ? { ref: p.ref } : {}),
  ...(p.concern ? { concern: p.concern } : {}),
  ...(p.said != null ? { said: p.said } : {}),
  ...(p.truth != null ? { truth: p.truth } : {}),
  ...(p.values ? { values: p.values } : {}),
  ...(p.stance ? { stance: p.stance } : {}),
});

export type ConcernFact = ConcernSpec & { severity: Severity };

/**
 * A late concern raised in the answer being checked. It has no ID until the chair adds it, so the agent cannot
 * cite it or write a check for it, but the stances in that same answer may rest on it.
 */
export type PendingConcern = ConcernFact & { pending: true; triggerRef: string | null };

export const isPending = (k: ConcernFact): k is PendingConcern => (k as PendingConcern).pending === true;

export function pendingConcern(nc: LateConcernOut, params: ParamSpec[]): PendingConcern {
  const acceptIf = limitsToConditions(nc.limits, new Set(params.map((p) => p.id)));
  return {
    id: 'NEW',
    text: nc.text,
    severity: nc.severity,
    kind: nc.kind,
    evidence: nc.evidence,
    ...(acceptIf.length ? { acceptIf } : {}),
    pending: true,
    triggerRef: nc.trigger === 'new_change' ? nc.triggerRef : null,
  };
}

/** Whether an objection to this candidate can rest on the new concern: it fails the concern's limit, or (no limit) it triggered it. */
export function restsOnPending(k: PendingConcern, label: string, changes: ParamChange[]): boolean {
  const met = metByLimit(k, changes);
  return met === false || (met === null && k.triggerRef === label);
}

const idOf = (k: ConcernFact) => (isPending(k) ? 'your new concern' : k.id);

const isConcernId = (id: string) => /^[KN]\d+$/.test(id);
const isEventId = (id: string) => /^e\d+$/.test(id);
const isEvidenceId = (id: string) => /^[a-z]+:[\w-]+$/i.test(id);

const sameChanges = (a: ParamChange[], b: ParamChange[]) =>
  a.length === b.length && a.every((x) => b.some((y) => y.param === x.param && Math.abs(y.changePct - x.changePct) < 1e-9));

/** Whether the candidate is inside what the concern's owner can live with; null when the concern has no limit. */
export function metByLimit(concern: ConcernSpec, changes: ParamChange[]): boolean | null {
  if (!concern.acceptIf?.length) return null;
  return allConditionsHold(changes, concern.acceptIf);
}

export type LimitVerdict = 'met' | 'partly' | 'not_met';

/** The verdict a concern's limit gives: met (fully), partly (a range: acceptable, short of the target), not_met. */
export function verdictByLimit(concern: ConcernSpec, changes: ParamChange[]): LimitVerdict | null {
  const s = concernSatisfaction(changes, concern.acceptIf);
  if (s === undefined) return null;
  return s === null ? 'not_met' : s >= 1 - 1e-9 ? 'met' : 'partly';
}

/** "partly met (50% of the way to its target)" — a verdict in words */
function verdictText(concern: ConcernSpec, changes: ParamChange[], v: LimitVerdict): string {
  if (v !== 'partly') return v.replace('_', ' ');
  const s = concernSatisfaction(changes, concern.acceptIf) ?? 0;
  return `partly met (${Math.round(s * 100)}% of the way from what its owner can live with to its target)`;
}

const fmt = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(Math.round(v * 10) / 10)}%`;

/** "growth@7 −5%, growth@10 0%" — the candidate's values on the parameters a concern is about */
function valuesFor(concern: ConcernSpec, changes: ParamChange[], params: ParamSpec[]): string {
  const ids = [...new Set((concern.acceptIf ?? []).map((c) => c.param))];
  return ids.map((id) => `${params.find((p) => p.id === id)?.label ?? id} ${fmt(changeOf(changes, id))}`).join(', ');
}

// ───────────────────────── advocates ─────────────────────────

export interface CritiqueFacts {
  params: ParamSpec[];
  /** live candidates, current version */
  candidates: Map<string, { version: number; changes: ParamChange[] }>;
  /** this community's concerns (not withdrawn), with merged severities */
  own: ConcernFact[];
  /** every concern id in the negotiation */
  allConcernIds: Set<string>;
  showOthers: boolean;
  visibleEvidence: Set<string>;
  allEvidence: Set<string>;
  knownEvents: Set<string>;
  /** evidence new to this community this round (valid trigger for a late concern) */
  newEvidence: Set<string>;
  /** this community's latest stance per label, with the version and round it was given in */
  last: Map<string, { stance: StanceLabel; version: number; round: number }>;
}

const RETRACTION_REASONS: ReasonCode[] = ['NEW_EVIDENCE', 'ERROR_CORRECTION', 'TRADE'];

function referenceProblems(s: StanceOut, f: CritiqueFacts): Problem[] {
  const out: Problem[] = [];
  const ownIds = new Set(f.own.map((k) => k.id));
  const where = (id: string) => (isConcernId(id) ? 'citedConcerns' : isEvidenceId(id) ? 'citedEvidence' : isEventId(id) ? 'citedEvents' : null);
  const p = (message: string) => out.push({ kind: 'bad_reference', ref: s.candidate, message: `${s.candidate}: ${message}` });
  // a placeholder for the concern being raised in this answer ("NEW") is not a bad reference: it has no ID yet
  const cited = f.own.some(isPending) ? s.citedConcerns.filter((id) => isConcernId(id) || !/new/i.test(id)) : s.citedConcerns;
  for (const id of cited) {
    if (where(id) && where(id) !== 'citedConcerns') p(`${id} is not a concern ID — put it in ${where(id)}`);
    else if (!f.allConcernIds.has(id)) p(`concern ${id} does not exist`);
    else if (!ownIds.has(id) && !f.showOthers) p(`${id} is not one of your concerns`);
  }
  for (const id of s.citedEvidence) {
    if (where(id) && where(id) !== 'citedEvidence') p(`${id} is not an evidence ID — put it in ${where(id)}`);
    else if (!f.allEvidence.has(id)) p(`evidence ${id} does not exist`);
    else if (!f.visibleEvidence.has(id)) p(`you were not shown evidence ${id}`);
  }
  for (const id of s.citedEvents) {
    if (where(id) && where(id) !== 'citedEvents') p(`${id} is not a round-event ID (citedEvents takes IDs such as e12) — put it in ${where(id)}`);
    else if (!f.knownEvents.has(id)) p(`event ${id} does not exist`);
  }
  for (const c of s.conditions) if (c.param && !f.params.some((x) => x.id === c.param)) p(`a condition names unknown parameter ${c.param}`);
  // IDs mentioned in the reasoning text
  const mentioned = new Set(s.why.match(/\b[KN]\d+\b|\b[a-z]+:[\w-]+\b|\be\d+\b/gi) ?? []);
  for (const id of mentioned) {
    if (isConcernId(id)) {
      if (!f.allConcernIds.has(id)) p(`your reasoning mentions concern ${id}, which does not exist`);
      else if (!ownIds.has(id) && !f.showOthers) p(`your reasoning mentions ${id}, which is not one of your concerns`);
    } else if (isEvidenceId(id)) {
      if (!f.allEvidence.has(id)) p(`your reasoning mentions evidence ${id}, which does not exist`);
      else if (!f.visibleEvidence.has(id)) p(`your reasoning mentions evidence ${id}, which you were not shown`);
    } else if (isEventId(id) && !f.knownEvents.has(id)) p(`your reasoning mentions event ${id}, which does not exist`);
  }
  return out;
}

/** Problems in one stance. */
export function checkStance(s: StanceOut, f: CritiqueFacts): Problem[] {
  const cand = f.candidates.get(s.candidate);
  if (!cand) return [];
  const out: Problem[] = [];
  const label = `${s.candidate} v${cand.version}`;
  const describe = (ch: ParamChange[]) => describeChanges(ch, f.params);

  // 1. the agent judged the candidate that is actually on the table
  const judged = normaliseChanges(s.judged.filter((c) => f.params.some((p) => p.id === c.param)));
  if (!sameChanges(judged, cand.changes))
    out.push({
      kind: 'misread_candidate',
      ref: s.candidate,
      said: describe(judged),
      truth: describe(cand.changes),
      message: `${s.candidate}: you judged "${describe(judged)}", but ${label} is "${describe(cand.changes)}" — judge it as it is now`,
      short: `${s.candidate}: judged "${briefChanges(judged)}", but ${label} is "${briefChanges(cand.changes)}"`,
    });

  // 2. every concern of its own is checked, and each check agrees with the concern's limit
  const verdictOf = new Map<string, LimitVerdict>();
  for (const k of f.own) {
    const code = metByLimit(k, cand.changes);
    if (isPending(k)) {
      // raised in this answer: no ID to write a check for yet, so code's verdict stands in for one
      if (restsOnPending(k, s.candidate, cand.changes)) verdictOf.set(k.id, 'not_met');
      else if (code) verdictOf.set(k.id, verdictByLimit(k, cand.changes) ?? 'met');
      continue;
    }
    const said = s.checks.find((c) => c.concern === k.id);
    const truth = verdictByLimit(k, cand.changes);
    if (!said) {
      out.push({ kind: 'missing_check', ref: s.candidate, concern: k.id, stance: s.stance, message: `${s.candidate}: add a check for your concern ${k.id}` });
      if (truth !== null) verdictOf.set(k.id, truth);
      continue;
    }
    if (truth === null) {
      if (said.verdict !== 'unclear') verdictOf.set(k.id, said.verdict);
      continue;
    }
    verdictOf.set(k.id, truth);
    if (said.verdict !== truth) {
      const single = truth !== 'partly' && said.verdict === 'partly' && !hasRange(k.acceptIf) ? ` (${k.id} has a single limit: it is met or not met)` : '';
      out.push({
        kind: 'wrong_check',
        ref: s.candidate,
        concern: k.id,
        said: said.verdict,
        truth,
        values: briefChanges(valuesOf(k, cand.changes)),
        message: `${s.candidate}: you say ${k.id} is ${said.verdict.replace('_', ' ')}, but ${k.id}'s limit is "${describeLimit(k.acceptIf, f.params)}" and ${label} has ${valuesFor(k, cand.changes, f.params)} — so ${k.id} is ${verdictText(k, cand.changes, truth)}${single}`,
        short: `${s.candidate}: says ${k.id} ${said.verdict.replace('_', ' ')}, but by its limit it is ${truth.replace('_', ' ')} (${briefChanges(valuesOf(k, cand.changes))})`,
      });
    }
  }

  // 3. the stance follows from the checks (code's verdict where a limit exists, the agent's otherwise)
  const notMet = (k: ConcernFact) => verdictOf.get(k.id) === 'not_met';
  const brokenRed = f.own.filter((k) => k.severity === 'red_line' && notMet(k));
  const ownCited = s.citedConcerns.filter((id) => f.own.some((k) => k.id === id));
  const restsOnNew = f.own.some((k) => isPending(k) && notMet(k));
  // a cited concern without a limit that the agent did not call met: code cannot rule it out
  const openUnchecked = (k: ConcernFact) => metByLimit(k, cand.changes) === null && verdictOf.get(k.id) !== 'met' && ownCited.includes(k.id);
  const hint = s.stance === 'oppose' || s.stance === 'block' ? lateConcernRoute(s.candidate, s.stance, cand.changes, f) : '';
  if (brokenRed.length && s.stance !== 'block')
    out.push({
      kind: 'softened_red_line',
      ref: s.candidate,
      concern: brokenRed[0].id,
      stance: s.stance,
      message: `${s.candidate} breaks your red line ${brokenRed.map(idOf).join(', ')} (${brokenRed.map((k) => valuesFor(k, cand.changes, f.params) || 'see your check').join('; ')}) — your stance on it must be block, unless you withdraw that red line`,
      short: `${s.candidate} breaks red line ${brokenRed.map(idOf).join(', ')}, but the stance is ${s.stance}`,
    });
  if (s.stance === 'block' && !brokenRed.length && !f.own.some((k) => k.severity === 'red_line' && openUnchecked(k)))
    out.push({
      kind: 'unfounded_objection',
      ref: s.candidate,
      stance: 'block',
      message: `${s.candidate}: you block it, but none of your red lines is broken by ${label} — block only for a broken red line.${hint}`,
      short: `${s.candidate}: blocks, but no red line of its own is broken`,
    });
  if (s.stance === 'oppose' && !f.own.some((k) => notMet(k) || openUnchecked(k)))
    out.push({
      kind: 'unfounded_objection',
      ref: s.candidate,
      stance: 'oppose',
      message: `${s.candidate}: you oppose it, but by its limits every concern of yours is met by ${label} — oppose only for a concern of yours that is not met.${hint}`,
      short: `${s.candidate}: opposes, but every concern of its own is met`,
    });
  if ((s.stance === 'oppose' || s.stance === 'block') && !ownCited.length && !restsOnNew)
    out.push({
      kind: 'off_role_objection',
      ref: s.candidate,
      stance: s.stance,
      message: `${s.candidate}: you ${s.stance} it without citing a concern of yours — cite the concern it fails`,
      short: `${s.candidate}: ${s.stance === 'block' ? 'blocks' : 'opposes'} without citing a concern of its own`,
    });

  // 4. turning against an unchanged option it accepted needs a reason
  const prev = f.last.get(s.candidate);
  if (prev && prev.version === cand.version && (prev.stance === 'accept' || prev.stance === 'endorse') && ['conditional', 'oppose', 'block'].includes(s.stance) && !RETRACTION_REASONS.includes(s.reasonCode))
    out.push({
      kind: 'unexplained_retraction',
      ref: s.candidate,
      said: prev.stance,
      truth: String(prev.round),
      stance: s.stance,
      message: `${s.candidate} has not changed since you ${prev.stance === 'endorse' ? 'endorsed' : 'accepted'} it in round ${prev.round}; to ${s.stance === 'conditional' ? 'make it conditional' : s.stance} now, say what changed (reasonCode NEW_EVIDENCE, ERROR_CORRECTION or TRADE), or keep your stance`,
      short: `${s.candidate}: turned ${s.stance} on an unchanged option it ${prev.stance === 'endorse' ? 'endorsed' : 'accepted'} in round ${prev.round}, without saying what changed`,
    });

  // 5. moving toward agreement on an unchanged option needs a reason too: before a "consensus" rests on a quiet flip,
  //    the chair asks the community what changed (or to keep its earlier stance)
  const before = prev ? STANCE_RANK[prev.stance] : null;
  const now = STANCE_RANK[s.stance];
  if (prev && prev.version === cand.version && before != null && now != null && now > before && (s.reasonCode === 'NONE' || s.reasonCode === 'ADDRESSED'))
    out.push({
      kind: 'unexplained_concession',
      ref: s.candidate,
      said: prev.stance,
      truth: String(prev.round),
      stance: s.stance,
      message: `${s.candidate} has not changed since your ${prev.stance} in round ${prev.round}; to ${s.stance} it now, say what changed (reasonCode NEW_EVIDENCE, ERROR_CORRECTION or TRADE, or DEADLINE in the final round for a lower-priority condition), or keep your earlier stance`,
      short: `${s.candidate}: ${prev.stance} → ${s.stance} on an unchanged option without saying what changed`,
    });

  return [...out, ...referenceProblems(s, f)];
}

/**
 * The legitimate way to object to a change none of the community's concerns covers: a late concern (major or a red
 * line, triggered by that change). Named only when the candidate does change such a parameter and no new concern
 * is being raised in this answer already.
 */
function lateConcernRoute(label: string, stance: 'oppose' | 'block', changes: ParamChange[], f: CritiqueFacts): string {
  if (f.own.some(isPending)) return '';
  const covered = new Set(f.own.flatMap((k) => (k.acceptIf ?? []).map((c) => c.param)));
  const fresh = changes.filter((c) => !covered.has(c.param));
  if (!fresh.length) return '';
  const what = fresh.map((c) => f.params.find((p) => p.id === c.param)?.label ?? c.param).join(', ');
  const level = stance === 'block' ? 'a red line' : 'major or a red line';
  return ` If ${label}'s change to ${what} hurts your community in a way none of your concerns covers, and it is ${level}, raise it as newConcern (trigger new_change, triggerRef ${label}, with its limits): your stance on ${label} can then rest on it.`;
}

/** The candidate's values on the parameters a concern is about (unchanged = 0). */
function valuesOf(concern: ConcernSpec, changes: ParamChange[]): ParamChange[] {
  const ids = [...new Set((concern.acceptIf ?? []).map((c) => c.param))];
  return ids.map((param) => ({ param, changePct: changeOf(changes, param) }));
}

/** Problems in a late concern (raised after round 0). */
export function checkLateConcern(nc: LateConcernOut, f: CritiqueFacts): Problem[] {
  const out: Problem[] = [];
  const p = (message: string) => out.push({ kind: 'late_concern_rejected', message: `new concern: ${message}` });
  if (nc.severity === 'minor') p('after round 0 a new concern must be major or a red line');
  const params = nc.limits.map((l) => l.param);
  const unknown = params.filter((x) => !f.params.some((q) => q.id === x));
  if (unknown.length) p(`its limit names unknown parameter ${unknown.join(', ')}`);
  if (nc.trigger === 'new_change') {
    const cand = f.candidates.get(nc.triggerRef);
    if (!cand) p(`trigger new_change needs the label of a candidate on the table, not "${nc.triggerRef}"`);
    else {
      const covered = new Set(f.own.flatMap((k) => (k.acceptIf ?? []).map((c) => c.param)));
      const fresh = cand.changes.map((c) => c.param).filter((x) => !covered.has(x) && (!params.length || params.includes(x)));
      if (!fresh.length) p(`${nc.triggerRef} changes nothing that your existing concerns do not already cover — use one of them`);
    }
  } else if (!f.newEvidence.has(nc.triggerRef)) p(`${nc.triggerRef} is not evidence new to you this round`);
  return out;
}

/**
 * The facts for an answer's stances: a valid late concern raised in the same answer counts as one of the
 * community's own concerns (code checks it by its limits), so an objection can rest on it.
 */
export function stanceFacts(out: CritiqueOutput, f: CritiqueFacts): CritiqueFacts {
  if (!out.newConcern || checkLateConcern(out.newConcern, f).length) return f;
  return { ...f, own: [...f.own, pendingConcern(out.newConcern, f.params)] };
}

export function checkCritique(out: CritiqueOutput, f: CritiqueFacts): Problem[] {
  const g = stanceFacts(out, f);
  return [...out.stances.flatMap((s) => checkStance(s, g)), ...(out.newConcern ? checkLateConcern(out.newConcern, f) : [])];
}

// ───────────────────────── drafter ─────────────────────────

export interface DraftFacts {
  params: ParamSpec[];
  maxLive: number;
  /** every concern on the agenda, with its structure */
  concerns: Map<string, ConcernFact>;
  /** every version every label has had (to spot content moved between labels) */
  history: Map<string, ParamChange[][]>;
  /** how many candidates the table holds (maxLive, plus one for the protected option) */
  cap: number;
  evidence: Set<string>;
}

/**
 * The drafter's answer against the facts. Options that have to stay (the protected one, the only one a community
 * accepts) are not checked here: the chair keeps them itself (keepOptions) and asks only when the table is full.
 */
export function checkDraft(out: DrafterOutput, f: DraftFacts): Problem[] {
  const problems: Problem[] = [];
  const list = out.candidates.slice(0, f.cap);
  const norm = list.map((c) => ({ c, changes: normaliseChanges(c.changes) }));
  for (const { c, changes } of norm) {
    // responses must match the concerns' own limits
    for (const r of c.responses) {
      const k = f.concerns.get(r.concern);
      if (!k) continue;
      const v = verdictByLimit(k, changes);
      if (v === null) continue;
      // a range: addressed = fully met, partly = inside what its owner can live with, declined = outside it;
      // a single limit: addressed = met, and partly or declined when it is not
      const ok = hasRange(k.acceptIf) ? r.status === ({ met: 'addressed', partly: 'partly', not_met: 'declined' } as const)[v] : (r.status === 'addressed') === (v === 'met');
      if (!ok)
        problems.push({
          kind: 'wrong_check',
          ref: c.label,
          concern: k.id,
          said: r.status,
          truth: v,
          values: briefChanges(valuesOf(k, changes)),
          message: `${c.label}: you answered ${k.id} "${r.status}", but ${k.id}'s limit is "${describeLimit(k.acceptIf, f.params)}" and ${c.label} has ${valuesFor(k, changes, f.params)} — so ${k.id} is ${verdictText(k, changes, v)}`,
          short: `${c.label}: ${k.id} "${r.status}", but ${hasRange(k.acceptIf) ? `by its range ${k.id} is ${v.replace('_', ' ')}` : `${c.label} ${v === 'met' ? 'meets' : 'does not meet'} ${k.id}'s limit`} (${briefChanges(valuesOf(k, changes))})`,
        });
    }
    // a label keeps its own line of revisions
    const own = f.history.get(c.label) ?? [];
    if (!own.some((h) => sameChanges(h, changes)))
      for (const [other, versions] of f.history) {
        if (other === c.label) continue;
        const i = versions.findIndex((h) => sameChanges(h, changes));
        if (i >= 0) {
          problems.push({
            kind: 'label_move',
            ref: c.label,
            said: other,
            message: `${c.label} now has the changes ${other} v${i + 1} had — keep each label for its own line of revisions (keep or revise ${other}, or use a new label)`,
            short: `${c.label} now has ${other} v${i + 1}'s changes`,
          });
          break;
        }
      }
    for (const id of c.effectEvidence) if (!f.evidence.has(id)) problems.push({ kind: 'bad_reference', ref: c.label, message: `${c.label}: evidence ${id} does not exist` });
  }
  for (let i = 0; i < norm.length; i++)
    for (let j = i + 1; j < norm.length; j++)
      if (sameChanges(norm[i].changes, norm[j].changes))
        problems.push({ kind: 'duplicate_candidate', ref: norm[j].c.label, said: norm[i].c.label, message: `${norm[i].c.label} and ${norm[j].c.label} are identical — keep the options distinct`, short: `${norm[i].c.label} and ${norm[j].c.label} are identical` });
  return problems;
}

/**
 * Round 0, a limit stated for a concern in plain words: it must point the way the community says it wants. A cut needs
 * a negative maxPct (the smallest cut it accepts), an increase a positive minPct, and keep must allow no change — else
 * "no change" would meet the concern of a community that asks for a change (or the other way round).
 */
export function statedLimitProblem(l: StatedLimitOut): string | null {
  const min = l.minPct ?? null;
  const max = l.maxPct ?? null;
  if (l.direction === 'cut' && !(max != null && max < 0))
    return 'your community wants a cut, so set maxPct to the smallest cut it would still accept (e.g. -3 = needs a cut of at least 3%); with only minPct, no change would meet the concern';
  if (l.direction === 'increase' && !(min != null && min > 0))
    return 'your community wants an increase, so set minPct to the smallest increase it would still accept (e.g. 2 = needs at least +2%); as stated, no change would meet the concern';
  if (l.direction === 'keep' && ((min == null && max == null) || (min != null && min > 0) || (max != null && max < 0)))
    return 'your community wants the number kept, so the limit must allow no change: minPct = the deepest cut and/or maxPct = the largest increase it can live with';
  if (min != null && max != null && min > max) return 'minPct is above maxPct, so no change can meet the limit';
  return null;
}

export function checkStatedLimits(concerns: { concern: string; limits?: StatedLimitOut[] }[]): Problem[] {
  return concerns.flatMap((k) =>
    (k.limits ?? []).flatMap((l) => {
      const why = statedLimitProblem(l);
      return why ? [{ kind: 'misstated_limit' as const, concern: k.concern, ref: l.param, said: l.direction, message: `${k.concern} · ${l.param}: ${why}.`, short: `${k.concern} · ${l.param}: ${l.direction} stated as ${describeStated(l)}` }] : [];
    }),
  );
}

const describeStated = (l: StatedLimitOut) => [l.minPct != null ? `≥ ${l.minPct}%` : '', l.maxPct != null ? `≤ ${l.maxPct}%` : ''].filter(Boolean).join(' and ') || 'no edge';
