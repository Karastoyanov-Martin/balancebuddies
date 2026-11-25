import { describe, expect, it } from 'vitest';
import { baselineData } from '../src/data';
import { MockNegotiator } from '../src/negotiation/mock';
import { runNegotiation } from '../src/negotiation/orchestrator';
import { RIFTBEAST_DEADLOCK, RIFTBEAST_MAIN } from '../src/negotiation/scenarios';
import type { CallLog, NegEvent, NegotiationRecord } from '../src/negotiation/types';
import { deriveViews } from '../src/negotiation/views';
import { agentMarks, byWeight, closestAmongEquals, orderedOutcomes } from '../src/ui/task3/format';

const data = baselineData();

describe('a negotiation watched while it runs', () => {
  it('streams every event and call, and the views can be built from any prefix of the events', async () => {
    const events: NegEvent[] = [];
    const calls: CallLog[] = [];
    const rec = await runNegotiation(RIFTBEAST_DEADLOCK, { client: new MockNegotiator(), data, runId: 'live', concurrency: 1, onEvent: (e) => events.push(e), onCall: (c) => calls.push(c) });
    expect(events.map((e) => e.id)).toEqual(rec.events.map((e) => e.id));
    expect(calls.length).toBe(rec.calls.length);
    const finalLabels = new Set(rec.views.candidates.map((c) => c.label));
    for (let k = 1; k <= events.length; k++) {
      const v = deriveViews(RIFTBEAST_DEADLOCK, events.slice(0, k));
      for (const o of v.outcomes) expect(finalLabels.has(o.label) || rec.events.some((e) => e.type === 'candidate' && e.data.label === o.label)).toBe(true);
    }
    // the whole stream gives the record's own views
    expect(deriveViews(RIFTBEAST_DEADLOCK, events).outcomes.map((o) => o.label)).toEqual(rec.views.outcomes.map((o) => o.label));
  });
});

describe('the results page', () => {
  it('gives every community a distinct agent mark', () => {
    const m = agentMarks(RIFTBEAST_MAIN);
    expect([...m.values()]).toEqual(['CH', 'CS', 'FG', 'Be', 'RE']);
    const twins = { ...RIFTBEAST_MAIN, communities: [RIFTBEAST_MAIN.communities[0], { ...RIFTBEAST_MAIN.communities[1], id: 'x', name: 'Competitive / high-rank' }] };
    expect(new Set(agentMarks(twins).values()).size).toBe(2);
  });

  it('lists the communities heaviest first, and marks the option the fit put first among options answered alike', async () => {
    const rec = await runNegotiation(RIFTBEAST_MAIN, { client: new MockNegotiator(), data, runId: 'equals', concurrency: 1 });
    expect(byWeight(rec).map((c) => c.id)).toEqual(['competitive', 'casual', 'friends', 'beginners', 'riftbeast_fans']);
    // two options every community answered alike: the higher fit comes first and is marked
    const base = rec.views.outcomes[0];
    const twin = (label: string, fit: number) => ({ ...base, label, fit, fitsAll: true });
    const synthetic: NegotiationRecord = { ...rec, views: { ...rec.views, outcomes: [twin('A', 70), twin('B', 100)] } };
    expect(orderedOutcomes(synthetic).map((o) => o.label)).toEqual(['B', 'A']);
    expect([...closestAmongEquals(synthetic)]).toEqual(['B']);
  });

  it('orders options by the communities’ answers, not by summed weight: a heavy community cannot carry an option alone', async () => {
    const rec = await runNegotiation(RIFTBEAST_MAIN, { client: new MockNegotiator(), data, runId: 'order', concurrency: 1 });
    const heavy: Record<string, number> = Object.fromEntries(RIFTBEAST_MAIN.communities.map((c, i) => [c.id, i === 0 ? 0.9 : 0.1 / (RIFTBEAST_MAIN.communities.length - 1)]));
    const reweighted: NegotiationRecord = { ...rec, views: deriveViews(RIFTBEAST_MAIN, rec.events, heavy) };
    const order = (r: NegotiationRecord) => orderedOutcomes(r).filter((o) => o.fitsAll !== true).map((o) => o.label);
    expect(order(reweighted)).toEqual(order(rec));
  });
});
