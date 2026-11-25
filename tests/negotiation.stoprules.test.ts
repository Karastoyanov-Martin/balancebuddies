import { describe, expect, it } from 'vitest';
import { baselineData } from '../src/data';
import { MockNegotiator } from '../src/negotiation/mock';
import { runNegotiation } from '../src/negotiation/orchestrator';
import { STOP_RULES, stopRulesInWords } from '../src/negotiation/rules';
import { RIFTBEAST_DEADLOCK, RIFTBEAST_MAIN, RIFTBEAST_RANGE } from '../src/negotiation/scenarios';
import { setupFromBrief } from '../src/negotiation/template';
import type { NegotiationSetup, StopRuleId } from '../src/negotiation/types';

const data = baselineData();
const run = (sc: NegotiationSetup, off: StopRuleId[]) => runNegotiation({ ...sc, protocol: { ...sc.protocol, stopRulesOff: off } }, { client: new MockNegotiator(), data, runId: 'stop', concurrency: 1 });

describe('stopping rules the designer switches off (Task 3)', () => {
  it('change nothing while every rule is on', async () => {
    expect((await run(RIFTBEAST_RANGE, [])).views.stop.reason).toBe('consensus');
    expect((await run(RIFTBEAST_DEADLOCK, [])).views.stop.reason).toBe('deadlock');
    expect((await run(RIFTBEAST_MAIN, [])).views.stop.reason).toBe('stable');
  });

  it('Agreement off: the communities go on after they agree; Deadlock off: blocked options are negotiated on', async () => {
    expect((await run(RIFTBEAST_RANGE, ['consensus'])).views.stop.reason).not.toBe('consensus');
    expect((await run(RIFTBEAST_DEADLOCK, ['deadlock'])).views.stop.reason).not.toBe('deadlock');
  });

  it('Nothing moves off: rounds go on to the round limit, even when the drafter revises nothing', async () => {
    const rec = await run(RIFTBEAST_MAIN, ['stable']);
    expect(rec.views.stop).toMatchObject({ reason: 'cap', rounds: RIFTBEAST_MAIN.protocol.maxRounds });
  });

  it('the round limit, No valid option and the safety cap cannot be switched off', async () => {
    expect((await run(RIFTBEAST_MAIN, ['cap', 'budget', 'no_valid_candidate'])).views.stop.reason).toBe('stable');
    expect(STOP_RULES.filter((r) => r.locked).map((r) => r.id)).toEqual(['cap', 'no_valid_candidate', 'budget']);
    // a setup from Tasks 1–2 keeps only the rules that may be off
    const s = setupFromBrief({ issue: { id: 'x', title: 'x', summary: 'x', affected: ['azir'], quant: [], qual: [] }, communities: [], priorities: [], limits: [], strategy: 'flexible', stopRulesOff: ['cap', 'stable'] }, data);
    expect(s.protocol.stopRulesOff).toEqual(['stable']);
    expect(setupFromBrief({ issue: { id: 'x', title: 'x', summary: 'x', affected: ['azir'], quant: [], qual: [] }, communities: [], priorities: [], limits: [], strategy: 'flexible' }, data).protocol).not.toHaveProperty('stopRulesOff');
  });

  it('are listed in words without the removed ones, the round limit always with its number', () => {
    const words = stopRulesInWords(4, ['stable', 'cap']);
    expect(words.map((w) => w.split(' — ')[0])).toEqual(['Agreement', 'Deadlock', 'Round limit', 'No valid option', 'Safety cap']);
    expect(words).toContain('Round limit — after 4 rounds.');
  });
});
