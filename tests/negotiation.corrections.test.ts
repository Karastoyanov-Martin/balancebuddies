import { describe, expect, it } from 'vitest';
import { baselineData } from '../src/data';
import { applyCritiqueFix, applyDrafterFix } from '../src/negotiation/corrections';
import { evaluateRecord } from '../src/negotiation/evaluate';
import { checkStanceSlots, type Problem } from '../src/negotiation/factcheck';
import type { LlmClient, LlmRequest, LlmResponse } from '../src/negotiation/llm';
import { MockNegotiator } from '../src/negotiation/mock';
import { runNegotiation } from '../src/negotiation/orchestrator';
import { decodeStanceSlots, type CritiqueOutput, type DrafterCandidateOut, type DrafterOutput, type StanceOut } from '../src/negotiation/roles';
import { RIFTBEAST_MAIN, RIFTBEAST_MAIN_KEY } from '../src/negotiation/scenarios';
import type { NegotiationRecord } from '../src/negotiation/types';

const data = baselineData();

class ScriptedClient implements LlmClient {
  readonly name = 'scripted';
  readonly model = 'mock+script';
  private readonly mock = new MockNegotiator();
  readonly seen: LlmRequest[] = [];
  constructor(private readonly script: (req: LlmRequest, mockJson: any) => string | object | undefined) {}
  async complete(req: LlmRequest): Promise<LlmResponse> {
    this.seen.push(req);
    const res = await this.mock.complete(req);
    const replaced = this.script(req, JSON.parse(res.text));
    return replaced === undefined ? res : { ...res, text: typeof replaced === 'string' ? replaced : JSON.stringify(replaced) };
  }
}
const run = (client: LlmClient): Promise<NegotiationRecord> =>
  runNegotiation(RIFTBEAST_MAIN, { client, data, concurrency: 1, now: () => new Date('2026-11-23T12:00:00Z') });
const isAnswer = (req: LlmRequest) => !req.schemaName.endsWith('_corrections') && !req.user.includes('FACT CHECK');

const stance = (candidate: string, over: Partial<StanceOut> = {}): StanceOut => ({
  candidate,
  judged: [],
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
const cand = (label: string, pct: number, over: Partial<DrafterCandidateOut> = {}): DrafterCandidateOut => ({
  label,
  basedOn: null,
  changes: [{ param: 'riftbeast.growth@7', changePct: pct }],
  rationale: `${label} rationale`,
  responses: [
    { concern: 'K1', status: pct <= -8 ? 'addressed' : 'partly', why: 'k1' },
    { concern: 'K5', status: 'addressed', why: 'base units untouched' },
  ],
  softLimitNote: null,
  expectedEffect: `${label} effect`,
  effectEvidence: [],
  ...over,
});
const problem = (p: Partial<Problem> & { kind: Problem['kind'] }): Problem => ({ message: 'm', ...p });

describe('a critique correction changes only the named stances', () => {
  const prev: CritiqueOutput = {
    stances: [stance('A', { stance: 'oppose', why: 'too mild' }), stance('B', { why: 'keep me' })],
    concernUpdates: [{ concern: 'K6', status: 'accepted', why: 'kept' }],
    newConcern: null,
    counterproposals: [{ candidate: 'A', changes: [{ param: 'riftbeast.growth@7', changePct: -4 }], why: 'smaller' }],
    tradeOffer: null,
  };
  const ps = [problem({ kind: 'unfounded_objection', ref: 'A' })];

  it('replaces the named stance with its counterproposal, and ignores everything else', () => {
    const merged = applyCritiqueFix(
      prev,
      {
        stances: [stance('A', { why: 'within our limit' }), stance('B', { stance: 'block', why: 'sneaked in' })],
        counterproposals: [{ candidate: 'B', changes: [{ param: 'riftbeast.growth@7', changePct: -1 }], why: 'not asked' }],
        newConcern: { text: 'x', severity: 'major', kind: 'value', evidence: [], limits: [], trigger: 'new_change', triggerRef: 'A' },
      },
      ps,
    );
    expect(merged.stances.map((s) => [s.candidate, s.stance, s.why])).toEqual([
      ['A', 'accept', 'within our limit'],
      ['B', 'accept', 'keep me'],
    ]);
    expect(merged.counterproposals).toEqual([]); // A now accepts; B's was not asked for
    expect(merged.newConcern).toBeNull(); // not named in the list
    expect(merged.concernUpdates).toEqual(prev.concernUpdates);
  });

  it('lets a rejected new concern be corrected or dropped', () => {
    const late = problem({ kind: 'late_concern_rejected' });
    const nc = { text: 'fixed', severity: 'major' as const, kind: 'value' as const, evidence: [], limits: [], trigger: 'new_change' as const, triggerRef: 'A' };
    expect(applyCritiqueFix({ ...prev, newConcern: { ...nc, severity: 'minor' } }, { stances: [], counterproposals: [], newConcern: nc }, [late]).newConcern).toEqual(nc);
    expect(applyCritiqueFix({ ...prev, newConcern: nc }, { stances: [], counterproposals: [], newConcern: null }, [late]).newConcern).toBeNull();
  });
});

describe('a drafter correction changes only the named items', () => {
  const prev: DrafterOutput = {
    candidates: [
      cand('A', -8, { responses: [{ concern: 'K1', status: 'addressed', why: 'k1' }, { concern: 'K5', status: 'declined', why: 'the growth cut exceeds 5%' }] }),
      cand('B', -5),
      cand('D', -8),
    ],
    unchangedBecause: null,
  };
  const none = { responses: [], candidates: [], drop: [], effects: [] };

  it('fixes a named candidate–concern response and nothing else', () => {
    const merged = applyDrafterFix(
      prev,
      {
        ...none,
        responses: [
          { candidate: 'A', concern: 'K5', status: 'addressed', why: 'A leaves base units unchanged' },
          { candidate: 'A', concern: 'K1', status: 'declined', why: 'not asked' },
          { candidate: 'B', concern: 'K5', status: 'declined', why: 'not asked' },
        ],
        candidates: [cand('B', -3, { rationale: 'rewritten' })],
      },
      [problem({ kind: 'wrong_check', ref: 'A', concern: 'K5' })],
    );
    expect(merged.candidates.map((c) => c.label)).toEqual(['A', 'B', 'D']);
    expect(merged.candidates[0].responses).toEqual([
      { concern: 'K1', status: 'addressed', why: 'k1' },
      { concern: 'K5', status: 'addressed', why: 'A leaves base units unchanged' },
    ]);
    expect(merged.candidates[0].changes).toEqual(prev.candidates[0].changes);
    expect(merged.candidates[1]).toEqual(prev.candidates[1]); // B was not named: the rewrite is ignored
  });

  it('replaces or drops a candidate named as a whole, in place', () => {
    const dup = [problem({ kind: 'duplicate_candidate', ref: 'D' })];
    const replaced = applyDrafterFix(prev, { ...none, candidates: [cand('D', -6.5, { rationale: 'a real package' })] }, dup);
    expect(replaced.candidates.map((c) => [c.label, c.changes[0].changePct])).toEqual([['A', -8], ['B', -5], ['D', -6.5]]);
    expect(applyDrafterFix(prev, { ...none, drop: ['D', 'B'] }, dup).candidates.map((c) => c.label)).toEqual(['A', 'B']);
  });

  it('allows one new label per candidate named as a whole', () => {
    const moved = [problem({ kind: 'label_move', ref: 'D' })];
    const merged = applyDrafterFix(prev, { ...none, drop: ['D'], candidates: [cand('E', -9), cand('C', -7)] }, moved);
    expect(merged.candidates.map((c) => c.label)).toEqual(['A', 'B', 'E']);
  });
});

describe('the correction re-ask, end to end', () => {
  const misreadK5 = (req: LlmRequest, json: any) => {
    if (req.role === 'drafter' && req.context.role === 'drafter' && req.context.round === 1 && isAnswer(req)) {
      const a = json.candidates[0];
      a.responses = a.responses.map((r: { concern: string }) => (r.concern === 'K5' ? { ...r, status: 'declined', why: 'the growth cut exceeds 5%' } : r));
      return json;
    }
  };

  it('shows the previous answer, asks for corrections only, cold, and keeps everything not named', async () => {
    let firstAnswer: any = null;
    const client = new ScriptedClient((req, json) => {
      const out = misreadK5(req, json);
      if (out) {
        firstAnswer = out;
        return out;
      }
      if (req.schemaName === 'drafter_corrections' && req.context.role === 'drafter' && req.context.round === 1) {
        // a correction that also tries to rewrite things nobody asked about
        json.candidates = json.candidates.map((c: DrafterCandidateOut) => ({ ...c, changes: [{ param: 'riftbeast.growth@7', changePct: -9 }], rationale: 'rewritten' }));
        return json;
      }
    });
    const rec = await run(client);
    const fix = client.seen.find((r) => r.schemaName === 'drafter_corrections')!;
    expect(fix.temperature).toBe(0.2);
    expect(fix.user).toMatch(/YOUR PREVIOUS ANSWER:\n\{"candidates":\[\{"label":"A"[\s\S]*"why":"the growth cut exceeds 5%"[\s\S]*FACT CHECK — the chair found these problems in your previous answer:\n- A: you answered K5 "declined"[\s\S]*"responses": a corrected response for each candidate–concern pair named above: A–K5\./);
    const r1 = rec.calls.filter((c) => c.role === 'drafter' && c.round === 1);
    expect(r1.map((c) => [c.kind, c.ok])).toEqual([['answer', false], ['correction', true]]);
    const r1Candidates = rec.events.filter((e) => e.type === 'candidate' && e.round === 1);
    expect(r1Candidates.map((e) => e.type === 'candidate' && [e.data.label, e.data.changes, e.data.rationale])).toEqual(
      firstAnswer.candidates.map((c: DrafterCandidateOut) => [c.label, c.changes, c.rationale]),
    );
    const a = r1Candidates.find((e) => e.type === 'candidate' && e.data.label === 'A');
    expect(a?.type === 'candidate' && a.data.responses.find((r) => r.concern === 'K5')?.status).toBe('addressed');
    expect(rec.views.flags.filter((f) => f.kind === 'wrong_check')).toEqual([]);
  });

  it('keeps each problem sent back in structured form, for people (the agent is told the message)', async () => {
    const rec = await run(new ScriptedClient((req, json) => misreadK5(req, json)));
    const sent = rec.events.find((e) => e.type === 'flag' && e.data.kind === 'fact_check' && e.actor === 'drafter');
    expect(sent?.type === 'flag' && sent.data.problems).toEqual([expect.objectContaining({ kind: 'wrong_check', ref: 'A', concern: 'K5', said: 'declined', truth: 'met' })]);
  });

  it('keeps the first answer when the correction is unusable, and records what is still wrong', async () => {
    const client = new ScriptedClient((req, json) => misreadK5(req, json) ?? (req.schemaName === 'drafter_corrections' && req.context.role === 'drafter' && req.context.round === 1 ? 'not json' : undefined));
    const rec = await run(client);
    expect(rec.views.flags.find((f) => f.kind === 'invalid_output')?.detail).toMatch(/^drafter: the correction could not be used .*; the first answer stands$/);
    expect(rec.views.flags.find((f) => f.kind === 'wrong_check')?.detail).toMatch(/you answered K5 "declined"/);
  });

  it('still asks for a whole new answer when the compromise round brings nothing new', async () => {
    const client = new ScriptedClient((req) => {
      if (req.role === 'drafter' && req.context.role === 'drafter' && req.context.round === 2 && isAnswer(req)) {
        const keep = req.context.candidates.map((c) => ({ label: c.label, basedOn: c.label, changes: c.changes, rationale: 'unchanged', responses: [], softLimitNote: null, expectedEffect: 'same', effectEvidence: [] }));
        return { candidates: keep, unchangedBecause: 'nothing to add' };
      }
    });
    const rec = await run(client);
    const r2 = rec.calls.filter((c) => c.role === 'drafter' && c.round === 2);
    expect(r2.map((c) => c.kind)).toEqual(['answer', 'redo']);
    expect(client.seen.filter((r) => r.role === 'drafter' && r.context.role === 'drafter' && r.context.round === 2).map((r) => r.schemaName)).toEqual(['drafter_candidates', 'drafter_candidates']);
  });

  it('also pushes once when the compromise round’s corrected answer leaves every option as it was (batch 12, deadlock seed 25)', async () => {
    const client = new ScriptedClient((req) => {
      if (req.role !== 'drafter' || req.context.role !== 'drafter' || req.context.round !== 2) return undefined;
      const cur = req.context.candidates;
      const blank = (label: string, basedOn: string, changes: unknown) => ({ label, basedOn, changes, rationale: 'r', responses: [], softLimitNote: null, expectedEffect: 'e', effectEvidence: [] });
      if (isAnswer(req)) {
        // every option shifted one label along, so the answer has other problems than "nothing changed"
        const shifted = cur.map((c, i) => blank(c.label, c.label, cur[(i + 1) % cur.length].changes));
        return { candidates: shifted, unchangedBecause: null };
      }
      // the correction puts every option back as it was
      if (req.schemaName === 'drafter_corrections') return { candidates: cur.map((c) => blank(c.label, c.label, c.changes)), drop: [], responses: [], effects: [] };
      return undefined; // the push: the rule-based drafter's own revision
    });
    const rec = await run(client);
    const r2 = rec.calls.filter((c) => c.role === 'drafter' && c.round === 2);
    expect(r2.map((c) => c.kind)).toEqual(['answer', 'correction', 'redo']);
    expect(r2[2].user).toMatch(/FACT CHECK[\s\S]*this is the compromise round and every candidate came back unchanged/);
    expect(rec.events.some((e) => e.type === 'candidate' && e.round === 2)).toBe(true);
    expect(rec.views.flags.some((f) => f.kind === 'fact_check' && /corrected answer changed no option/.test(f.short ?? f.detail))).toBe(true);
  });
});

describe('one status per concern', () => {
  it('asks the drafter only for responses, and derives what it addresses and leaves open', async () => {
    const client = new ScriptedClient(() => undefined);
    const rec = await run(client);
    const req = client.seen.find((r) => r.role === 'drafter')!;
    const item = (req.schema as any).properties.candidates.items;
    expect(Object.keys(item.properties)).not.toContain('addresses');
    expect(Object.keys(item.properties)).not.toContain('leavesOpen');
    expect(req.system).toMatch(/addressed = the candidate fully meets the concern \(a concern with a range: at or beyond its target\); partly = a concern with a range: inside what its community can live with but short of the target \(a single limit: it moves toward the limit but does not meet it\); declined = it does not meet it/);
    for (const e of rec.events)
      if (e.type === 'candidate') {
        expect(e.data.addresses).toEqual(e.data.responses.filter((r) => r.status === 'addressed').map((r) => r.concern));
        expect(e.data.leavesOpen).toEqual(e.data.responses.filter((r) => r.status !== 'addressed').map((r) => r.concern));
      }
  });
});

describe('one stance slot per candidate', () => {
  const toSlots = (json: any) => ({ ...json, stances: Object.fromEntries(json.stances.map(({ candidate, ...st }: StanceOut) => [candidate, st])) });
  const critiqueOf = (req: LlmRequest, agent: string, round: number) => req.role === 'critique' && req.agent === agent && req.context.role === 'critique' && req.context.round === round;
  const g6 = (rec: NegotiationRecord) => evaluateRecord(rec, RIFTBEAST_MAIN_KEY, data).find((g) => g.id === 'G6')!.pass;
  const stancesOf = (rec: NegotiationRecord, agent: string, round: number) =>
    rec.events.flatMap((e) => (e.type === 'stance' && e.round === round && e.data.agent === agent ? [e.data.label] : []));

  it('checks for exactly one stance per candidate; a correction adds the missing one and collapses a doubled one', () => {
    const out = { stances: [stance('A', { stance: 'block' }), stance('A', { stance: 'accept' })] };
    const ps = checkStanceSlots(out, ['A', 'B']);
    expect(ps.map((p) => [p.kind, p.ref, p.short])).toEqual([
      ['duplicate_stance', 'A', 'A: 2 stances (block, accept)'],
      ['missing_stance', 'B', 'B: no stance'],
    ]);
    const prev: CritiqueOutput = { stances: out.stances, concernUpdates: [], newConcern: null, counterproposals: [], tradeOffer: null };
    const merged = applyCritiqueFix(prev, { stances: [stance('B', { why: 'added' }), stance('A', { stance: 'block', why: 'one' })], counterproposals: [], newConcern: null }, ps);
    expect(merged.stances.map((x) => [x.candidate, x.stance, x.why])).toEqual([
      ['A', 'block', 'one'],
      ['B', 'accept', 'added'],
    ]);
    expect(decodeStanceSlots({ stances: { B: { why: 'b' }, A: { why: 'a' } }, x: 1 })).toEqual({ stances: [{ why: 'b', candidate: 'B' }, { why: 'a', candidate: 'A' }], x: 1 });
    expect(decodeStanceSlots({ stances: [stance('A')] })).toEqual({ stances: [stance('A')] });
  });

  it('asks for one required slot per candidate shown and reads the slots back as stances', async () => {
    const client = new ScriptedClient((req, json) => (req.role === 'critique' && isAnswer(req) ? toSlots(json) : undefined));
    const rec = await run(client);
    const req = client.seen.find((r) => r.role === 'critique' && isAnswer(r))!;
    const shown = req.context.role === 'critique' ? req.context.candidates.map((c) => c.label) : [];
    const st = (req.schema as any).properties.stances;
    expect(shown.length).toBeGreaterThan(1);
    expect([st.type, st.required, st.additionalProperties]).toEqual(['object', shown, false]);
    expect(Object.keys(st.properties[shown[0]].properties)).not.toContain('candidate');
    expect(req.user).toMatch(/give one stance for every candidate, in its slot under "stances"/);
    expect(rec.views.flags.filter((f) => ['retry', 'invalid_output', 'llm_error'].includes(f.kind))).toEqual([]);
    const plain = await run(new ScriptedClient(() => undefined));
    expect(rec.views.outcomes).toEqual(plain.views.outcomes);
    expect(rec.views.stop).toEqual(plain.views.stop);
  });

  it('sends a skipped candidate back as a correction for that candidate only', async () => {
    let skipped = '';
    const client = new ScriptedClient((req, json) => {
      if (critiqueOf(req, 'casual-1', 1) && isAnswer(req)) {
        skipped = json.stances[1].candidate;
        json.stances.splice(1, 1);
        return json;
      }
    });
    const rec = await run(client);
    const fix = client.seen.find((r) => r.schemaName === 'critique_corrections' && r.agent === 'casual-1')!;
    expect(fix.user).toMatch(new RegExp(`YOUR PREVIOUS ANSWER:[\\s\\S]*- ${skipped}: you gave no stance —[\\s\\S]*"stances": one entry for each candidate named above \\(${skipped}\\)`));
    expect((fix.schema as any).properties.stances.required).toEqual([skipped]);
    const calls = rec.calls.filter((c) => c.role === 'critique' && c.agent === 'casual-1' && c.round === 1);
    expect(calls.map((c) => [c.kind, c.ok])).toEqual([['answer', false], ['correction', true]]);
    expect(rec.views.flags.filter((f) => f.kind === 'retry').map((f) => f.detail)).toEqual([expect.stringMatching(/^critique \(casual-1\): 1 problem\(s\) sent back for correction — [A-E]: you gave no stance/)]);
    expect(rec.views.flags.filter((f) => ['fact_check', 'invalid_output', 'llm_error'].includes(f.kind))).toEqual([]);
    expect(stancesOf(rec, 'casual-1', 1)).toContain(skipped);
    expect(g6(rec)).toBe(true);
  });

  it('collapses a doubled stance into one', async () => {
    let doubled = '';
    const client = new ScriptedClient((req, json) => {
      if (critiqueOf(req, 'casual-1', 1) && isAnswer(req)) {
        const first = json.stances[0];
        doubled = first.candidate;
        json.stances.push({ ...first, stance: 'accept', checks: [], why: 'This counterproposal keeps the cut small.' });
        return json;
      }
    });
    const rec = await run(client);
    const fix = client.seen.find((r) => r.schemaName === 'critique_corrections' && r.agent === 'casual-1')!;
    expect(fix.user).toMatch(new RegExp(`${doubled}: you gave 2 stances \\(\\w+, accept\\) — give exactly one`));
    expect(stancesOf(rec, 'casual-1', 1).filter((l) => l === doubled)).toHaveLength(1);
    expect(g6(rec)).toBe(true);
  });

  it('keeps the rest of the critique when the correction still skips a candidate', async () => {
    let skipped = '';
    const client = new ScriptedClient((req, json) => {
      if (critiqueOf(req, 'casual-1', 1)) {
        skipped ||= json.stances[1].candidate;
        json.stances = json.stances.filter((x: StanceOut) => x.candidate !== skipped);
        return json;
      }
    });
    const rec = await run(client);
    expect(rec.views.flags.filter((f) => f.kind === 'invalid_output').map((f) => f.detail)).toEqual([
      expect.stringMatching(new RegExp(`^critique \\(casual-1\\): ${skipped}: no stance after the correction — ${skipped} counts as unanswered by .+ this round; the rest of the critique stands$`)),
    ]);
    expect(rec.views.flags.filter((f) => f.kind === 'llm_error')).toEqual([]);
    const kept = stancesOf(rec, 'casual-1', 1);
    expect(kept.length).toBeGreaterThan(0);
    expect(kept).not.toContain(skipped);
    expect(g6(rec)).toBe(false);
  });
});
