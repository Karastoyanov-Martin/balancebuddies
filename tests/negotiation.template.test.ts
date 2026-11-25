import { describe, expect, it } from 'vitest';
import { qualAgent, quantAgent, setupAssistant, synthAgent, type IssueCandidate } from '../src/agents/analysis';
import { parseCsv } from '../src/agents/preprocess';
import { baselineData } from '../src/data';
import { SAMPLE_FEEDBACK } from '../src/mock/feedback';
import { COMP_BY_RANK_CSV, UNIT_STATS_CSV } from '../src/mock/stats';
import type { LlmClient, LlmRequest, LlmResponse } from '../src/negotiation/llm';
import { MockNegotiator } from '../src/negotiation/mock';
import { runNegotiation } from '../src/negotiation/orchestrator';
import { checkStatedLimits, statedLimitProblem } from '../src/negotiation/factcheck';
import { allConditionsHold, paramValues, validateParamSpecs } from '../src/negotiation/params';
import { decideStop } from '../src/negotiation/rules';
import type { CandidateOutcome } from '../src/negotiation/types';
import { round0Prompt, round0Schema, type Round0Context } from '../src/negotiation/roles';
import { RIFTBEAST_MAIN } from '../src/negotiation/scenarios';
import { MAX_PARAMS, paramsFor, setupFromBrief, setupProblems, strategyOf, type Strategy } from '../src/negotiation/template';

const data = baselineData();
const issues: IssueCandidate[] = synthAgent(quantAgent([parseCsv(UNIT_STATS_CSV, 'unit_stats.csv'), parseCsv(COMP_BY_RANK_CSV, 'comp_by_rank.csv')]), qualAgent(SAMPLE_FEEDBACK));
const issue = (id: string) => issues.find((i) => i.id === id)!;
const brief = (i: IssueCandidate, strategy: Strategy) =>
  setupFromBrief(
    {
      issue: i,
      communities: setupAssistant(i, SAMPLE_FEEDBACK),
      priorities: [{ text: 'Keep at least three viable compositions at every rank' }, { text: 'Protect beginner accessibility' }],
      limits: ['Keep every numeric change within ±10%', 'Do not change Elder Dragon base stats'],
      maxRounds: 3,
      strategy,
    },
    data,
  );

describe('template parameters from the game data', () => {
  it('builds a checked parameter list for every issue Task 1 can find', () => {
    expect(issues.map((i) => i.id).sort()).toEqual(['issue-azir', 'issue-riftbeast', 'issue-sentinel']);
    for (const i of issues) {
      const ps = paramsFor(i.affected, data);
      expect(ps.length, i.id).toBeGreaterThan(2);
      expect(ps.length).toBeLessThanOrEqual(MAX_PARAMS);
      expect(new Set(ps.map((p) => p.id)).size).toBe(ps.length);
      expect(validateParamSpecs(data, ps)).toEqual([]);
      for (const p of ps) {
        expect(paramValues(data, p).length).toBe(p.paths.length);
        expect(p.description && p.reach).toBeTruthy();
        // no "Invoker Invoker …"
        expect(p.label).not.toMatch(/^(\w+) \1\b/);
      }
    }
  });

  it('gives the Riftbeast issue the growth per breakpoint and the units’ numbers, like the hand-written list', () => {
    const ids = paramsFor(issue('issue-riftbeast').affected, data).map((p) => p.id);
    expect(ids).toEqual(expect.arrayContaining(['riftbeast.growthPct@7', 'riftbeast.growthPct@10', 'elderdragon.ad', 'brambleback.ad', 'brambleback.hp']));
    const at10 = paramsFor(issue('issue-riftbeast').affected, data).find((p) => p.id === 'riftbeast.growthPct@10')!;
    expect(at10.reach).toMatch(/not in the data/);
  });

  it('uses an AP unit’s ability numbers instead of its attack damage', () => {
    const ids = paramsFor(['azir'], data).map((p) => p.id);
    expect(ids).toContain('azir.ability-damage');
    expect(ids).not.toContain('azir.ad');
  });
});

describe('a setup from Tasks 1–2', () => {
  it('takes the issue, the communities at the table, priorities, limits and rounds', () => {
    const s = brief(issue('issue-sentinel'), 'standing');
    expect(setupProblems(s, data)).toEqual([]);
    expect(s.issue.title).toBe(issue('issue-sentinel').title);
    // Sentinel's Task 2 suggestion puts only two communities at the table
    expect(s.communities.map((c) => c.id)).toEqual(['competitive', 'casual']);
    expect(s.communities.every((c) => c.concerns.every((k) => !k.acceptIf))).toBe(true);
    expect(s.limits.hard).toHaveLength(2);
    expect(s.priorities.map((p) => p.rank)).toEqual([1, 2]);
    expect(s.protocol.limitStyle).toBe('target');
    expect(strategyOf(s.scenarioId)).toBe('standing');
    expect(strategyOf('riftbeast-range')).toBe('flexible');
  });

  it('sets the severities and the way limits are stated by strategy', () => {
    const strict = brief(issue('issue-riftbeast'), 'strict');
    expect(strict.communities.map((c) => c.concerns[0].severity)).toEqual(strict.communities.map(() => 'red_line'));
    expect(strict.protocol.limitStyle).toBe('red_line');
    expect(brief(issue('issue-riftbeast'), 'flexible').protocol.limitStyle).toBe('range');
    // Apex Predator has no number to change, so its rule goes into the issue
    expect(strict.issue.summary).toMatch(/Apex Predator/);
  });

  it('asks the agents for the limits of concerns in plain words — and nothing new for the seeded scenarios', () => {
    const s = brief(issue('issue-riftbeast'), 'flexible');
    const ctxOf = (setup: typeof s): Round0Context => ({
      role: 'round0',
      issue: setup.issue,
      params: setup.params.map((p) => ({ id: p.id, label: p.label, current: paramValues(data, p).join(' / ') })),
      priorities: setup.priorities,
      limits: null,
      community: setup.communities[0],
      representative: setup.communities[0].representatives[0],
      concerns: setup.communities[0].concerns.map((k) => ({ ...k, limitText: 'no number attached — judged from the text' })),
      evidence: [],
      limitStyle: setup.protocol.limitStyle,
    });
    const asked = round0Prompt(ctxOf(s)).user;
    if (process.env.SHOW_PROMPT) console.log(asked);
    expect(asked).toMatch(/no number attached, say in "limits"/);
    expect(asked).toMatch(/how far your community can bend/);
    // the direction first, then the edge in that direction: no change must not meet a concern that asks for a change
    expect(asked).toMatch(/smallest cut your community would still accept/);
    expect(asked).toMatch(/"no change" must fall outside the limit/);
    expect(JSON.stringify(round0Schema(ctxOf(s)))).toContain('"limits"');
    expect(JSON.stringify(round0Schema(ctxOf(s)))).toContain('"direction"');
    const seeded = { ...ctxOf(RIFTBEAST_MAIN), concerns: RIFTBEAST_MAIN.communities[0].concerns.map((k) => ({ ...k, limitText: 'x' })) };
    expect(round0Prompt(seeded).user).not.toMatch(/say in "limits"/);
    expect((round0Schema(seeded) as { properties: { concerns: { items: { properties: Record<string, unknown> } } } }).properties.concerns.items.properties).not.toHaveProperty('limits');
  });
});

type Stated = { param: string; direction: 'cut' | 'increase' | 'keep'; minPct: number | null; maxPct: number | null; targetPct: number | null };

/** The rule-based agents, with round-0 answers that state limits the way a live agent would (a second set after a send-back). */
class StatingClient implements LlmClient {
  readonly name = 'scripted';
  readonly model = 'mock+limits';
  private readonly mock = new MockNegotiator();
  constructor(
    private readonly limits: Record<string, Stated[]>,
    private readonly afterSendBack: Record<string, Stated[]> = {},
  ) {}
  async complete(req: LlmRequest): Promise<LlmResponse> {
    const res = await this.mock.complete(req);
    if (req.role !== 'round0') return res;
    const again = req.user.includes('FACT CHECK');
    const out = JSON.parse(res.text) as { concerns: { concern: string; limits?: unknown[] }[] };
    for (const k of out.concerns) k.limits = (again ? this.afterSendBack[k.concern] : undefined) ?? this.limits[k.concern] ?? [];
    return { ...res, text: JSON.stringify(out) };
  }
}

describe('limits stated by the communities’ agents', () => {
  it('attach to the concerns, reach the views and let the chair find the zone (flexible)', async () => {
    const s = brief(issue('issue-riftbeast'), 'flexible');
    const g = 'riftbeast.growthPct@7';
    const byCommunity = (id: string) => s.communities.find((c) => c.id === id)!.concerns[0].id;
    const client = new StatingClient({
      // competitive: needs a cut of at least 6%, fully met at 8% · fans: would keep it, can live with a 7% cut, fully met at 5% · a bad one
      [byCommunity('competitive')]: [{ param: g, direction: 'cut', minPct: null, maxPct: -6, targetPct: -8 }],
      [byCommunity('riftbeast_fans')]: [{ param: g, direction: 'keep', minPct: -7, maxPct: null, targetPct: -5 }],
      [byCommunity('casual')]: [{ param: 'not.a.param', direction: 'cut', minPct: null, maxPct: -5, targetPct: null }],
    });
    const rec = await runNegotiation(s, { client, data, runId: 'stated', concurrency: 1 });
    const stated = rec.events.filter((e) => e.type === 'concern_limit');
    expect(stated.map((e) => (e.type === 'concern_limit' ? e.data.concern : ''))).toEqual([byCommunity('competitive'), byCommunity('riftbeast_fans')]);
    expect(rec.events.some((e) => e.type === 'flag' && e.data.kind === 'out_of_scope_param')).toBe(true);
    const k1 = rec.views.concerns.find((k) => k.id === byCommunity('competitive'))!;
    expect(k1.limit).toEqual([{ param: g, maxPct: -6, targetPct: -8 }]);
    expect(rec.views.concerns.find((k) => k.id === byCommunity('casual'))!.limit).toBeNull();
    expect(rec.views.zone?.feasible).toBe(true);
    expect(rec.views.zone?.ranges.find((r) => r.param === g)).toMatchObject({ min: -7, max: -6 });
  });
});

describe('a stated limit must point the way its community wants', () => {
  const l = (direction: Stated['direction'], minPct: number | null, maxPct: number | null): Stated => ({ param: 'x', direction, minPct, maxPct, targetPct: null });
  it('flags a cut stated as "cuts up to …" (no change would meet it), an increase without a minimum, and a keep that excludes no change', () => {
    expect(statedLimitProblem(l('cut', -8, null))).toMatch(/smallest cut/);
    expect(statedLimitProblem(l('cut', null, 0))).toMatch(/smallest cut/);
    expect(statedLimitProblem(l('cut', -8, -3))).toBeNull();
    expect(statedLimitProblem(l('increase', -2, null))).toMatch(/smallest increase/);
    expect(statedLimitProblem(l('increase', 2, null))).toBeNull();
    expect(statedLimitProblem(l('keep', null, -3))).toMatch(/allow no change/);
    expect(statedLimitProblem(l('keep', -5, null))).toBeNull();
    expect(checkStatedLimits([{ concern: 'K3', limits: [l('cut', -8, null)] }])).toEqual([expect.objectContaining({ kind: 'misstated_limit', concern: 'K3' })]);
  });

  it('is sent back once; the corrected limit is the one kept (the Azir batch: "cuts up to 8%" from a side that wants a cut)', async () => {
    const s = brief(issue('issue-azir'), 'flexible');
    const casual = s.communities.find((c) => c.id === 'casual')!.concerns[0].id;
    const p = 'executioner.bleedPct@3';
    const client = new StatingClient(
      { [casual]: [{ param: p, direction: 'cut', minPct: -8, maxPct: null, targetPct: -5 }] },
      { [casual]: [{ param: p, direction: 'cut', minPct: null, maxPct: -3, targetPct: -5 }] },
    );
    const rec = await runNegotiation(s, { client, data, runId: 'sent-back', concurrency: 1 });
    expect(rec.events.some((e) => e.type === 'flag' && e.data.kind === 'fact_check' && /smallest cut/.test(e.data.detail))).toBe(true);
    const k = rec.views.concerns.find((x) => x.id === casual)!;
    expect(k.limit).toEqual([{ param: p, maxPct: -3, targetPct: -5 }]);
    // no change no longer meets it
    expect(allConditionsHold([], k.limit!)).toBe(false);
  });

  it('is left out when it still points the wrong way after the send-back', async () => {
    const s = brief(issue('issue-azir'), 'flexible');
    const casual = s.communities.find((c) => c.id === 'casual')!.concerns[0].id;
    const wrong: Stated[] = [{ param: 'executioner.bleedPct@3', direction: 'cut', minPct: -8, maxPct: null, targetPct: -5 }];
    const rec = await runNegotiation(s, { client: new StatingClient({ [casual]: wrong }, { [casual]: wrong }), data, runId: 'still-wrong', concurrency: 1 });
    expect(rec.events.some((e) => e.type === 'concern_limit' && e.data.concern === casual)).toBe(false);
    expect(rec.events.some((e) => e.type === 'flag' && e.data.kind === 'invalid_output' && /left out/.test(e.data.detail))).toBe(true);
  });
});

describe('no stake and agreement', () => {
  const outcome = (o: Partial<CandidateOutcome>): CandidateOutcome => ({
    label: 'D', version: 1, changes: [{ param: 'azir.ability-damage', changePct: 1 }], hard: [], soft: [], stances: {}, accepting: ['competitive', 'beginners'],
    conditional: [], opposing: [], noStake: ['casual'], missing: [], overrideCost: 0, conditionalWeight: 0, weightedScore: 0, worstOff: null, viable: true, ...o,
  });
  const stop = (o: CandidateOutcome) => decideStop({ round: 2, maxRounds: 4, outcomes: [o], stanceChanges: 1, newVersions: 1, newConcerns: 0, tokensUsed: 0, tokenBudget: 1e9, deadlockAttempted: false });
  it('a community with no stake but an unmet concern blocks the consensus; with its concerns met it does not', () => {
    expect(stop(outcome({ noStakeOpen: ['casual'] })).stop).toBe(false);
    const met = stop(outcome({ noStakeOpen: [] }));
    expect(met).toMatchObject({ stop: true, reason: 'consensus' });
    expect(met.stop && met.detail).toMatch(/no stake/);
  });
});
