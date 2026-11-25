import { describe, expect, it } from 'vitest';
import { baselineData } from '../src/data';
import { wilson } from '../src/negotiation/evaluate';
import { checkCandidate, compileLimits } from '../src/negotiation/limits';
import { applyChanges, conditionHolds, describeChanges, normaliseChanges, paramValues, validateParamSpecs } from '../src/negotiation/params';
import { buildAgenda, checkConcession, decideStop, mergeAssessments, normaliseWeights, objectionGrounding, outcomeFor, stanceDelta } from '../src/negotiation/rules';
import { arr, ids, nullable, num, obj, parseJsonLoose, str, validateJson } from '../src/negotiation/schema';
import { RIFTBEAST_MAIN, RIFTBEAST_PARAMS } from '../src/negotiation/scenarios';
import type { CandidateOutcome, CommunitySpec, CommunityStance, ConcernSpec, StanceLabel } from '../src/negotiation/types';
import { STANCE_SCORE } from '../src/negotiation/params';

const data = baselineData();
const spec = (id: string) => RIFTBEAST_PARAMS.find((p) => p.id === id)!;

describe('parameters', () => {
  it('every scenario parameter points at a number in the game data', () => {
    expect(validateParamSpecs(data, RIFTBEAST_PARAMS)).toEqual([]);
    expect(paramValues(data, spec('riftbeast.growth@7'))).toEqual([5]);
    expect(validateParamSpecs(data, [{ id: 'x', label: 'x', kind: 'unit', target: 'brambleback', paths: [['nope', 0]] }]).length).toBe(1);
  });

  it('normalises changes: last value wins, tiny changes vanish, one decimal', () => {
    expect(
      normaliseChanges([
        { param: 'riftbeast.growth@7', changePct: -5 },
        { param: 'brambleback.ad', changePct: 0.01 },
        { param: 'riftbeast.growth@7', changePct: -8.04 },
      ]),
    ).toEqual([{ param: 'riftbeast.growth@7', changePct: -8 }]);
  });

  it('applies relative changes to a copy of the data', () => {
    const before = paramValues(data, spec('brambleback.ad'));
    const after = applyChanges(data, RIFTBEAST_PARAMS, [
      { param: 'riftbeast.growth@7', changePct: -10 },
      { param: 'brambleback.ad', changePct: -10 },
    ]);
    expect(paramValues(after, spec('riftbeast.growth@7'))[0]).toBeCloseTo(4.5);
    paramValues(after, spec('brambleback.ad')).forEach((v, i) => expect(v).toBeCloseTo(before[i] * 0.9));
    expect(paramValues(data, spec('riftbeast.growth@7'))).toEqual([5]); // base untouched
  });

  it('describes changes and checks conditions', () => {
    expect(describeChanges([{ param: 'riftbeast.growth@7', changePct: -8 }], RIFTBEAST_PARAMS)).toContain('−8%');
    expect(describeChanges([], RIFTBEAST_PARAMS)).toBe('no change');
    expect(conditionHolds([{ param: 'riftbeast.growth@7', changePct: -8 }], { param: 'riftbeast.growth@7', maxPct: -8 })).toBe(true);
    expect(conditionHolds([{ param: 'riftbeast.growth@7', changePct: -5 }], { param: 'riftbeast.growth@7', maxPct: -8 })).toBe(false);
    expect(conditionHolds([], { param: 'brambleback.ad', minPct: -5 })).toBe(true); // unchanged = 0%
  });
});

describe('Developer check (code, not an agent)', () => {
  const limits = compileLimits(RIFTBEAST_MAIN.limits, data);

  it('rejects any change to a locked unit', () => {
    const r = checkCandidate(data, RIFTBEAST_PARAMS, [{ param: 'elderdragon.ad', changePct: -5 }], limits);
    expect(r.passed).toBe(false);
    expect(r.hard.join(' ')).toMatch(/Elder Dragon/i);
  });

  it('flags but does not reject a soft-limit breach', () => {
    const r = checkCandidate(data, RIFTBEAST_PARAMS, [{ param: 'riftbeast.growth@7', changePct: -12 }], limits);
    expect(r.passed).toBe(true);
    expect(r.soft.length).toBeGreaterThan(0);
    expect(checkCandidate(data, RIFTBEAST_PARAMS, [{ param: 'riftbeast.growth@7', changePct: -8 }], limits).soft).toEqual([]);
  });

  it('rejects parameters that are not on the list', () => {
    expect(checkCandidate(data, RIFTBEAST_PARAMS, [{ param: 'murkwolf.hp', changePct: -5 }], limits).passed).toBe(false);
  });
});

const concern = (id: string, severity: ConcernSpec['severity'] = 'major', acceptIf?: ConcernSpec['acceptIf']): ConcernSpec => ({ id, text: id, severity, kind: 'value', evidence: [], acceptIf });

describe('agenda and caucus', () => {
  it('normalises weights', () => {
    expect(normaliseWeights([{ id: 'a', weight: 35 }, { id: 'b', weight: 65 }])).toEqual({ a: 0.35, b: 0.65 });
    expect(normaliseWeights([{ id: 'a', weight: 0 }, { id: 'b', weight: 0 }])).toEqual({ a: 0.5, b: 0.5 });
  });

  it('orders the agenda by weight × severity, so a small community’s red line can outrank a big community’s minor point', () => {
    const w = { big: 0.6, small: 0.3, tiny: 0.1 };
    const order = buildAgenda(
      [
        { concern: concern('X'), community: 'big', severity: 'minor' }, // 0.6
        { concern: concern('Y'), community: 'small', severity: 'major' }, // 0.6, tie → more severe first
        { concern: concern('Z'), community: 'tiny', severity: 'red_line' }, // 0.3
        { concern: concern('W'), community: 'big', severity: 'red_line' }, // 1.8
      ],
      w,
    ).map((a) => a.concern.id);
    expect(order).toEqual(['W', 'Y', 'X', 'Z']);
  });

  it('merges representatives by sub-weighted plurality and keeps dissent as a minority note', () => {
    const c: CommunitySpec = {
      id: 'competitive',
      name: 'Competitive',
      description: '',
      weight: 35,
      representatives: [
        { id: 'r1', name: 'Rep 1', focus: '' },
        { id: 'r2', name: 'Rep 2', focus: '' },
        { id: 'r3', name: 'Rep 3', focus: '', subWeight: 2 },
      ],
      concerns: [concern('K1'), concern('K2', 'minor')],
      evidence: [],
    };
    const pos = mergeAssessments(c, [
      { agent: 'r1', concerns: [{ concern: 'K1', severity: 'major' }, { concern: 'K2', severity: 'minor' }] },
      { agent: 'r2', concerns: [{ concern: 'K1', severity: 'major' }, { concern: 'K2', severity: 'major' }] },
      { agent: 'r3', concerns: [{ concern: 'K1', severity: 'red_line' }] },
    ]);
    expect(pos.severities.K1).toBe('red_line'); // 2 (r3) vs 2 (r1 + r2): tie goes to the more severe rating
    expect(pos.severities.K2).toBe('major'); // 1 vs 1 → more severe
    expect(pos.minorityNote).toContain('Rep 1');
    // a community whose representatives all failed keeps the brief's severities
    expect(mergeAssessments(c, []).severities).toEqual({ K1: 'major', K2: 'minor' });
  });
});

describe('concessions need reasons, not quotas', () => {
  const ctx = {
    finalRound: false,
    ownConcerns: { K1: 'major' as const, K2: 'minor' as const, K9: 'red_line' as const },
    versionChanged: true,
    previouslySeen: new Set(['stat:a']),
    otherConcessions: new Set(['e40']),
    designerChanged: false,
  };
  const s = (reasonCode: Parameters<typeof checkConcession>[0]['reasonCode'], extra: Partial<Parameters<typeof checkConcession>[0]> = {}) => ({
    reasonCode,
    citedConcerns: [],
    citedEvidence: [],
    citedEvents: [],
    ...extra,
  });

  it('accepts reasons that check out', () => {
    expect(checkConcession(s('ADDRESSED', { citedConcerns: ['K1'] }), ctx)).toBeNull();
    expect(checkConcession(s('NEW_EVIDENCE', { citedEvidence: ['stat:b'] }), ctx)).toBeNull();
    expect(checkConcession(s('TRADE', { citedConcerns: ['K1', 'K2'] }), ctx)).toBeNull();
    expect(checkConcession(s('RECIPROCAL', { citedEvents: ['e40'] }), ctx)).toBeNull();
    expect(checkConcession(s('DEADLINE', { citedConcerns: ['K2'] }), { ...ctx, finalRound: true })).toBeNull();
  });

  it('flags moves that are not justified', () => {
    expect(checkConcession(s('NONE'), ctx)).toMatch(/without a reason/);
    expect(checkConcession(s('ADDRESSED', { citedConcerns: ['K1'] }), { ...ctx, versionChanged: false })).toMatch(/not changed/);
    expect(checkConcession(s('ADDRESSED', { citedConcerns: ['K7'] }), ctx)).toMatch(/own concerns/); // not this community's
    expect(checkConcession(s('NEW_EVIDENCE', { citedEvidence: ['stat:a'] }), ctx)).toMatch(/not seen/);
    expect(checkConcession(s('TRADE', { citedConcerns: ['K1'] }), ctx)).toMatch(/two own concerns/);
    expect(checkConcession(s('RECIPROCAL', { citedEvents: ['e1'] }), ctx)).toMatch(/recorded concession/);
    expect(checkConcession(s('DEADLINE'), ctx)).toMatch(/final round/);
    expect(checkConcession(s('DEADLINE', { citedConcerns: ['K9'] }), { ...ctx, finalRound: true })).toMatch(/red line/);
  });

  it('ranks stances', () => {
    expect(stanceDelta('oppose', 'conditional')).toBe('up');
    expect(stanceDelta('accept', 'block')).toBe('down');
    expect(stanceDelta(undefined, 'accept')).toBe('n/a');
    expect(stanceDelta('accept', 'no_stake')).toBe('n/a');
  });

  it('checks that an objection rests on the community’s own brief', () => {
    // beginners: a red line on base units only — a growth cut does not touch it
    const beginners = [concern('K5', 'red_line', [{ param: 'brambleback.ad', minPct: -5 }, { param: 'krug.hp', minPct: -5 }])];
    const growth8 = [{ param: 'riftbeast.growth@7', changePct: -8 }];
    const g = (stance: StanceLabel, cited: string[], own = beginners, changes = growth8) => objectionGrounding({ stance, citedConcerns: cited, ownConcerns: own, changes });
    expect(g('block', ['K5'])).toBe('unfounded'); // no red line of theirs is broken
    expect(g('oppose', ['K5'])).toBe('unfounded');
    expect(g('block', ['K5'], beginners, [{ param: 'brambleback.ad', changePct: -8 }])).toBe('ok');
    expect(g('oppose', ['K6'])).toBe('off_role'); // someone else's concern
    expect(g('oppose', [])).toBe('off_role');
    expect(g('accept', [])).toBe('ok');
    // an uncheckable concern of its own: code cannot judge, so it trusts the advocate
    expect(g('oppose', ['N1'], [...beginners, concern('N1', 'major')])).toBe('ok');
    // a block needs a broken red line, not just any broken concern
    const fans = [concern('K6', 'red_line', [{ param: 'riftbeast.growth@7', minPct: -5 }]), concern('K7', 'major', [{ param: 'brambleback.ad', minPct: -5 }])];
    expect(g('block', ['K7'], fans, [{ param: 'brambleback.ad', changePct: -8 }])).toBe('unfounded');
    expect(g('oppose', ['K7'], fans, [{ param: 'brambleback.ad', changePct: -8 }])).toBe('ok');
    expect(g('block', ['K6'], fans, growth8)).toBe('ok');
  });
});

const st = (stance: StanceLabel): CommunityStance => ({ stance, score: STANCE_SCORE[stance], why: '', wouldChangeIf: null, conditions: [], event: 'e1' });
const W = { a: 0.6, b: 0.25, c: 0.15 };
const out = (stances: Record<string, StanceLabel | null>, maxOpposing = 1): CandidateOutcome =>
  outcomeFor({ label: 'A', version: 1, changes: [], hard: [], soft: [], stances: Object.fromEntries(Object.entries(stances).map(([k, v]) => [k, v ? st(v) : null])), weights: W, maxOpposing });

describe('aggregation: no weighted verdict', () => {
  it('reports who accepts and what overriding the rest would cost', () => {
    const o = out({ a: 'block', b: 'accept', c: 'endorse' });
    expect(o.accepting).toEqual(['b', 'c']);
    expect(o.opposing).toEqual(['a']);
    expect(o.overrideCost).toBe(0.6);
    expect(o.worstOff).toBe('a');
    // the heaviest community opposing does not make the candidate non-viable on its own
    expect(o.viable).toBe(true);
  });

  it('is not viable when more communities oppose than the protocol tolerates, or a stance is missing', () => {
    expect(out({ a: 'accept', b: 'oppose', c: 'oppose' }).viable).toBe(false);
    expect(out({ a: 'accept', b: 'accept', c: null }).viable).toBe(false);
    expect(out({ a: 'conditional', b: 'accept', c: 'no_stake' }).conditionalWeight).toBe(0.6);
  });
});

describe('stopping rules', () => {
  const base = { round: 1, maxRounds: 3, stanceChanges: 3, newVersions: 1, newConcerns: 0, tokensUsed: 0, tokenBudget: 1e6, deadlockAttempted: false };
  it('stops on consensus', () => {
    expect(decideStop({ ...base, outcomes: [out({ a: 'accept', b: 'endorse', c: 'no_stake' })] })).toMatchObject({ stop: true, reason: 'consensus' });
  });
  it('makes one package attempt when every candidate is blocked, then reports the deadlock', () => {
    const blocked = [out({ a: 'block', b: 'accept', c: 'accept' })];
    expect(decideStop({ ...base, outcomes: blocked })).toEqual({ stop: false, deadlock: true });
    expect(decideStop({ ...base, round: 2, outcomes: blocked, deadlockAttempted: true })).toMatchObject({ stop: true, reason: 'deadlock' });
  });
  it('stops when a round changes nothing, at the cap, and when no candidate is valid', () => {
    const o = [out({ a: 'conditional', b: 'accept', c: 'accept' })];
    expect(decideStop({ ...base, outcomes: o })).toEqual({ stop: false, deadlock: false });
    expect(decideStop({ ...base, round: 2, stanceChanges: 0, newVersions: 0, outcomes: o })).toMatchObject({ stop: true, reason: 'stable' });
    expect(decideStop({ ...base, round: 3, outcomes: o })).toMatchObject({ stop: true, reason: 'cap' });
    expect(decideStop({ ...base, outcomes: [] })).toMatchObject({ stop: true, reason: 'no_valid_candidate' });
    expect(decideStop({ ...base, tokensUsed: 2e6, outcomes: o })).toMatchObject({ stop: true, reason: 'budget' });
  });
});

describe('structured output schema', () => {
  const schema = obj({ stance: str(undefined, ['accept', 'oppose']), pct: num(), note: nullable(str()), ids: arr(str()) });
  it('accepts a valid answer and lists every problem in an invalid one', () => {
    expect(validateJson({ stance: 'accept', pct: -5, note: null, ids: ['e1'] }, schema)).toEqual([]);
    const errs = validateJson({ stance: 'maybe', pct: '5', ids: [1], extra: true }, schema);
    expect(errs.join('\n')).toMatch(/stance.*not one of/);
    expect(errs.join('\n')).toMatch(/pct: expected a number/);
    expect(errs.join('\n')).toMatch(/note: missing/);
    expect(errs.join('\n')).toMatch(/ids\[0\]: expected a string/);
    expect(errs.join('\n')).toMatch(/extra: unexpected field/);
  });
  it('sends ID lists as enums but can validate them leniently, so one bad citation does not void an answer', () => {
    const s = obj({ cites: arr(ids(['e1', 'e2'])), stance: str(undefined, ['accept', 'oppose']) });
    expect(JSON.parse(JSON.stringify(s)).properties.cites.items.enum).toEqual(['e1', 'e2']);
    expect(validateJson({ cites: ['e9'], stance: 'accept' }, s).length).toBe(1);
    expect(validateJson({ cites: ['e9'], stance: 'accept' }, s, '$', { relaxIds: true })).toEqual([]);
    expect(validateJson({ cites: [], stance: 'maybe' }, s, '$', { relaxIds: true }).length).toBe(1); // labels stay strict
  });
  it('is strict-mode shaped: closed objects with every property required', () => {
    expect(schema).toMatchObject({ additionalProperties: false, required: ['stance', 'pct', 'note', 'ids'] });
  });
  it('parses JSON wrapped in fences or prose', () => {
    expect(parseJsonLoose('```json\n{"a":1}\n```')).toEqual({ a: 1 });
    expect(parseJsonLoose('Here you go: {"a":2} thanks')).toEqual({ a: 2 });
    expect(() => parseJsonLoose('no json')).toThrow();
  });
});

describe('Wilson interval', () => {
  it('matches the design doc: 88 good runs of 100 gives a lower bound of about 0.80', () => {
    const [lo, hi] = wilson(88, 100);
    expect(lo).toBeCloseTo(0.802, 3);
    expect(hi).toBeGreaterThan(0.93);
    expect(wilson(0, 0)).toEqual([0, 1]);
  });
});
