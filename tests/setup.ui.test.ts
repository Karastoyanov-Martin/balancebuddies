import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { qualAgent, quantAgent, synthAgent } from '../src/agents/analysis';
import { parseCsv } from '../src/agents/preprocess';
import { SAMPLE_FEEDBACK } from '../src/mock/feedback';
import { COMP_BY_RANK_CSV, UNIT_STATS_CSV } from '../src/mock/stats';
import { useProject } from '../src/store/project';
import Task2 from '../src/ui/task2/Task2';
import { runRuleBased } from '../src/ui/task2/assistant';
import { PersonaEditor, concernLabel, shortConcern } from '../src/ui/task2/Personas';
import { Brief } from '../src/ui/task2/BriefView';
import { LimitsCard, PrioritiesCard, WeightsCard, limitMeaning } from '../src/ui/task2/Settings';
import { fitToBudget, weightCap } from '../src/ui/task2/weights';
import { buildBrief, DEFAULT_FORMAT } from '../src/agents/brief';
import { stopRulesInWords } from '../src/negotiation/rules';

describe('the Task 2 page with the Persona Creator’s communities', () => {
  it('shows who suggested them, the scope, the directional concerns with their evidence, and what code checked', () => {
    const tables = [parseCsv(UNIT_STATS_CSV, 'unit_stats_18.5.csv'), parseCsv(COMP_BY_RANK_CSV, 'comp_by_rank_18.5.csv')];
    const issues = synthAgent(quantAgent(tables), qualAgent(SAMPLE_FEEDBACK));
    const now = new Date().toISOString();
    useProject.getState().set({
      issues,
      selectedIssueId: 'issue-azir',
      sources: [
        { id: 's1', name: 'unit_stats_18.5.csv', kind: 'sample', type: 'stats', size: 1, addedAt: now, text: UNIT_STATS_CSV },
        { id: 's2', name: 'comp_by_rank_18.5.csv', kind: 'sample', type: 'stats', size: 1, addedAt: now, text: COMP_BY_RANK_CSV, note: 'Simulated internal telemetry export' },
        { id: 's3', name: 'crawl', kind: 'crawl', type: 'feedback', size: 0, addedAt: now, posts: SAMPLE_FEEDBACK },
      ],
      communities: [],
      setupRun: null,
      t2Stage: 'perspectives',
    });
    runRuleBased('No dev server in the test.');
    const st = useProject.getState();
    expect(st.setupRun).toMatchObject({ issueId: 'issue-azir', origin: 'rule-based', posts: 3, stats: 5, names: ['Azir', 'Executioner'] });
    expect(st.memory.at(-1)!.title).toMatch(/Rule-based Persona Creator suggested 5 communities \(3 included\)/);
    // a server render reads the store's initial state (zustand's server snapshot): give it the current state
    Object.assign(useProject.getInitialState(), useProject.getState());
    const html = renderToStaticMarkup(createElement(Task2));
    // the Persona Creator's summary: a few labels, the rest folded away
    expect(html).toContain('Persona Creator');
    expect(html).toMatch(/<b>3<\/b> <span class="t">posts about Azir \/ Executioner<\/span>/);
    expect(html).toMatch(/<b>5<\/b> <span class="t">statistics rows<\/span>/);
    expect(html).toMatch(/<b>5<\/b> <span class="t">communities · 3 at the table<\/span>/);
    expect(html).toMatch(/<details class="fold[^"]*"><summary><span class="grow">Full analysis<\/span>/);
    expect(html).toContain('No dev server in the test.');
    // the issue's synthesis from Task 1, folded
    expect(html).toContain('What Task 1 found about this issue');
    // one portrait card per community, with its agent's mark, its main concern and its direction
    expect(html.match(/class="persona( benched)?"/g)).toHaveLength(5);
    expect(html.match(/class="persona benched"/g)).toHaveLength(2);
    expect(html).toMatch(/<span class="dir cut"[^>]*>cut<\/span>Azir is too strong at Iron–Gold and Plat–Emerald/);
    expect(html).toMatch(/<span class="dir keep"[^>]*>keep<\/span>Keep Azir as it is at Diamond and Master\+/);
    expect(html).toContain('Diamond · Master+ — Ranked');
    expect(html).not.toMatch(/Elder Dragon is the comp every lobby/);
    // cards are not forms: nothing on the page is an open text field until a pencil is pressed
    expect(html).not.toMatch(/<textarea/);
  });

  it('opens a community as an editor: everything readable, each field edited through its pencil, long parts folded', () => {
    const c = useProject.getState().communities.find((x) => x.id === 'casual')!;
    const html = renderToStaticMarkup(createElement(PersonaEditor, { c, color: '#3b6fd8', mark: 'CS', upd: () => {}, onRemove: () => {}, onClose: () => {} }));
    expect(html).toContain('aria-label="Edit name"');
    expect(html).toContain('aria-label="Edit who they are"');
    expect(html).toContain('aria-label="Edit concern 1"');
    expect(html).toContain('aria-label="Edit voice name"');
    expect(html).not.toMatch(/<textarea|<input class="input/);
    expect(html).toMatch(/<summary><span class="grow">Supporting evidence/);
    expect(html).toMatch(/Rests on.*E1.*E2/);
    expect(html).toContain('mode not stated');
    expect(html).toContain('At the table');
  });

  it('shows weights as the whole numbers the designer set, each slider in its agent’s colour, and the rest as two cards', () => {
    const st = useProject.getState();
    const w0: Record<string, number> = { competitive: 40, casual: 30, beginners: 20 };
    st.set({ communities: st.communities.map((c) => ({ ...c, weight: w0[c.id] ?? 5 })) });
    Object.assign(useProject.getInitialState(), useProject.getState());
    const w = renderToStaticMarkup(createElement(WeightsCard));
    expect(w.match(/class="input num weight-num"[^>]*value="(\d+)"/g)!.map((x) => x.match(/value="(\d+)"/)![1])).toEqual(['40', '30', '20']);
    // whole numbers on the page (the only % is the cap's position in a style)
    expect(w.replace(/style="[^"]*"/g, '')).not.toMatch(/\d%/);
    expect(w).toContain('90 / 100 · 10 left');
    // 40 / 30 / 20: each can grow into what the other two leave of 100
    expect(w.match(/>max (\d+)</g)).toEqual(['>max 50<', '>max 40<', '>max 30<']);
    expect(w).not.toContain('Benched');
    expect(w).toMatch(/style="--pc:#[0-9a-f]{6};--cap:50%"/);
    expect(w).toContain('title="Competitive / high-rank: 40 of 90"');
    const pr = renderToStaticMarkup(createElement(PrioritiesCard));
    expect(pr).toContain('class="setting-card"');
    expect(pr).not.toMatch(/<input|<textarea/);
    const li = renderToStaticMarkup(createElement(LimitsCard));
    expect(li).toContain('3 checked by code');
    expect(limitMeaning('Do not change Elder Dragon base stats', useProject.getState().working)).toBe('Elder Dragon locked');
    expect(limitMeaning('Keep the comp fun', useProject.getState().working)).toBeNull();
  });
});

describe('the brief overview', () => {
  it('shows the communities at the table in one line each, a weight donut, priorities, limits and the JSON folded', () => {
    const st = useProject.getState();
    const w0: Record<string, number> = { competitive: 40, casual: 30, beginners: 20 };
    st.set({ communities: st.communities.map((c) => ({ ...c, weight: w0[c.id] ?? 5 })), t2Stage: 'brief' });
    Object.assign(useProject.getInitialState(), useProject.getState());
    const html = renderToStaticMarkup(createElement(Brief));
    expect(html.match(/class="brief-comm"/g)).toHaveLength(3);
    // each community's main concern as its short label, not the full sentence
    expect(html).toMatch(/<div class="one-line small"[^>]*><span class="dir cut"[^>]*>cut<\/span>Azir too strong below Diamond<\/div>/);
    expect(html).toMatch(/<span class="dir keep"[^>]*>keep<\/span>Azir is balanced at Diamond\+<\/div>/);
    expect(html).not.toMatch(/one-line small"[^>]*>(?:(?!<\/div>).)*average placement/);
    // the donut: one segment per community at the table, the total in the middle, points not percentages
    expect(html.match(/<circle[^>]*stroke-dasharray/g)).toHaveLength(3);
    expect(html).toMatch(/class="donut-n">90<\/text>/);
    expect(html).toContain('<title>Competitive / high-rank: 40 of 90</title>');
    expect(html).toContain('Design priorities');
    expect(html).toContain('Hard limits');
    // the JSON is folded (no open attribute) and its buttons sit in the fold's header
    expect(html).toMatch(/<details class="fold quiet "><summary>.*negotiation-brief\.json.*Copy.*Download.*<\/summary>/);
  });
});

describe('a concern in a few words', () => {
  it('shortens a concern without a label to its first clause (communities saved before the labels, concerns the designer typed)', () => {
    expect(shortConcern('Riftbeast is too strong at Diamond and Master+ (Riftbeast Elder Dragon: average placement 3.52–3.71 there; 4.5 = neutral); it needs a cut.')).toBe('Riftbeast is too strong at Diamond and Master+');
    expect(shortConcern('Keep what makes Riftbeast fun to play: cut its numbers only a little, if at all.')).toBe('Keep what makes Riftbeast fun to play');
    expect(shortConcern('Riftbeast is too strong in Double Up.')).toBe('Riftbeast is too strong in Double Up');
    expect(shortConcern('one two three four five six seven eight nine ten eleven twelve')).toBe('one two three four five six seven eight nine…');
    const c = { concerns: ['Riftbeast is too strong in Double Up; it needs a cut.', 'Second concern.'], concernLabels: ['', 'My label'] } as Parameters<typeof concernLabel>[0];
    expect([concernLabel(c, 0), concernLabel(c, 1)]).toEqual(['Riftbeast is too strong in Double Up', 'My label']);
  });
});

describe('how the negotiation runs, in words (Task 3 and the brief)', () => {
  it('lists the engine’s own stopping rules with the round limit, and the brief says the same', () => {
    expect(stopRulesInWords(4)).toEqual(expect.arrayContaining(['Round limit — after 4 rounds.']));
    expect(stopRulesInWords(4)[0]).toMatch(/^Agreement — every community at the table accepts the same option/);
    const st = useProject.getState();
    const issue = st.issues.find((i) => i.id === st.selectedIssueId)!;
    const brief = buildBrief({ issue, communities: st.communities, priorities: st.priorities, limits: st.limits, format: { ...DEFAULT_FORMAT, maxRounds: 4 }, data: st.working, now: 't' });
    expect(brief.negotiation).toMatchObject({ maxRounds: 4, stopRules: stopRulesInWords(4) });
    expect(brief.negotiation.order).toMatch(/no speaking order/);
    expect(JSON.stringify(brief)).not.toMatch(/round-robin/);
  });
});

describe('weights share 100 points', () => {
  const cs = (ws: [string, number, boolean][]) => ws.map(([id, weight, included]) => ({ id, name: id, description: '', concerns: ['x'], evidence: [], representatives: [], weight, included, temperament: '' }));
  it('a weight can grow only into what the others at the table leave', () => {
    const c = cs([['a', 30, true], ['b', 40, true], ['c', 10, true], ['d', 50, false]]);
    expect(weightCap(c, 'c')).toBe(30);
    expect(weightCap(c, 'a')).toBe(50);
  });
  it('suggestions over 100 are scaled to fill exactly 100, keeping their ratio', () => {
    const fitted = fitToBudget(cs([['a', 30, true], ['b', 30, true], ['c', 30, true], ['d', 30, true], ['e', 20, true], ['f', 10, false]]));
    expect(fitted.filter((x) => x.included).reduce((a, x) => a + x.weight, 0)).toBe(100);
    expect(fitted.map((x) => x.weight)).toEqual([22, 22, 21, 21, 14, 7]);
    const under = cs([['a', 30, true], ['b', 30, true]]);
    expect(fitToBudget(under)).toBe(under);
  });
});
