import { describe, expect, it } from 'vitest';
import { qualAgent, quantAgent, setupAssistant, synthAgent, type IssueCandidate } from '../src/agents/analysis';
import { parseCsv } from '../src/agents/preprocess';
import {
  buildContext,
  checkAnswer,
  readAnswer,
  runSetupAssistant,
  setupPrompt,
  setupSchema,
  toCommunities,
  type SetupAnswer,
  type SetupClient,
  type SetupInput,
  type SetupRequest,
} from '../src/agents/setup/assistant';
import { buildPool, evidenceText, itemLabel, nameRegex, scopeFit } from '../src/agents/setup/evidence';
import { readFileSync } from 'node:fs';
import { RuleBasedSetupClient, ruleAnswer, suggestCommunitiesNow, whereShort } from '../src/agents/setup/rulebased';
import { readSetupRequest, setupStatus } from '../src/agents/setup/server';
import { baselineData } from '../src/data';
import { SAMPLE_FEEDBACK } from '../src/mock/feedback';
import { COMP_BY_RANK_CSV, UNIT_STATS_CSV } from '../src/mock/stats';
import { MockNegotiator } from '../src/negotiation/mock';
import { runNegotiation } from '../src/negotiation/orchestrator';
import { validateJson } from '../src/negotiation/schema';
import { setupFromBrief, setupProblems } from '../src/negotiation/template';

const data = baselineData();
const TABLES = [
  { name: 'unit_stats_18.5.csv', text: UNIT_STATS_CSV, note: 'Real public snapshot (metabot.gg, patch 18.5)' },
  { name: 'comp_by_rank_18.5.csv', text: COMP_BY_RANK_CSV, note: 'Simulated internal telemetry export' },
];
const parsed = TABLES.map((t) => parseCsv(t.text, t.name));
const issues: IssueCandidate[] = synthAgent(quantAgent(parsed), qualAgent(SAMPLE_FEEDBACK));
const issue = (id: string) => issues.find((i) => i.id === id)!;
const input = (id: string): SetupInput => ({ issue: issue(id), posts: SAMPLE_FEEDBACK, tables: TABLES });
const postIds = (id: string) => buildContext(input(id), data).pool.items.filter((x) => x.kind === 'feedback').map((x) => x.postId);

describe('the evidence pool (code)', () => {
  it('keeps only posts and rows that name the issue’s own units or traits', () => {
    // Azir: the two Azir posts and the high-elo post naming Executioner Azir — no Riftbeast-only post
    expect(postIds('issue-azir').sort()).toEqual(['f02', 'f12', 'f13']);
    const azir = buildContext(input('issue-azir'), data).pool;
    expect(azir.items.filter((x) => x.kind === 'stat').map((x) => x.text.split(':')[0])).toEqual([
      'Azir (3-cost), all ranks together',
      'Executioner Azir at Iron–Gold',
      'Executioner Azir at Plat–Emerald',
      'Executioner Azir at Diamond',
      'Executioner Azir at Master+',
    ]);
    for (const x of azir.items) expect(x.mentions.some((m) => m === 'azir' || m === 'executioner')).toBe(true);
    // Sentinel is also a Riftbeast unit, but Riftbeast posts do not come in with it
    expect(postIds('issue-sentinel').sort()).toEqual(['f09', 'f10']);
    // the near-duplicate f15 and the one-word post stay out
    expect(postIds('issue-riftbeast')).not.toContain('f15');
    expect(postIds('issue-riftbeast')).not.toContain('f18');
  });

  it('keeps each item’s rank band, mode and source, and the traits of the issue’s units as context', () => {
    const pool = buildContext(input('issue-azir'), data).pool;
    const p = pool.items.find((x) => x.postId === 'f12')!;
    expect(p).toMatchObject({ kind: 'feedback', rank: 'Plat–Emerald', mode: 'Ranked', upvotes: 158 });
    expect(evidenceText(p)).toMatch(/^“Executioner Azir still feels oppressive.*” — u\/azir_enjoyer \(Plat–Emerald, Ranked\) · reddit\/r\/TeamfightTactics, 2026-10-22, 158 upvotes$/);
    expect(pool.items.find((x) => x.rank === 'Diamond')!.source).toBe('comp_by_rank_18.5.csv — Simulated internal telemetry export');
    expect(pool.entities.filter((e) => !e.direct).map((e) => e.name)).toEqual(['Blackthorn', 'Summoner']);
  });

  it('matches names as words, with spacing and plurals (Elder Dragon, Riftbeasts) but not inside other words', () => {
    expect(nameRegex('Elder Dragon').test('elderdragon is busted')).toBe(true);
    expect(nameRegex('Riftbeast').test('counts as three Riftbeasts')).toBe(true);
    expect(nameRegex("Kog'Maw").test('kogmaw carry')).toBe(true);
    expect(nameRegex('Vi').test('a vision of victory')).toBe(false);
  });

  it('reads an unknown table by its cells: rows that name the issue, with a rank band if a cell says so', () => {
    const t = parseCsv('patch,unit,band,winrate\n18.5,Azir,Diamond,12\n18.5,Lux,Diamond,15\n', 'extra.csv');
    const pool = buildPool({ affected: ['azir'], posts: [], tables: [t], data });
    expect(pool.items).toHaveLength(1);
    expect(pool.items[0]).toMatchObject({ kind: 'stat', rank: 'Diamond' });
    expect(pool.left.rowsOffIssue).toBe(1);
  });

  it('checks a pick against the community’s rank bands and modes', () => {
    const pool = buildContext(input('issue-azir'), data).pool;
    const lowRank = pool.items.find((x) => x.postId === 'f12')!;
    const master = pool.items.find((x) => x.postId === 'f13')!;
    const allRanks = pool.items.find((x) => x.rank === 'all')!;
    const competitive = { rankBands: ['Diamond', 'Master+'] as const, modes: ['Ranked'] as const };
    const comp = { rankBands: [...competitive.rankBands], modes: [...competitive.modes] };
    expect(scopeFit(master, comp)).toEqual({ fit: 'yes' });
    expect(scopeFit(lowRank, comp)).toMatchObject({ fit: 'no', problem: expect.stringMatching(/Plat–Emerald, outside Diamond and Master\+/) });
    expect(scopeFit(allRanks, { rankBands: comp.rankBands, modes: [] })).toEqual({ fit: 'yes' });
    // the comp table states no mode: allowed, but noted
    expect(scopeFit(pool.items.find((x) => x.rank === 'Diamond')!, comp)).toMatchObject({ fit: 'unknown' });
    expect(scopeFit(master, { rankBands: [], modes: ['Double Up'] })).toMatchObject({ fit: 'no' });
  });
});

describe('the prompt and schema', () => {
  it('shows only the pool, the numbers on the table and that every change hits all ranks', () => {
    const ctx = buildContext(input('issue-azir'), data);
    const { system, user } = setupPrompt(ctx, data);
    expect(system).toMatch(/Never invent quotes, numbers or IDs/);
    expect(user).toMatch(/each change applies to every rank band and mode at once/);
    expect(user).toMatch(/Azir ability damage \(1★\/2★\/3★\) — current 86 \/ 130 \/ 210/);
    expect(user).toMatch(/Task 1 suggested: casual, competitive, beginners/);
    expect(user).not.toMatch(/Elder Dragon is the comp every lobby/);
    expect(user).toMatch(/Left out by code: \d+ posts and \d+ statistics rows/);
    // the schema lets a concern be about Azir or Executioner only, and cite only pool IDs
    const schema = JSON.stringify(setupSchema(ctx));
    expect(schema).toContain('"enum":["azir","executioner"]');
    expect(schema).toContain('"enum":["P1","P2","P3","S1","S2","S3","S4","S5"]');
  });
});

/** a hand-written answer for the Azir issue, close to what a good agent says */
function goodAzir(): SetupAnswer {
  const ctx = buildContext(input('issue-azir'), data);
  const id = (pred: (x: (typeof ctx.pool.items)[number]) => boolean) => ctx.pool.items.find(pred)!.id;
  const f12 = id((x) => x.postId === 'f12');
  const f13 = id((x) => x.postId === 'f13');
  const row = (band: string) => id((x) => x.kind === 'stat' && x.rank === band);
  const [ig, pe, dia, mst] = ['Iron–Gold', 'Plat–Emerald', 'Diamond', 'Master+'].map(row);
  const base = { included: true, includeWhy: 'It shows in their games.', stake: 'high' as const, stakeWhy: 'Direct.', temperament: 'Plain', representatives: [{ name: 'Rep', need: 'A need' }] };
  return {
    note: 'Little evidence for beginners.',
    communities: [
      {
        ...base,
        archetype: 'casual',
        name: 'Lower-rank ranked players',
        who: 'Iron–Emerald ranked players who meet Azir often.',
        rankBands: ['Iron–Gold', 'Plat–Emerald'],
        modes: ['Ranked', 'Normal'],
        concerns: [{ text: 'Azir’s ability damage is too high at Iron–Emerald; it needs a cut.', headline: 'Azir hits too hard below Diamond', about: ['azir'], direction: 'cut', support: 'evidence', evidence: [f12, ig], basis: 'Posts and rank-band rows.' }],
        evidence: [
          { id: f12, why: 'A Plat–Emerald player finds it oppressive.' },
          { id: ig, why: 'Strong at Iron–Gold.' },
          { id: pe, why: 'Strong at Plat–Emerald.' },
        ],
      },
      {
        ...base,
        archetype: 'competitive',
        name: 'High-rank players',
        who: 'Diamond and Master+ players.',
        rankBands: ['Diamond', 'Master+'],
        modes: ['Ranked'],
        concerns: [{ text: 'Keep Azir as it is at Master+: it is already balanced there.', headline: 'Azir is fine at Master+', about: ['azir'], direction: 'keep', support: 'evidence', evidence: [f13, mst], basis: 'A Master+ post and the row.' }],
        evidence: [
          { id: f13, why: 'A Master+ player says it is fine.' },
          { id: dia, why: 'Near neutral at Diamond.' },
          { id: mst, why: 'Neutral at Master+.' },
        ],
      },
      {
        ...base,
        archetype: 'beginners',
        name: 'Beginners',
        who: 'New players at Iron–Gold.',
        rankBands: ['Iron–Gold'],
        modes: [],
        stake: 'medium',
        concerns: [{ text: 'Azir is hard to play against while learning; cut Executioner’s bleed a little.', headline: 'Soften Executioner bleed for learners', about: ['executioner'], direction: 'cut', support: 'inferred', evidence: [], basis: 'No beginner post about Azir.' }],
        evidence: [{ id: ig, why: 'Strong at Iron–Gold.' }],
      },
    ],
  };
}

describe('the code checks', () => {
  const ctx = buildContext(input('issue-azir'), data);
  it('pass a good answer', () => {
    const a = goodAzir();
    expect(validateJson(a, setupSchema(ctx))).toEqual([]);
    expect(checkAnswer(a, ctx).problems).toEqual([]);
  });

  it('name every problem: an item outside the scope, an unknown id, a concern about nothing with numbers, a cut on neutral rows, a missing name', () => {
    const a = goodAzir();
    const [casual, competitive, beginners] = a.communities;
    const f13 = ctx.pool.items.find((x) => x.postId === 'f13')!.id;
    casual.evidence.push({ id: f13, why: 'A Master+ post.' });
    competitive.evidence.push({ id: 'P99', why: 'invented' });
    competitive.concerns.push({ text: 'Cut Azir: the numbers are too high.', headline: 'Cut Azir', about: ['azir'], direction: 'cut', support: 'evidence', evidence: [competitive.evidence[1].id, competitive.evidence[2].id], basis: 'Rows.' });
    beginners.concerns[0] = { ...beginners.concerns[0], text: 'An easy comp to learn the game with.', about: [] };
    const texts = checkAnswer(a, ctx).problems.map((p) => p.text);
    expect(texts).toEqual(
      expect.arrayContaining([
        expect.stringMatching(/Lower-rank ranked players: P\d does not speak for it — the post is from Master\+, outside Iron–Gold and Plat–Emerald/),
        'High-rank players cites P99, which is not in the evidence list.',
        expect.stringMatching(/Beginners, concern 1 is about none of the issue's units or traits with numbers/),
      ]),
    );
    // a cut resting on Diamond (4.31, still stronger than neutral) and Master+ passes; one resting on Master+ alone does not
    expect(texts.join(' ')).not.toMatch(/concern 2 asks for a cut/);
    const onlyMaster = goodAzir();
    onlyMaster.communities[1].concerns[0] = { text: 'Cut Azir at Master+.', headline: 'Cut Azir at Master+', about: ['azir'], direction: 'cut', support: 'evidence', evidence: [onlyMaster.communities[1].evidence[2].id], basis: '' };
    expect(checkAnswer(onlyMaster, ctx).problems.map((p) => p.text).join(' ')).toMatch(/asks for a cut, but the statistics it cites \(S5: 4\.45\)/);
    const named = goodAzir();
    named.communities[0].concerns[0].text = 'The damage is too high at low ranks; cut it.';
    expect(checkAnswer(named, ctx).problems.map((p) => p.text)).toEqual([expect.stringMatching(/does not name Azir in its text/)]);
    const one = goodAzir();
    one.communities.forEach((c, i) => (c.included = i === 0));
    expect(checkAnswer(one, ctx).problems.map((p) => p.text)).toContain('At least two communities must be included: a negotiation needs two sides.');
  });

  it('leave out in the final answer what still does not hold, and keep each concern pointing at its evidence', () => {
    const a = goodAzir();
    const f13 = ctx.pool.items.find((x) => x.postId === 'f13')!.id;
    a.communities[0].evidence.unshift({ id: f13, why: 'wrong ranks' });
    const { communities, leftOut } = toCommunities(a, ctx, 'agent');
    expect(leftOut.map((c) => c.text)).toEqual([expect.stringMatching(/Lower-rank ranked players: P\d left out — the post is from Master\+/)]);
    const casual = communities.find((c) => c.id === 'casual')!;
    expect(casual.evidence).toHaveLength(3);
    expect(casual.evidence[0]).toMatch(/^“Executioner Azir still feels oppressive/);
    expect(casual.concernNotes![0]).toMatchObject({ direction: 'cut', support: 'evidence', evidence: [0, 1], about: ['azir'] });
    expect(casual.evidenceNotes!.map((n) => n!.kind)).toEqual(['feedback', 'stat', 'stat']);
    expect(casual).toMatchObject({ scope: { rankBands: ['Iron–Gold', 'Plat–Emerald'], modes: ['Ranked', 'Normal'] }, weight: 30, origin: 'agent', included: true });
    expect(communities.find((c) => c.id === 'beginners')!.concernNotes![0]).toMatchObject({ support: 'inferred', evidence: [] });
    expect(communities.map((c) => c.representatives[0].id)).toEqual(['casual-1', 'competitive-1', 'beginners-1']);
  });
});

/** a model that answers with the given texts in turn, and keeps what it was asked */
class Scripted implements SetupClient {
  readonly name = 'scripted';
  readonly model = 'scripted';
  readonly asked: SetupRequest[] = [];
  constructor(private readonly answers: string[]) {}
  async complete(req: SetupRequest) {
    this.asked.push(req);
    return { text: this.answers[this.asked.length - 1] ?? this.answers[this.answers.length - 1], usage: { input: 10, output: 10, cost: 0.001 } };
  }
}

describe('one run: ask, check, send back once', () => {
  it('sends a flawed answer back with the problems named and keeps the fixed one', async () => {
    const bad = goodAzir();
    const f13 = buildContext(input('issue-azir'), data).pool.items.find((x) => x.postId === 'f13')!.id;
    bad.communities[0].evidence.push({ id: f13, why: 'A Master+ post.' });
    const client = new Scripted([JSON.stringify(bad), JSON.stringify(goodAzir())]);
    const run = await runSetupAssistant(input('issue-azir'), client, { data, reasoning: 'high' });
    expect(client.asked).toHaveLength(2);
    expect(client.asked[1].user).toMatch(/THE CHAIR'S CHECK FOUND:\n- Lower-rank ranked players: P\d does not speak for it/);
    expect(client.asked[1].user).toMatch(/YOUR EARLIER ANSWER:/);
    expect(run.checks.filter((c) => c.kind !== 'note').map((c) => c.kind)).toEqual(['sent_back', 'fixed']);
    expect(run.checks[1].text).toBe('The second answer fixed 1 of 1.');
    expect(run.communities.map((c) => c.id)).toEqual(['casual', 'competitive', 'beginners']);
    expect(run.usage).toMatchObject({ calls: 2, cost: 0.002 });
    expect(run.calls[0].problems).toHaveLength(1);
    expect(run.calls[1].problems).toEqual([]);
  });

  it('asks once when the first answer holds; reads a fenced answer; fails only when no answer can be read', async () => {
    const one = new Scripted(['```json\n' + JSON.stringify(goodAzir()) + '\n```']);
    expect((await runSetupAssistant(input('issue-azir'), one, { data })).checks.filter((c) => c.kind === 'sent_back')).toEqual([]);
    expect(one.asked).toHaveLength(1);
    // unreadable, then readable: the second is used
    const late = new Scripted(['not json', JSON.stringify(goodAzir())]);
    expect((await runSetupAssistant(input('issue-azir'), late, { data })).communities).toHaveLength(3);
    // readable with a problem, then unreadable: the first is used, its problem stays open or is left out
    const bad = goodAzir();
    bad.communities[0].concerns[0].text = 'The damage is too high; cut it.';
    const keep = await runSetupAssistant(input('issue-azir'), new Scripted([JSON.stringify(bad), '{']), { data });
    expect(keep.checks.find((c) => c.kind === 'open')!.text).toMatch(/does not name Azir/);
    await expect(runSetupAssistant(input('issue-azir'), new Scripted(['nope', '{"communities": 3}']), { data })).rejects.toThrow(/could not be read twice/);
  });
});

describe('pool IDs never reach people or Task 3', () => {
  const POOL_ID = /\b[PS]\d+\b/;
  it('a live answer that wrote "P1 is a Diamond player…" and "S1 is an all-ranks snapshot…" reads as E numbers and words', async () => {
    // the two answers GPT-6 Luna gave in the user's Sentinel run (23 Nov, 22:47): IDs in includeWhy, basis and the note
    const { answers } = JSON.parse(readFileSync('tests/fixtures/setup-sentinel-luna.json', 'utf8')) as { answers: string[] };
    expect(answers.join(' ')).toMatch(/"includeWhy":\s*"P1 is a Diamond Ranked player/);
    const run = await runSetupAssistant(input('issue-sentinel'), new Scripted(answers), { data });
    const texts = [
      run.note,
      ...run.checks.map((c) => c.text),
      ...run.communities.flatMap((c) => [c.description, c.includeWhy ?? '', c.stakeWhy ?? '', c.temperament, ...c.concerns, ...c.representatives.map((r) => r.need), ...(c.concernNotes ?? []).map((n) => n?.basis ?? ''), ...(c.evidenceNotes ?? []).map((n) => n?.why ?? '')]),
    ];
    for (const t of texts) expect(t, t).not.toMatch(POOL_ID);
    // its own evidence becomes its card's number; anything else, the item in words
    const competitive = run.communities.find((c) => c.id === 'competitive')!;
    expect(competitive.includeWhy).toMatch(/^E1 is a Diamond Ranked player/);
    expect(run.note).toMatch(/the Sentinel all-ranks statistics row is an all-ranks snapshot/);
    expect(run.checks.find((c) => c.kind === 'note')!.text).toMatch(/^The Sentinel all-ranks statistics row is used by/);
  });

  it('describes items in words, and asks the model to do the same', () => {
    const pool = buildContext(input('issue-azir'), data).pool;
    expect(itemLabel(pool.items.find((x) => x.postId === 'f12')!)).toBe('the Plat–Emerald Ranked post by u/azir_enjoyer');
    expect(itemLabel(pool.items.find((x) => x.kind === 'stat' && x.rank === 'Diamond')!)).toBe('the Executioner Azir at Diamond statistics row');
    expect(itemLabel(pool.items.find((x) => x.rank === 'all')!)).toBe('the Azir all-ranks statistics row');
    expect(setupPrompt(buildContext(input('issue-azir'), data), data).system).toMatch(/IDs \(P1, S1…\) go only in the evidence fields/);
  });
});

describe('a short label per concern (the brief overview)', () => {
  it('the rule-based Persona Creator gives each concern a few words of its own, different for each community', () => {
    for (const id of ['issue-azir', 'issue-riftbeast', 'issue-sentinel']) {
      const cs = suggestCommunitiesNow(input(id), data).communities;
      const labels = cs.map((c) => c.concernLabels![0]);
      for (const l of labels) {
        expect(l, id).toBeTruthy();
        expect(l.split(' ').length, l).toBeLessThanOrEqual(7);
      }
      expect(new Set(labels).size, `${id}: ${labels.join(' | ')}`).toBe(labels.length);
    }
    const azir = suggestCommunitiesNow(input('issue-azir'), data).communities;
    expect(azir.find((c) => c.id === 'casual')!.concernLabels).toEqual(['Azir too strong below Diamond']);
    expect(azir.find((c) => c.id === 'competitive')!.concernLabels).toEqual(['Azir is balanced at Diamond+']);
  });

  it('says where a community plays in two or three words', () => {
    expect(whereShort(['Diamond', 'Master+'], ['Ranked'])).toBe('at Diamond+');
    expect(whereShort(['Iron–Gold', 'Plat–Emerald'], [])).toBe('below Diamond');
    expect(whereShort(['Iron–Gold'], [])).toBe('at Iron–Gold');
    expect(whereShort(['Plat–Emerald', 'Diamond'], [])).toBe('at Plat–Diamond');
    expect(whereShort([], ['Double Up'])).toBe('in Double Up');
    expect(whereShort([], [])).toBe('overall');
  });

  it("keeps the model's headline as the label (no end stop, IDs in words), drops one too long to be a label, and reads answers from before 0.4", () => {
    const ctx = buildContext(input('issue-azir'), data);
    const a = goodAzir();
    a.communities[0].concerns[0].headline = 'Azir hits too hard below Diamond.';
    a.communities[1].concerns[0].headline = 'Azir is fine at Master+ and every high rank player there agrees it is balanced';
    const { communities } = toCommunities(a, ctx, 'agent');
    expect(communities.map((c) => c.concernLabels![0])).toEqual(['Azir hits too hard below Diamond', '', 'Soften Executioner bleed for learners']);
    // an answer saved before the labels has no headline: it still reads, with empty labels
    const old = JSON.parse(JSON.stringify(goodAzir())) as { communities: { concerns: Record<string, unknown>[] }[] };
    for (const c of old.communities) for (const k of c.concerns) delete k.headline;
    const read = readAnswer(JSON.stringify(old), ctx);
    expect(read.problems).toEqual([]);
    expect(toCommunities(read.answer!, ctx, 'agent').communities.every((c) => c.concernLabels!.every((l) => l === ''))).toBe(true);
    expect(setupPrompt(ctx, data).user).toMatch(/headline: the same concern in 3 to 7 words/);
  });
});

describe('the rule-based Persona Creator (test agent and offline fallback)', () => {
  it('passes its own checks for every issue Task 1 finds, with at least two communities that can negotiate', async () => {
    for (const i of issues) {
      const ctx = buildContext(input(i.id), data);
      expect(checkAnswer(ruleAnswer(ctx), ctx).problems, i.id).toEqual([]);
      const run = await runSetupAssistant(input(i.id), new RuleBasedSetupClient(), { data });
      expect(run.calls).toHaveLength(1);
      expect(run.communities.filter((c) => c.included).length).toBeGreaterThanOrEqual(2);
      const s = setupFromBrief({ issue: i, communities: run.communities, priorities: [], limits: [], strategy: 'flexible' }, data);
      expect(setupProblems(s, data), i.id).toEqual([]);
    }
  });

  it('makes the Azir concerns issue-specific and directional: low ranks want a cut, high ranks want it kept', () => {
    const cs = suggestCommunitiesNow(input('issue-azir'), data).communities;
    const casual = cs.find((c) => c.id === 'casual')!;
    const competitive = cs.find((c) => c.id === 'competitive')!;
    expect(casual.concernNotes![0]!.direction).toBe('cut');
    expect(casual.concerns[0]).toMatch(/^Azir is too strong at Iron–Gold and Plat–Emerald/);
    expect(competitive.concernNotes![0]!.direction).toBe('keep');
    expect(competitive.concerns[0]).toMatch(/^Keep Azir as it is at Diamond and Master\+/);
    // every line an Azir community argues from names Azir or Executioner (no Riftbeast-only quote)
    for (const c of cs) for (const e of c.evidence) expect(/Azir|Executioner/.test(e), e).toBe(true);
    // beginners have no beginner post about Azir: their concern rests on the Iron–Gold row only
    expect(cs.find((c) => c.id === 'beginners')!.evidence.every((e) => /Iron–Gold/.test(e))).toBe(true);
  });

  it('keeps the stable ids and the setupAssistant() entry point', () => {
    expect(setupAssistant(issue('issue-riftbeast'), SAMPLE_FEEDBACK).map((c) => c.id)).toEqual(['competitive', 'casual', 'friends', 'beginners', 'riftbeast_fans']);
    expect(setupAssistant(issue('issue-azir'), SAMPLE_FEEDBACK, parsed).map((c) => c.id)).toContain('azir_fans');
  });
});

describe('the hand-off to Task 3', () => {
  it('turns statistics lines into stat: evidence and gives each concern its own evidence', () => {
    const run = suggestCommunitiesNow(input('issue-azir'), data);
    const s = setupFromBrief({ issue: issue('issue-azir'), communities: run.communities, priorities: [{ text: 'P' }], limits: [], strategy: 'standing' }, data);
    const casual = s.communities.find((c) => c.id === 'casual')!;
    expect(casual.evidence.filter((id) => id.startsWith('stat:casual-')).length).toBeGreaterThan(0);
    expect(s.evidence.find((e) => e.id.startsWith('stat:casual-'))!.kind).toBe('stat');
    const k = casual.concerns[0];
    const notes = run.communities.find((c) => c.id === 'casual')!.concernNotes![0]!;
    expect(k.evidence).toHaveLength(notes.evidence.length);
    expect(k.evidence.every((id) => casual.evidence.includes(id))).toBe(true);
    // an inferred concern carries no evidence of its own
    const friends = { ...run.communities.find((c) => c.id === 'friends')!, included: true };
    const s2 = setupFromBrief({ issue: issue('issue-azir'), communities: [friends, run.communities[0]], priorities: [], limits: [], strategy: 'standing' }, data);
    expect(s2.communities[0].concerns[0].evidence).toEqual([]);
  });

  it('reads communities without the assistant’s notes as before (first two lines, all feedback)', () => {
    const plain = suggestCommunitiesNow(input('issue-azir'), data).communities.map(({ concernNotes: _c, evidenceNotes: _e, ...rest }) => rest);
    const s = setupFromBrief({ issue: issue('issue-azir'), communities: plain, priorities: [], limits: [], strategy: 'flexible' }, data);
    const c = s.communities[0];
    expect(c.evidence.every((id) => id.startsWith('fb:') || id.startsWith('stat:s') || id.startsWith('fb:t'))).toBe(true);
    expect(c.concerns[0].evidence).toEqual(c.evidence.filter((id) => id.startsWith(`fb:${c.id}-`)).slice(0, 2));
  });

  it('runs a negotiation from the assistant’s communities (test agents)', async () => {
    const run = suggestCommunitiesNow(input('issue-azir'), data);
    const s = setupFromBrief({ issue: issue('issue-azir'), communities: run.communities, priorities: [{ text: 'Keep three viable comps' }], limits: ['Keep every numeric change within ±10%'], maxRounds: 2, strategy: 'flexible' }, data);
    const rec = await runNegotiation(s, { client: new MockNegotiator(), data, runId: 'from-setup', concurrency: 1 });
    expect(rec.views.stop.reason).toBeTruthy();
    // every evidence id an advocate saw exists in the setup
    const known = new Set(s.evidence.map((e) => e.id));
    for (const c of s.communities) for (const k of c.concerns) for (const id of k.evidence) expect(known.has(id)).toBe(true);
  });
});

describe('the dev server request', () => {
  it('reads the page’s request, trims it and defaults to reasoning high', () => {
    const r = readSetupRequest({ issue: issue('issue-azir'), posts: SAMPLE_FEEDBACK, tables: TABLES });
    expect(r.reasoning).toBe('high');
    expect(r.input.issue).toMatchObject({ id: 'issue-azir', affected: ['azir', 'executioner'] });
    expect(r.input.posts).toHaveLength(SAMPLE_FEEDBACK.length);
    expect(readSetupRequest({ issue: issue('issue-azir'), reasoning: 'medium' }).reasoning).toBe('medium');
    expect(readSetupRequest({ issue: issue('issue-azir'), reasoning: 'loud' }).reasoning).toBe('high');
    expect(() => readSetupRequest({})).toThrow(/no issue/);
  });
  it('says when it can run', () => {
    expect(setupStatus({ apiKey: '', testAgents: false, root: '.' }).live).toBe(false);
    expect(setupStatus({ apiKey: 'k', testAgents: false, root: '.' }).live).toBe(true);
    expect(setupStatus({ apiKey: '', testAgents: true, root: '.' }).agents).toMatch(/Rule-based/);
  });
});
