import type { GameData } from '../sim/types';
import { getPath, labelFor, setPath, type Change } from '../sim/patch';
import type { ParamChange, ParamCondition, ParamSpec, StanceLabel } from './types';

/*
 * Parameters are the negotiation's scope lock: agents may only change listed parameters,
 * by a percentage relative to the baseline value. Code turns those percentages into exact
 * GameData edits, so a negotiated candidate can be checked with the Task 4 limit checker
 * and played in the combat sandbox.
 */

const round = (x: number, d = 3) => Math.round(x * 10 ** d) / 10 ** d;

function bagOf(data: GameData, spec: ParamSpec): Record<string, unknown> | undefined {
  return (spec.kind === 'unit' ? data.units[spec.target] : data.traits[spec.target]) as unknown as Record<string, unknown> | undefined;
}

/** Current numeric values of a parameter (one per path). */
export function paramValues(data: GameData, spec: ParamSpec): number[] {
  const bag = bagOf(data, spec);
  if (!bag) return [];
  return spec.paths.map((p) => getPath(bag, p)).filter((v): v is number => typeof v === 'number');
}

/** Check that every spec points at existing numbers in the game data. Returns problems. */
export function validateParamSpecs(data: GameData, specs: ParamSpec[]): string[] {
  const out: string[] = [];
  for (const s of specs) {
    const bag = bagOf(data, s);
    if (!bag) out.push(`${s.id}: ${s.kind} '${s.target}' does not exist`);
    else if (paramValues(data, s).length !== s.paths.length) out.push(`${s.id}: a path does not point at a number`);
  }
  return out;
}

/** Merge duplicate params (last wins), drop ~0 changes and round to 0.1 %. */
export function normaliseChanges(changes: ParamChange[]): ParamChange[] {
  const by = new Map<string, number>();
  for (const c of changes) by.set(c.param, round(c.changePct, 1));
  return [...by.entries()].filter(([, v]) => Math.abs(v) >= 0.05).map(([param, changePct]) => ({ param, changePct }));
}

/** The relative change of one parameter in a candidate (0 when untouched). */
export function changeOf(changes: ParamChange[], param: string): number {
  let v = 0;
  for (const c of changes) if (c.param === param) v = c.changePct;
  return v;
}

export function conditionHolds(changes: ParamChange[], cond: ParamCondition): boolean {
  const v = changeOf(changes, cond.param);
  if (cond.minPct != null && v < cond.minPct - 1e-9) return false;
  if (cond.maxPct != null && v > cond.maxPct + 1e-9) return false;
  return true;
}

export function allConditionsHold(changes: ParamChange[], conds: ParamCondition[] | undefined): boolean {
  return (conds ?? []).every((c) => conditionHolds(changes, c));
}

/**
 * How far a change gets on one condition: null = outside it (not something the community can live with); 1 = at or
 * beyond its target (or anywhere inside it, when it has no target); in between it rises linearly from 0 at the edge.
 */
export function conditionSatisfaction(changes: ParamChange[], cond: ParamCondition): number | null {
  if (!conditionHolds(changes, cond)) return null;
  if (!isRanged(cond)) return 1;
  const t = cond.targetPct!;
  const v = changeOf(changes, cond.param);
  const clamp = (x: number) => Math.max(0, Math.min(1, x));
  if (v < t - 1e-9) return cond.minPct == null || t - cond.minPct < 1e-9 ? 1 : clamp((v - cond.minPct) / (t - cond.minPct));
  if (v > t + 1e-9) return cond.maxPct == null || cond.maxPct - t < 1e-9 ? 1 : clamp((cond.maxPct - v) / (cond.maxPct - t));
  return 1;
}

/** A concern's satisfaction: its weakest condition (null if any is outside); undefined when it has no limit. */
export function concernSatisfaction(changes: ParamChange[], conds: ParamCondition[] | undefined): number | null | undefined {
  if (!conds?.length) return undefined;
  let s = 1;
  for (const c of conds) {
    const x = conditionSatisfaction(changes, c);
    if (x === null) return null;
    s = Math.min(s, x);
  }
  return s;
}

/**
 * A range: a target beyond one edge. A limit with two edges ("between −10% and 0%") is a plain range — anything inside
 * is fine — because a target between two edges could be read either way (the batch-8 runs read it one way, the
 * scoring the other).
 */
export const isRanged = (c: ParamCondition) => c.targetPct != null && (c.minPct == null) !== (c.maxPct == null);

/**
 * A range as the drafter sees it: only its target, as a single limit. What a community can live with stays with its
 * advocate (like a negotiator's private bottom line) and comes out through stances and counterproposals.
 */
export function targetView(conds: ParamCondition[] | undefined): ParamCondition[] | undefined {
  return conds?.map((c) => (!isRanged(c) ? c : c.maxPct != null ? { param: c.param, maxPct: c.targetPct! } : { param: c.param, minPct: c.targetPct! }));
}

/** Does a concern have a range (a target beyond what it can live with)? */
export const hasRange = (conds: ParamCondition[] | undefined) => !!conds?.some(isRanged);

/** An agent's stated limits as conditions code can check: unknown parameters and empty bounds are dropped. */
export function limitsToConditions(ls: { param: string; minPct: number | null; maxPct: number | null; targetPct?: number | null }[], known: Set<string>): ParamCondition[] {
  return ls
    .filter((l) => known.has(l.param) && (l.minPct != null || l.maxPct != null))
    .map((l) => {
      // a target only counts on the far side of the edge it belongs to (deeper than a minimum cut, gentler than a maximum)
      const t = l.targetPct;
      // a target only on a limit with one edge, and on its far side (deeper than a minimum cut, gentler than a maximum)
      const oneEdge = (l.minPct == null) !== (l.maxPct == null);
      const target = t != null && oneEdge && ((l.maxPct != null && t < l.maxPct) || (l.minPct != null && t > l.minPct)) ? t : null;
      return { param: l.param, ...(l.minPct != null ? { minPct: l.minPct } : {}), ...(l.maxPct != null ? { maxPct: l.maxPct } : {}), ...(target != null ? { targetPct: target } : {}) };
    });
}

/** "riftbeast.growth@7 −5%, krug.hp 0%": compact, for terminal lines (labels are long). */
export function briefChanges(changes: ParamChange[]): string {
  if (!changes.length) return 'no change';
  return changes.map((c) => `${c.param} ${c.changePct > 0 ? '+' : c.changePct < 0 ? '−' : ''}${Math.abs(Math.round(c.changePct * 10) / 10)}%`).join(', ');
}

/** A copy of `data` with the candidate's changes applied. */
export function applyChanges(data: GameData, specs: ParamSpec[], changes: ParamChange[]): GameData {
  const out = JSON.parse(JSON.stringify(data)) as GameData;
  for (const c of changes) {
    const spec = specs.find((s) => s.id === c.param);
    const bag = spec && bagOf(out, spec);
    if (!spec || !bag) continue;
    for (const p of spec.paths) {
      const v = getPath(bag, p);
      if (typeof v === 'number') setPath(bag, p, round(v * (1 + c.changePct / 100)));
    }
  }
  return out;
}

/** The candidate as Task 4 `Change`s (one per edited number), for `checkLimits`. */
export function toPatchChanges(base: GameData, specs: ParamSpec[], changes: ParamChange[]): Change[] {
  const out: Change[] = [];
  for (const c of changes) {
    const spec = specs.find((s) => s.id === c.param);
    const bag = spec && bagOf(base, spec);
    if (!spec || !bag) continue;
    for (const p of spec.paths) {
      const from = getPath(bag, p);
      if (typeof from !== 'number') continue;
      const to = round(from * (1 + c.changePct / 100));
      out.push({
        kind: spec.kind,
        id: spec.target,
        name: (bag as { name?: string }).name ?? spec.target,
        path: p,
        label: labelFor(spec.kind, p, base, spec.target),
        from,
        to,
        pct: from !== 0 ? ((to - from) / Math.abs(from)) * 100 : null,
      });
    }
  }
  return out;
}

const fmtPct = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(v)}%`;

export function describeChange(c: ParamChange, specs: ParamSpec[]): string {
  const spec = specs.find((s) => s.id === c.param);
  return `${spec ? spec.label : c.param} ${fmtPct(c.changePct)}`;
}

export function describeChanges(changes: ParamChange[], specs: ParamSpec[]): string {
  return changes.length ? changes.map((c) => describeChange(c, specs)).join('; ') : 'no change';
}

export function describeCondition(cond: ParamCondition, specs: ParamSpec[]): string {
  const label = specs.find((s) => s.id === cond.param)?.label ?? cond.param;
  const parts: string[] = [];
  if (cond.minPct != null) parts.push(cond.minPct < 0 ? `cut by at most ${Math.abs(cond.minPct)}%` : `change ≥ ${fmtPct(cond.minPct)}`);
  if (cond.maxPct != null) parts.push(cond.maxPct < 0 ? `cut by at least ${Math.abs(cond.maxPct)}%` : `change ≤ ${fmtPct(cond.maxPct)}`);
  return `${label}: ${parts.join(' and ') || 'any change'}`;
}

/**
 * A concern's limit phrased for an agent, explicit about the boundary value (the live runs showed models misjudging
 * "at most 5%" at exactly 5%). Parameters a concern does not mention are not part of it.
 */
export function describeLimit(conds: ParamCondition[] | undefined, specs: ParamSpec[]): string {
  if (!conds?.length) return 'no number attached — judged from the text';
  const byParam = new Map<string, { min?: number; max?: number; target?: number }>();
  for (const c of conds) {
    const b = byParam.get(c.param) ?? {};
    if (c.minPct != null) b.min = b.min == null ? c.minPct : Math.max(b.min, c.minPct);
    if (c.maxPct != null) b.max = b.max == null ? c.maxPct : Math.min(b.max, c.maxPct);
    if (isRanged(c)) b.target = c.targetPct;
    byParam.set(c.param, b);
  }
  // a target counts only beside a single edge (see isRanged)
  const rangedParam = (b: { min?: number; max?: number; target?: number }) => b.target != null && (b.min == null) !== (b.max == null);
  const ranged = [...byParam.values()].some(rangedParam);
  const part = ([param, b]: [string, { min?: number; max?: number; target?: number }]) => {
    const label = specs.find((s) => s.id === param)?.label ?? param;
    const rules: string[] = [];
    if (rangedParam(b) && b.target != null) {
      // a range: the edge the community can live with, and the target that fully satisfies it
      const goal = b.target < 0 ? (b.max != null && b.target < b.max ? `a cut of ${Math.abs(b.target)}% or more` : `a cut of ${Math.abs(b.target)}% or less`) : `a change of ${fmtPct(b.target)}`;
      if (b.min != null) rules.push(b.min < 0 ? `can live with a cut of up to ${Math.abs(b.min)}% (exactly −${Math.abs(b.min)}% is still acceptable; a deeper cut is not)` : `can live with a change of ${fmtPct(b.min)} or higher`);
      if (b.max != null) rules.push(b.max < 0 ? `can live with a cut of ${Math.abs(b.max)}% or more (exactly −${Math.abs(b.max)}% is acceptable; a smaller cut is not)` : `can live with a change of ${fmtPct(b.max)} or lower`);
      rules.push(`fully met by ${goal}; in between it is partly met`);
    } else {
      if (b.min != null)
        rules.push(b.min < 0 ? `a cut of up to ${Math.abs(b.min)}% is fine (exactly −${Math.abs(b.min)}% is fine; a deeper cut breaks it)` : `the change must be ${fmtPct(b.min)} or higher`);
      if (b.max != null)
        rules.push(b.max < 0 ? `needs a cut of ${Math.abs(b.max)}% or more (exactly −${Math.abs(b.max)}% counts; a smaller cut does not)` : `the change must be ${fmtPct(b.max)} or lower`);
    }
    return `${label}: ${rules.join(', and ')}`;
  };
  return `${[...byParam].map(part).join('; ')}.${ranged ? ' Outside what it can live with, it is not met.' : ''} An unchanged parameter counts as 0%. Other parameters are not part of this concern.`;
}

/** Score on the −3..+3 scale for a stance label (0 = same as doing nothing). */
export const STANCE_SCORE: Record<StanceLabel, number> = {
  endorse: 3,
  accept: 2,
  conditional: 1,
  no_stake: 0,
  oppose: -2,
  block: -3,
};
