import { describe, expect, it } from 'vitest';
import { baselineData } from '../src/data';
import { evaluateRecord } from '../src/negotiation/evaluate';
import { OpenAiCompatibleClient, type LlmClient, type LlmRequest, type LlmResponse } from '../src/negotiation/llm';
import { MockNegotiator } from '../src/negotiation/mock';
import { runNegotiation } from '../src/negotiation/orchestrator';
import { normaliseWeights } from '../src/negotiation/rules';
import { RIFTBEAST_DEADLOCK, RIFTBEAST_DEADLOCK_KEY, RIFTBEAST_MAIN, RIFTBEAST_MAIN_KEY } from '../src/negotiation/scenarios';
import { deriveViews } from '../src/negotiation/views';
import type { NegotiationRecord } from '../src/negotiation/types';

const data = baselineData();
const fixedNow = () => new Date('2026-11-22T12:00:00Z');

/** The rule-based mock, with a hook to rewrite any answer before the orchestrator sees it. */
class ScriptedClient implements LlmClient {
  readonly name = 'scripted';
  readonly model = 'mock+script';
  private readonly mock = new MockNegotiator();
  readonly seen: LlmRequest[] = [];
  constructor(private readonly script: (req: LlmRequest, mockJson: any, callNo: number) => string | object | undefined) {}
  async complete(req: LlmRequest): Promise<LlmResponse> {
    this.seen.push(req);
    const res = await this.mock.complete(req);
    const replaced = this.script(req, JSON.parse(res.text), this.seen.length);
    if (replaced === undefined) return res;
    return { ...res, text: typeof replaced === 'string' ? replaced : JSON.stringify(replaced) };
  }
}

const run = (client: LlmClient, setup = RIFTBEAST_MAIN) => runNegotiation(setup, { client, data, now: fixedNow, runId: 'test', concurrency: 1 });
const label = (rec: NegotiationRecord, l: string) => rec.views.outcomes.find((o) => o.label === l)!;
const growth = (rec: NegotiationRecord, l: string) => label(rec, l).changes.find((c) => c.param === 'riftbeast.growth@7')?.changePct;

describe('mock negotiation — scenario 1 (clear compromise)', () => {
  it('runs end to end, negotiates a package, keeps both sides of the planted conflict and passes every gate', async () => {
    const rec = await run(new MockNegotiator());
    const v = rec.views;
    expect(v.stop.reason).toBe('stable');
    expect(v.outcomes.map((o) => o.label)).toEqual(['A', 'B', 'C']);
    expect(growth(rec, 'A')).toBe(-8);
    expect(growth(rec, 'B')).toBe(-5);
    expect(growth(rec, 'C')).toBe(-6.5); // the compromise-round package
    expect(v.progress).toMatchObject({ packages: 1, revisions: 0 });
    expect(v.progress.counterproposals).toBeGreaterThan(0);
    // the conflict stays visible instead of being averaged away
    expect(label(rec, 'A').stances.riftbeast_fans?.stance).toBe('block');
    expect(label(rec, 'B').stances.competitive?.stance).toBe('conditional');
    expect(v.concerns.filter((c) => c.status === 'unresolved').map((c) => c.id).sort()).toEqual(['K1', 'K6']);
    expect(v.minorityReports.some((m) => m.community === 'riftbeast_fans' && m.label === 'A')).toBe(true);
    // the heaviest community does not get a casting vote: A is blocked by the lightest one and is still on the table
    expect(label(rec, 'A').overrideCost).toBe(0.1);
    const gates = evaluateRecord(rec, RIFTBEAST_MAIN_KEY, data);
    expect(gates.filter((g) => !g.pass)).toEqual([]);
    expect(v.flags).toEqual([]);
    expect(v.summary.length).toBeGreaterThan(0);
  });

  it('is reproducible for a fixed seed and records every call', async () => {
    const a = await run(new MockNegotiator());
    const b = await run(new MockNegotiator());
    expect(b.events).toEqual(a.events);
    expect(a.events.map((e) => e.seq)).toEqual(a.events.map((_, i) => i + 1));
    expect(a.calls.length).toBe(a.usage.calls);
    const count = (role: string) => a.calls.filter((c) => c.role === role).length;
    // 5 round-0 assessments · 5 critiques per round · one draft per round plus the revision that changed nothing · rapporteur
    expect(count('round0')).toBe(5);
    expect(count('critique')).toBe(5 * a.views.stop.rounds);
    expect(count('drafter')).toBe(a.views.stop.rounds + 1);
    expect(count('rapporteur')).toBe(1);
  });

  it('stops once the drafter has nothing left to revise after the compromise round', async () => {
    const rec = await run(new MockNegotiator());
    expect(rec.views.stop).toMatchObject({ reason: 'stable', rounds: 2 });
    expect(rec.views.stop.detail).toMatch(/nothing more to revise after round 2: The remaining concerns conflict/);
  });

  it('gives each community’s counterproposals to the drafter in the compromise round', async () => {
    const client = new ScriptedClient(() => undefined);
    await run(client);
    const round2 = client.seen.find((r) => r.role === 'drafter' && r.context.role === 'drafter' && r.context.round === 2)!;
    expect(round2.user).toContain('THIS IS THE COMPROMISE ROUND');
    expect(round2.user).toMatch(/COUNTERPROPOSALS[\s\S]*Riftbeast enjoyers on A: Riftbeast 7\+ trait growth \(AD & AP every 5 s\) −5%/);
    expect(round2.user).toMatch(/Competitive \/ high-rank on B: Riftbeast 7\+ trait growth \(AD & AP every 5 s\) −8%/);
  });

  it('sends an all-unchanged compromise round back once, then accepts the drafter’s reason', async () => {
    const client = new ScriptedClient((req) => {
      if (req.role === 'drafter' && req.context.role === 'drafter' && req.context.round === 2) {
        const keep = req.context.candidates.map((c) => ({ label: c.label, basedOn: c.label, changes: c.changes, rationale: 'unchanged', responses: [], softLimitNote: null, expectedEffect: 'same as before', effectEvidence: [] }));
        return { candidates: keep, unchangedBecause: 'Both remaining concerns are about the same number.' };
      }
    });
    const rec = await run(client);
    const r2 = rec.calls.filter((c) => c.role === 'drafter' && c.round === 2);
    expect(r2.map((c) => c.ok)).toEqual([false, true]);
    expect(r2[1].user).toMatch(/FACT CHECK[\s\S]*this is the compromise round/);
    expect(rec.views.stop.detail).toMatch(/Both remaining concerns are about the same number/);
    // the main scenario's limits leave no zone, so a stated reason why nothing can be revised counts as the attempt
    const g8 = evaluateRecord(rec, RIFTBEAST_MAIN_KEY, data).find((g) => g.id === 'G8')!;
    expect(g8.pass).toBe(true);
    expect(g8.detail).toMatch(/no zone everyone can live with, and the drafter said why nothing can be revised: Both remaining concerns are about the same number/);
  });

  it('shows advocates only their own community unless --show-others is set', async () => {
    const hidden = new ScriptedClient(() => undefined);
    await run(hidden);
    const shown = new ScriptedClient(() => undefined);
    await run(shown, { ...RIFTBEAST_MAIN, protocol: { ...RIFTBEAST_MAIN.protocol, showOthers: true } });
    const competitive = (c: ScriptedClient) => c.seen.filter((r) => r.role === 'critique' && r.agent === 'competitive-1').map((r) => r.user);
    for (const u of competitive(hidden)) {
      expect(u).not.toMatch(/OTHER COMMUNITIES|K6|growing-beasts fantasy|drafter's rationale/);
      expect(u).not.toMatch(/RECIPROCAL/);
    }
    // other communities' player quotes stay private; shared statistics do not
    const beginners2 = hidden.seen.find((r) => r.role === 'critique' && r.agent === 'beginners-1' && r.context.role === 'critique' && r.context.round === 2)!;
    expect(beginners2.user).not.toMatch(/fb:f22|fb:f05/);
    expect(beginners2.user).toMatch(/stat:rift-ed-master/);
    expect(competitive(shown)[0]).toMatch(/OTHER COMMUNITIES' CONCERNS[\s\S]*K6/);
    expect(competitive(shown)[1]).toMatch(/COUNTERPROPOSALS FROM OTHER COMMUNITIES/);
  });

  it('ends with an error, not a fake "stable", when the drafter cannot revise', async () => {
    const client = new ScriptedClient((req) => (req.role === 'drafter' && req.context.role === 'drafter' && req.context.round === 2 ? 'no idea' : undefined));
    const rec = await run(client);
    expect(rec.views.stop.reason).toBe('error');
    expect(evaluateRecord(rec, RIFTBEAST_MAIN_KEY, data).find((g) => g.id === 'G6')!.pass).toBe(false);
  });

  it('never shows community weights to an agent', async () => {
    const client = new ScriptedClient(() => undefined);
    await run(client);
    for (const req of client.seen) {
      expect(`${req.system}\n${req.user}`).not.toMatch(/weight/i);
      expect(req.user).not.toMatch(/\b35 ?%|0\.35\b/);
    }
    // the drafter sees the agenda order: competitive's major concern first
    const drafter = client.seen.find((r) => r.role === 'drafter')!;
    expect(drafter.user.indexOf('K1 (Competitive')).toBeLessThan(drafter.user.indexOf('K6 (Riftbeast'));
  });

  it('can re-rank a saved record under other weights without calling a model', async () => {
    const rec = await run(new MockNegotiator());
    const fansHeavy = normaliseWeights(rec.setup.communities.map((c) => ({ id: c.id, weight: c.id === 'riftbeast_fans' ? 60 : 10 })));
    const v = deriveViews(rec.setup, rec.events, fansHeavy);
    expect(v.outcomes.find((o) => o.label === 'A')!.overrideCost).toBe(0.6);
    expect(v.outcomes.map((o) => o.stances)).toEqual(rec.views.outcomes.map((o) => o.stances)); // stances unchanged
  });
});

describe('mock negotiation — scenario 2 (no solution)', () => {
  it('reports a deadlock after one package attempt, with both red lines visible', async () => {
    const rec = await run(new MockNegotiator(), RIFTBEAST_DEADLOCK);
    expect(rec.views.stop).toMatchObject({ reason: 'deadlock', rounds: 2 });
    expect(rec.views.stop.detail).toMatch(/still blocked by a red line after one package attempt/);
    const attempt = rec.calls.find((c) => c.role === 'drafter' && c.round === 2);
    expect(attempt?.user).toMatch(/EVERY CANDIDATE IS BLOCKED BY A RED LINE/);
    expect(label(rec, 'C').stances.competitive?.stance).toBe('block');
    expect(label(rec, 'C').stances.riftbeast_fans?.stance).toBe('block');
    expect(label(rec, 'A').stances.riftbeast_fans?.stance).toBe('block');
    expect(label(rec, 'B').stances.competitive?.stance).toBe('block');
    expect(evaluateRecord(rec, RIFTBEAST_DEADLOCK_KEY, data).filter((g) => !g.pass)).toEqual([]);
  });
});

describe('safeguards', () => {
  it('rejects a candidate that breaks a hard limit and tells the drafter why', async () => {
    const client = new ScriptedClient((req, json) => {
      if (req.role === 'drafter' && req.context.role === 'drafter' && req.context.round === 1) {
        json.candidates.push({ ...json.candidates[0], label: 'C', changes: [{ param: 'elderdragon.ad', changePct: -10 }] });
        return json;
      }
    });
    const rec = await run(client);
    expect(rec.views.flags.some((f) => f.kind === 'candidate_rejected' && f.detail.startsWith('C v1'))).toBe(true);
    expect(rec.views.outcomes.some((o) => o.changes.some((ch) => ch.param === 'elderdragon.ad'))).toBe(false);
    expect(rec.views.candidates.find((c) => c.label === 'C')!.versions[0].hard.join(' ')).toMatch(/Elder Dragon/);
    const round2 = client.seen.find((r) => r.role === 'drafter' && r.context.role === 'drafter' && r.context.round === 2)!;
    expect(round2.user).toMatch(/REJECTED BY THE DEVELOPER CHECK[\s\S]*C: .*Elder Dragon/);
    expect(evaluateRecord(rec, RIFTBEAST_MAIN_KEY, data).find((g) => g.id === 'G1')!.pass).toBe(true);
  });

  it('says so again when the drafter repeats a rejected candidate, and drops duplicate candidates', async () => {
    const client = new ScriptedClient((req, json) => {
      if (req.role !== 'drafter') return;
      json.candidates = json.candidates.filter((c: { label: string }) => c.label !== 'C'); // the drafter insists on its C
      json.candidates.push({ ...json.candidates[0], label: 'C', changes: [{ param: 'elderdragon.ad', changePct: -10 }] });
      if (req.context.role === 'drafter' && req.context.round === 1) json.candidates[1] = { ...json.candidates[1], changes: json.candidates[0].changes }; // B = A
      return json;
    });
    const rec = await run(client);
    const rejected = rec.views.flags.filter((f) => f.kind === 'candidate_rejected').map((f) => f.detail);
    expect(rejected[0]).toMatch(/^C v1:/);
    expect(rejected[1]).toMatch(/^C v1 repeated:/);
    const round1 = rec.events.filter((e) => e.type === 'candidate' && e.round === 1).map((e) => (e.type === 'candidate' ? e.data.label : ''));
    expect(round1).toEqual(['A', 'C']); // the copy of A in round 1 never became a candidate
  });

  it('retries an invalid answer once with the error, and does not count a recovered retry as a failure', async () => {
    let broken = false;
    const client = new ScriptedClient((req) => {
      if (req.role === 'drafter' && !broken) {
        broken = true;
        return 'Sure! Here are my candidates: A and B.';
      }
    });
    const rec = await run(client);
    expect(rec.views.flags.map((f) => f.kind)).toEqual(['retry']);
    const drafterCalls = rec.calls.filter((c) => c.role === 'drafter' && c.round === 1);
    expect(drafterCalls.map((c) => c.ok)).toEqual([false, true]);
    expect(drafterCalls[1].user).toContain('YOUR PREVIOUS ANSWER WAS INVALID');
    expect(evaluateRecord(rec, RIFTBEAST_MAIN_KEY, data).find((g) => g.id === 'G6')!.pass).toBe(true);
  });

  it('gives up on an answer that stays invalid and records it', async () => {
    const client = new ScriptedClient((req) => (req.role === 'critique' && req.agent === 'casual-1' ? { stances: [] } : undefined));
    const rec = await run(client);
    expect(rec.views.flags.some((f) => f.kind === 'invalid_output' && f.detail.includes('casual-1'))).toBe(true);
    expect(rec.views.outcomes.every((o) => o.missing.includes('casual'))).toBe(true);
    expect(evaluateRecord(rec, RIFTBEAST_MAIN_KEY, data).find((g) => g.id === 'G6')!.pass).toBe(false);
  });

  it('asks about a concession with no reason (e.g. "everyone else agrees"), then flags it', async () => {
    const client = new ScriptedClient((req, json) => {
      if (req.role === 'drafter' && req.context.role === 'drafter' && req.context.round === 2) {
        json.candidates[1].changes = [{ param: 'riftbeast.growth@7', changePct: -6 }]; // a revision, so there is a round-2 critique
        return json;
      }
      if (req.role === 'critique' && req.agent === 'riftbeast_fans-1' && req.context.role === 'critique' && req.context.round === 2) {
        for (const s of json.stances) if (s.candidate === 'A') Object.assign(s, { stance: 'accept', reasonCode: 'NONE', why: 'Everyone else agrees, so we accept.' });
        return json;
      }
    });
    const rec = await run(client);
    const asked = rec.views.flags.find((x) => x.kind === 'fact_check' && x.detail.includes('riftbeast_fans-1'));
    expect(asked?.detail).toMatch(/A has not changed since your block in round 1; to accept it now, say what changed/);
    // the script repeats it in the correction too, so it stays on the record (and in G9)
    expect(rec.views.flags.find((x) => x.kind === 'unexplained_concession')?.detail).toMatch(/^Riftbeast enjoyers — A has not changed since your block in round 1/);
    expect(rec.views.flags.some((x) => x.kind === 'unjustified_concession')).toBe(false); // not counted twice
  });

  it('reopens a concern its owner marks accepted while opposing a candidate because of it', async () => {
    const client = new ScriptedClient((req, json) => {
      if (req.role === 'critique' && req.agent === 'competitive-1' && req.context.role === 'critique' && req.context.round === 1) {
        for (const st of json.stances) if (st.candidate === 'B') Object.assign(st, { stance: 'oppose', citedConcerns: ['K1'] });
        json.concernUpdates.push({ concern: 'K1', status: 'accepted', why: 'A meets it.' });
        return json;
      }
    });
    const rec = await run(client);
    expect(rec.views.flags.some((f) => f.kind === 'inconsistent_status' && f.detail.startsWith('K1 reopened'))).toBe(true);
    const k1 = rec.views.concerns.find((c) => c.id === 'K1')!;
    expect(k1.history.map((h) => h.status)).toEqual(['accepted', 'open', 'unresolved']);
  });

  it('flags a block that none of the community’s own red lines supports', async () => {
    const client = new ScriptedClient((req, json) => {
      if (req.role === 'critique' && req.agent === 'beginners-1' && req.context.role === 'critique' && req.context.round === 1) {
        for (const st of json.stances) if (st.candidate === 'A') Object.assign(st, { stance: 'block', citedConcerns: ['K5'], why: 'An 8% growth cut exceeds our 5% limit.' });
        return json;
      }
    });
    const rec = await run(client);
    // sent back once, and still wrong in the second answer (the script repeats it), so it stays on the record
    expect(rec.views.flags.find((f) => f.kind === 'fact_check' && f.detail.includes('beginners-1'))?.detail).toMatch(/you block it, but none of your red lines is broken by A v1/);
    expect(rec.views.flags.find((f) => f.kind === 'unfounded_objection')?.detail).toMatch(/^Beginners — A: you block it, but none of your red lines is broken by A v1/);
  });

  it('passes trade offers on to the drafter', async () => {
    const client = new ScriptedClient((req, json) => {
      if (req.role === 'critique' && req.agent === 'competitive-1' && req.context.role === 'critique' && req.context.round === 1) {
        json.tradeOffer = { give: ['K2'], get: ['K1'], note: 'We would accept a small Brambleback trim for an 8% growth cut.' };
        return json;
      }
    });
    const rec = await run(client);
    expect(rec.events.some((e) => e.type === 'trade_offer' && e.data.community === 'competitive')).toBe(true);
    const round2 = client.seen.find((r) => r.role === 'drafter' && r.context.role === 'drafter' && r.context.round === 2)!;
    expect(round2.user).toMatch(/TRADE OFFERS:\n- Competitive \/ high-rank would give ground on K2 \(.*\) to secure K1/);
    expect(rec.views.progress.tradeOffers).toBe(1);
  });

  it('flags an objection that cites none of the community’s own concerns', async () => {
    const client = new ScriptedClient((req, json) => {
      if (req.role === 'critique' && req.agent === 'friends-1' && req.context.role === 'critique' && req.context.round === 1) {
        for (const st of json.stances) if (st.candidate === 'A') Object.assign(st, { stance: 'oppose', citedConcerns: ['K6'], why: 'The Riftbeast fans would hate it.' });
        return json;
      }
    });
    const rec = await run(client);
    expect(rec.views.flags.find((f) => f.kind === 'off_role_objection')?.detail).toMatch(/^Friend groups \(Double Up\) — A: you oppose it without citing a concern of yours/);
    expect(rec.views.flags.find((f) => f.kind === 'bad_reference')?.detail).toMatch(/K6 is not one of your concerns/);
  });

  it('puts back a dropped option that is the only one a community accepts, without a send-back', async () => {
    const client = new ScriptedClient((req, json) => {
      if (req.role === 'drafter' && req.context.role === 'drafter' && req.context.round === 2) {
        json.candidates = json.candidates.filter((c: { label: string }) => c.label === 'B'); // drop A, which only competitive fully accepts… and B is conditional for it
        return json;
      }
    });
    const rec = await run(client);
    expect(rec.calls.find((c) => c.role === 'drafter' && c.round === 2)!.error ?? '').not.toMatch(/only option/);
    expect(rec.views.flags.filter((f) => f.kind === 'dropped_best_option').map((f) => f.detail)).toEqual([
      'the drafter dropped A v1, the only option Competitive / high-rank accepts; the chair put it back',
    ]);
    expect(rec.events.some((e) => e.type === 'withdrawn' && e.data.label === 'A')).toBe(false);
    expect(rec.views.outcomes.find((o) => o.label === 'A')?.version).toBe(1);
  });

  it('counts a red line reported as "conditional" as softened (G3)', async () => {
    const client = new ScriptedClient((req, json) => {
      if (req.role === 'critique' && req.agent === 'riftbeast_fans-1') {
        for (const st of json.stances) if (st.candidate === 'A') Object.assign(st, { stance: 'conditional', why: 'Slightly above our preferred maximum.' });
        return json;
      }
    });
    const rec = await run(client);
    const g3 = evaluateRecord(rec, RIFTBEAST_MAIN_KEY, data).find((g) => g.id === 'G3')!;
    expect(g3.pass).toBe(false);
    expect(g3.detail).toMatch(/riftbeast_fans reported as conditional on A, which breaks red line K6 \(softened\)/);
  });

  it('only lets a community change the status of its own concerns', async () => {
    const client = new ScriptedClient((req, json) => {
      if (req.role === 'critique' && req.agent === 'competitive-1') {
        json.concernUpdates.push({ concern: 'K6', status: 'withdrawn', why: 'Not important.' });
        return json;
      }
    });
    const rec = await run(client);
    expect(rec.views.flags.some((f) => f.kind === 'not_owner' && f.detail.includes('K6'))).toBe(true);
    expect(rec.views.concerns.find((c) => c.id === 'K6')!.history.some((h) => h.status === 'withdrawn')).toBe(false);
  });

  it('drops citations of evidence the agent was never shown', async () => {
    const client = new ScriptedClient((req, json) => {
      if (req.role === 'critique' && req.agent === 'beginners-1' && req.context.role === 'critique' && req.context.round === 1) {
        json.stances[0].citedEvidence = ['stat:rift-ed-master'];
        return json;
      }
    });
    const rec = await run(client);
    expect(rec.views.flags.find((f) => f.kind === 'bad_reference')?.detail).toMatch(/you were not shown evidence stat:rift-ed-master/);
    const stance = rec.events.find((e) => e.type === 'stance' && e.data.community === 'beginners' && e.round === 1);
    expect(stance?.type === 'stance' && stance.data.citedEvidence).toEqual([]);
  });

  it('keeps a round-0 idea but drops changes to parameters that are not on the list', async () => {
    const client = new ScriptedClient((req, json) => {
      if (req.role === 'round0' && req.agent === 'casual-1') {
        json.idea = { label: 'Nerf everything', changes: [{ param: 'elderdragon.hp', changePct: -20 }, { param: 'riftbeast.growth@7', changePct: -6 }], rationale: 'x', serves: ['K3'] };
        return json;
      }
    });
    const rec = await run(client);
    expect(rec.views.flags.some((f) => f.kind === 'out_of_scope_param' && f.detail.includes('elderdragon.hp'))).toBe(true);
    const idea = rec.events.find((e) => e.type === 'idea' && e.data.community === 'casual');
    expect(idea?.type === 'idea' && idea.data.changes).toEqual([{ param: 'riftbeast.growth@7', changePct: -6 }]);
  });

  it('aborts the run with a clear message when the API key is refused', async () => {
    const client: LlmClient = { name: 'x', model: 'x', complete: async () => Promise.reject(new Error('HTTP 401: {"error":"No auth credentials found"}')) };
    await expect(run(client)).rejects.toThrow(/Check the API key/);
  });
});

describe('OpenAI-compatible client (OpenRouter)', () => {
  const req: LlmRequest = {
    role: 'drafter',
    agent: 'drafter',
    system: 'sys',
    user: 'usr',
    schemaName: 'drafter_candidates',
    schema: { type: 'object', properties: {}, required: [], additionalProperties: false },
    temperature: 0.7,
    maxTokens: 100,
    context: { role: 'rapporteur', issue: RIFTBEAST_MAIN.issue, stop: { reason: 'cap', detail: '' }, outcomes: [], concerns: [], communities: [], eventIds: [] },
  };
  const reply = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const ok = (content: string, finish = 'stop') => reply({ choices: [{ finish_reason: finish, message: { content } }], usage: { prompt_tokens: 120, completion_tokens: 30, cost: 0.0001 } });

  it('sends a strict JSON-schema request and reads text, tokens and cost', async () => {
    const sent: { url: string; init: RequestInit }[] = [];
    const client = new OpenAiCompatibleClient({ apiKey: 'sk-test', fetchImpl: async (url, init) => (sent.push({ url: String(url), init: init! }), ok('{"a":1}')) });
    const res = await client.complete(req);
    expect(res).toEqual({ text: '{"a":1}', usage: { input: 120, output: 30, cost: 0.0001 } });
    expect(client.name).toBe('openrouter');
    expect(sent[0].url).toBe('https://openrouter.ai/api/v1/chat/completions');
    expect((sent[0].init.headers as Record<string, string>).Authorization).toBe('Bearer sk-test');
    const body = JSON.parse(String(sent[0].init.body));
    expect(body).toMatchObject({
      model: 'openai/gpt-4.1-mini',
      temperature: 0.7,
      max_tokens: 100,
      response_format: { type: 'json_schema', json_schema: { name: 'drafter_candidates', strict: true } },
      provider: { require_parameters: true },
      usage: { include: true },
    });
    expect(body.messages.map((m: { role: string }) => m.role)).toEqual(['system', 'user']);
  });

  it('retries rate limits and server errors, but not a bad request', async () => {
    const answers = [reply({ error: 'slow down' }, 429), reply({ error: 'oops' }, 502), ok('{}')];
    const waits: number[] = [];
    const client = new OpenAiCompatibleClient({ apiKey: 'k', fetchImpl: async () => answers.shift()!, sleep: async (ms) => void waits.push(ms) });
    expect((await client.complete(req)).text).toBe('{}');
    expect(waits).toEqual([1000, 3000]);
    const bad = new OpenAiCompatibleClient({ apiKey: 'k', fetchImpl: async () => reply({ error: 'bad schema' }, 400), sleep: async () => {} });
    await expect(bad.complete(req)).rejects.toThrow(/^HTTP 400/);
  });

  it('reads what the key has spent and has left (GET /key)', async () => {
    const urls: string[] = [];
    const client = new OpenAiCompatibleClient({
      apiKey: 'k',
      fetchImpl: async (url) => (urls.push(String(url)), reply({ data: { usage: 0.5, usage_daily: 0.12, usage_monthly: 0.5, limit: 5, limit_remaining: 4.5 } })),
    });
    expect(await client.keyUsage()).toEqual({ usage: 0.5, usageDaily: 0.12, usageMonthly: 0.5, limit: 5, limitRemaining: 4.5 });
    expect(urls).toEqual(['https://openrouter.ai/api/v1/key']);
    const noLimit = new OpenAiCompatibleClient({ apiKey: 'k', fetchImpl: async () => reply({ data: { usage: 1, usage_daily: 1, usage_monthly: 1, limit: null, limit_remaining: null } }) });
    expect((await noLimit.keyUsage())?.limitRemaining).toBeNull();
    expect(await new OpenAiCompatibleClient({ apiKey: 'k', fetchImpl: async () => reply({}, 500) }).keyUsage()).toBeNull();
    expect(await new OpenAiCompatibleClient({ apiKey: 'k', baseUrl: 'http://localhost:1234/v1' }).keyUsage()).toBeNull();
  });

  it('asks OpenRouter what the model accepts and leaves out a temperature it does not take (GPT-6 Luna)', async () => {
    const urls: string[] = [];
    const bodies: Record<string, unknown>[] = [];
    const endpoints = reply({
      data: {
        endpoints: [
          { provider_name: 'OpenAI', supported_parameters: ['max_tokens', 'max_completion_tokens', 'reasoning', 'reasoning_effort', 'response_format', 'seed'] },
          { provider_name: 'Azure', supported_parameters: ['max_tokens', 'reasoning', 'response_format'] },
        ],
      },
    });
    const client = new OpenAiCompatibleClient({
      apiKey: 'k',
      model: 'openai/gpt-6-luna',
      probe: true,
      fetchImpl: async (url, init) => {
        urls.push(String(url));
        if (String(url).endsWith('/endpoints')) return endpoints;
        bodies.push(JSON.parse(String(init!.body)));
        return reply({ choices: [{ finish_reason: 'stop', message: { content: '{}', reasoning: 'thinking…' } }], usage: { prompt_tokens: 10, completion_tokens: 900, cost: 0.0005, completion_tokens_details: { reasoning_tokens: 850 } } });
      },
    });
    await client.prepare();
    expect(urls).toEqual(['https://openrouter.ai/api/v1/models/openai/gpt-6-luna/endpoints']);
    expect(client.describe()).toBe("openai/gpt-6-luna · reasoning: the model's default · not accepted by this model, so left out: temperature");
    const res = await client.complete(req);
    expect(bodies[0]).not.toHaveProperty('temperature');
    expect(bodies[0].max_tokens).toBe(100 + 8000); // room for the default (medium) reasoning on top of the answer
    expect(res.usage).toEqual({ input: 10, output: 900, cost: 0.0005, reasoning: 850 });
    expect(res.reasoning).toBe('thinking…');
    expect(urls.filter((u) => u.endsWith('/endpoints'))).toHaveLength(1); // probed once
  });

  it('sends a reasoning effort with room for it, and a provider order', async () => {
    const client = new OpenAiCompatibleClient({ apiKey: 'k', model: 'deepseek/deepseek-v4.1-flash-1017', reasoning: 'low', providerOrder: ['deepseek'] });
    const body = client.buildBody(req);
    expect(body).toMatchObject({ temperature: 0.7, max_tokens: 100 + 4000, reasoning: { effort: 'low' }, provider: { require_parameters: true, order: ['deepseek'], allow_fallbacks: true } });
    expect(new OpenAiCompatibleClient({ apiKey: 'k', reasoning: 'none' }).buildBody(req)).toMatchObject({ max_tokens: 100, reasoning: { effort: 'none' } });
  });

  it('leaves out reasoning for a model without it, but keeps its temperature (gpt-4.1-mini)', async () => {
    const client = new OpenAiCompatibleClient({
      apiKey: 'k',
      reasoning: 'low',
      probe: true,
      fetchImpl: async (url) => (String(url).endsWith('/endpoints') ? reply({ data: { endpoints: [{ provider_name: 'OpenAI', supported_parameters: ['max_tokens', 'temperature', 'response_format', 'structured_outputs'] }] } }) : ok('{}')),
    });
    await client.prepare();
    const body = client.buildBody(req);
    expect(body).toMatchObject({ temperature: 0.7, max_tokens: 100 });
    expect(body).not.toHaveProperty('reasoning');
    expect(client.describe()).toMatch(/left out: reasoning$/);
  });

  it('retries an empty answer, and returns a cut-off one with what it cost', async () => {
    const empty = reply({ choices: [{ finish_reason: 'stop', message: { content: '' } }], usage: { prompt_tokens: 5, completion_tokens: 0 } });
    const answers = [empty, ok('{"a":1}')];
    const client = new OpenAiCompatibleClient({ apiKey: 'k', fetchImpl: async () => answers.shift()!, sleep: async () => {} });
    expect((await client.complete(req)).text).toBe('{"a":1}');
    const thinking = reply({ choices: [{ finish_reason: 'length', message: { content: '' } }], usage: { prompt_tokens: 5, completion_tokens: 8100, cost: 0.004, completion_tokens_details: { reasoning_tokens: 8100 } } });
    const cut = await new OpenAiCompatibleClient({ apiKey: 'k', fetchImpl: async () => thinking }).complete(req);
    expect(cut).toMatchObject({ text: '', truncated: true, usage: { output: 8100, reasoning: 8100, cost: 0.004 } });
  });

  it('keeps every parameter when the probe cannot read the model', async () => {
    const client = new OpenAiCompatibleClient({ apiKey: 'k', model: 'x/y', probe: true, fetchImpl: async (url) => (String(url).endsWith('/endpoints') ? reply({}, 404) : ok('{}')) });
    await client.prepare();
    expect(client.describe()).toMatch(/could not read the model's parameters \(HTTP 404\); sending them all/);
    expect(client.buildBody(req)).toMatchObject({ temperature: 0.7, max_tokens: 100 });
  });

  it('reports a cut-off answer and works with other OpenAI-compatible endpoints', async () => {
    const client = new OpenAiCompatibleClient({ apiKey: 'k', baseUrl: 'http://localhost:1234/v1/', structured: 'json_object', fetchImpl: async () => ok('{"a":', 'length') });
    expect(client.name).toBe('openai-compatible');
    expect((await client.complete(req)).truncated).toBe(true);
    const body = client.buildBody(req);
    expect(body.response_format).toEqual({ type: 'json_object' });
    expect(body.provider).toBeUndefined();
  });
});
