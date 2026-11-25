/*
 * Measuring a candidate before it is reported: play it in the combat sandbox against the baseline on the
 * same seeds. A parameter the board never exercises (changing it by half leaves every fight identical) is
 * reported as untested, so a package that leans on it cannot pass as a measured win.
 */
import { runBatch, type BatchSummary } from '../sim/batch';
import { ciPts } from '../sim/compare';
import type { GameData, Placement } from '../sim/types';
import { applyChanges } from './params';
import type { EffectResult, ParamChange, ParamSpec } from './types';

export type EffectHook = (changes: ParamChange[]) => EffectResult | null;

const sameFights = (a: BatchSummary, b: BatchSummary) =>
  a.winsA === b.winsA && a.draws === b.draws && Math.abs(a.avgDuration - b.avgDuration) < 1e-9 && (a.winners ?? []).every((w, i) => w === b.winners?.[i]);

export function sandboxEffects(opts: { data: GameData; params: ParamSpec[]; placements: Placement[]; board: string; fights: number; seedStart?: number }): EffectHook {
  const seed = opts.seedStart ?? 1;
  const baseline = runBatch(opts.data, opts.placements, opts.fights, seed);
  const probeN = Math.min(opts.fights, 40);
  const probeBase = runBatch(opts.data, opts.placements, probeN, seed);
  const exercised = new Map<string, boolean>();
  const isExercised = (param: string) => {
    if (!exercised.has(param)) {
      const probe = runBatch(applyChanges(opts.data, opts.params, [{ param, changePct: -50 }]), opts.placements, probeN, seed);
      exercised.set(param, !sameFights(probe, probeBase));
    }
    return exercised.get(param)!;
  };
  return (changes) => {
    if (!changes.length) return null;
    const after = runBatch(applyChanges(opts.data, opts.params, changes), opts.placements, opts.fights, seed);
    return {
      board: opts.board,
      fights: opts.fights,
      baselineWinRate: baseline.winRateA,
      winRate: after.winRateA,
      deltaPts: Math.round((after.winRateA - baseline.winRateA) * 1000) / 10,
      ciPts: Math.round(ciPts(baseline, after) * 10) / 10,
      untested: changes.map((c) => c.param).filter((p) => !isExercised(p)),
    };
  };
}

/** "−2.0 pts ±2.1 on Riftbeast 7 vs Executioner (200 fights); untested here: …" */
export function describeEffect(e: EffectResult, label: (param: string) => string): string {
  const d = `${e.deltaPts > 0 ? '+' : e.deltaPts < 0 ? '−' : '±'}${Math.abs(e.deltaPts).toFixed(1)} pts`;
  return `${d} (95% ±${e.ciPts.toFixed(1)}) for the blue side on "${e.board}", ${e.fights} paired fights${e.untested.length ? `; untested here (the board never uses it): ${e.untested.map(label).join(', ')}` : ''}`;
}
