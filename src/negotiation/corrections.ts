/*
 * Corrections: the re-ask after a fact check. The agent sees its previous answer and the chair's list, and returns
 * fixes for the listed items only. Code applies them to the first answer, so a correction can fix what was named
 * but cannot change anything else (a full redraw used to bring new mistakes into parts that were right).
 */
import type { Problem } from './factcheck';
import { describeChanges, normaliseChanges } from './params';
import type { CritiqueFix, CritiqueOutput, DrafterCandidateOut, DrafterFix, DrafterOutput, StanceOut } from './roles';
import type { ParamChange, ParamSpec } from './types';

const sameChanges = (a: ParamChange[], b: ParamChange[]) =>
  a.length === b.length && a.every((x) => b.some((y) => y.param === x.param && Math.abs(y.changePct - x.changePct) < 1e-9));

/** Candidates whose stances the critique correction may replace, and whether the new concern may change. */
export function critiqueTargets(problems: Problem[]): { labels: Set<string>; newConcern: boolean } {
  return {
    labels: new Set(problems.filter((p) => p.ref && p.kind !== 'late_concern_rejected').map((p) => p.ref!)),
    newConcern: problems.some((p) => p.kind === 'late_concern_rejected'),
  };
}

export function applyCritiqueFix(prev: CritiqueOutput, fix: CritiqueFix, problems: Problem[]): CritiqueOutput {
  const t = critiqueTargets(problems);
  const fixed = new Map(fix.stances.filter((s) => t.labels.has(s.candidate)).map((s) => [s.candidate, s]));
  // a corrected stance takes the place of every stance its candidate had (two become one); a missing one is added
  const stances: StanceOut[] = [];
  const placed = new Set<string>();
  for (const s of prev.stances) {
    const f = fixed.get(s.candidate);
    if (!f) stances.push(s);
    else if (!placed.has(s.candidate)) {
      stances.push(f);
      placed.add(s.candidate);
    }
  }
  for (const [label, f] of [...fixed].sort(([a], [b]) => a.localeCompare(b))) if (!placed.has(label)) stances.push(f);
  return {
    ...prev,
    stances,
    // a corrected stance comes with its own counterproposal (or none, if it now accepts)
    counterproposals: [
      ...prev.counterproposals.filter((c) => !fixed.has(c.candidate)),
      ...fix.counterproposals.filter((c) => fixed.has(c.candidate)),
    ],
    newConcern: t.newConcern ? fix.newConcern : prev.newConcern,
  };
}

/** What the drafter correction may change: candidate–concern responses, whole candidates, expected effects. */
export function drafterTargets(problems: Problem[]): { responses: Map<string, Set<string>>; whole: Set<string>; effects: Set<string>; droppable: Set<string> } {
  const responses = new Map<string, Set<string>>();
  for (const p of problems)
    if (p.kind === 'wrong_check' && p.ref && p.concern) {
      if (!responses.has(p.ref)) responses.set(p.ref, new Set());
      responses.get(p.ref)!.add(p.concern);
    }
  const whole = new Set(problems.filter((p) => ['label_move', 'duplicate_candidate', 'protected_kept', 'dropped_best_option'].includes(p.kind) && p.ref).map((p) => p.ref!));
  const effects = new Set(problems.filter((p) => p.kind === 'bad_reference' && p.ref).map((p) => p.ref!));
  // a full table: the drafter may withdraw one of these to make room for a revision it wants to keep
  const droppable = new Set(problems.flatMap((p) => p.droppable ?? []));
  return { responses, whole, effects, droppable };
}

export function applyDrafterFix(prev: DrafterOutput, fix: DrafterFix, problems: Problem[]): DrafterOutput {
  const t = drafterTargets(problems);
  const used = new Set(prev.candidates.map((c) => c.label));
  // whole candidates: a named label may be replaced or dropped; a replacement may also go under a label nobody uses
  const drop = new Set(fix.drop.filter((l) => t.whole.has(l) || t.droppable.has(l)));
  const inPlace = new Map(fix.candidates.filter((c) => t.whole.has(c.label) && used.has(c.label)).map((c) => [c.label, c]));
  // a new label only stands in for a named candidate (e.g. a variant moved off a label): at most one per name
  const added = fix.candidates.filter((c) => !used.has(c.label) && t.whole.size > 0).slice(0, t.whole.size);
  let list = prev.candidates.filter((c) => !drop.has(c.label)).map((c) => inPlace.get(c.label) ?? c);
  for (const a of added) if (!list.some((c) => c.label === a.label)) list.push(a);
  // responses: only the named candidate–concern pairs
  list = list.map((c) => {
    const allowed = t.responses.get(c.label);
    const fixes = allowed ? fix.responses.filter((r) => r.candidate === c.label && allowed.has(r.concern)) : [];
    const eff = t.effects.has(c.label) ? fix.effects.find((e) => e.candidate === c.label) : undefined;
    if (!fixes.length && !eff) return c;
    const responses = c.responses.map((r) => {
      const f = fixes.find((x) => x.concern === r.concern);
      return f ? { concern: r.concern, status: f.status, why: f.why } : r;
    });
    for (const f of fixes) if (!responses.some((r) => r.concern === f.concern)) responses.push({ concern: f.concern, status: f.status, why: f.why });
    return { ...c, responses, ...(eff ? { expectedEffect: eff.expectedEffect, effectEvidence: eff.effectEvidence } : {}) };
  });
  return { ...prev, candidates: list };
}

// ───────────────────── options that have to stay ─────────────────────

/** An option the chair keeps on the table as it is: the protected one, or the only one some community accepts. */
export interface MustStay {
  label: string;
  version: number;
  changes: ParamChange[];
  /** why it stays, as a clause: "the protected option (…)", "the only option Riftbeast enjoyers accepts" */
  why: string;
  protected: boolean;
}

export interface KeepPlan {
  /** the answer with every option that has to stay on the table as it was */
  candidates: DrafterCandidateOut[];
  /** revisions the chair put under a new label (they stay the drafter's proposals; only the label changed); existing: the
   * revision has the changes another option has now, so it went back under that option's own label */
  moved: { from: string; version: number; to: string; why: string; existing?: boolean }[];
  /** revisions left out: the table had no room (or no free label) for them */
  leftOut: { label: string; version: number; why: string; changes: ParamChange[] }[];
  /** options the drafter dropped, put back by the chair */
  putBack: { label: string; version: number; why: string; protected: boolean }[];
  /** labels the chair filled in with the option as it was */
  restored: Set<string>;
}

/**
 * The chair keeps every option that has to stay on the table as it is. A revision of one goes under the next free
 * label when the table has room; with no room it is left out. A dropped one is put back, even past the cap (the
 * drafter was asked first, see keepProblems). Content decides, not labels: an option whose changes are on the
 * table under any label is kept already.
 */
export function keepOptions(
  answer: DrafterCandidateOut[],
  must: MustStay[],
  o: {
    cap: number;
    used: Iterable<string>;
    labels: readonly string[];
    restore: (m: MustStay) => DrafterCandidateOut;
    /** the live options' current changes: a revision equal to one of them goes back under that option's own label */
    latest?: Map<string, ParamChange[]>;
  },
): KeepPlan {
  const list = answer.slice(0, o.cap);
  const plan: KeepPlan = { candidates: list, moved: [], leftOut: [], putBack: [], restored: new Set() };
  const taken = new Set([...o.used, ...answer.map((c) => c.label)]);
  const onTable = (changes: ParamChange[]) => list.some((c) => sameChanges(normaliseChanges(c.changes), changes));
  for (const m of must) {
    if (onTable(normaliseChanges(m.changes))) continue;
    plan.restored.add(m.label);
    const i = list.findIndex((c) => c.label === m.label);
    if (i < 0) {
      list.push(o.restore(m));
      plan.putBack.push({ label: m.label, version: m.version, why: m.why, protected: m.protected });
      continue;
    }
    const revision = list[i];
    list[i] = o.restore(m);
    const changes = normaliseChanges(revision.changes);
    if (onTable(changes)) continue; // the revision is on the table already, under another label
    const own = [...(o.latest ?? [])].find(([label, ch]) => label !== m.label && sameChanges(normaliseChanges(ch), changes))?.[0];
    if (own && list.length < o.cap) {
      list.push({ ...revision, label: own, basedOn: own }); // an option the drafter moved onto this label: it keeps its own
      plan.moved.push({ from: m.label, version: m.version, to: own, why: m.why, existing: true });
      continue;
    }
    const free = o.labels.find((l) => !taken.has(l));
    if (free && list.length < o.cap) {
      taken.add(free);
      list.push({ ...revision, label: free, basedOn: m.label });
      plan.moved.push({ from: m.label, version: m.version, to: free, why: m.why });
    } else plan.leftOut.push({ label: m.label, version: m.version, why: m.why, changes });
  }
  return plan;
}

/**
 * When the chair cannot keep a revision because the table is full, the drafter decides: withdraw another option to
 * make room, or keep the option as it was. Only options that do not have to stay can be withdrawn; with none, there
 * is nothing to ask and the chair leaves the revision out.
 */
export function keepProblems(plan: KeepPlan, must: MustStay[], cap: number, params: ParamSpec[]): Problem[] {
  const describe = (ch: ParamChange[]) => describeChanges(ch, params);
  const stays = new Set(must.map((m) => m.label));
  const droppable = plan.candidates.map((c) => c.label).filter((l) => !stays.has(l));
  if (!droppable.length) return [];
  const kind = (m: { label: string }) => (must.find((x) => x.label === m.label)?.protected ? 'protected_kept' : 'dropped_best_option');
  const changesOf = (label: string) => must.find((m) => m.label === label)!.changes;
  const out: Problem[] = plan.leftOut.map((l) => ({
    kind: kind(l),
    ref: l.label,
    droppable,
    message: `${l.label} (${describe(changesOf(l.label))}) is ${l.why}, so the chair keeps it on the table as it is. The table is full (${cap} options), so your revision of it (${describe(l.changes)}) can stay only if you withdraw another option: give the revision under a new label and put the label you withdraw in "drop" (one of ${droppable.join(', ')}) — or return ${l.label} as it was and leave the revision out`,
    short: `${l.label}: ${l.why}; no room on the table for your revision of it`,
  }));
  if (plan.candidates.length > cap)
    for (const p of plan.putBack)
      out.push({
        kind: kind(p),
        ref: p.label,
        droppable,
        message: `${p.label} (${describe(changesOf(p.label))}) is ${p.why}, so the chair keeps it on the table: return it as it was. With it the table has ${plan.candidates.length} options, more than ${cap}: withdraw another one (put its label in "drop": one of ${droppable.join(', ')})`,
        short: `${p.label}: ${p.why}; it stays, so withdraw another option to make room`,
      });
  return out;
}
