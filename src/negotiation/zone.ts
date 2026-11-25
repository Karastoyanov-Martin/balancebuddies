/*
 * The zone every community can live with, and the weighted best point inside it — arithmetic from the stated limits.
 *
 * A concern's limit says what its community can live with (minPct/maxPct) and, for a range, what fully satisfies it
 * (targetPct). An option's fit is the communities' influence weights × how far each community's concerns get
 * (severity-weighted: red line 3, major 2, minor 1), 0–100. The zone is every option no concern rules out; its best
 * point is the one with the highest fit (ties: the smaller change). This is a hint for the drafter and a measure for
 * the evaluation, never a decision: the communities still decide by their stances.
 */
import { concernSatisfaction, isRanged } from './params';
import type { ParamChange, ParamCondition, Severity, ZoneResult } from './types';

export interface ZoneConcern {
  id: string;
  community: string;
  severity: Severity;
  acceptIf: ParamCondition[];
}

export const SEVERITY_WEIGHT: Record<Severity, number> = { red_line: 3, major: 2, minor: 1 };

export interface Fit {
  /** 0–100, null when no concern has a limit */
  score: number | null;
  /** no concern with a limit is outside what its community can live with */
  acceptable: boolean;
  /** by community: 0–1, null when the community has no concern with a limit */
  perCommunity: Record<string, number | null>;
  /** the communities that cannot live with it, and the concerns it falls outside */
  outside: { community: string; concerns: string[] }[];
}

/** How well an option fits every community's limits. An option outside a concern's limit scores 0 on it. */
export function fitOf(changes: ParamChange[], concerns: ZoneConcern[], weights: Record<string, number>): Fit {
  const byCom = new Map<string, { sum: number; w: number }>();
  const out = new Map<string, string[]>();
  let acceptable = true;
  for (const k of concerns) {
    const s = concernSatisfaction(changes, k.acceptIf);
    if (s === undefined) continue;
    if (s === null) {
      acceptable = false;
      out.set(k.community, [...(out.get(k.community) ?? []), k.id]);
    }
    const e = byCom.get(k.community) ?? { sum: 0, w: 0 };
    e.sum += SEVERITY_WEIGHT[k.severity] * (s ?? 0);
    e.w += SEVERITY_WEIGHT[k.severity];
    byCom.set(k.community, e);
  }
  const perCommunity: Record<string, number | null> = {};
  for (const c of Object.keys(weights)) perCommunity[c] = null;
  let num = 0;
  let den = 0;
  for (const [c, e] of byCom) {
    const sat = e.w ? e.sum / e.w : 0;
    perCommunity[c] = sat;
    const w = weights[c] ?? 0;
    num += w * sat;
    den += w;
  }
  return { score: den ? (100 * num) / den : null, acceptable, perCommunity, outside: [...out].map(([community, cs]) => ({ community, concerns: cs })) };
}

const round1 = (v: number) => Math.round(v * 10) / 10;

/** The values to try for one parameter: a grid, the limits' own edges and targets, and 0. */
function valuesFor(param: string, concerns: ZoneConcern[], grid: number[]): number[] {
  const marks = concerns.flatMap((k) => k.acceptIf.filter((c) => c.param === param).flatMap((c) => [c.minPct, c.maxPct, c.targetPct])).filter((x): x is number => x != null);
  const lo = grid[0];
  const hi = grid[grid.length - 1];
  return [...new Set([...grid, ...marks.filter((m) => m >= lo - 1e-9 && m <= hi + 1e-9), 0].map(round1))].sort((a, b) => a - b);
}

export interface ZoneOptions {
  /** the values each parameter may take (default −10…+10 in 0.5 steps); the orchestrator passes what the limits allow */
  allowed?: (param: string) => number[];
}

const defaultGrid = Array.from({ length: 41 }, (_, i) => -10 + i * 0.5);

export function findZone(concerns: ZoneConcern[], weights: Record<string, number>, opts: ZoneOptions = {}): ZoneResult | null {
  const checkable = concerns.filter((k) => k.acceptIf.length);
  if (!checkable.length) return null;
  const params = [...new Set(checkable.flatMap((k) => k.acceptIf.map((c) => c.param)))].sort();
  const gridOf = (p: string) => (opts.allowed ? opts.allowed(p) : defaultGrid);
  const full = params.map((p) => valuesFor(p, checkable, gridOf(p)));
  // the fit only changes at a limit's edges and targets, and only a target makes it change in between: a parameter
  // without one is searched at its edges and 0 (the smaller change wins ties); too many combinations → edges only
  const edges = (i: number) => {
    const g = gridOf(params[i]);
    return valuesFor(params[i], checkable, [g[0], g[g.length - 1]]).filter((v) => full[i].includes(v));
  };
  const ranged = (p: string) => checkable.some((k) => k.acceptIf.some((c) => c.param === p && isRanged(c)));
  let values = params.map((p, i) => (ranged(p) ? full[i] : edges(i)));
  if (values.reduce((n, v) => n * v.length, 1) > 400_000) values = params.map((_, i) => edges(i));

  const toChanges = (vals: number[]): ParamChange[] => params.flatMap((param, i) => (Math.abs(vals[i]) >= 0.05 ? [{ param, changePct: vals[i] }] : []));
  let best: { vals: number[]; score: number; size: number } | null = null;
  const vals = new Array<number>(params.length).fill(0);
  const walk = (i: number) => {
    if (i === params.length) {
      const f = fitOf(toChanges(vals), checkable, weights);
      if (!f.acceptable || f.score == null) return;
      const size = vals.reduce((s, v) => s + Math.abs(v), 0);
      if (!best || f.score > best.score + 1e-9 || (Math.abs(f.score - best.score) <= 1e-9 && size < best.size - 1e-9)) best = { vals: [...vals], score: f.score, size };
      return;
    }
    for (const v of values[i]) {
      vals[i] = v;
      walk(i + 1);
    }
  };
  walk(0);

  if (!best) {
    // why there is no zone: concerns of different communities whose ranges on one parameter do not overlap
    const conflicts: ZoneResult['conflicts'] = [];
    for (const param of params) {
      const iv = checkable.flatMap((k) => {
        const cs = k.acceptIf.filter((c) => c.param === param);
        if (!cs.length) return [];
        const lo = Math.max(...cs.map((c) => c.minPct ?? -Infinity));
        const hi = Math.min(...cs.map((c) => c.maxPct ?? Infinity));
        return [{ k, lo, hi }];
      });
      for (let i = 0; i < iv.length; i++)
        for (let j = i + 1; j < iv.length; j++)
          if (iv[i].k.community !== iv[j].k.community && (iv[i].hi < iv[j].lo - 1e-9 || iv[j].hi < iv[i].lo - 1e-9)) conflicts.push({ param, a: iv[i].k.id, b: iv[j].k.id });
    }
    return { feasible: false, best: null, score: null, perCommunity: {}, ranges: [], conflicts };
  }
  const b: { vals: number[]; score: number } = best;
  const perCommunity = Object.fromEntries(Object.entries(fitOf(toChanges(b.vals), checkable, weights).perCommunity).filter((e): e is [string, number] => e[1] != null));
  // the range of each parameter with the others held at the best point
  const ranges = params.map((param, i) => {
    const ok = full[i].filter((v) => {
      const trial = [...b.vals];
      trial[i] = v;
      return fitOf(toChanges(trial), checkable, weights).acceptable;
    });
    return { param, min: Math.min(...ok), max: Math.max(...ok) };
  });
  return { feasible: true, best: toChanges(b.vals), score: round1(b.score), perCommunity, ranges, conflicts: [] };
}

const pct = (v: number) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${Math.abs(Math.round(v * 10) / 10)}%`;

export interface ZoneText {
  /** community name by id */
  name: (community: string) => string;
  /** a concern by id: its community, severity and limit */
  concern: (id: string) => ZoneConcern | undefined;
  /** parameter label by id */
  label: (param: string) => string;
  /** a set of changes in words */
  describe: (changes: ParamChange[]) => string;
  /** the full range a parameter could take (ranges that span it are not worth a line) */
  span?: [number, number];
}

/** The zone in a few lines for the drafter: what everyone can live with and the best point, or why there is none. */
export function zoneLines(z: ZoneResult, t: ZoneText): string[] {
  const [lo, hi] = t.span ?? [-10, 10];
  if (z.feasible && z.best) {
    const changed = new Set(z.best.map((c) => c.param));
    const words = (r: ZoneResult['ranges'][number]) => `${t.label(r.param)} from ${pct(r.min)} to ${pct(r.max)}`;
    const limited = z.ranges.filter((r) => r.min > lo + 1e-9 || r.max < hi - 1e-9);
    // what the best point changes first; the other parameters' limits after it
    const ranges = limited.filter((r) => changed.has(r.param)).map(words);
    const other = limited.filter((r) => !changed.has(r.param)).map(words);
    const who = Object.entries(z.perCommunity)
      .sort((a, b) => a[1] - b[1])
      .map(([c, s]) => `${t.name(c)} ${Math.round(s * 100)}%`)
      .join(', ');
    return [
      `Every community can live with: ${ranges.join('; ') || 'any change within the limits'}${other.length ? `; the other limits: ${other.join('; ')}` : ''} (each range with the other parameters at the point below).`,
      `Best point inside it by the designer's priorities: ${t.describe(z.best)} — how far each community's concerns get there: ${who}.`,
      'Offer the best point as a candidate, or say in its responses why not; the communities decide by their stances.',
    ];
  }
  const need = (id: string, param: string) => {
    const k = t.concern(id);
    if (!k) return id;
    const cs = k.acceptIf.filter((c) => c.param === param);
    const min = cs.find((c) => c.minPct != null)?.minPct;
    const max = cs.find((c) => c.maxPct != null)?.maxPct;
    const bound = [max != null ? `${pct(max)} or lower` : '', min != null ? `${pct(min)} or higher` : ''].filter(Boolean).join(' and ');
    return `${id} (${t.name(k.community)}, ${k.severity.replace('_', ' ')}) can live with ${t.label(param)} ${bound}`;
  };
  const why = z.conflicts.map((c) => `${need(c.a, c.param)}, but ${need(c.b, c.param)}`);
  return [
    `No option is inside what every community can live with${why.length ? `: ${why.join('; ')}` : ''}.`,
    'A package on another parameter or breakpoint may still win one side (rule 2); otherwise keep a variant for each side (rule 3) and say in unchangedBecause why nothing more can be revised.',
  ];
}
