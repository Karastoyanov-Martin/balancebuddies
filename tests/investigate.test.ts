import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import type { AgentClient, AgentRequest } from '../src/agents/investigate/common';
import { buildPools, numbersIn, unsupportedNumbers, type InvestigationInput } from '../src/agents/investigate/pools';
import { checkQuant, quantPrompt, toFindings, type QuantAnswer } from '../src/agents/investigate/quant';
import { checkQual, toThemes, type QualAnswer } from '../src/agents/investigate/qual';
import { ruleQual, ruleQuant, RuleBasedInvestigationClient } from '../src/agents/investigate/rulebased';
import { investigateNow, runInvestigation, type InvestigationEvent } from '../src/agents/investigate/run';
import { readInvestigateRequest } from '../src/agents/investigate/server';
import { checkSynth, crossReference, readable, synthPrompt, toIssues, type SynthAnswer, type SynthContext } from '../src/agents/investigate/synth';
import { baselineData } from '../src/data';
import { SAMPLE_FEEDBACK } from '../src/mock/feedback';
import { COMP_BY_RANK_CSV, UNIT_STATS_CSV } from '../src/mock/stats';
import { useProject } from '../src/store/project';
import { Analysis } from '../src/ui/task1/Analysis';
import { CompTable, QuantDataCard, ThemesCard } from '../src/ui/task1/ReportSide';
import Task1 from '../src/ui/task1/Task1';
import { parseCsv } from '../src/agents/preprocess';
import { quantAgent } from '../src/agents/analysis';
import { toView } from '../src/ui/task1/investigate';

const data = baselineData();
const input: InvestigationInput = {
  tables: [
    { name: 'unit_stats_18.5.csv', text: UNIT_STATS_CSV, note: 'Real public snapshot' },
    { name: 'comp_by_rank_18.5.csv', text: COMP_BY_RANK_CSV, note: 'Simulated internal telemetry export' },
  ],
  posts: SAMPLE_FEEDBACK,
};
const pools = buildPools(input, data);
const stat = (label: string) => pools.stats.find((s) => s.label === label)!;
const post = (author: string) => pools.posts.find((p) => p.author === author)!;

describe('the evidence pools (code)', () => {
  it('reads every row of both tables in words, adds the sums code computes, and keeps the filtered posts most upvoted first', () => {
    const kinds = new Set(pools.stats.map((s) => s.kind));
    expect([...kinds].sort()).toEqual(['comp', 'comp_all', 'tier', 'unit']);
    expect(pools.stats.map((s) => s.id)).toEqual(pools.stats.map((_, i) => `S${i + 1}`));
    expect(pools.tables.read).toEqual(['unit_stats_18.5.csv', 'comp_by_rank_18.5.csv']);
    const ed = stat('Riftbeast Elder Dragon at Master+');
    expect(ed.mentions.sort()).toEqual(['elderdragon', 'riftbeast']);
    expect(ed.numbers).toEqual([3.52, 66.3, 16.1, 4300]);
    // over all bands, weighted by games: (3.95·41200 + 3.88·38800 + 3.71·12100 + 3.52·4300) / 96400
    expect(stat('Riftbeast Elder Dragon over all rank bands').place).toBe(3.87);
    expect(stat('4-cost units').text).toMatch(/computed by code/);
    expect(pools.feedback).toMatchObject({ total: SAMPLE_FEEDBACK.length, kept: pools.posts.length });
    expect(pools.posts[0].upvotes).toBeGreaterThanOrEqual(pools.posts[1].upvotes);
    expect(post('u/hex_shaper').mentions).toEqual(expect.arrayContaining(['riftbeast', 'elderdragon', 'apex_predator']));
    expect(post('u/hex_shaper').theme).toBe('riftbeast_dominance');
  });

  it('finds the numbers in a text and flags the ones the cited rows do not hold', () => {
    expect(numbersIn('placement 3.52 (−0.43), 41,200 games, top 4 66.3%, 41.2k').map((n) => n.value)).toEqual([3.52, 0.43, 41200, 4, 66.3, 41200]);
    const rows = [stat('Riftbeast Elder Dragon at Iron–Gold'), stat('Riftbeast Elder Dragon at Master+')];
    // row numbers (as written or rounded), their differences, small counts, 4.5 and the patch are fine
    expect(unsupportedNumbers('From 3.95 at Iron–Gold to 3.52 at Master+ (0.43 better), about 3.5; Riftbeast 7 in patch 18.5; 4.5 is neutral; 66.3% top 4; 41,200 games.', rows)).toEqual([]);
    expect(unsupportedNumbers('It wins 71% of fights and places 3.1 at Master+.', rows)).toEqual(['71', '3.1']);
  });
});

const goodQuant = (): QuantAnswer => ({
  findings: [
    {
      title: 'Riftbeast Elder Dragon is strongest at Master+',
      kind: 'rank_split',
      summary: 'Average placement 3.52 at Master+ against 3.95 at Iron–Gold, 0.43 better.',
      context: 'Long fights let the growth stack.',
      rankBands: ['Diamond', 'Master+'],
      entities: ['riftbeast', 'elderdragon'],
      severity: 'high',
      evidence: [stat('Riftbeast Elder Dragon at Iron–Gold').id, stat('Riftbeast Elder Dragon at Diamond').id, stat('Riftbeast Elder Dragon at Master+').id],
    },
  ],
  note: 'No mode split.',
});

describe('the Quantitative Agent: what code checks', () => {
  it('passes a finding whose numbers, units and rank bands are its rows’ own', () => {
    expect(checkQuant(goodQuant(), pools)).toEqual([]);
    expect(quantPrompt(pools).user).toContain(`${stat('Riftbeast Elder Dragon at Master+').id} · Riftbeast Elder Dragon at Master+: average placement 3.52`);
  });

  it('names an unknown row, a unit its rows do not name, an invented number and a rank band without a row', () => {
    const a = goodQuant();
    a.findings[0].evidence.push('S999');
    a.findings[0].entities.push('azir');
    a.findings[0].summary += ' It wins 71% of its fights.';
    a.findings[0].rankBands = ['Plat–Emerald', 'Master+'];
    a.findings[0].evidence = a.findings[0].evidence.filter((x) => x !== stat('Riftbeast Elder Dragon at Diamond').id);
    const problems = checkQuant(a, pools);
    expect(problems).toHaveLength(4);
    expect(problems[0]).toMatch(/cites S999, which is not in the list/);
    expect(problems[1]).toMatch(/is about Azir, but none of its rows names it/);
    expect(problems[2]).toMatch(/writes 71, which is not in its rows/);
    expect(problems[3]).toMatch(/shows at Plat–Emerald, but cites no row there/);
    // what is still wrong after the send-back: the invented number leaves the finding out
    const { findings, leftOut } = toFindings(a, pools);
    expect(findings).toEqual([]);
    expect(leftOut[0].text).toMatch(/left out: it writes 71/);
  });

  it('keeps a finding with a stray unit, without the unit, and numbers it F1…', () => {
    const a = goodQuant();
    a.findings[0].entities.push('azir');
    const { findings, leftOut } = toFindings(a, pools);
    expect(findings.map((f) => [f.id, f.entities])).toEqual([['F1', ['riftbeast', 'elderdragon']]]);
    expect(leftOut[0].kind).toBe('note');
  });
});

const goodQual = (): QualAnswer => ({
  themes: [
    {
      title: 'Riftbeast growth snowballs high-rank lobbies',
      concern: 'High-rank players say the Riftbeast growth never stops in long fights.',
      context: 'Every lobby contests the same composition.',
      tone: 'negative',
      wants: 'change',
      rankBands: ['Diamond', 'Master+'],
      modes: ['Ranked'],
      entities: ['riftbeast', 'elderdragon'],
      evidence: [post('u/hex_shaper').id, post('u/greedrolldown').id],
    },
  ],
  disagreements: [
    {
      about: 'Whether Sentinel is overpowered or just flexible.',
      entities: ['sentinel'],
      sideA: { who: 'Diamond players', view: 'Too universal.', evidence: [post('u/frontline_frank').id] },
      sideB: { who: 'Master+ players', view: 'Popular, not strong.', evidence: [post('u/macro_mira').id] },
    },
  ],
  note: 'Few Double Up posts.',
});

describe('the Qualitative Agent: what code checks', () => {
  it('passes themes whose posts come from the players it names', () => {
    expect(checkQual(goodQual(), pools)).toEqual([]);
  });

  it('names a post from outside who the theme names, a unit its posts do not name, and a post on both sides', () => {
    const a = goodQual();
    a.themes[0].evidence.push(post('u/cozy_capybara').id); // an Iron–Gold Normal post
    a.themes[0].entities.push('azir');
    a.disagreements[0].sideB.evidence.push(post('u/frontline_frank').id);
    const problems = checkQual(a, pools);
    expect(problems).toHaveLength(3);
    expect(problems[0]).toMatch(/a Iron–Gold post, but says it is raised by Diamond, Master\+ · Ranked players/);
    expect(problems[1]).toMatch(/is about Azir, but none of its posts names it/);
    expect(problems[2]).toMatch(/on both sides/);
    // left as is after the send-back: the outside post and the stray unit leave the theme, the shared post one side
    const { themes, disagreements, leftOut } = toThemes(a, pools);
    expect(themes[0].evidence).toEqual([post('u/hex_shaper').id, post('u/greedrolldown').id]);
    expect(themes[0].entities).toEqual(['riftbeast', 'elderdragon']);
    expect(disagreements[0].sideB.evidence).toEqual([post('u/macro_mira').id]);
    expect(leftOut.map((c) => c.kind)).toEqual(['left_out', 'note']);
  });
});

function synthCtx(): SynthContext {
  const { findings } = toFindings(goodQuant(), pools);
  const { themes, disagreements } = toThemes(goodQual(), pools);
  return { pools, findings, themes, disagreements, notes: { quant: '', qual: '' } };
}
const goodSynth = (): SynthAnswer => ({
  issues: [
    {
      title: 'Riftbeast dominates high-rank lobbies (F1)',
      summary: 'Statistics and feedback agree: T1 says the growth never stops.',
      conditions: 'Diamond and Master+, long fights.',
      main: 'riftbeast',
      affected: ['elderdragon', 'apex_predator'],
      findings: ['F1'],
      themes: ['T1'],
      disagreements: [],
      agreement: 'agree',
      agreementNote: 'Both point at the growth.',
      confidence: 'high',
      communities: ['competitive', 'comp_players', 'other'],
    },
  ],
  unused: [],
  note: 'No mode split yet.',
});

describe('the Synthesizing Agent: what code checks, and what Tasks 2–3 get', () => {
  it('shows where the reports meet and passes an issue built on both', () => {
    const ctx = synthCtx();
    expect(crossReference(ctx).find((r) => r.id === 'riftbeast')).toMatchObject({ findings: ['F1'], themes: ['T1'] });
    expect(synthPrompt(ctx).user).toMatch(/- Riftbeast \(riftbeast\): statistics F1 · feedback T1/);
    expect(checkSynth(goodSynth(), ctx)).toEqual([]);
  });

  it('names "agree" on one source, a main its evidence is not about, and two issues about the same unit', () => {
    const ctx = synthCtx();
    const a = goodSynth();
    // Vanguard is a trait of Sentinel (in the disagreement), not of anything the finding names
    a.issues.push({ ...a.issues[0], title: 'Second', themes: [], main: 'riftbeast' }, { ...a.issues[0], title: 'Third', main: 'vanguard', affected: [], findings: ['F1'], themes: [] });
    const problems = checkSynth(a, ctx);
    expect(problems).toEqual([
      expect.stringMatching(/Issue 2 \("Second"\) says statistics and feedback agree, but cites only findings/),
      expect.stringMatching(/Issue 2 .* and issue 1 are both about Riftbeast/),
      expect.stringMatching(/Issue 3 .* says statistics and feedback agree/),
      expect.stringMatching(/Issue 3 .* is about Vanguard, but none of the findings and themes it cites is about Vanguard/),
    ]);
  });

  it('hands over an IssueCandidate: issue-<main>, IDs in words, the players of the composition as <main>_fans, and what it rests on', () => {
    const { issues } = toIssues(goodSynth(), synthCtx(), 'agent');
    expect(issues).toHaveLength(1);
    const i = issues[0];
    expect(i.id).toBe('issue-riftbeast');
    expect(i.title).toBe('Riftbeast dominates high-rank lobbies (the finding "Riftbeast Elder Dragon is strongest at Master+")');
    expect(i.summary).toContain('the theme "Riftbeast growth snowballs high-rank lobbies"');
    expect(i.affected).toEqual(['riftbeast', 'elderdragon', 'apex_predator']);
    expect(i.suggestedCommunities).toEqual(['competitive', 'riftbeast_fans']);
    expect(i.basis).toEqual({ findings: ['F1'], themes: ['T1'], disagreements: [] });
    expect(i.confidence).toBe(0.85);
    expect(i.quant[0]).toMatch(/^Riftbeast Elder Dragon is strongest at Master\+\. Average placement 3\.52/);
    expect(i.qual[0]).toMatch(/\(2 posts, Diamond, Master\+ · Ranked\)$/);
  });

  it('turns an unbacked "agree" into "partial" and caps its confidence, and leaves out an issue on nothing', () => {
    const a = goodSynth();
    a.issues[0].themes = [];
    a.issues.push({ ...goodSynth().issues[0], title: 'Empty', main: 'sentinel', findings: [], themes: [] });
    const { issues, leftOut } = toIssues(a, synthCtx(), 'agent');
    expect(issues.map((i) => [i.agreement, i.confidence])).toEqual([['partial', 0.65]]);
    expect(leftOut.map((c) => c.text)).toEqual([
      expect.stringMatching(/"agree" became "partial"/),
      expect.stringMatching(/confidence lowered to medium/),
      expect.stringMatching(/"Empty" was left out: it rests on no finding and no theme/),
      expect.stringMatching(/Not used and not explained/),
    ]);
  });

  it('writes any ID in words', () => {
    const ctx = synthCtx();
    expect(readable(`F1 and T1 (${post('u/hex_shaper').id}, ${stat('Riftbeast Elder Dragon at Master+').id}) and D1`, ctx)).toBe(
      'the finding "Riftbeast Elder Dragon is strongest at Master+" and the theme "Riftbeast growth snowballs high-rank lobbies" (the post by u/hex_shaper (Master+), the Riftbeast Elder Dragon at Master+ row) and the disagreement about whether Sentinel is overpowered or just flexible',
    );
  });
});

describe('the rule-based agents (offline, demo, test agents)', () => {
  it('give the prototype’s three issues, each tied to the findings and themes that name its units, with no problem for code', () => {
    const run = investigateNow(input, data, () => '2026-11-24T00:00:00.000Z');
    expect(run.synth.issues.map((i) => i.id)).toEqual(['issue-riftbeast', 'issue-azir', 'issue-sentinel']);
    for (const p of [run.quant, run.qual, run.synth]) expect(p.calls.map((c) => c.problems)).toEqual([[]]);
    const rift = run.synth.issues[0];
    expect(rift.agreement).toBe('agree');
    expect(rift.basis!.findings.map((id) => run.quant.findings.find((f) => f.id === id)!.title)).toEqual([
      'Riftbeast Elder Dragon over-performs, more so at high rank',
      'Riftbeast Brambleback over-performs, more so at high rank',
    ]);
    expect(run.synth.issues[2]).toMatchObject({ agreement: 'conflict', confidence: 0.4 });
    expect(run.synth.unused.map((u) => u.id)).toContain('F4');
    // every quantitative line Task 3 shows cites only numbers of its rows
    expect(rift.quant[0]).toMatch(/3\.87 over all rank bands .* from 3\.95 at Iron–Gold to 3\.52 at Master\+/);
  });

  it('the rule-based answers pass the agents’ own checks', () => {
    expect(checkQuant(ruleQuant(pools), pools)).toEqual([]);
    expect(checkQual(ruleQual(pools), pools)).toEqual([]);
  });
});

/** a client that answers each role from a script: the first answers may be wrong */
function scripted(script: Partial<Record<AgentRequest['role'], string[]>>): AgentClient & { asked: AgentRequest[] } {
  const rb = new RuleBasedInvestigationClient();
  const asked: AgentRequest[] = [];
  return {
    name: 'scripted',
    model: 'scripted-model',
    asked,
    async complete(r) {
      asked.push(r);
      const next = script[r.role]?.shift();
      return next ? { text: next, usage: { input: 100, output: 50, cost: 0.001 } } : { ...rb.answer(r), usage: { input: 100, output: 50, cost: 0.001 } };
    },
  };
}

describe('one investigation: analysts in parallel, checked, sent back once; then the synthesis', () => {
  it('sends a wrong answer back once with its problems named, keeps the fixed one, and reports progress', async () => {
    const bad = goodQuant();
    bad.findings[0].summary += ' It wins 71% of its fights.';
    const client = scripted({ quant: [JSON.stringify(bad), JSON.stringify(goodQuant())] });
    const events: InvestigationEvent[] = [];
    const run = await runInvestigation(input, { quant: client, qual: client, synth: client }, { data, reasoning: { quant: 'medium', qual: 'medium', synth: 'medium' }, onEvent: (e) => events.push(e) });
    expect(run.quant.calls).toHaveLength(2);
    expect(run.quant.calls[1].user).toMatch(/## What code found wrong with it\n- Finding 1 .* writes 71/);
    expect(run.quant.checks.map((c) => c.kind)).toEqual(['sent_back', 'fixed']);
    expect(run.quant.findings).toHaveLength(1);
    expect(run.quant.agent).toEqual({ name: 'scripted', model: 'scripted-model', reasoning: 'medium' });
    expect(run.usage.calls).toBe(4);
    expect(run.usage.cost).toBeCloseTo(0.004);
    expect(events[0]).toMatchObject({ agent: 'code', state: 'done' });
    expect(events.filter((e) => e.agent === 'quant').map((e) => e.state)).toEqual(['start', 'thinking', 'checking', 'sent_back', 'thinking', 'checking', 'done']);
    expect(events.at(-1)).toMatchObject({ agent: 'synth', state: 'done' });
    // the synthesis reads the checked reports: the fixed finding, the rule-based themes
    const synthUser = client.asked.find((r) => r.role === 'synth')!.user;
    expect(synthUser).toContain('F1 · [high · rank_split · Diamond, Master+ · about: Riftbeast, Elder Dragon] Riftbeast Elder Dragon is strongest at Master+');
  });

  it('goes on without an analyst whose answer cannot be read twice', async () => {
    const client = scripted({ qual: ['not json', '{"themes": 3}'] });
    const run = await runInvestigation(input, { quant: client, qual: client, synth: client }, { data });
    expect(run.qual.failed).toMatch(/Qualitative Agent's answer could not be read twice/);
    expect(run.qual.themes).toEqual([]);
    expect(run.synth.issues.length).toBeGreaterThan(0);
    expect(run.synth.issues.every((i) => i.agreement !== 'agree')).toBe(true);
  });

  it('refuses a request with no evidence', () => {
    expect(() => readInvestigateRequest({ posts: [], tables: [] })).toThrow(/no evidence/);
    expect(readInvestigateRequest({ posts: SAMPLE_FEEDBACK, reasoning: 'high' }).reasoning).toBe('high');
  });
});

describe('the analysis step on the page', () => {
  it('shows the Synthesizing Agent on top with its issue candidates; the two reports open on a click', () => {
    const run = investigateNow(input, data);
    const st = useProject.getState();
    st.set({ step: 't1', t1Stage: 'analyze', investigation: toView(run, { run: 1, origin: 'rule-based', agents: 'Rule-based Task 1 agents', file: null }), issues: run.synth.issues });
    Object.assign(useProject.getInitialState(), useProject.getState());
    const html = renderToStaticMarkup(createElement(Analysis));
    expect(html).toContain('Synthesizing Agent');
    expect(html.match(/class="t1-issue /g)).toHaveLength(3);
    expect(html).toMatch(/<b>3 issue candidates<\/b> from 8 statistics findings and 7 feedback themes/);
    expect(html).toContain('Open the two reports it read');
    // closed by default: the analysts' cards appear only when the card is clicked
    expect(html).not.toContain('t1-analyst');
    // the saved view has no prompts or answers
    expect(JSON.stringify(useProject.getState().investigation)).not.toMatch(/"attempt"|"system"/);
  });
});

describe('the review step: the report with two blocks beside it', () => {
  const tables = [parseCsv(UNIT_STATS_CSV, 'unit_stats_18.5.csv'), parseCsv(COMP_BY_RANK_CSV, 'comp_by_rank_18.5.csv')];
  const run = investigateNow(input, data);
  const seed = () => {
    const now = new Date().toISOString();
    useProject.getState().set({
      step: 't1',
      t1Stage: 'review',
      sources: [
        { id: 'a', name: 'unit_stats_18.5.csv', kind: 'sample', type: 'stats', size: 1, addedAt: now, text: UNIT_STATS_CSV },
        { id: 'b', name: 'comp_by_rank_18.5.csv', kind: 'sample', type: 'stats', size: 1, addedAt: now, text: COMP_BY_RANK_CSV },
        { id: 'c', name: 'crawl.json', kind: 'crawl', type: 'feedback', size: 1, addedAt: now, posts: SAMPLE_FEEDBACK },
      ],
      investigation: toView(run, { run: 1, origin: 'rule-based', agents: 'Rule-based Task 1 agents', file: null }),
      issues: run.synth.issues,
      notes: [],
      reportVersion: 1,
    });
    Object.assign(useProject.getInitialState(), useProject.getState());
  };

  it('has no "Ask the agents to revise" block; Quantitative data and Thematic analysis sit beside the report', () => {
    seed();
    const html = renderToStaticMarkup(createElement(Task1));
    expect(html).not.toContain('Ask the agents to revise');
    expect(html).not.toContain('Request revision');
    expect(html).toContain('<h3 class="grow">Quantitative data</h3>');
    expect(html).toContain('<h3 class="grow">Thematic analysis</h3>');
    // closed: the overlays open on a click
    expect(html).not.toContain('role="dialog"');
  });

  it('Quantitative data: the best compositions over all ranks, and the table with an "All ranks" column weighted by games', () => {
    seed();
    const card = renderToStaticMarkup(createElement(QuantDataCard, { tables, issues: run.synth.issues }));
    expect(card).toMatch(/2 tables · 92 rows/);
    expect(card.match(/class="t1-mini-row"/g)).toHaveLength(4);
    expect(card).toMatch(/Riftbeast Elder Dragon<\/span>.*?<b class="small num">3\.87<\/b>/);
    const table = renderToStaticMarkup(createElement(CompTable, { quant: quantAgent(tables) }));
    expect(table).toContain('All ranks');
    expect(table).toMatch(/Riftbeast Elder Dragon<\/td>(<td[^>]*>[\d.]+<\/td>){4}<td class="num t1-all"[^>]*>3\.87<\/td>/);
  });

  it('Thematic analysis: the Qualitative Agent’s themes with the issues that rest on them', () => {
    seed();
    const card = renderToStaticMarkup(createElement(ThemesCard, { posts: SAMPLE_FEEDBACK, issues: run.synth.issues }));
    expect(card).toMatch(/7 themes · 22 posts/);
    expect(card).toMatch(/Riftbeast \/ Elder Dragon dominance<\/span><span class="tiny muted">8 posts<\/span><span class="t1-use">#1<\/span>/);
    expect(card).toMatch(/\+2 more · 3 disagreements between players/);
  });
});

