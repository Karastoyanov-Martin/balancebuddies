/*
 * Negotiation setups for any issue, built from the prototype's own data (Tasks 1–2 → Task 3).
 *
 * paramsFor() — the numbers on the table. For every unit and trait an issue names (Task 1's `affected`), template
 * parameters straight from the game data (patch 18.5): a unit's attack damage or its ability's numbers, and its
 * health; a trait's values, one parameter per breakpoint when only one or two breakpoints carry the effect, else one
 * for all of them. Labels, descriptions and reach lines are written from the data, and say what the data does not know
 * (how often a breakpoint is reached). Current values are read from the data when a run starts.
 *
 * setupFromBrief() — the whole setup: the issue, the communities at the table with their concerns in plain words
 * (their own agents state what each means in numbers in round 0, the way the strategy asks), the designer's priorities
 * and limits, and the evidence from Task 1. The seeded scenarios (scenarios.ts) stay as the engine's test cases.
 */
import type { GameData, TraitDef, UnitDef } from '../sim/types';
import { paramValues, validateParamSpecs } from './params';
import { DEFAULT_PROTOCOL, OPTIONAL_STOP_RULES, type CommunitySpec, type ConcernSpec, type EvidenceItem, type NegotiationSetup, type ParamSpec, type Severity, type StopRuleId } from './types';

export type Strategy = 'flexible' | 'standing' | 'strict';
export const STRATEGIES: Strategy[] = ['flexible', 'standing', 'strict'];

/** the seeded scenario that plays each strategy for the Riftbeast issue (the CLI's test cases) */
export const SEEDED_STRATEGY: Record<string, Strategy> = { 'riftbeast-range': 'flexible', 'riftbeast-main': 'standing', 'riftbeast-deadlock': 'strict' };

/** a setup's strategy, from its scenario id: a seeded scenario, or "<issue>--<strategy>" for one built here */
export function strategyOf(scenarioId: string): Strategy | null {
  if (SEEDED_STRATEGY[scenarioId]) return SEEDED_STRATEGY[scenarioId];
  const s = scenarioId.split('--').pop() as Strategy;
  return STRATEGIES.includes(s) ? s : null;
}

/** at most this many parameters on the table (a long list makes the drafter's job and the prompts worse) */
export const MAX_PARAMS = 10;

const POWER: Record<string, 'damage' | 'healing' | 'shield'> = {
  dmg: 'damage',
  dot: 'damage',
  empower: 'damage',
  extraAttack: 'damage',
  heal: 'healing',
  healAlly: 'healing',
  shield: 'shield',
  shieldAlly: 'shield',
};

const fmt = (v: number, unit?: string) => `${Math.round(v * 100) / 100}${unit === '%' ? '%' : unit === 's' ? ' s' : ''}`;
const shorten = (t: string, n: number) => (t.length <= n ? t : `${t.slice(0, n - 1).replace(/\s+\S*$/, '')}…`);
const traitNames = (data: GameData, u: UnitDef) => u.traits.map((t) => data.traits[t]?.name ?? t).join(', ');

function traitParams(t: TraitDef): ParamSpec[] {
  const out: ParamSpec[] = [];
  const named = (label: string, bp?: number) => {
    const own = label.toLowerCase().startsWith(t.name.toLowerCase()) ? label.slice(t.name.length).trim() : label;
    return `${t.name}${bp != null ? ` ${bp}+` : ''} ${own}`;
  };
  t.params.forEach((p, i) => {
    // counts and special rules do not scale by a percentage
    if (p.scope === 'special' || p.unit === 'stacks') return;
    const team = p.scope === 'team' ? ' for the whole team' : '';
    if (p.same) {
      if (!p.values[0]) return;
      out.push({
        id: `${t.id}.${p.key}`,
        label: named(p.label),
        description: `${p.label}${team}, the same at every ${t.name} breakpoint (${t.breakpoints.join('/')}): ${fmt(p.values[0], p.unit)}. The trait: ${t.description}`,
        reach: `Every board that activates ${t.name} (${t.breakpoints[0]}+).`,
        kind: 'trait',
        target: t.id,
        paths: [['params', i, 'values', 0]],
      });
      return;
    }
    const at = p.values.map((_, j) => j).filter((j) => j >= (p.from ?? 0) && p.values[j]);
    if (!at.length) return;
    if (at.length <= 2) {
      // one parameter per breakpoint: the drafter can aim a change at the bigger boards only
      for (const j of at) {
        const bp = t.breakpoints[j];
        const instead = j === at[1] ? ` It is used instead of the ${t.breakpoints[at[0]]}+ value.` : '';
        out.push({
          id: `${t.id}.${p.key}@${bp}`,
          label: named(p.label, bp),
          description: `${p.label}${team} while a board fields ${bp} or more ${t.name}: ${fmt(p.values[j], p.unit)}.${instead} A trait breakpoint, not a star level. The trait: ${t.description}`,
          reach: j === 0 ? `Every board that activates ${t.name} (${bp}+).` : `Only boards that reach ${bp} ${t.name}. How often that happens is not in the data.`,
          kind: 'trait',
          target: t.id,
          paths: [['params', i, 'values', j]],
        });
      }
      return;
    }
    out.push({
      id: `${t.id}.${p.key}`,
      label: named(p.label),
      description: `${p.label}${team} at each ${t.name} breakpoint (${at.map((j) => `${t.breakpoints[j]}: ${fmt(p.values[j], p.unit)}`).join(', ')}); a change applies to every breakpoint by the same share. The trait: ${t.description}`,
      reach: `Every board that activates ${t.name} (${t.breakpoints[at[0]]}+); how many reach each breakpoint is not in the data.`,
      kind: 'trait',
      target: t.id,
      paths: at.map((j) => ['params', i, 'values', j]),
    });
  });
  return out;
}

function unitParams(data: GameData, u: UnitDef): ParamSpec[] {
  const who = `${u.name} (${u.cost}-cost; ${traitNames(data, u)})`;
  const reach = `Every board that plays ${u.name}${u.traits.length ? `, as part of ${traitNames(data, u)} or not` : ''}.`;
  const out: ParamSpec[] = [];
  if (u.flavor === 'AD' && u.ad.some((x) => x > 0))
    out.push({ id: `${u.id}.ad`, label: `${u.name} attack damage (1★/2★/3★)`, description: `Base attack damage of ${who} at every star level.`, reach, kind: 'unit', target: u.id, paths: [['ad', 0], ['ad', 1], ['ad', 2]] });
  // the ability's numbers, one parameter per kind (damage, shield, healing), on the unit's own scaling (AP or AD)
  const key = u.flavor === 'AP' ? 'ap' : 'ad';
  const kinds = new Map<'damage' | 'healing' | 'shield', (string | number)[][]>();
  u.ability.effects.forEach((e, i) => {
    const kind = POWER[(e as { t: string }).t];
    const v = (e as { v?: unknown }).v;
    if (!kind || v == null) return;
    const arr = Array.isArray(v) ? { path: ['ability', 'effects', i, 'v'], vals: v } : { path: ['ability', 'effects', i, 'v', key], vals: (v as Record<string, unknown>)[key] };
    if (!Array.isArray(arr.vals) || arr.vals.length !== 3 || !arr.vals.every((x) => typeof x === 'number' && x > 0)) return;
    kinds.set(kind, [...(kinds.get(kind) ?? []), ...[0, 1, 2].map((s) => [...arr.path, s])]);
  });
  for (const [kind, paths] of kinds) {
    const scale = key === 'ap' ? 'written at 100 AP' : 'in % of the unit’s attack damage';
    out.push({
      id: `${u.id}.ability-${kind}`,
      label: `${u.name} ability ${kind} (1★/2★/3★)`,
      description: `The ${kind} numbers of ${u.name}’s ability ${u.ability.name} at every star level (${scale}); a change scales them all by the same share. The ability: ${shorten(u.ability.text, 220)}`,
      reach,
      kind: 'unit',
      target: u.id,
      paths,
    });
  }
  out.push({ id: `${u.id}.hp`, label: `${u.name} health (1★/2★/3★)`, description: `Base health of ${who} at every star level.`, reach, kind: 'unit', target: u.id, paths: [['hp', 0], ['hp', 1], ['hp', 2]] });
  return out;
}

/** The parameters for an issue: its traits first (the mechanics), then its units, most expensive first; at most MAX_PARAMS. */
export function paramsFor(affected: string[], data: GameData): ParamSpec[] {
  const traits = affected.map((id) => data.traits[id]).filter((t): t is TraitDef => !!t);
  const units = affected.map((id) => data.units[id]).filter((u): u is UnitDef => !!u).sort((a, b) => b.cost - a.cost);
  const all = [...traits.flatMap(traitParams), ...units.flatMap((u) => unitParams(data, u))];
  const seen = new Set<string>();
  const unique = all.filter((p) => !seen.has(p.id) && seen.add(p.id));
  const ok = unique.filter((p) => !validateParamSpecs(data, [p]).length && paramValues(data, p).length === p.paths.length);
  return ok.slice(0, MAX_PARAMS);
}

/** What Tasks 1–2 hand to Task 3 (the shapes of the prototype's store, kept loose so the engine does not depend on the UI). */
export interface BriefInput {
  issue: { id: string; title: string; summary: string; conditions?: string; affected: string[]; quant: string[]; qual: string[] };
  communities: {
    id: string;
    name: string;
    description: string;
    weight: number;
    included: boolean;
    concerns: string[];
    /** quotes from the feedback (and, from the Persona Creator, statistics lines) this community's agents may cite */
    evidence: string[];
    representatives: { id: string; name: string; need: string }[];
    /** optional (Persona Creator): what each evidence line is; a 'stat' line becomes stat:<community>-N */
    evidenceNotes?: ({ kind: 'feedback' | 'stat' } | null)[];
    /** optional (Persona Creator): per concern, the indices of the evidence it rests on (else its first two lines) */
    concernNotes?: ({ evidence: number[] } | null)[];
  }[];
  priorities: { text: string }[];
  /** the designer's limits in plain English (parsed and enforced by code where it can) */
  limits: string[];
  maxRounds?: number;
  /** stopping rules the designer switched off in Task 3 (only the optional ones count) */
  stopRulesOff?: StopRuleId[];
  strategy: Strategy;
}

/** each community's main concern (its first) and the rest, by strategy */
const SEVERITY: Record<Strategy, [Severity, Severity]> = { flexible: ['major', 'minor'], standing: ['major', 'minor'], strict: ['red_line', 'major'] };
const LIMIT_STYLE = { flexible: 'range', standing: 'target', strict: 'red_line' } as const;

/** The issue's summary, where it shows, and the rules of its traits that have no number on the table. */
function issueSummary(b: BriefInput, data: GameData): string {
  const params = paramsFor(b.issue.affected, data);
  const rules = b.issue.affected
    .map((id) => data.traits[id])
    .filter((t): t is TraitDef => !!t && !params.some((p) => p.target === t.id))
    .map((t) => `${t.name}: ${t.description}`);
  return [b.issue.summary, b.issue.conditions ? `Where it shows: ${b.issue.conditions}` : '', rules.length ? `Rules in play: ${rules.join(' ')}` : ''].filter(Boolean).join(' ');
}

/** A negotiation setup for the issue and communities of Tasks 1–2, with parameters from the game data. */
export function setupFromBrief(b: BriefInput, data: GameData): NegotiationSetup {
  const shared: EvidenceItem[] = [
    ...b.issue.quant.map((text, i) => ({ id: `stat:s${i + 1}`, kind: 'stat' as const, text, source: 'Task 1 statistics' })),
    ...b.issue.qual.map((text, i) => ({ id: `fb:t${i + 1}`, kind: 'feedback' as const, text, source: 'Task 1 feedback themes' })),
  ];
  const evidence: EvidenceItem[] = [...shared];
  let k = 0;
  const communities: CommunitySpec[] = b.communities
    .filter((c) => c.included && c.weight > 0 && c.concerns.some((t) => t.trim()))
    .map((c) => {
      // each line keeps its index in c.evidence, so a concern's evidence indices still point at it
      const lines = c.evidence.map((text, i) => ({ text, i, kind: c.evidenceNotes?.[i]?.kind === 'stat' ? ('stat' as const) : ('feedback' as const) })).filter((x) => x.text.trim());
      const own: EvidenceItem[] = lines.map((x, n) => ({ id: `${x.kind === 'stat' ? 'stat' : 'fb'}:${c.id}-${n + 1}`, kind: x.kind, text: x.text, source: `Task 2 · ${c.name}` }));
      evidence.push(...own);
      const idAt = new Map(lines.map((x, n) => [x.i, own[n].id]));
      const concerns: ConcernSpec[] = c.concerns
        .map((text, i) => ({ text, at: c.concernNotes?.[i]?.evidence }))
        .filter((x) => x.text.trim())
        .map((x, i) => ({
          id: `K${++k}`,
          text: x.text.trim(),
          severity: SEVERITY[b.strategy][i === 0 ? 0 : 1],
          kind: 'value' as const,
          // the Persona Creator's own evidence for this concern (none for a concern it inferred), else the first two lines
          evidence: x.at ? x.at.map((j) => idAt.get(j)).filter((id): id is string => !!id) : own.slice(0, 2).map((e) => e.id),
        }));
      const reps = c.representatives.length ? c.representatives : [{ id: `${c.id}-1`, name: `${c.name} rep`, need: c.concerns[0] ?? c.description }];
      return {
        id: c.id,
        name: c.name,
        description: c.description,
        weight: c.weight,
        representatives: reps.map((r) => ({ id: r.id, name: r.name, focus: r.need.trim() || c.description })),
        concerns,
        evidence: [...shared.map((e) => e.id), ...own.map((e) => e.id)],
      };
    });
  return {
    schema: 'balancebuddies.negotiation-setup/draft-0.2',
    scenarioId: `${b.issue.id}--${b.strategy}`,
    issue: { id: b.issue.id, title: b.issue.title, summary: issueSummary(b, data) },
    params: paramsFor(b.issue.affected, data),
    limits: { hard: b.limits.map((l) => l.trim()).filter(Boolean), soft: [] },
    priorities: b.priorities.map((p) => p.text.trim()).filter(Boolean).map((text, i) => ({ id: `P${i + 1}`, rank: i + 1, text })),
    communities,
    evidence,
    protocol: {
      ...DEFAULT_PROTOCOL,
      maxRounds: Math.max(1, Math.min(6, Math.round(b.maxRounds ?? DEFAULT_PROTOCOL.maxRounds))),
      limitStyle: LIMIT_STYLE[b.strategy],
      ...(b.stopRulesOff?.some((r) => OPTIONAL_STOP_RULES.includes(r)) ? { stopRulesOff: b.stopRulesOff.filter((r) => OPTIONAL_STOP_RULES.includes(r)) } : {}),
    },
  };
}

/** Problems that keep a setup from running (an empty table, nothing to change). */
export function setupProblems(s: NegotiationSetup, data: GameData): string[] {
  const out: string[] = [];
  if (s.communities.length < 2) out.push('At least two communities with a concern must be at the table (Task 2).');
  if (!s.params.length) out.push('The issue names no unit or trait with numbers that can change (Task 1).');
  out.push(...validateParamSpecs(data, s.params));
  return out;
}
