import { describe, expect, it } from 'vitest';
import { baselineData } from '../src/data';
import { answersToCheck, checkAnswer, checkerPrompt, checkerSchema, knownDrafterErrors, reviewMarkdown, summarise } from '../src/negotiation/claimcheck';
import type { LlmClient, LlmRequest, LlmResponse } from '../src/negotiation/llm';
import { MockNegotiator } from '../src/negotiation/mock';
import { runNegotiation } from '../src/negotiation/orchestrator';
import { validateJson } from '../src/negotiation/schema';
import { RIFTBEAST_MAIN } from '../src/negotiation/scenarios';

const data = baselineData();

class Scripted implements LlmClient {
  readonly name = 'scripted';
  readonly model = 'scripted';
  private readonly mock = new MockNegotiator();
  readonly seen: LlmRequest[] = [];
  constructor(private readonly script: (req: LlmRequest, json: any) => object | string | undefined) {}
  async complete(req: LlmRequest): Promise<LlmResponse> {
    this.seen.push(req);
    const res = await this.mock.complete(req);
    const r = this.script(req, JSON.parse(res.text));
    return r === undefined ? res : { ...res, text: typeof r === 'string' ? r : JSON.stringify(r) };
  }
}

// a record whose first drafter answer misreads K5 (the reason states a wrong fact; code catches the status)
const recordWithMisread = () =>
  runNegotiation(RIFTBEAST_MAIN, {
    client: new Scripted((req, json) => {
      if (req.role === 'drafter' && req.context.role === 'drafter' && req.context.round === 1 && req.schemaName === 'drafter_candidates') {
        json.candidates[0].responses = json.candidates[0].responses.map((r: { concern: string }) => (r.concern === 'K5' ? { ...r, status: 'declined', why: 'the growth cut exceeds 5%' } : r));
        return json;
      }
    }),
    data,
    concurrency: 1,
    now: () => new Date('2026-11-23T12:00:00Z'),
  });

describe('the fact-checker agent (offline test)', () => {
  it('gives the checker what the agent was given and its answer, and asks only about facts', () => {
    const p = checkerPrompt({ role: 'drafter', user: 'ISSUE: …', response: '{"candidates":[]}' });
    expect(p.user).toMatch(/THE INFORMATION THE DRAFTER WAS GIVEN:\n<given>\nISSUE: …\n<\/given>\n\nITS ANSWER:\n<answer>\n\{"candidates":\[\]\}\n<\/answer>/);
    expect(p.system).toMatch(/Check facts only/);
    expect(p.system).toMatch(/Do not invent problems/);
    const finding = { candidate: 'A', concern: 'K5', field: 'responses.why', claim: 'the growth cut exceeds 5%', issue: 'contradicts', fact: 'K5 is about base units', severity: 'major' };
    expect(validateJson({ findings: [finding] }, checkerSchema(), '$')).toEqual([]);
  });

  it('checks whole answers only, and knows which drafter errors code already found', async () => {
    const rec = await recordWithMisread();
    const answers = answersToCheck(rec, ['drafter', 'rapporteur']);
    expect(answers.every((c) => c.kind !== 'correction')).toBe(true);
    expect(answers.some((c) => c.role === 'rapporteur')).toBe(true);
    const first = answers.find((c) => c.role === 'drafter' && c.round === 1)!;
    expect(knownDrafterErrors(rec, first)).toEqual([{ candidate: 'A', concern: 'K5' }]);
  });

  it('records the findings, matches them to the known errors, and builds a review table', async () => {
    const rec = await recordWithMisread();
    const first = answersToCheck(rec, ['drafter']).find((c) => c.round === 1)!;
    const checker = new Scripted((req) =>
      req.role === 'checker'
        ? { findings: [{ candidate: 'A', concern: 'K5', field: 'responses.why', claim: 'the growth cut exceeds 5%', issue: 'contradicts', fact: 'K5 is about Brambleback and Krug, which A does not change', severity: 'major' }] }
        : undefined,
    );
    const r = await checkAnswer(checker, rec, first);
    expect(checker.seen[0]).toMatchObject({ role: 'checker', temperature: 0, schemaName: 'claim_check' });
    expect(r.known).toEqual([{ candidate: 'A', concern: 'K5', found: true }]);
    const s = summarise([r]);
    expect(s).toMatchObject({ answers: 1, known: 1, knownFound: 1, byRole: { drafter: { answers: 1, withFindings: 1, major: 1, minor: 0 } } });
    expect(reviewMarkdown([r], 'checker-model')).toMatch(/\| drafter r1 try 1 \| A \| K5 \| major \| the growth cut exceeds 5% \| K5 is about Brambleback and Krug, which A does not change \|  \|/);
  });

  it('reports a failed check instead of stopping', async () => {
    const rec = await recordWithMisread();
    const first = answersToCheck(rec, ['drafter'])[0];
    const r = await checkAnswer(new Scripted(() => 'not json'), rec, first);
    expect(r.error).toBeTruthy();
    expect(r.findings).toEqual([]);
  });
});

describe('batch report', () => {
  it('sums up saved runs: stops, gates with intervals, fact check, negotiation, cost and time', async () => {
    const { summariseBatch, reportMarkdown } = await import('../src/negotiation/report');
    const { evaluateRecord } = await import('../src/negotiation/evaluate');
    const { RIFTBEAST_MAIN_KEY } = await import('../src/negotiation/scenarios');
    const recs = [];
    for (const seed of [1, 2]) {
      const rec = await runNegotiation({ ...RIFTBEAST_MAIN, protocol: { ...RIFTBEAST_MAIN.protocol, seed } }, { client: new MockNegotiator(), data, concurrency: 1 });
      recs.push({ ...rec, gates: evaluateRecord(rec, RIFTBEAST_MAIN_KEY, data) });
    }
    const s = summariseBatch('mock', recs);
    expect(s).toMatchObject({ runs: 2, scenario: 'riftbeast-main', stops: { stable: 2 }, goodRuns: 2, problemsLeft: 0 });
    expect(s.gates.find((g) => g.id === 'G9')).toMatchObject({ pass: 2 });
    const md = reportMarkdown([s]);
    expect(md).toMatch(/## mock — riftbeast-main, 2 run\(s\)/);
    expect(md).toMatch(/\| G9 Facts checked \| 2\/2 \| 34%–100% \|/);
    expect(md).toMatch(/Setup: .* · isolated advocates/);
    expect(reportMarkdown([summariseBatch('open', recs.map((r) => ({ ...r, setup: { ...r.setup, protocol: { ...r.setup.protocol, showOthers: true } } })))])).toMatch(/open view/);
  });
});
