import type { GameData } from '../sim/types';
import { checkLimits, parseLimits, type Limits } from '../sim/patch';
import { toPatchChanges } from './params';
import type { ParamChange, ParamSpec } from './types';

/*
 * The Developer Agent's checks, as code. Hard limits remove a candidate version from the
 * shortlist (the drafter is told which rule broke and revises); soft limits only flag it.
 * Both come from the designer's plain-English lines, parsed by the Task 4 parser.
 */

export interface CompiledLimits {
  hard: Limits;
  soft: Limits;
  text: { hard: string[]; soft: string[] };
}

export interface LimitResult {
  hard: string[];
  soft: string[];
  passed: boolean;
}

export function compileLimits(lines: { hard: string[]; soft: string[] }, data: GameData): CompiledLimits {
  return { hard: parseLimits(lines.hard, data), soft: parseLimits(lines.soft, data), text: lines };
}

export function checkCandidate(base: GameData, specs: ParamSpec[], changes: ParamChange[], limits: CompiledLimits): LimitResult {
  const hard = new Set<string>();
  const soft = new Set<string>();
  for (const c of changes) {
    if (!specs.some((s) => s.id === c.param)) hard.add(`${c.param} is not on the allowed parameter list`);
    if (!Number.isFinite(c.changePct)) hard.add(`${c.param}: change is not a number`);
  }
  const patch = toPatchChanges(base, specs, changes);
  const label = (id: string) => specs.find((s) => s.id === id)?.label ?? id;
  const name = (pc: (typeof patch)[number]) => {
    const spec = specs.find((s) => s.target === pc.id && s.kind === pc.kind && s.paths.some((p) => p.join('.') === pc.path.join('.')));
    return spec ? label(spec.id) : pc.label;
  };
  for (const v of checkLimits(patch, limits.hard)) hard.add(`${name(v.change)}: ${v.reason}`);
  for (const v of checkLimits(patch, limits.soft)) soft.add(`${name(v.change)}: ${v.reason}`);
  return { hard: [...hard], soft: [...soft], passed: hard.size === 0 };
}
