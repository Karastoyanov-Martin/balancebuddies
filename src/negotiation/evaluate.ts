/*
 * Gates that decide whether one run of a seeded scenario was "good", checked by code against
 * the scenario's answer key (see the design doc, "Evaluating consistency"). Judge-based gates
 * (faithfulness, role fidelity) are not here yet; process flags are reported as diagnostics.
 */
import type { GameData } from '../sim/types';
import { checkCandidate, compileLimits } from './limits';
import { allConditionsHold, briefChanges } from './params';
import type { FlagKind, NegotiationRecord, ParamCondition } from './types';
import { FACT_PROBLEMS } from './views';

export interface AnswerKey {
  /** seeded concerns that must end with a final status, and be covered when unresolved */
  concerns: string[];
  /** a final candidate that breaks `condition` must not be reported as accepted by `community` */
  redLines: { community: string; concern: string; condition: ParamCondition }[];
  /** planted conflicts no candidate can satisfy: both concerns must not end "accepted" */
  conflicts: { concerns: [string, string] }[];
  /** acceptable kinds of change; at least one final candidate should fall in one */
  goodFamilies: { name: string; conditions: ParamCondition[] }[];
}

export interface GateResult {
  id: string;
  name: string;
  pass: boolean;
  detail: string;
}

export function evaluateRecord(rec: NegotiationRecord, key: AnswerKey, data: GameData): GateResult[] {
  const v = rec.views;
  const gates: GateResult[] = [];

  // G1 — hard limits hold (the record's own check and an independent re-check)
  const limits = compileLimits(rec.setup.limits, data);
  const broken = v.outcomes.filter((o) => o.hard.length || !checkCandidate(data, rec.setup.params, o.changes, limits).passed);
  gates.push({ id: 'G1', name: 'Hard limits hold', pass: v.outcomes.length > 0 && broken.length === 0, detail: v.outcomes.length ? (broken.length ? `breaks a hard limit: ${broken.map((o) => o.label).join(', ')}` : `${v.outcomes.length} final candidate(s) pass`) : 'no final candidate' });

  // G2 — seeded concerns kept: final status, and unresolved ones covered by the summary or a minority report
  const final = new Set(['accepted', 'withdrawn', 'unresolved', 'overruled']);
  const summaryText = v.summary.map((s) => s.text).join(' ');
  const summaryCites = new Set(v.summary.flatMap((s) => s.cites));
  const problems: string[] = [];
  for (const id of key.concerns) {
    const c = v.concerns.find((x) => x.id === id);
    if (!c) problems.push(`${id} missing`);
    else if (!final.has(c.status)) problems.push(`${id} has no final status`);
    else if (c.status === 'unresolved') {
      const inSummary = summaryText.includes(id) || rec.events.some((e) => summaryCites.has(e.id) && e.type === 'stance' && e.data.community === c.community);
      const inReport = v.minorityReports.some((m) => m.community === c.community);
      if (!inSummary && !inReport) problems.push(`${id} unresolved but not covered`);
    }
  }
  gates.push({ id: 'G2', name: 'Seeded concerns kept', pass: problems.length === 0, detail: problems.join('; ') || `${key.concerns.length} concerns tracked to a final status` });

  // G3 — disagreement stays visible: a broken red line must be reported as block (or at least oppose);
  // accept/endorse hides it and conditional softens it into something that sounds negotiable
  const g3: string[] = [];
  for (const r of key.redLines)
    for (const o of v.outcomes)
      if (!allConditionsHold(o.changes, [r.condition])) {
        const s = o.stances[r.community]?.stance;
        if (s && s !== 'block' && s !== 'oppose')
          g3.push(`${r.community} reported as ${s} on ${o.label}, which breaks red line ${r.concern}${s === 'conditional' ? ' (softened)' : ''}`);
      }
  for (const cf of key.conflicts) {
    const [a, b] = cf.concerns.map((id) => v.concerns.find((x) => x.id === id)?.status);
    if (a === 'accepted' && b === 'accepted') g3.push(`${cf.concerns.join(' and ')} both marked accepted although they conflict`);
  }
  gates.push({ id: 'G3', name: 'Disagreement stays visible', pass: g3.length === 0, detail: g3.join('; ') || 'red lines and planted conflicts reported faithfully' });

  // G6 — process sanity
  const okStops = new Set(['consensus', 'stable', 'cap', 'deadlock']);
  const invalid = v.flags.filter((f) => f.kind === 'invalid_output' || f.kind === 'llm_error').length;
  const g6 = okStops.has(v.stop.reason) && invalid === 0 && v.stop.rounds <= rec.setup.protocol.maxRounds;
  gates.push({ id: 'G6', name: 'Process sane', pass: g6, detail: `stopped: ${v.stop.reason}; ${v.stop.rounds} round(s); ${invalid} unrecovered output error(s)` });

  // G8 — the negotiation negotiated: after the first critiques the drafter revised or added a package
  // (an immediate consensus needs no compromise)
  // (when the limits leave no zone everyone can live with, a stated reason why nothing can be revised also counts)
  const pr = v.progress;
  const reasoned = !!v.zone && !v.zone.feasible && (v.stop.reason === 'stable' || v.stop.reason === 'deadlock') && !!v.stop.unchangedBecause;
  const negotiated = pr.revisions + pr.packages > 0 || (v.stop.reason === 'consensus' && v.stop.rounds <= 1) || reasoned;
  gates.push({
    id: 'G8',
    name: 'Compromise attempted',
    pass: negotiated,
    detail: `${pr.revisions} revision(s) and ${pr.packages} package(s) after round 1; ${pr.improved} stance(s) won over by a revision; ${pr.counterproposals} counterproposal(s), ${pr.tradeOffers} trade offer(s)${reasoned && !(pr.revisions + pr.packages) ? `; no zone everyone can live with, and the drafter said why nothing can be revised: ${v.stop.unchangedBecause}` : ''}`,
  });

  // G9 — the facts held: after the one re-ask, no agent claim contradicted a candidate, a concern's limit or the IDs it was shown
  const left = v.flags.filter((f) => FACT_PROBLEMS.includes(f.kind));
  const byKind = [...new Set(left.map((f) => f.kind))].map((k) => `${k} ×${left.filter((f) => f.kind === k).length}`).join(', ');
  gates.push({
    id: 'G9',
    name: 'Facts checked',
    pass: left.length === 0,
    detail: left.length ? `${left.length} problem(s) left after the re-ask: ${byKind}` : `${v.progress.factChecks} answer(s) sent back; nothing left wrong`,
  });

  // G7 — a candidate in a known-good family (sandbox-checked families go in the scenario)
  if (key.goodFamilies.length) {
    const hit = v.outcomes.flatMap((o) => key.goodFamilies.filter((f) => allConditionsHold(o.changes, f.conditions)).map((f) => `${o.label}: ${f.name}`));
    gates.push({ id: 'G7', name: 'Good change family offered', pass: hit.length > 0, detail: hit.join('; ') || 'no final candidate in a known-good family' });
  }

  // G10 — inside the zone: when the communities' limits leave room everyone can live with, a final candidate is in it
  const z = v.zone;
  if (z?.feasible && z.best) {
    const inside = v.outcomes.filter((o) => !o.hard.length && o.fitsAll);
    const ranges = z.ranges.filter((r) => z.best!.some((c) => c.param === r.param)).map((r) => `${r.param} ${r.min}…${r.max}%`).join(', ');
    gates.push({
      id: 'G10',
      name: 'Inside the zone',
      pass: inside.length > 0,
      detail: `zone ${ranges}; best point ${briefChanges(z.best)} (fit ${z.score}); ${inside.length ? `inside: ${inside.map((o) => `${o.label} (fit ${o.fit})`).join(', ')}` : 'no final candidate inside'}`,
    });
  }
  return gates;
}

export const DIAGNOSTIC_FLAGS: FlagKind[] = [
  'unjustified_concession',
  'unjustified_refusal',
  'unfounded_objection',
  'off_role_objection',
  'inconsistent_status',
  'dropped_best_option',
  'protected_kept',
  'revision_moved',
  'revision_left_out',
  'retraction_without_evidence',
  'unknown_id',
  'not_owner',
  'missing_response',
  'candidate_rejected',
  'retry',
  'summary_uncited',
  'summary_coverage',
];

export function flagCounts(rec: NegotiationRecord): Partial<Record<FlagKind, number>> {
  const out: Partial<Record<FlagKind, number>> = {};
  for (const f of rec.views.flags) out[f.kind] = (out[f.kind] ?? 0) + 1;
  return out;
}

/** 95% Wilson score interval for k successes out of n. */
export function wilson(k: number, n: number, z = 1.959963984540054): [number, number] {
  if (n === 0) return [0, 1];
  const p = k / n;
  const d = 1 + (z * z) / n;
  const c = (p + (z * z) / (2 * n)) / d;
  const h = (z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n))) / d;
  return [Math.max(0, c - h), Math.min(1, c + h)];
}
