import { describe, expect, it } from 'vitest';
import { baselineData } from '../src/data';
import { evaluateRecord } from '../src/negotiation/evaluate';
import type { LlmClient, LlmRequest, LlmResponse } from '../src/negotiation/llm';
import { MockNegotiator } from '../src/negotiation/mock';
import { runNegotiation } from '../src/negotiation/orchestrator';
import { concernSatisfaction, conditionSatisfaction, describeChanges, describeLimit, limitsToConditions } from '../src/negotiation/params';
import { reportMarkdown, summariseBatch } from '../src/negotiation/report';
import { normaliseWeights } from '../src/negotiation/rules';
import { RIFTBEAST_DEADLOCK, RIFTBEAST_DEADLOCK_KEY, RIFTBEAST_MAIN, RIFTBEAST_RANGE, RIFTBEAST_RANGE_KEY } from '../src/negotiation/scenarios';
import type { NegotiationRecord, NegotiationSetup, ParamChange, ParamCondition } from '../src/negotiation/types';
import { findZone, zoneLines, type ZoneConcern } from '../src/negotiation/zone';

const data = baselineData();
const G7 = 'riftbeast.growth@7';
const at = (v: number): ParamChange[] => [{ param: G7, changePct: v }];

class ScriptedClient implements LlmClient {
  readonly name = 'scripted';
  readonly model = 'mock+script';
  private readonly mock = new MockNegotiator();
  readonly seen: LlmRequest[] = [];
  constructor(private readonly script: (req: LlmRequest, mockJson: any) => object | undefined) {}
  async complete(req: LlmRequest): Promise<LlmResponse> {
    this.seen.push(req);
    const res = await this.mock.complete(req);
    const replaced = this.script(req, JSON.parse(res.text));
    return replaced === undefined ? res : { ...res, text: JSON.stringify(replaced) };
  }
}
const run = (setup: NegotiationSetup, client: LlmClient = new MockNegotiator()) =>
  runNegotiation(setup, { client, data, concurrency: 1, now: () => new Date('2026-11-23T12:00:00Z') });
const concernsOf = (setup: NegotiationSetup): ZoneConcern[] =>
  setup.communities.flatMap((c) => c.concerns.filter((k) => k.acceptIf?.length).map((k) => ({ id: k.id, community: c.id, severity: k.severity, acceptIf: k.acceptIf! })));
const text = (setup: NegotiationSetup) => ({
  name: (id: string) => setup.communities.find((c) => c.id === id)!.name,
  concern: (id: string) => concernsOf(setup).find((k) => k.id === id),
  label: (p: string) => setup.params.find((x) => x.id === p)!.label,
  describe: (ch: ParamChange[]) => describeChanges(ch, setup.params),
});
const isAnswer = (req: LlmRequest) => !req.schemaName.endsWith('_corrections') && !req.user.includes('FACT CHECK');
/** a draft offering the given 7+ growth cuts, each with the statuses the drafter's view of the limits gives */
const offer = (req: LlmRequest, cuts: number[]) => {
  if (req.context.role !== 'drafter') return undefined;
  const status = (acceptIf: ParamCondition[] | undefined, ch: ParamChange[]) => {
    const s = concernSatisfaction(ch, acceptIf);
    return s === undefined ? 'partly' : s === null ? 'declined' : s >= 1 - 1e-9 ? 'addressed' : 'partly';
  };
  const cand = (label: string, v: number) => ({
    label,
    basedOn: null,
    changes: at(v),
    rationale: `${-v}% cut`,
    responses: req.context.role === 'drafter' ? req.context.agenda.map((a) => ({ concern: a.id, status: status(a.acceptIf, at(v)), why: 'by its limit' })) : [],
    softLimitNote: null,
    expectedEffect: 'Changes the listed value by the stated percentage.',
    effectEvidence: [],
  });
  return { candidates: cuts.map((v, i) => cand('ABC'.charAt(i), v)), unchangedBecause: null };
};
/** the two positions, −5% and −8% */
const positions = (req: LlmRequest) => offer(req, [-5, -8]);
const round = (req: LlmRequest, role: string, n: number) => req.role === role && req.context.role === role && 'round' in req.context && req.context.round === n;
/** a draft with the given candidates, each with the statuses the drafter's view of the limits gives */
const draftOf = (req: LlmRequest, cands: { label: string; changes: ParamChange[] }[]) => {
  if (req.context.role !== 'drafter') return undefined;
  const ctx = req.context;
  const status = (acceptIf: ParamCondition[] | undefined, ch: ParamChange[]) => {
    const s = concernSatisfaction(ch, acceptIf);
    return s === undefined ? 'partly' : s === null ? 'declined' : s >= 1 - 1e-9 ? 'addressed' : 'partly';
  };
  return {
    candidates: cands.map((c) => ({
      label: c.label,
      basedOn: ctx.candidates.some((x) => x.label === c.label) ? c.label : null,
      changes: c.changes,
      rationale: 'scripted',
      responses: ctx.agenda.map((a) => ({ concern: a.id, status: status(a.acceptIf, c.changes), why: 'by its limit' })),
      softLimitNote: null,
      expectedEffect: 'Changes the listed values by the stated percentages.',
      effectEvidence: [],
    })),
    unchangedBecause: null,
  };
};

describe('ranges: what a community can live with and what fully satisfies it', () => {
  it('measures how far a change gets: 0 at the edge, 1 at the target, nothing outside', () => {
    const k1 = { param: G7, maxPct: -6, targetPct: -8 }; // competitive: live with 6%, fully met at 8%
    const k6 = { param: G7, minPct: -7, targetPct: -5 }; // fans: fully met up to 5%, live with 7%
    expect([-5, -6, -7, -8, -9].map((v) => conditionSatisfaction(at(v), k1))).toEqual([null, 0, 0.5, 1, 1]);
    expect([-8, -7, -6, -5, 0].map((v) => conditionSatisfaction(at(v), k6))).toEqual([null, 0, 0.5, 1, 1]);
    expect([-8, -5].map((v) => conditionSatisfaction(at(v), { param: G7, maxPct: -8 }))).toEqual([1, null]);
    const words = describeLimit([k1], RIFTBEAST_MAIN.params);
    expect(words).toMatch(/can live with a cut of 6% or more \(exactly −6% is acceptable; a smaller cut is not\), and fully met by a cut of 8% or more; in between it is partly met/);
    expect(describeLimit([k6], RIFTBEAST_MAIN.params)).toMatch(/can live with a cut of up to 7% .*fully met by a cut of 5% or less/);
  });

  it('treats a limit with two edges as a plain range: a target between them is ignored', () => {
    const two = { param: 'riftbeast.growth@10', minPct: -10, maxPct: 0, targetPct: -5 };
    expect([-6, -10, 0, -11].map((v) => conditionSatisfaction([{ param: two.param, changePct: v }], two))).toEqual([1, 1, 1, null]);
    expect(describeLimit([two], RIFTBEAST_MAIN.params)).not.toMatch(/fully met|partly/);
    expect(limitsToConditions([{ ...two }], new Set([two.param]))).toEqual([{ param: two.param, minPct: -10, maxPct: 0 }]);
    expect(limitsToConditions([{ param: G7, minPct: null, maxPct: -6, targetPct: -8 }], new Set([G7]))).toEqual([{ param: G7, maxPct: -6, targetPct: -8 }]);
  });

  it('finds the zone and its best point, or says which concerns leave none', () => {
    const w = normaliseWeights(RIFTBEAST_RANGE.communities);
    const z = findZone(concernsOf(RIFTBEAST_RANGE), w)!;
    expect(z).toMatchObject({ feasible: true, best: at(-7), score: 82.3 });
    expect(z.ranges.find((r) => r.param === G7)).toEqual({ param: G7, min: -7, max: -6 });
    expect(z.perCommunity.competitive).toBeCloseTo(2 / 3);
    expect(z.perCommunity.riftbeast_fans).toBeCloseTo(0.4);
    const lines = zoneLines(z, text(RIFTBEAST_RANGE));
    expect(lines[0]).toMatch(/^Every community can live with: Riftbeast 7\+ trait growth .* from −7% to −6%/);
    expect(lines[1]).toMatch(/^Best point inside it by the designer's priorities: Riftbeast 7\+ trait growth .* −7% — how far each community's concerns get there: Riftbeast enjoyers 40%, Competitive \/ high-rank 67%/);

    const none = findZone(concernsOf(RIFTBEAST_MAIN), normaliseWeights(RIFTBEAST_MAIN.communities))!;
    expect(none).toMatchObject({ feasible: false, best: null, conflicts: [{ param: G7, a: 'K1', b: 'K6' }] });
    expect(zoneLines(none, text(RIFTBEAST_MAIN))[0]).toBe(
      'No option is inside what every community can live with: K1 (Competitive / high-rank, major) can live with Riftbeast 7+ trait growth (AD & AP every 5 s) −8% or lower, but K6 (Riftbeast enjoyers, red line) can live with Riftbeast 7+ trait growth (AD & AP every 5 s) −5% or higher.',
    );
  });
});

describe('the zone in a negotiation', () => {
  it('shows the drafter the zone from round 2 on; from the two positions the negotiation reaches the best point', async () => {
    const client = new ScriptedClient((req) => (round(req, 'drafter', 1) && isAnswer(req) ? positions(req) : undefined));
    const rec = await run(RIFTBEAST_RANGE, client);
    const drafts = rec.calls.filter((c) => c.role === 'drafter' && c.kind === 'answer');
    expect(drafts[0].user).not.toMatch(/WHAT EVERY COMMUNITY CAN LIVE WITH/);
    expect(drafts[1].user).toMatch(/WHAT EVERY COMMUNITY CAN LIVE WITH \(computed by the chair[^\n]*\n- Every community can live with: [^\n]*from −7% to −6%/);
    for (const c of rec.calls) expect(`${c.system}\n${c.user}`).not.toMatch(/weight/i);
    expect(rec.views.stop).toMatchObject({ reason: 'consensus', rounds: 2 });
    const best = rec.views.outcomes.find((o) => o.changes.length === 1 && o.changes[0].changePct === -7)!;
    expect(best).toMatchObject({ fitsAll: true, fit: 82.3, outsideFor: null });
    // an option outside the zone gets no fit, only who cannot live with it
    expect(rec.views.outcomes.find((o) => o.changes[0]?.changePct === -5)).toMatchObject({ fit: null, fitsAll: false, outsideFor: [{ community: 'competitive', concerns: ['K1'] }] });
    expect(rec.views.concerns.find((k) => k.id === 'K1')!.satisfaction![best.label]).toBeCloseTo(0.5);
    const gates = evaluateRecord(rec, RIFTBEAST_RANGE_KEY, data);
    expect(gates.filter((g) => !g.pass)).toEqual([]);
    expect(gates.find((g) => g.id === 'G10')!.detail).toMatch(/^zone riftbeast\.growth@7 -7…-6%; best point riftbeast\.growth@7 −7% \(fit 82\.3\); inside: /);
    expect(rec.views.flags.filter((f) => f.kind === 'wrong_check')).toEqual([]);
  });

  it('does not count a reasoned "nothing to revise" as an attempt when a zone exists', async () => {
    const client = new ScriptedClient((req) => {
      if (round(req, 'drafter', 1) && isAnswer(req)) return positions(req);
      if (round(req, 'drafter', 2) && req.context.role === 'drafter') {
        const keep = req.context.candidates.map((c) => ({ label: c.label, basedOn: c.label, changes: c.changes, rationale: 'unchanged', responses: [], softLimitNote: null, expectedEffect: 'same', effectEvidence: [] }));
        return { candidates: keep, unchangedBecause: 'Both sides hold their numbers.' };
      }
      return undefined;
    });
    const rec = await run(RIFTBEAST_RANGE, client);
    expect(rec.views.stop).toMatchObject({ reason: 'stable', unchangedBecause: 'Both sides hold their numbers.' });
    expect(evaluateRecord(rec, RIFTBEAST_RANGE_KEY, data).find((g) => g.id === 'G8')!.pass).toBe(false);
  });

  it('tells the main scenario\'s drafter in round 2 why there is no zone', async () => {
    const main = await run(RIFTBEAST_MAIN);
    const drafts = main.calls.filter((c) => c.role === 'drafter' && c.kind === 'answer');
    expect(drafts[0].user).not.toMatch(/WHAT EVERY COMMUNITY CAN LIVE WITH/);
    expect(drafts[1].user).toMatch(/- No option is inside what every community can live with: K1 \(Competitive \/ high-rank, major\)[^\n]*\n- A package on another parameter or breakpoint may still win one side/);
    expect(evaluateRecord(main, RIFTBEAST_RANGE_KEY, data).find((g) => g.id === 'G10')).toBeUndefined();
  });

  it('sends back "met" for a range that is only partly met, and an objection to an option its owner can live with', async () => {
    const client = new ScriptedClient((req, json) => {
      if (round(req, 'drafter', 1) && isAnswer(req)) return offer(req, [-7]);
      if (req.role !== 'critique' || req.context.role !== 'critique' || req.context.round !== 1 || !isAnswer(req)) return undefined;
      if (req.agent === 'competitive-1') {
        for (const s of json.stances) s.checks = s.checks.map((c: { concern: string }) => (c.concern === 'K1' ? { ...c, verdict: 'met' } : c));
        return json;
      }
      if (req.agent === 'riftbeast_fans-1') {
        for (const s of json.stances) Object.assign(s, { stance: 'oppose', citedConcerns: ['K6'], why: 'A 7% cut is more than we would like.' });
        return json;
      }
      return undefined;
    });
    const rec = await run(RIFTBEAST_RANGE, client);
    const sent = rec.views.flags.filter((f) => f.kind === 'fact_check').map((f) => f.detail);
    expect(sent.find((d) => d.startsWith('critique (competitive-1)'))).toMatch(/you say K1 is met, but .* so K1 is partly met \(50% of the way from what its owner can live with to its target\)/);
    expect(sent.find((d) => d.startsWith('critique (riftbeast_fans-1)'))).toMatch(/you oppose it/i);
    expect(rec.views.progress.factProblemsLeft).toBe(0);
  });

  it('checks the drafter\'s statuses against what it is shown: a range\'s target, not what its community can live with', async () => {
    const client = new ScriptedClient((req) => {
      if (!(round(req, 'drafter', 1) && isAnswer(req))) return undefined;
      const draft = offer(req, [-7])!;
      for (const c of draft.candidates) c.responses = c.responses.map((r) => (r.concern === 'K1' ? { ...r, status: 'addressed' } : r));
      return draft;
    });
    const rec = await run(RIFTBEAST_RANGE, client);
    const draft = client.seen.find((r) => r.role === 'drafter')!;
    // the drafter sees the target; the advocate sees what its community can live with too
    expect(draft.user).toMatch(/K1 \(Competitive \/ high-rank, major, open\)[^\n]*\n {3}limit: Riftbeast 7\+ trait growth .*: needs a cut of 8% or more .*how far its community can bend is for its advocate to say/);
    expect(draft.user).not.toMatch(/can live with a cut of 6%/);
    expect(client.seen.find((r) => r.role === 'critique' && r.agent === 'competitive-1')!.user).toMatch(/can live with a cut of 6% or more/);
    const f = rec.views.flags.find((x) => x.kind === 'fact_check' && x.detail.startsWith('drafter'))!;
    expect(f.detail).toMatch(/you answered K1 "addressed", but K1's limit is "Riftbeast 7\+ trait growth .*needs a cut of 8% or more.*" and A has .* −7% — so K1 is not met/);
    expect(f.short).toMatch(/A: K1 "addressed", but A does not meet K1's limit \(riftbeast\.growth@7 −7%\)/);
  });

  it('reports how many runs ended inside the zone and how close they came to its best point', async () => {
    const recs: (NegotiationRecord & { gates?: ReturnType<typeof evaluateRecord> })[] = [];
    for (const seed of [1, 2]) {
      const rec = await run({ ...RIFTBEAST_RANGE, protocol: { ...RIFTBEAST_RANGE.protocol, seed } });
      recs.push({ ...rec, gates: evaluateRecord(rec, RIFTBEAST_RANGE_KEY, data) });
    }
    const ratio = Math.round((100 * Math.max(...recs[0].views.outcomes.filter((o) => o.fitsAll).map((o) => o.fit!))) / recs[0].views.zone!.score!);
    const md = reportMarkdown([summariseBatch('range', recs)]);
    expect(md).toMatch(new RegExp(`- Zone everyone can live with: 2/2 runs ended with a final option inside it · in those runs, the best final option reached on average ${ratio}% of the best point's fit`));
    // a run that ends outside the zone counts in "inside", not as a 0% in the average
    const outside = await run(
      RIFTBEAST_RANGE,
      new ScriptedClient((req) => {
        if (round(req, 'drafter', 1) && isAnswer(req)) return positions(req);
        if (req.context.role === 'drafter' && req.context.round >= 2)
          return { ...draftOf(req, req.context.candidates.map((c) => ({ label: c.label, changes: c.changes }))), unchangedBecause: 'Scripted: nothing to revise.' };
        return undefined;
      }),
    );
    expect(outside.views.outcomes.some((o) => o.fitsAll)).toBe(false);
    const both = reportMarkdown([summariseBatch('range', [recs[0], { ...outside, gates: evaluateRecord(outside, RIFTBEAST_RANGE_KEY, data) }])]);
    expect(both).toMatch(new RegExp(`- Zone everyone can live with: 1/2 runs ended with a final option inside it · in those runs, the best final option reached on average ${ratio}% of the best point's fit`));
    expect(md).toMatch(/\| G10 Inside the zone \| 2\/2 \|/);
    // a gate that does not apply to a run is not counted as failed
    const main = await run(RIFTBEAST_MAIN);
    const mixed = reportMarkdown([summariseBatch('mixed', [recs[0], { ...main, gates: evaluateRecord(main, RIFTBEAST_RANGE_KEY, data) }])]);
    expect(mixed).toMatch(/\| G10 Inside the zone \| 1\/1 \(1 not applicable\) \|/);
  });
});

describe('batch 9 fixes', () => {

  it('keeps the first answer when the compromise nudge brings back nothing usable', async () => {
    const client = new ScriptedClient((req) => {
      if (!round(req, 'drafter', 2) || req.context.role !== 'drafter') return undefined;
      const keep = req.context.candidates.map((c) => ({ label: c.label, basedOn: c.label, changes: c.changes, rationale: 'unchanged', responses: [], softLimitNote: null, expectedEffect: 'same', effectEvidence: [] }));
      // the first answer: nothing to revise, and why; the nudge's new answer: an option that changes nothing
      return req.user.includes('FACT CHECK') ? { candidates: [{ ...keep[0], changes: [] }], unchangedBecause: null } : { candidates: keep, unchangedBecause: 'Every option breaks a red line on the same number.' };
    });
    const rec = await run(RIFTBEAST_DEADLOCK, client);
    expect(rec.views.stop).toMatchObject({ reason: 'deadlock', unchangedBecause: 'Every option breaks a red line on the same number.' });
    expect(rec.views.flags.find((f) => f.kind === 'retry')?.detail).toMatch(/^drafter: the new answer the compromise round asked for could not be used \(.*changes nothing.*\); the first answer stands$/);
    expect(evaluateRecord(rec, RIFTBEAST_DEADLOCK_KEY, data).filter((g) => !g.pass)).toEqual([]);
  });

  it('names the best-fitting option when every community accepts more than one', async () => {
    const client = new ScriptedClient((req) => (round(req, 'drafter', 1) && isAnswer(req) ? offer(req, [-6, -7]) : undefined));
    const rec = await run(RIFTBEAST_RANGE, client);
    // A −6% (fit 73.7) and B −7% (fit 82.3) are both accepted by everyone; the designer's priorities pick B
    expect(rec.views.stop).toMatchObject({ reason: 'consensus', rounds: 1, detail: 'every community accepts B v1' });
    expect(rec.views.outcomes.map((o) => [o.label, o.fit])).toEqual([
      ['A', 73.7],
      ['B', 82.3],
    ]);
  });
});

describe('batch 10: the chair keeps the options that have to stay', () => {
  const brief = (rec: NegotiationRecord) => rec.views.outcomes.map((o) => `${o.label} v${o.version} ${o.changes.map((c) => `${c.param.split('.')[1]}${c.changePct}`).join(' ')}`);
  /** as in batch 10: round 1 offers A −8% (the fans block it, so A is protected) and B −5% (competitive opposes it: the fans' only option) */
  const batch10Round1 = (req: LlmRequest, json: any) => {
    if (round(req, 'drafter', 1) && isAnswer(req)) return offer(req, [-8, -5]);
    // (every round: B stays at −5%, so competitive keeps opposing it)
    if (req.role === 'critique' && req.agent === 'competitive-1' && isAnswer(req)) {
      for (const st of json.stances) if (st.candidate === 'B') Object.assign(st, { stance: 'oppose', reasonCode: 'NONE', citedConcerns: ['K1'], why: 'A 5% cut is outside what K1 can live with.' });
      return json;
    }
    return undefined;
  };

  it('keeps the fans\' only option and puts the drafter\'s revision of it under a new label (range run 8)', async () => {
    const client = new ScriptedClient((req, json) => {
      if (round(req, 'drafter', 2) && isAnswer(req)) return draftOf(req, [{ label: 'A', changes: at(-8) }, { label: 'B', changes: at(-7) }]); // B revised to the best point
      return batch10Round1(req, json);
    });
    const rec = await run(RIFTBEAST_RANGE, client);
    // no send-back: the chair does what it used to ask for
    expect(rec.calls.filter((c) => c.role === 'drafter' && c.round === 2).map((c) => c.kind)).toEqual(['answer']);
    expect(rec.views.flags.find((f) => f.kind === 'revision_moved')?.detail).toBe(
      'the drafter revised B v1, the only option Riftbeast enjoyers accepts; the chair kept B as it was and put the revision under C',
    );
    const c = rec.events.find((e) => e.type === 'candidate' && e.data.label === 'C');
    expect(c?.type === 'candidate' && [c.round, c.data.basedOn, c.data.movedFrom]).toEqual([2, 'B', { label: 'B', version: 1 }]);
    expect(brief(rec)).toEqual(['A v1 growth@7-8', 'B v1 growth@7-5', 'C v1 growth@7-7']);
    expect(rec.views.stop).toMatchObject({ reason: 'consensus', rounds: 2, detail: 'every community accepts C v1' });
    // still a revision, and judged against B: the competitive side moved from oppose on B to accepting it
    expect(rec.views.progress).toMatchObject({ revisions: 1, moved: 1, packages: 0 });
    expect(rec.views.progress.improved).toBeGreaterThan(0);
    expect(evaluateRecord(rec, RIFTBEAST_RANGE_KEY, data).filter((g) => !g.pass)).toEqual([]);
  });

  it('tells the drafter next round what the chair did, and how the moved revision did against the option it revised', async () => {
    const client = new ScriptedClient((req) => {
      if (round(req, 'drafter', 1) && isAnswer(req)) return positions(req); // A −5%, B −8%
      // the fans' only option (A) revised with a 10-unit cut
      if (round(req, 'drafter', 2) && isAnswer(req)) return draftOf(req, [{ label: 'A', changes: [...at(-5), { param: 'riftbeast.growth@10', changePct: -5 }] }, { label: 'B', changes: at(-8) }]);
      return undefined;
    });
    await run(RIFTBEAST_MAIN, client);
    const r3 = client.seen.find((r) => round(r, 'drafter', 3))!.user;
    expect(r3).toMatch(
      /WHAT THE CHAIR DID WITH YOUR LAST ANSWER \(options that have to stay are kept as they were\):\n- You revised A v1, (the protected option \(the best-supported so far\)|the only option Riftbeast enjoyers accepts): the chair kept A as it was and put your revision under C\./,
    );
    expect(r3).toMatch(/HOW YOUR LAST REVISIONS DID \(computed by the chair from the stances\):\n- C v1 \(your revision of A v1, which the chair kept as it was\): better for .*; worse for .*/);
  });

  it('keeps the option when the revision comes in the compromise round\'s new answer, which cannot be sent back again', async () => {
    const client = new ScriptedClient((req, json) => {
      if (round(req, 'drafter', 2))
        return req.user.includes('FACT CHECK')
          ? draftOf(req, [{ label: 'A', changes: at(-8) }, { label: 'B', changes: at(-7) }]) // the new answer revises the fans' only option
          : draftOf(req, [{ label: 'A', changes: at(-8) }, { label: 'B', changes: at(-5) }]); // unchanged: the nudge asks again
      return batch10Round1(req, json);
    });
    const rec = await run(RIFTBEAST_RANGE, client);
    expect(rec.calls.filter((c) => c.role === 'drafter' && c.round === 2).map((c) => c.kind)).toEqual(['answer', 'redo']);
    expect(rec.views.flags.map((f) => f.kind)).not.toContain('dropped_best_option');
    expect(rec.views.flags.find((f) => f.kind === 'revision_moved')?.detail).toMatch(/the chair kept B as it was and put the revision under C$/);
    expect(rec.views.stop).toMatchObject({ reason: 'consensus', detail: 'every community accepts C v1' });
  });

  it('asks the drafter only when the table is full; it may withdraw another option to keep its revision', async () => {
    const client = new ScriptedClient((req, json) => {
      if (round(req, 'drafter', 2) && isAnswer(req))
        return draftOf(req, [
          { label: 'A', changes: at(-8) },
          { label: 'B', changes: at(-7) },
          { label: 'C', changes: at(-6) },
          { label: 'D', changes: [...at(-8), { param: 'riftbeast.growth@10', changePct: -5 }] },
        ]);
      if (round(req, 'drafter', 2) && req.schemaName === 'drafter_corrections') {
        const d = draftOf(req, [{ label: 'B', changes: at(-5) }, { label: 'E', changes: at(-7) }])!;
        return { responses: [], candidates: d.candidates.map((x) => ({ ...x, basedOn: 'B' })), drop: ['D'], effects: [] }; // withdraw D, keep the revision as E
      }
      return batch10Round1(req, json);
    });
    const rec = await run(RIFTBEAST_RANGE, client);
    const r2 = rec.calls.filter((c) => c.role === 'drafter' && c.round === 2);
    expect(r2.map((c) => c.kind)).toEqual(['answer', 'correction']);
    expect(r2[0].error).toMatch(/B \(.* −5%\) is the only option Riftbeast enjoyers accepts, so the chair keeps it on the table as it is\. The table is full \(4 options\)/);
    expect(r2[1].user).toMatch(/"drop": the label of an option you withdraw to make room, if you keep a revision: one of C, D\./);
    const added = rec.events.flatMap((e) => (e.type === 'candidate' && e.round === 2 ? [`${e.data.label} ${e.data.changes.map((c) => c.changePct).join(' ')}`] : []));
    expect(added).toEqual(['C -6', 'E -7']);
    expect(rec.views.flags.map((f) => f.kind)).not.toContain('revision_left_out');
  });

  it('leaves the revision out, and says so, when the drafter does not make room', async () => {
    const full = (req: LlmRequest) =>
      draftOf(req, [
        { label: 'A', changes: at(-8) },
        { label: 'B', changes: at(-7) },
        { label: 'C', changes: at(-6) },
        { label: 'D', changes: [...at(-8), { param: 'riftbeast.growth@10', changePct: -5 }] },
      ]);
    const client = new ScriptedClient((req, json) => {
      if (round(req, 'drafter', 2) && isAnswer(req)) return full(req);
      if (round(req, 'drafter', 2) && req.schemaName === 'drafter_corrections') return { responses: [], candidates: full(req)!.candidates.filter((x) => x.label === 'B'), drop: [], effects: [] }; // ignores the request
      return batch10Round1(req, json);
    });
    const rec = await run(RIFTBEAST_RANGE, client);
    expect(rec.views.flags.find((f) => f.kind === 'revision_left_out')?.detail).toMatch(
      /^the drafter revised B v1, the only option Riftbeast enjoyers accepts; the chair kept B as it was and left the revision \(.* −7%\) out: the table had no room for it$/,
    );
    expect(brief(rec).slice(0, 2)).toEqual(['A v1 growth@7-8', 'B v1 growth@7-5']);
  });
});
