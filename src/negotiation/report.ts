/*
 * Batch report: what a set of saved runs says about the system — how runs stopped, the gates with Wilson intervals,
 * the fact check (answers sent back, corrections, problems left), the negotiation itself, time and cost. Pure: built
 * from the JSONL records only, so it can be re-run on any batch.
 */
import { wilson } from './evaluate';
import { describeChanges } from './params';
import type { NegotiationRecord } from './types';

export type ReportRecord = NegotiationRecord & { gates?: { id: string; name: string; pass: boolean }[] };

export interface BatchSummary {
  label: string;
  runs: number;
  scenario: string;
  setup: string;
  stops: Record<string, number>;
  /** final consensus candidates, by their changes */
  consensusOn: Record<string, number>;
  meanRounds: number;
  /** per gate: runs passed and runs it applied to (G7 and G10 only apply to some scenarios and runs) */
  gates: { id: string; name: string; pass: number; applied: number }[];
  goodRuns: number;
  answersSentBack: number;
  corrections: { asked: number; usable: number };
  redos: number;
  problemsLeft: number;
  errors: Record<string, number>;
  flags: Record<string, number>;
  /** moved: revisions of an option that had to stay, which the chair put under a new label (counted in revisions too) */
  negotiation: { revisions: number; moved: number; packages: number; improved: number; worsened: number; counterproposals: number; tradeOffers: number };
  lateConcerns: number;
  /** runs whose limits leave a zone everyone can live with; how many ended inside it; over those, Σ best final fit ÷ best point's fit */
  zone: { runs: number; inside: number; ratioSum: number };
  cost: number | null;
  seconds: number;
  calls: number;
  reasoningTokens: number;
}

const ERROR_FLAGS = new Set(['llm_error', 'invalid_output', 'retry']);

const models = (r: ReportRecord) =>
  r.config.setup ? `${r.config.setup.advocates} | drafter: ${r.config.setup.drafter}` : `${r.config.model} | drafter: ${r.config.drafterModel ?? r.config.model}`;
/** the protocol variant, so batches with the same models stay apart in the report */
const variant = (r: ReportRecord) =>
  [r.setup.protocol.showOthers ? "open view (advocates see each other's concerns)" : 'isolated advocates', r.setup.protocol.limitsUpFront === false ? 'limits hidden' : '']
    .filter(Boolean)
    .join(', ');

export function summariseBatch(label: string, recs: ReportRecord[]): BatchSummary {
  const s: BatchSummary = {
    label,
    runs: recs.length,
    scenario: [...new Set(recs.map((r) => r.scenarioId))].join(', '),
    setup: [...new Set(recs.map((r) => `${models(r)} · ${variant(r)}`))].join(' ; '),
    stops: {},
    consensusOn: {},
    meanRounds: 0,
    gates: [],
    goodRuns: 0,
    answersSentBack: 0,
    corrections: { asked: 0, usable: 0 },
    redos: 0,
    problemsLeft: 0,
    errors: {},
    flags: {},
    negotiation: { revisions: 0, moved: 0, packages: 0, improved: 0, worsened: 0, counterproposals: 0, tradeOffers: 0 },
    lateConcerns: 0,
    zone: { runs: 0, inside: 0, ratioSum: 0 },
    cost: null,
    seconds: 0,
    calls: 0,
    reasoningTokens: 0,
  };
  const gateIds = new Map<string, { name: string; pass: number; applied: number }>();
  for (const r of recs) {
    const v = r.views;
    s.stops[v.stop.reason] = (s.stops[v.stop.reason] ?? 0) + 1;
    s.meanRounds += v.stop.rounds / recs.length;
    if (v.stop.reason === 'consensus') {
      // the option the chair named: when several are agreed, the one that fits the stated limits best (as the stop rule picks)
      const agreed = v.outcomes
        .filter((o) => !o.opposing.length && !o.conditional.length && !o.missing.length)
        .reduce<(typeof v.outcomes)[number] | undefined>((best, o) => (!best || (o.fit ?? -1) > (best.fit ?? -1) ? o : best), undefined);
      const key = agreed ? describeChanges(agreed.changes, r.setup.params) : '?';
      s.consensusOn[key] = (s.consensusOn[key] ?? 0) + 1;
    }
    for (const g of r.gates ?? []) {
      const e = gateIds.get(g.id) ?? { name: g.name, pass: 0, applied: 0 };
      e.applied++;
      if (g.pass) e.pass++;
      gateIds.set(g.id, e);
    }
    if ((r.gates ?? []).length && (r.gates ?? []).every((g) => g.pass)) s.goodRuns++;
    s.answersSentBack += v.progress.factChecks;
    s.problemsLeft += v.progress.factProblemsLeft;
    for (const c of r.calls) {
      if (c.kind === 'correction') {
        s.corrections.asked++;
        if (c.ok) s.corrections.usable++;
      } else if (c.kind === 'redo') s.redos++;
    }
    for (const f of v.flags) {
      if (ERROR_FLAGS.has(f.kind)) s.errors[f.kind] = (s.errors[f.kind] ?? 0) + 1;
      else if (f.kind !== 'fact_check') s.flags[f.kind] = (s.flags[f.kind] ?? 0) + 1;
    }
    for (const k of Object.keys(s.negotiation) as (keyof BatchSummary['negotiation'])[]) s.negotiation[k] += v.progress[k] ?? 0; // older records have no `moved`
    s.lateConcerns += r.events.filter((e) => e.type === 'concern_raised' && e.round > 0).length;
    const z = v.zone;
    if (z?.feasible && z.score) {
      const final = v.outcomes.filter((o) => !o.hard.length);
      s.zone.runs++;
      // how close a run came is measured only for runs that ended inside: one outside has no fit to compare
      // (only options inside the zone have a fit: one outside it could look better only by ignoring a red line)
      const inside = final.filter((o) => o.fitsAll);
      if (inside.length) {
        s.zone.inside++;
        s.zone.ratioSum += Math.max(...inside.map((o) => o.fit ?? 0)) / z.score;
      }
    }
    if (r.usage.cost != null) s.cost = (s.cost ?? 0) + r.usage.cost;
    s.seconds += (new Date(r.finishedAt).getTime() - new Date(r.startedAt).getTime()) / 1000;
    s.calls += r.usage.calls;
    s.reasoningTokens += r.usage.reasoningTokens ?? 0;
  }
  s.gates = [...gateIds.entries()].map(([id, g]) => ({ id, name: g.name, pass: g.pass, applied: g.applied }));
  return s;
}

const pct = (x: number) => `${Math.round(x * 100)}%`;
const per = (x: number, n: number, digits = 1) => (n ? (x / n).toFixed(digits) : '–');
const list = (o: Record<string, number>) =>
  Object.entries(o)
    .sort((a, b) => b[1] - a[1])
    .map(([k, n]) => `${k} ×${n}`)
    .join(', ') || 'none';

export function reportMarkdown(batches: BatchSummary[]): string {
  const out: string[] = ['# Negotiation batch report', ''];
  for (const b of batches) {
    const n = b.runs;
    out.push(`## ${b.label} — ${b.scenario}, ${n} run(s)`, '', `Setup: ${b.setup}`, '');
    out.push(`- Stopped: ${list(b.stops)} · mean critique rounds ${b.meanRounds.toFixed(1)}`);
    if (Object.keys(b.consensusOn).length) out.push(`- Consensus on: ${list(b.consensusOn)}`);
    out.push(`- Good runs (every gate): ${b.goodRuns}/${n} (95% ${wilson(b.goodRuns, n).map(pct).join('–')})`);
    out.push('', '| Gate | Passed | 95% interval |', '|---|---|---|');
    for (const g of b.gates)
      out.push(`| ${g.id} ${g.name} | ${g.pass}/${g.applied}${g.applied < n ? ` (${n - g.applied} not applicable)` : ''} | ${wilson(g.pass, g.applied).map(pct).join('–')} |`);
    out.push('');
    out.push(
      `- Fact check: ${per(b.answersSentBack, n)} answers sent back per run · corrections usable ${b.corrections.usable}/${b.corrections.asked} · ${b.redos} whole new answer(s) (compromise nudge) · ${b.problemsLeft} problem(s) left in all`,
    );
    if (b.zone.runs)
      out.push(
        `- Zone everyone can live with: ${b.zone.inside}/${b.zone.runs} runs ended with a final option inside it${
          b.zone.inside ? ` · in those runs, the best final option reached on average ${Math.round((100 * b.zone.ratioSum) / b.zone.inside)}% of the best point's fit` : ''
        }`,
      );
    out.push(`- Errors: ${list(b.errors)}`);
    out.push(`- Other flags: ${list(b.flags)}`);
    const g = b.negotiation;
    out.push(
      `- Negotiation per run: ${per(g.revisions, n)} revisions${g.moved ? ` (${per(g.moved, n)} put under a new label by the chair)` : ''} · ${per(g.packages, n)} packages · ${per(g.improved, n)} stances won over (${per(g.worsened, n)} lost) · ${per(g.counterproposals, n)} counterproposals · ${per(g.tradeOffers, n)} trade offers · ${per(b.lateConcerns, n)} late concerns`,
    );
    out.push(`- Per run: ${b.cost != null ? `$${(b.cost / n).toFixed(4)}` : 'cost n/a'} · ${per(b.seconds, n, 0)} s · ${per(b.calls, n)} calls · ${per(b.reasoningTokens, n, 0)} reasoning tokens`, '');
  }
  return out.join('\n');
}
