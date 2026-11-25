import { describe, expect, it } from 'vitest';
import { baselineData } from '../src/data';
import { SCENARIOS as BOARDS } from '../src/mock/proposals';
import { applyDrafterFix, keepOptions, keepProblems, type KeepPlan, type MustStay } from '../src/negotiation/corrections';
import { sandboxEffects } from '../src/negotiation/effects';
import { evaluateRecord } from '../src/negotiation/evaluate';
import { checkCritique, checkDraft, checkLateConcern, checkStance, type ConcernFact, type CritiqueFacts, type DraftFacts } from '../src/negotiation/factcheck';
import type { LlmClient, LlmRequest, LlmResponse } from '../src/negotiation/llm';
import { MockNegotiator } from '../src/negotiation/mock';
import { runNegotiation } from '../src/negotiation/orchestrator';
import { describeLimit } from '../src/negotiation/params';
import { drafterFixRequest, LABELS, type CritiqueOutput, type DrafterOutput, type LateConcernOut, type StanceOut } from '../src/negotiation/roles';
import { RIFTBEAST_MAIN, RIFTBEAST_MAIN_KEY, RIFTBEAST_PARAMS } from '../src/negotiation/scenarios';
import type { NegotiationRecord } from '../src/negotiation/types';

const data = baselineData();
const concernOf = (community: string, id: string): ConcernFact => {
  const k = RIFTBEAST_MAIN.communities.find((c) => c.id === community)!.concerns.find((x) => x.id === id)!;
  return { ...k, severity: k.severity };
};
const K3 = concernOf('casual', 'K3'); // needs a growth@7 cut of at least 5%
const K5 = concernOf('beginners', 'K5'); // red line: Brambleback / Krug cut of at most 5%
const K6 = concernOf('riftbeast_fans', 'K6'); // red line: growth@7 cut of at most 5%
const K7 = concernOf('riftbeast_fans', 'K7');

const facts = (own: ConcernFact[], extra: Partial<CritiqueFacts> = {}): CritiqueFacts => ({
  params: RIFTBEAST_PARAMS,
  candidates: new Map([
    ['A', { version: 2, changes: [{ param: 'riftbeast.growth@7', changePct: -5 }] }],
    ['B', { version: 1, changes: [{ param: 'riftbeast.growth@7', changePct: -8 }] }],
  ]),
  own,
  allConcernIds: new Set(['K1', 'K2', 'K3', 'K4', 'K5', 'K6', 'K7']),
  showOthers: false,
  visibleEvidence: new Set(['fb:f21', 'fb:f08']),
  allEvidence: new Set(RIFTBEAST_MAIN.evidence.map((e) => e.id)),
  knownEvents: new Set(['e1', 'e2', 'e3']),
  newEvidence: new Set(),
  last: new Map(),
  ...extra,
});
const stance = (over: Partial<StanceOut>): StanceOut => ({
  candidate: 'A',
  judged: [{ param: 'riftbeast.growth@7', changePct: -5 }],
  checks: [],
  stance: 'accept',
  reasonCode: 'NONE',
  citedConcerns: [],
  citedEvidence: [],
  citedEvents: [],
  why: 'fine',
  wouldChangeIf: null,
  conditions: [],
  ...over,
});
const kinds = (ps: { kind: string }[]) => ps.map((p) => p.kind);

describe('limits are phrased with their boundary', () => {
  it('says exactly what the limit allows, and what is not part of it', () => {
    expect(describeLimit(K6.acceptIf, RIFTBEAST_PARAMS)).toMatch(/a cut of up to 5% is fine \(exactly −5% is fine; a deeper cut breaks it\)/);
    expect(describeLimit(K3.acceptIf, RIFTBEAST_PARAMS)).toMatch(/needs a cut of 5% or more \(exactly −5% counts; a smaller cut does not\)/);
    expect(describeLimit(K5.acceptIf, RIFTBEAST_PARAMS)).toMatch(/^Brambleback attack damage[\s\S]*Krug health[\s\S]*Other parameters are not part of this concern/);
    expect(describeLimit(undefined, RIFTBEAST_PARAMS)).toMatch(/no number attached/);
  });
});

describe('fact check of a stance', () => {
  it('catches a stance written about the old version of a candidate', () => {
    const ps = checkStance(stance({ judged: [{ param: 'riftbeast.growth@7', changePct: -8 }], checks: [{ concern: 'K3', verdict: 'met', note: '' }] }), facts([K3]));
    expect(ps[0]).toMatchObject({ kind: 'misread_candidate' });
    expect(ps[0].message).toMatch(/you judged ".*−8%", but A v2 is ".*−5%" — judge it as it is now/);
  });

  it('catches the 5% boundary error and names the right verdict', () => {
    const ps = checkStance(stance({ stance: 'oppose', checks: [{ concern: 'K3', verdict: 'not_met', note: '5% is below 5%' }], citedConcerns: ['K3'] }), facts([K3]));
    expect(kinds(ps)).toEqual(['wrong_check', 'unfounded_objection']);
    expect(ps[0].message).toMatch(/you say K3 is not met, but K3's limit is ".*" and A v2 has Riftbeast 7\+ trait growth .* −5% — so K3 is met/);
  });

  it('catches a concern read as being about another parameter', () => {
    const ps = checkStance(stance({ stance: 'block', checks: [{ concern: 'K5', verdict: 'not_met', note: 'growth cut' }], citedConcerns: ['K5'] }), facts([K5]));
    expect(kinds(ps)).toEqual(['wrong_check', 'unfounded_objection']);
    expect(ps[0].message).toMatch(/A v2 has Brambleback attack damage .* 0%, Krug health .* 0% — so K5 is met/);
  });

  it('requires a block for a broken red line, and a check for every own concern', () => {
    const onB = { candidate: 'B', judged: [{ param: 'riftbeast.growth@7', changePct: -8 }] };
    const ps = checkStance(stance({ ...onB, stance: 'conditional', checks: [{ concern: 'K6', verdict: 'not_met', note: '' }] }), facts([K6, K7]));
    expect(kinds(ps)).toEqual(['missing_check', 'softened_red_line']);
    expect(checkStance(stance({ ...onB, stance: 'block', checks: [{ concern: 'K6', verdict: 'not_met', note: '' }, { concern: 'K7', verdict: 'met', note: '' }], citedConcerns: ['K6'] }), facts([K6, K7]))).toEqual([]);
  });

  it('flags objections without an own concern', () => {
    const ps = checkStance(stance({ candidate: 'B', judged: [{ param: 'riftbeast.growth@7', changePct: -8 }], stance: 'oppose', checks: [{ concern: 'K3', verdict: 'met', note: '' }], citedConcerns: ['K6'] }), facts([K3]));
    expect(kinds(ps)).toEqual(['unfounded_objection', 'off_role_objection', 'bad_reference']);
    expect(ps[2].message).toMatch(/K6 is not one of your concerns/);
  });

  it('asks what changed when an accepted, unchanged option is turned against', () => {
    const last = new Map([['A', { stance: 'accept' as const, version: 2, round: 1 }]]);
    const turned = stance({ stance: 'conditional', checks: [{ concern: 'K3', verdict: 'met', note: '' }] });
    expect(checkStance(turned, facts([K3], { last }))[0].message).toMatch(/A has not changed since you accepted it in round 1; .* say what changed/);
    expect(checkStance({ ...turned, reasonCode: 'NEW_EVIDENCE' }, facts([K3], { last }))).toEqual([]);
    // a new version is a different option: no reason needed
    expect(checkStance(turned, facts([K3], { last: new Map([['A', { stance: 'accept' as const, version: 1, round: 1 }]]) }))).toEqual([]);
  });

  it('asks what changed when a stance moves toward agreement on an unchanged option', () => {
    const last = new Map([['A', { stance: 'oppose' as const, version: 2, round: 2 }]]);
    const flipped = stance({ stance: 'accept', checks: [{ concern: 'K3', verdict: 'met', note: '' }] });
    const ps = checkStance(flipped, facts([K3], { last }));
    expect(kinds(ps)).toEqual(['unexplained_concession']);
    expect(ps[0].message).toMatch(/A has not changed since your oppose in round 2; to accept it now, say what changed/);
    expect(checkStance({ ...flipped, reasonCode: 'TRADE' }, facts([K3], { last }))).toEqual([]);
    // a new version is judged fresh
    expect(checkStance(flipped, facts([K3], { last: new Map([['A', { stance: 'oppose' as const, version: 1, round: 1 }]]) }))).toEqual([]);
  });

  it('checks every cited ID, the field it is in and what the agent was shown', () => {
    const ps = checkStance(
      stance({
        checks: [{ concern: 'K3', verdict: 'met', note: '' }],
        citedEvidence: ['fb:f22', 'fb:f99'],
        citedEvents: ['stat:rift-ed-master', 'e77'],
        why: 'As K9 and stat:rift-ed-master show…',
      }),
      facts([K3]),
    ).map((p) => p.message);
    expect(ps).toEqual([
      expect.stringMatching(/you were not shown evidence fb:f22/),
      expect.stringMatching(/evidence fb:f99 does not exist/),
      expect.stringMatching(/stat:rift-ed-master is not a round-event ID \(citedEvents takes IDs such as e12\) — put it in citedEvidence/),
      expect.stringMatching(/event e77 does not exist/),
      expect.stringMatching(/mentions concern K9, which does not exist/),
      expect.stringMatching(/mentions evidence stat:rift-ed-master, which you were not shown/),
    ]);
  });
});

describe('late concerns need a trigger', () => {
  const nc = { text: 'Krug health matters for us', severity: 'major' as const, kind: 'value' as const, evidence: [], limits: [{ param: 'krug.hp', minPct: -2, maxPct: null }] };
  const withKrug = facts([K3], { candidates: new Map([['C', { version: 1, changes: [{ param: 'krug.hp', changePct: -4 }] }]]) });
  it('accepts a major concern triggered by a candidate that changes something new for the community', () => {
    expect(checkLateConcern({ ...nc, trigger: 'new_change', triggerRef: 'C' }, withKrug)).toEqual([]);
  });
  it('rejects minor ones, wrong triggers and things existing concerns already cover', () => {
    expect(checkLateConcern({ ...nc, severity: 'minor', trigger: 'new_change', triggerRef: 'C' }, withKrug)[0].message).toMatch(/must be major or a red line/);
    expect(checkLateConcern({ ...nc, trigger: 'new_evidence', triggerRef: 'fb:f21' }, withKrug)[0].message).toMatch(/not evidence new to you/);
    const covered = facts([K5], { candidates: new Map([['C', { version: 1, changes: [{ param: 'krug.hp', changePct: -4 }] }]]) });
    expect(checkLateConcern({ ...nc, trigger: 'new_change', triggerRef: 'C' }, covered)[0].message).toMatch(/existing concerns do not already cover/);
  });
});

describe('fact check of the drafter', () => {
  const f = (over: Partial<DraftFacts> = {}): DraftFacts => ({
    params: RIFTBEAST_PARAMS,
    maxLive: 3,
    concerns: new Map([['K5', K5], ['K6', K6]]),
    history: new Map([['A', [[{ param: 'riftbeast.growth@7', changePct: -8 }]]], ['C', [[{ param: 'riftbeast.growth@7', changePct: -5 }]]]]),
    cap: 4,
    evidence: new Set(RIFTBEAST_MAIN.evidence.map((e) => e.id)),
    ...over,
  });
  const cand = (label: string, pct: number, over: Partial<DrafterOutput['candidates'][number]> = {}) => ({
    label,
    basedOn: null,
    changes: [{ param: 'riftbeast.growth@7', changePct: pct }],
    rationale: '',
    responses: [],
    softLimitNote: null,
    expectedEffect: '',
    effectEvidence: [],
    ...over,
  });
  it('checks answers against each concern’s limit (the beginners loop)', () => {
    const ps = checkDraft({ candidates: [cand('A', -8, { responses: [{ concern: 'K5', status: 'declined', why: 'violates the growth red line' }] })], unchangedBecause: null }, f());
    expect(ps[0]).toMatchObject({ kind: 'wrong_check' });
    expect(ps[0].message).toMatch(/you answered K5 "declined", but .* so K5 is met/);
  });
  it('catches content moved between labels and duplicates (options that have to stay are the chair\'s job, not a send-back)', () => {
    const ps = checkDraft({ candidates: [cand('A', -5), cand('B', -5)], unchangedBecause: null }, f());
    expect(kinds(ps)).toEqual(['label_move', 'label_move', 'duplicate_candidate']);
    expect(ps[0].message).toMatch(/A now has the changes C v1 had/);
  });
});

describe('options that have to stay: the chair keeps them and moves a revision to a new label', () => {
  const G7 = 'riftbeast.growth@7';
  const c = (label: string, pct: number, basedOn: string | null = null) => ({
    label,
    basedOn,
    changes: [{ param: G7, changePct: pct }],
    rationale: `${label} at ${pct}%`,
    responses: [],
    softLimitNote: null,
    expectedEffect: 'scripted',
    effectEvidence: [],
  });
  const fans: MustStay = { label: 'B', version: 1, changes: [{ param: G7, changePct: -5 }], why: 'the only option Riftbeast enjoyers accepts', protected: false };
  const prot: MustStay = { label: 'A', version: 1, changes: [{ param: G7, changePct: -8 }], why: 'the protected option (the best-supported so far)', protected: true };
  const opts = (cap: number, used = ['A', 'B']) => ({ cap, used, labels: LABELS, restore: (m: MustStay) => c(m.label, m.changes[0].changePct, m.label) });
  const shape = (p: KeepPlan) => p.candidates.map((x) => `${x.label}${x.changes[0].changePct}${x.basedOn ? `<${x.basedOn}` : ''}`);

  it('keeps the option as it was and puts the revision under the next free label (the batch 10 range run 8)', () => {
    const p = keepOptions([c('A', -8), c('B', -7, 'B')], [prot, fans], opts(4));
    expect(shape(p)).toEqual(['A-8', 'B-5<B', 'C-7<B']);
    expect(p.moved).toEqual([{ from: 'B', version: 1, to: 'C', why: fans.why }]);
    expect(p.leftOut).toEqual([]);
    expect([...p.restored]).toEqual(['B']);
    expect(keepProblems(p, [prot, fans], 4, RIFTBEAST_PARAMS)).toEqual([]); // nothing to ask the drafter
  });

  it('treats the protected option the same way, and skips labels used before', () => {
    const p = keepOptions([c('A', -9, 'A'), c('B', -5)], [prot, fans], opts(4, ['A', 'B', 'C']));
    expect(shape(p)).toEqual(['A-8<A', 'B-5', 'D-9<A']);
    expect(p.moved.map((m) => `${m.from}→${m.to}`)).toEqual(['A→D']);
  });

  it('keeps content, not labels: an option whose changes are on the table under another label needs nothing', () => {
    const p = keepOptions([c('A', -8), c('C', -5, 'B'), c('B', -6, 'B')], [fans], opts(4));
    expect(shape(p)).toEqual(['A-8', 'C-5<B', 'B-6<B']);
    expect(p.moved).toEqual([]);
    // a revision that duplicates an option already on the table is not added twice
    const dup = keepOptions([c('A', -8), c('B', -8, 'B')], [fans], opts(4));
    expect(shape(dup)).toEqual(['A-8', 'B-5<B']);
    expect(dup.moved).toEqual([]);
  });

  it('puts back a dropped option, even past the cap, and asks the drafter what to withdraw when that overfills the table', () => {
    const p = keepOptions([c('A', -8), c('C', -6), c('D', -7), c('E', -9)], [prot, fans], opts(4));
    expect(shape(p)).toEqual(['A-8', 'C-6', 'D-7', 'E-9', 'B-5<B']);
    expect(p.putBack).toEqual([{ label: 'B', version: 1, why: fans.why, protected: false }]);
    const [q] = keepProblems(p, [prot, fans], 4, RIFTBEAST_PARAMS);
    expect(q).toMatchObject({ kind: 'dropped_best_option', ref: 'B', droppable: ['C', 'D', 'E'] });
    expect(q.message).toMatch(/^B \(.* −5%\) is the only option Riftbeast enjoyers accepts, so the chair keeps it on the table: return it as it was\. With it the table has 5 options, more than 4: withdraw another one/);
    // within the cap the chair just puts it back
    expect(keepProblems(keepOptions([c('A', -8), c('C', -6)], [prot, fans], opts(4)), [prot, fans], 4, RIFTBEAST_PARAMS)).toEqual([]);
  });

  it('leaves a revision out when the table is full, and lets the drafter withdraw another option to keep it', () => {
    const answer = [c('A', -8), c('B', -7, 'B'), c('C', -6), c('D', -9)];
    const p = keepOptions(answer, [prot, fans], opts(4));
    expect(shape(p)).toEqual(['A-8', 'B-5<B', 'C-6', 'D-9']);
    expect(p.leftOut).toEqual([{ label: 'B', version: 1, why: fans.why, changes: [{ param: G7, changePct: -7 }] }]);
    const ps = keepProblems(p, [prot, fans], 4, RIFTBEAST_PARAMS);
    expect(ps).toHaveLength(1);
    expect(ps[0]).toMatchObject({ kind: 'dropped_best_option', ref: 'B', droppable: ['C', 'D'] });
    expect(ps[0].message).toMatch(/The table is full \(4 options\), so your revision of it \(.* −7%\) can stay only if you withdraw another option: give the revision under a new label and put the label you withdraw in "drop" \(one of C, D\) — or return B as it was and leave the revision out$/);
    // the correction may withdraw one of them and add the revision under a new label
    const req = drafterFixRequest({ candidates: answer, unchangedBecause: null }, ps);
    expect(req).toMatch(/"candidates": a full replacement for each candidate named above as a whole: B \(or put its label in "drop" to withdraw it\), plus a revision you keep, under a new label\./);
    expect(req).toMatch(/"drop": the label of an option you withdraw to make room, if you keep a revision: one of C, D\./);
    const fixed = applyDrafterFix({ candidates: answer, unchangedBecause: null }, { responses: [], candidates: [c('B', -5, 'B'), c('E', -7, 'B')], drop: ['C'], effects: [] }, ps);
    expect(shape(keepOptions(fixed.candidates, [prot, fans], opts(4)))).toEqual(['A-8', 'B-5<B', 'D-9', 'E-7<B']);
    // with nothing the drafter may withdraw, there is nothing to ask
    expect(keepProblems(keepOptions([c('A', -9, 'A'), c('B', -7, 'B')], [prot, fans], opts(2)), [prot, fans], 2, RIFTBEAST_PARAMS)).toEqual([]);
  });

  it('leaves a revision out when every label is used', () => {
    const p = keepOptions([c('A', -8), c('B', -7, 'B')], [fans], opts(4, [...LABELS]));
    expect(p.leftOut.map((l) => l.label)).toEqual(['B']);
    expect(shape(p)).toEqual(['A-8', 'B-5<B']);
  });
});

describe('sandbox effects', () => {
  const board = BOARDS.find((b) => b.id === 'riftbeast-vs-executioner')!;
  const fx = sandboxEffects({ data, params: RIFTBEAST_PARAMS, placements: board.placements, board: board.name, fights: 40 });
  it('measures a change on paired fights and reports parameters the board never uses as untested', () => {
    const r = fx([{ param: 'riftbeast.growth@7', changePct: -5 }, { param: 'riftbeast.growth@10', changePct: -8 }])!;
    expect(r.fights).toBe(40);
    expect(r.untested).toEqual(['riftbeast.growth@10']); // the board fields 7 Riftbeasts
    expect(Number.isFinite(r.deltaPts) && Number.isFinite(r.ciPts)).toBe(true);
    expect(fx([{ param: 'riftbeast.growth@10', changePct: -8 }])!.deltaPts).toBe(0);
  });
});

// ───────────────────────── end to end with a scripted model ─────────────────────────

class ScriptedClient implements LlmClient {
  readonly name = 'scripted';
  constructor(
    private readonly script: (req: LlmRequest, mockJson: any) => string | object | undefined,
    readonly model = 'mock+script',
  ) {}
  private readonly mock = new MockNegotiator();
  readonly seen: LlmRequest[] = [];
  async complete(req: LlmRequest): Promise<LlmResponse> {
    this.seen.push(req);
    const res = await this.mock.complete(req);
    const replaced = this.script(req, JSON.parse(res.text));
    return replaced === undefined ? res : { ...res, text: typeof replaced === 'string' ? replaced : JSON.stringify(replaced) };
  }
}
const run = (client: LlmClient, more: Partial<Parameters<typeof runNegotiation>[1]> = {}): Promise<NegotiationRecord> =>
  runNegotiation(RIFTBEAST_MAIN, { client, data, concurrency: 1, now: () => new Date('2026-11-22T12:00:00Z'), ...more });
const firstTry = (req: LlmRequest) => !req.user.includes('FACT CHECK');

describe('the re-ask', () => {
  it('sends a misread stance back once; a corrected answer leaves nothing on the record', async () => {
    const client = new ScriptedClient((req, json) => {
      if (req.role === 'critique' && req.agent === 'casual-1' && req.context.role === 'critique' && req.context.round === 1 && firstTry(req)) {
        json.stances[0].judged = [{ param: 'riftbeast.growth@7', changePct: -12 }];
        return json;
      }
    });
    const rec = await run(client);
    const casual = rec.calls.filter((c) => c.role === 'critique' && c.agent === 'casual-1' && c.round === 1);
    expect(casual.map((c) => c.ok)).toEqual([false, true]);
    expect(casual[1].user).toMatch(/YOUR PREVIOUS ANSWER:\n\{[\s\S]*FACT CHECK — the chair found these problems in your previous answer:\n- [A-E]: you judged ".*−12%"[\s\S]*Answer with corrections only/);
    expect(casual.map((c) => c.kind)).toEqual(['answer', 'correction']);
    expect(rec.views.progress).toMatchObject({ factChecks: 1, factProblemsLeft: 0 });
    expect(evaluateRecord(rec, RIFTBEAST_MAIN_KEY, data).find((g) => g.id === 'G9')!.pass).toBe(true);
  });

  it('records what is still wrong after the re-ask, and G9 fails', async () => {
    const client = new ScriptedClient((req, json) => {
      if (req.role === 'critique' && req.agent === 'casual-1' && req.context.role === 'critique' && req.context.round === 1) {
        for (const st of json.stances) st.checks = st.checks.map((c: { concern: string }) => ({ ...c, verdict: 'not_met', note: 'a 5% cut is below the 5% minimum' }));
        return json;
      }
    });
    const rec = await run(client);
    expect(rec.views.flags.some((f) => f.kind === 'wrong_check' && f.detail.startsWith('Casual / solo players — '))).toBe(true);
    expect(evaluateRecord(rec, RIFTBEAST_MAIN_KEY, data).find((g) => g.id === 'G9')!.pass).toBe(false);
  });

  it('sends a drafter answer that misreads a concern back once', async () => {
    const client = new ScriptedClient((req, json) => {
      if (req.role === 'drafter' && req.context.role === 'drafter' && req.context.round === 1 && firstTry(req)) {
        for (const c of json.candidates) c.responses = c.responses.map((r: { concern: string }) => (r.concern === 'K5' ? { ...r, status: 'declined', why: 'violates the growth red line' } : r));
        return json;
      }
    });
    const rec = await run(client);
    const r1 = rec.calls.filter((c) => c.role === 'drafter' && c.round === 1);
    expect(r1.map((c) => c.ok)).toEqual([false, true]);
    expect(r1[1].user).toMatch(/you answered K5 "declined", but .* so K5 is met/);
  });
});

describe('records, protection and late concerns', () => {
  it('keeps the protected option when the drafter changes it, and moves the variant to a new label', async () => {
    const client = new ScriptedClient((req, json) => {
      if (req.role === 'drafter' && req.context.role === 'drafter' && req.context.protectedOption) {
        const p = req.context.protectedOption.label;
        for (const c of json.candidates) if (c.label === p) c.changes = [{ param: 'riftbeast.growth@7', changePct: -9 }];
        return json;
      }
    });
    const rec = await run(client);
    const prot = rec.events.find((e) => e.type === 'protected');
    expect(prot?.type === 'protected' && prot.data.label).toBe('B'); // −5%: no objections in round 1
    expect(rec.views.flags.find((f) => f.kind === 'revision_moved')?.detail).toBe(
      'the drafter revised B v1, the protected option (the best-supported so far); the chair kept B as it was and put the revision under D',
    );
    expect(rec.views.outcomes.find((o) => o.label === 'B')!.version).toBe(1); // never revised away
    expect(rec.views.candidates.find((c) => c.label === 'D')!.versions[0].changes).toEqual([{ param: 'riftbeast.growth@7', changePct: -9 }]);
    // the chair did it itself (the round-2 send-back is only about the scripted responses), and the record says where D came from
    expect(rec.calls.find((c) => c.role === 'drafter' && c.round === 2)!.error).not.toMatch(/protected|only option|stays on the table/);
    const d = rec.events.find((e) => e.type === 'candidate' && e.data.label === 'D');
    expect(d?.type === 'candidate' && [d.data.basedOn, d.data.movedFrom]).toEqual(['B', { label: 'B', version: 1 }]);
    expect(rec.views.progress).toMatchObject({ moved: 1 });
  });

  it('shows each community its agreement record, and a revised candidate as a new version without the old stance', async () => {
    // A (the only option competitive accepts) and B (protected) have to stay; C, the round-2 package, may be revised
    const client = new ScriptedClient((req, json) => {
      if (req.role === 'drafter' && req.context.role === 'drafter' && req.context.round === 3 && !req.user.includes('FACT CHECK')) {
        for (const c of json.candidates) if (c.label === 'C') Object.assign(c, { basedOn: 'C', changes: [{ param: 'riftbeast.growth@7', changePct: -7 }] }); // revise C
        return json;
      }
    });
    await run(client);
    const p = client.seen.find((r) => r.role === 'critique' && r.agent === 'casual-1' && r.context.role === 'critique' && r.context.round === 3)!.user;
    expect(p).toMatch(/YOUR RECORD \(options you accepted or endorsed\):\n[\s\S]*- round 2: you (accepted|endorsed) C v1 \(.*−6\.5%\) — revised since: now C v2 \(.*−7%\)/);
    expect(p).toMatch(/- round 1: you endorsed B v1 \(.*−5%\) — still on the table, unchanged/);
    expect(p).toMatch(/C — NEW VERSION 2: .*−7%\n {2}\(the version you judged before was: v1: .*−6\.5% — judge this new version as it is now\)/);
    const cBlock = p.slice(p.indexOf('C — NEW VERSION'), p.indexOf('\n\n', p.indexOf('C — NEW VERSION')));
    expect(cBlock).not.toMatch(/your stance last round/);
  });

  it('tells the drafter how its last revisions did', async () => {
    const client = new ScriptedClient(() => undefined);
    await run(client);
    const r3 = client.seen.find((r) => r.role === 'drafter' && r.context.role === 'drafter' && r.context.round === 3)!.user;
    expect(r3).toMatch(/HOW YOUR LAST REVISIONS DID \(computed by the chair from the stances\):\n- C v1 \(new\): accepted by Casual \/ solo players, Friend groups \(Double Up\), Beginners; opposed by Riftbeast enjoyers/);
  });

  it('accepts a late concern only with a valid trigger, and records the round it was raised in', async () => {
    const client = new ScriptedClient((req, json) => {
      if (req.role === 'drafter' && req.context.role === 'drafter' && req.context.round === 1) {
        json.candidates.push({ ...json.candidates[0], label: 'C', changes: [{ param: 'krug.hp', changePct: -4 }, { param: 'riftbeast.growth@7', changePct: -6 }] });
        return json;
      }
      if (req.role === 'critique' && req.context.role === 'critique' && req.context.round === 1 && (req.agent === 'friends-1' || req.agent === 'casual-1')) {
        const minor = req.agent === 'casual-1';
        json.newConcern = { text: 'Krug health keeps our boards alive', severity: minor ? 'minor' : 'major', kind: 'value', evidence: [], limits: [{ param: 'krug.hp', minPct: -2, maxPct: null, targetPct: null }], trigger: 'new_change', triggerRef: 'C' };
        return json;
      }
    });
    const rec = await run(client);
    const n1 = rec.views.concerns.find((c) => c.id === 'N1');
    expect(n1).toMatchObject({ community: 'friends', raisedRound: 1, seeded: false });
    expect(rec.events.find((e) => e.type === 'concern_raised')?.type === 'concern_raised' && rec.events.find((e) => e.type === 'concern_raised')!.data).toMatchObject({ concern: { acceptIf: [{ param: 'krug.hp', minPct: -2 }] } });
    expect(rec.views.flags.find((f) => f.kind === 'late_concern_rejected')?.detail).toMatch(/^Casual \/ solo players: .* must be major or a red line/);
  });

  it('registers round-0 concerns with their limits', async () => {
    const client = new ScriptedClient((req, json) => {
      if (req.role === 'round0' && req.agent === 'beginners-1') {
        json.newConcerns = [{ text: 'Do not cut Riftbeast growth by more than 6%', severity: 'major', kind: 'value', evidence: ['fb:f21'], limits: [{ param: 'riftbeast.growth@7', minPct: -6, maxPct: null, targetPct: null }] }];
        return json;
      }
    });
    const rec = await run(client);
    expect(rec.views.concerns.find((c) => c.id === 'N1')).toMatchObject({ community: 'beginners', raisedRound: 0 });
  });
});

describe('a separate drafter model and measured effects', () => {
  it('sends drafter calls to the drafter model and records it', async () => {
    const advocates = new ScriptedClient(() => undefined);
    const drafter = new ScriptedClient(() => undefined, 'stronger-drafter');
    const rec = await run(advocates, { drafterClient: drafter });
    expect(drafter.seen.length).toBeGreaterThan(0);
    expect(drafter.seen.every((r) => r.role === 'drafter')).toBe(true);
    expect(advocates.seen.some((r) => r.role === 'drafter')).toBe(false);
    expect(rec.config.drafterModel).toBe('stronger-drafter');
  });

  it('measures the final candidates for the developer only, after the summary', async () => {
    const client = new ScriptedClient(() => undefined);
    const rec = await run(client, {
      effects: (changes) => ({ board: 'Test board', fights: 10, baselineWinRate: 0.7, winRate: 0.68, deltaPts: -2, ciPts: 1.5, untested: changes.map((c) => c.param).filter((p) => p === 'riftbeast.growth@7') }),
    });
    expect(rec.views.outcomes.every((o) => o.effect?.board === 'Test board')).toBe(true);
    // no agent sees the sandbox: not the summary writer, and not the parameter descriptions
    for (const c of rec.calls) expect(c.user).not.toMatch(/sandbox|measured|paired fights|Test board/i);
    const summary = rec.events.findIndex((e) => e.type === 'summary');
    expect(rec.events.findIndex((e) => e.type === 'effect')).toBeGreaterThan(summary);
  });
});

// ───────────────────────── objections outside a community's concerns (late-concern route) ─────────────────────────

describe('an objection none of the community’s concerns covers', () => {
  const D = { version: 1, changes: [{ param: 'riftbeast.growth@7', changePct: -5 }, { param: 'riftbeast.growth@10', changePct: -15 }] };
  const fD = (own: ConcernFact[]) => facts(own, { candidates: new Map([['D', D]]) });
  const onD = (over: Partial<StanceOut>) => stance({ candidate: 'D', judged: D.changes, checks: [{ concern: 'K5', verdict: 'met', note: '' }], ...over });
  const answer = (stances: StanceOut[], newConcern: LateConcernOut | null): CritiqueOutput => ({ stances, concernUpdates: [], newConcern, counterproposals: [], tradeOffer: null });
  const late = (over: Partial<LateConcernOut> = {}): LateConcernOut => ({
    text: 'A deep 10-Riftbeast cut breaks the guide board beginners copy',
    severity: 'major',
    kind: 'value',
    evidence: [],
    limits: [{ param: 'riftbeast.growth@10', minPct: -10, maxPct: null }],
    trigger: 'new_change',
    triggerRef: 'D',
    ...over,
  });

  it('names the late-concern route when the candidate changes something no concern of theirs covers', () => {
    const ps = checkStance(onD({ stance: 'oppose', citedConcerns: ['K5'] }), fD([K5]));
    expect(kinds(ps)).toEqual(['unfounded_objection']);
    expect(ps[0].message).toMatch(
      /oppose only for a concern of yours that is not met\. If D's change to Riftbeast 7\+ trait growth \(AD & AP every 5 s\), Riftbeast 10 trait growth \(AD & AP every 5 s\) hurts your community in a way none of your concerns covers, and it is major or a red line, raise it as newConcern \(trigger new_change, triggerRef D, with its limits\): your stance on D can then rest on it\./,
    );
    const block = checkStance(onD({ stance: 'block', citedConcerns: ['K5'] }), fD([K5]));
    expect(block[0].message).toMatch(/block only for a broken red line\. If D's change .* and it is a red line, raise it/);
  });

  it('does not offer it when their concerns already cover every parameter the candidate changes', () => {
    // the fans' K6 covers growth@7: "too mild for late-game dominance" is not their concern to raise
    const ps = checkStance(stance({ stance: 'oppose', checks: [{ concern: 'K6', verdict: 'met', note: '' }, { concern: 'K7', verdict: 'met', note: '' }], citedConcerns: ['K6'] }), facts([K6, K7]));
    expect(kinds(ps)).toEqual(['unfounded_objection']);
    expect(ps[0].message).not.toMatch(/newConcern/);
  });

  it('lets an objection in the same answer rest on a new concern raised there', () => {
    expect(checkCritique(answer([onD({ stance: 'oppose' })], late()), fD([K5]))).toEqual([]);
    // the concern has no ID yet: a placeholder citation is not a bad reference
    expect(checkCritique(answer([onD({ stance: 'oppose', citedConcerns: ['NEW'] })], late()), fD([K5]))).toEqual([]);
  });

  it('still flags an objection the new concern does not support, and a softened new red line', () => {
    const loose = late({ limits: [{ param: 'riftbeast.growth@10', minPct: -20, maxPct: null }] }); // D's −15% meets it
    expect(kinds(checkCritique(answer([onD({ stance: 'oppose' })], loose), fD([K5])))).toEqual(['unfounded_objection', 'off_role_objection']);
    const red = checkCritique(answer([onD({ stance: 'oppose' })], late({ severity: 'red_line' })), fD([K5]));
    expect(kinds(red)).toEqual(['softened_red_line']);
    expect(red[0].message).toMatch(/D breaks your red line your new concern/);
  });

  it('gives an invalid new concern no weight', () => {
    const ps = checkCritique(answer([onD({ stance: 'oppose' })], late({ severity: 'minor' })), fD([K5]));
    expect(kinds(ps)).toEqual(['unfounded_objection', 'off_role_objection', 'late_concern_rejected']);
  });

  it('records the objection with the new concern it rests on, without a re-ask', async () => {
    const client = new ScriptedClient((req, json) => {
      if (req.role === 'critique' && req.agent === 'beginners-1' && req.context.role === 'critique' && req.context.round === 1) {
        // A cuts growth@7 by 8%, which K5 (base units) does not cover
        json.newConcern = { text: 'An 8% cut makes the guide board too weak to learn with', severity: 'major', kind: 'value', evidence: [], limits: [{ param: 'riftbeast.growth@7', minPct: -6, maxPct: null, targetPct: null }], trigger: 'new_change', triggerRef: 'A' };
        const a = json.stances.find((x: StanceOut) => x.candidate === 'A');
        Object.assign(a, { stance: 'oppose', citedConcerns: [], why: 'too weak to learn with' });
        return json;
      }
    });
    const rec = await run(client);
    expect(rec.calls.filter((c) => c.role === 'critique' && c.agent === 'beginners-1' && c.round === 1).map((c) => c.ok)).toEqual([true]);
    const raised = rec.events.find((e) => e.type === 'concern_raised');
    const st = rec.events.find((e) => e.type === 'stance' && e.round === 1 && e.data.community === 'beginners' && e.data.label === 'A');
    expect(raised && st && raised.seq < st.seq).toBe(true);
    expect(st?.type === 'stance' && st.data.citedConcerns).toEqual(['N1']);
    expect(rec.views.flags.filter((f) => f.kind === 'unfounded_objection' || f.kind === 'off_role_objection')).toEqual([]);
  });
});

// ───────────────────────── the report at close, and short terminal lines ─────────────────────────

describe('concerns at close are reported by their limits', () => {
  it('keeps the owner’s status and adds which final candidates meet each concern', async () => {
    const rec = await run(new ScriptedClient(() => undefined));
    const labels = rec.views.outcomes.map((o) => o.label);
    const k5 = rec.views.concerns.find((c) => c.id === 'K5')!;
    expect(k5.limit).toEqual(RIFTBEAST_MAIN.communities.find((c) => c.id === 'beginners')!.concerns[0].acceptIf);
    expect(k5.metBy).toEqual(labels);
    const k1 = rec.views.concerns.find((c) => c.id === 'K1')!;
    expect(k1.status).toBe('unresolved'); // the owner's word, kept for the viewer
    expect(k1.metBy).toEqual(rec.views.outcomes.filter((o) => o.changes.some((c) => c.param === 'riftbeast.growth@7' && c.changePct <= -8)).map((o) => o.label));
    const closing = rec.events.filter((e) => e.type === 'concern_status' && e.data.by === 'chair' && e.data.status === 'unresolved');
    expect(closing.length).toBeGreaterThan(0);
    for (const e of closing) expect(e.type === 'concern_status' && e.data.why).toMatch(/^still open when the negotiation closed \(its owner did not confirm it\); by its limit: met by .+/);
    expect(rec.calls.find((c) => c.role === 'rapporteur')!.user).toMatch(/K5 — Beginners — \w+ — met by every final candidate — e\d+:/);
  });

  it('does not count a concern every option meets as an open conflict the summary must cover', async () => {
    const client = new ScriptedClient((req, json) => {
      // Beginners never confirm K5, although every candidate meets it
      if (req.role === 'critique' && req.agent === 'beginners-1') {
        json.concernUpdates = [];
        return json;
      }
      if (req.role === 'rapporteur') return { sentences: [{ text: 'A splits Competitive / high-rank and Riftbeast enjoyers.', cites: [] }] };
    });
    const rec = await run(client);
    expect(rec.views.concerns.find((c) => c.id === 'K5')).toMatchObject({ status: 'unresolved', metBy: rec.views.outcomes.map((o) => o.label) });
    expect(rec.views.flags.find((f) => f.kind === 'summary_coverage')?.detail ?? '').not.toMatch(/Beginners/);
  });
});

describe('fact-check lines for the terminal', () => {
  it('keeps the full text in the record and a short line beside it', async () => {
    const client = new ScriptedClient((req, json) => {
      if (req.role === 'drafter' && req.context.role === 'drafter' && req.context.round === 1 && firstTry(req)) {
        for (const c of json.candidates) c.responses = c.responses.map((r: { concern: string }) => (r.concern === 'K5' ? { ...r, status: 'declined', why: 'violates the growth red line' } : r));
        return json;
      }
    });
    const rec = await run(client);
    const f = rec.views.flags.find((x) => x.kind === 'fact_check' && x.detail.startsWith('drafter'))!;
    expect(f.detail).toMatch(/you answered K5 "declined", but K5's limit is "Brambleback attack damage .*" and A has .* — so K5 is met/);
    expect(f.short).toMatch(/^drafter: \d+ problem\(s\) sent back for correction — A: K5 "declined", but A meets K5's limit \(brambleback\.ad 0%, krug\.hp 0%\)/);
    expect(f.short!.length).toBeLessThan(f.detail.length);
    expect(f.short).not.toMatch(/exactly −5% is fine/);
  });
});
