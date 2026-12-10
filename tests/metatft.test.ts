/*
 * Task 1 · evidence collection: MetaTFT's statistics read by code — from answers MetaTFT's data service gave on
 * 10 Dec 2026 (tests/fixtures/metatft), through the numbers code works out, to what is passed on as evidence.
 */
import { beforeEach, describe, expect, it } from 'vitest';
import { checkedBy, evidenceOf, metaEvidenceStats, statsCsv } from '../src/agents/collect/evidence';
import { chosenMetaRows, clearMetaNames, metaAddId, metaDefault, metaStatIds, metaStats, placeStats, readMetaTFT, traitLevelName, type MetaOptions, type StatAnswer } from '../src/agents/collect/metatft';
import type { CollectWindow } from '../src/agents/collect/patch';
import { runCollection } from '../src/agents/collect/run';
import { defaultSettings, readSettings } from '../src/agents/collect/settings';
import type { CollectDelta, CollectEvent, MetaReport } from '../src/agents/collect/types';
import { ArchiveClient } from '../src/agents/collect/archive';
import { catalogOf } from '../src/agents/investigate/pools';
import { baselineData } from '../src/data';
import { migrateProject } from '../src/store/project';
import { applyDelta, startView, toCollectionView } from '../src/ui/task1/collection';
import { CURRENT, fakeMetaTFT, recorded } from './metatftFake';

const catalog = catalogOf(baselineData());
const NOW = new Date('2026-12-10T06:00:00Z');
const KEYWORDS = ['Riftbeast', 'Elder Dragon', 'Azir', 'Sentinel', 'Brambleback', "Kha'Zix", 'Mama Beak'];
/** patch 18.7 with two days skipped: 19 Nov to its end on 1 Dec, nine days before the run */
const PAST: CollectWindow = { from: '2026-11-19', to: '2026-12-01', days: 12, ongoing: false };
/** the last week, still live (so trait numbers exist) */
const WEEK: CollectWindow = { from: '2026-12-04', to: '2026-12-11', days: 7, ongoing: true };

const read = (o: Partial<MetaOptions> & { fake?: ReturnType<typeof fakeMetaTFT> } = {}) => {
  const fake = o.fake ?? fakeMetaTFT();
  return readMetaTFT({ patch: '18.7', window: PAST, keywords: KEYWORDS, ranks: 'platinum', catalog, now: NOW, fetchImpl: fake.fetchImpl, gapMs: 0, sleep: async () => {}, ...o });
};
const row = (rep: MetaReport, name: string) => rep.rows.find((r) => r.name === name)!;

beforeEach(() => clearMetaNames());

describe('MetaTFT: the numbers code works out', () => {
  it('placements → average placement, top 4, win rate and share of comps, as MetaTFT’s pages show them', () => {
    expect(placeStats([1, 1, 1, 1, 1, 1, 1, 1], 16)).toEqual({ games: 8, of: 16, avg: 4.5, top4: 50, win: 12.5, pick: 50 });
    // Lux, ranked Platinum+, 19 Nov – 1 Dec (the recorded answer)
    expect(placeStats([436227, 258777, 192859, 165754, 147657, 140657, 132654, 110934], 13863492)).toEqual({ games: 1585519, of: 13863492, avg: 3.53, top4: 66.5, win: 27.5, pick: 11.4 });
    // a rare one keeps two decimals instead of reading 0%
    expect(placeStats([3, 0, 0, 0, 0, 0, 0, 0], 13863492).pick).toBe(0);
    expect(placeStats([30000, 0, 0, 0, 0, 0, 0, 0], 13863492).pick).toBe(0.22);
  });

  it('names trait levels by the units they need, and by level where that alone is not enough', () => {
    expect(traitLevelName('Riftbeast', [3, 5, 7, 10], 3)).toBe('Riftbeast (7)');
    expect(traitLevelName('Rival', [1, 1, 2], 2)).toBe('Rival (1, level 2)');
    expect(traitLevelName('Rival', [1, 1, 2], 3)).toBe('Rival (2)');
    expect(traitLevelName('Pentakill', [3, 5, 7, 7], 4, 4)).toBe('Pentakill (7, level 4)');
    expect(traitLevelName('Avatar', [1], 1)).toBe('Avatar');
    expect(traitLevelName('Eclipse', [0], 1)).toBe('Eclipse');
    // MetaTFT's names list gives Set 19's Beach Pop one level; its numbers have three
    expect(traitLevelName('Beach Pop', [0], 2, 3)).toBe('Beach Pop (level 2)');
  });
});

describe('MetaTFT: reading a patch', () => {
  it('a past patch: every unit from the first counted day, its forms together; traits gone after a week', async () => {
    const fake = fakeMetaTFT();
    const rep = await read({ fake });
    expect(rep.failed).toBeUndefined();
    // whole days back from today to 19 Nov; ranked; MetaTFT's default ranks; exactly as asked (no widening)
    expect(rep).toMatchObject({ patch: '18.7', days: 22, from: '2026-11-19', comps: 13863492, rankLabel: 'Platinum+', set: 'TFTSet18', versions: [{ version: '18.7', comps: 13863492 }] });
    const first = fake.calls[0];
    expect(first.pathname).toBe('/tft-stat-api/units');
    expect(Object.fromEntries(first.searchParams)).toMatchObject({ queue: '1100', patch: '18.7', b_patch: '', days: '22', rank: 'PLATINUM,EMERALD,DIAMOND,MASTER,GRANDMASTER,CHALLENGER', permit_filter_adjustment: 'false' });
    // 18.7b does not exist: MetaTFT answers with 19.1c, so code stops there; no trait request; the names once
    expect(fake.calls.map((u) => `${u.pathname.split('/').pop()}${u.searchParams.get('b_patch') ?? ''}`)).toEqual(['units', 'unitsb', 'TFTSet18_latest_en_us.json']);
    expect(rep.requests).toBe(3);
    expect(rep.traits).toMatchObject({ used: false, days: 7 });
    expect(rep.traits.why).toMatch(/trait numbers for about a week.*ended 9 days ago/);

    const units = rep.rows.filter((r) => r.kind === 'unit');
    expect(units).toHaveLength(65);
    expect(rep.rows.filter((r) => r.kind === 'trait')).toHaveLength(0);
    // a summon MetaTFT counts (cost 0) is not a unit
    expect(rep.rows.some((r) => /Sprykin/.test(r.name))).toBe(false);
    expect(row(rep, 'Azir')).toMatchObject({ id: 'unit:TFT18_Azir', cost: 3, about: ['azir'], games: 1340667, avg: 4.37, top4: 53.3, win: 11.4, pick: 9.7, keywords: ['Azir'] });
    // Master Yi's AD and AP forms are one unit
    expect(row(rep, 'Master Yi')).toMatchObject({ ids: ['DA_18_MasterYi_AD', 'DA_18_MasterYi_AP'], games: 984579, avg: 4.45, places: [109921, 133469, 130238, 129663, 128686, 123717, 117794, 111091] });
    // MetaTFT's names for its own ids: CrimsonRaptor is Mama Beak, Sentry is Pebbles
    expect(row(rep, 'Mama Beak')).toMatchObject({ about: ['mamabeak'], keywords: ['Mama Beak'], avg: 4.3 });
    expect(row(rep, 'Pebbles').ids).toEqual(['DA_18_Sentry']);
    expect(row(rep, "Kha'Zix")).toMatchObject({ keywords: ["Kha'Zix"], avg: 4.97, pick: 2.8 });
    expect(rep.notes.join(' ')).toMatch(/Forms counted as one unit: .*Master Yi \(2\)/);
  });

  it('passes on what the keywords name, and each named cost’s mean to compare it with', async () => {
    const rep = await read();
    const passed = chosenMetaRows(rep, new Set());
    // units by cost, then best average placement first; then the costs' means
    expect(passed.map((r) => r.name)).toEqual(['Mama Beak', 'Azir', "Kha'Zix", 'Sentinel', 'Brambleback', 'Elder Dragon', '3-cost units', '4-cost units', '5-cost units']);
    const three = row(rep, '3-cost units');
    const threes = rep.rows.filter((r) => r.kind === 'unit' && r.cost === 3 && !r.few);
    expect(three).toMatchObject({ kind: 'tier', games: threes.length, keywords: expect.arrayContaining(['Azir', "Kha'Zix", 'Mama Beak']) });
    expect(three.avg).toBeCloseTo(threes.reduce((a, r) => a + r.avg, 0) / threes.length, 2);
    // not named by a keyword: in the table, not passed on
    expect(metaDefault(row(rep, 'Lux'))).toBe(false);
    expect(row(rep, '1-cost units').keywords).toEqual([]);
  });

  it('the last week of a live patch: trait levels too, rare ones held back', async () => {
    const rep = await read({ window: WEEK });
    expect(rep).toMatchObject({ days: 7, from: '2026-12-04', comps: 43025, traits: { used: true, days: 7, comps: 46340 } });
    const traits = rep.rows.filter((r) => r.kind === 'trait');
    expect(traits).toHaveLength(91);
    const rift = traits.filter((r) => r.base === 'Riftbeast');
    expect(rift.map((r) => `${r.name}:${r.games}`)).toEqual(['Riftbeast (3):7589', 'Riftbeast (5):483', 'Riftbeast (7):2691', 'Riftbeast (10):646']);
    expect(rift.every((r) => r.keywords.includes('Riftbeast') && r.about[0] === 'riftbeast' && r.of === 46340)).toBe(true);
    // fewer than 500 comps: shown, not passed on
    expect(rift[1].few).toBe(true);
    expect(chosenMetaRows(rep, new Set()).filter((r) => r.kind === 'trait').map((r) => r.name)).toEqual(['Riftbeast (3)', 'Riftbeast (7)', 'Riftbeast (10)']);
    expect(rep.notes.join(' ')).toMatch(/fewer than 500 comps, so not passed on: Riftbeast \(5\)/);
    expect(traits.find((r) => r.id === 'trait:DA_18_Rival_2')?.name).toBe('Rival (1, level 2)');
    expect(new Set(traits.map((r) => r.name)).size).toBe(traits.length);
    expect(traits.find((r) => r.id === 'trait:DA_18_LuxUniqueTrait_1')?.name).toBe('Avatar');
  });

  it('a patch that ended days ago: the last week’s trait numbers stand for too little of it', async () => {
    const rep = await read({ window: { from: '2026-11-19', to: '2026-12-07', days: 18, ongoing: false } });
    expect(rep.traits).toMatchObject({ used: false, comps: 46340 });
    expect(rep.traits.why).toMatch(/last 7 days hold 46,340 of the 13,863,492 games .*\(0%\)/);
    expect(rep.rows.filter((r) => r.kind === 'trait')).toHaveLength(0);
  });

  it('a patch with letter versions: each is asked for and their counts added', async () => {
    const games = (letter: string, count: number) => [{ patch: '19.1', b_patch_version: letter, count }];
    // Set 19 has two units named Akali (its K/DA and its True Damage one)
    const akalis = [{ unit: 'DA_AkaliKDA19', places: [9, 9, 9, 9, 9, 9, 9, 9] }, { unit: 'DA_Akali_TrueDamage19', places: [7, 7, 7, 7, 7, 7, 7, 7] }];
    const units = (letter: string, count: number, places: number[]): StatAnswer => ({ results: [{ unit: 'DA_19_Ahri', places }, ...akalis], games: games(letter, count), tft_set: 'TFTSet19', updated: 1796880000000 });
    // a game has several trait levels: the other traits of the version fill the rest
    const traits = (letter: string, count: number, places: number[]): StatAnswer => ({ results: [{ trait: 'DA_19_Star_1', places }, { trait: 'DA_19_Band_1', places: Array(8).fill(count / 2) }], games: games(letter, count), tft_set: 'TFTSet19' });
    const fake = fakeMetaTFT({
      answers: {
        'units:19.1:*': units('', 400, [10, 10, 10, 10, 10, 10, 10, 10]),
        'units:19.1b:*': units('b', 2000, [100, 50, 50, 50, 50, 50, 50, 100]),
        'units:19.1c:*': units('c', 600, [30, 20, 20, 10, 10, 10, 10, 10]),
        'traits:19.1:*': traits('', 300, [5, 5, 5, 5, 5, 5, 5, 5]),
        'traits:19.1b:*': traits('b', 1500, [50, 50, 50, 50, 50, 50, 50, 50]),
        'traits:19.1c:*': traits('c', 600, [20, 20, 20, 20, 20, 20, 20, 20]),
      },
      lookups: {
        TFTSet19: {
          units: [
            { apiName: 'TFT19_Ahri', name: 'Ahri', cost: 4, assetNames: ['DA_19_Ahri'], traits: ['K/DA', 'Spellweaver'] },
            { apiName: 'DA_AkaliKDA19', name: 'Akali', cost: 3, assetNames: ['DA_AkaliKDA19'], traits: ['K/DA', 'Breakout'] },
            { apiName: 'DA_Akali_TrueDamage19', name: 'Akali', cost: 3, assetNames: ['DA_Akali_TrueDamage19'], traits: ['True Damage', 'Breakout'] },
          ],
          traits: [{ apiName: 'DA_19_Star', name: 'Star', effects: [{ minUnits: 2 }, { minUnits: 4 }] }, { apiName: 'DA_19_Band', name: 'Band', effects: [{ minUnits: 1 }] }],
        },
      },
    });
    const rep = await read({ fake, patch: '19.1', window: { from: '2026-12-03', to: '2026-12-11', days: 8, ongoing: true }, keywords: ['Ahri', 'Akali'] });
    expect(rep.rows.filter((r) => r.base === 'Akali').map((r) => `${r.name}:${r.keywords}`).sort()).toEqual(['Akali (K/DA):Akali', 'Akali (True Damage):Akali']);
    expect(rep.versions).toEqual([{ version: '19.1', comps: 400 }, { version: '19.1b', comps: 2000 }, { version: '19.1c', comps: 600 }]);
    expect(rep.comps).toBe(3000);
    expect(row(rep, 'Ahri')).toMatchObject({ places: [140, 80, 80, 70, 70, 70, 70, 120], games: 700, of: 3000 });
    // traits: the last 7 of the 8 days, every version, their own comps
    expect(rep.traits).toMatchObject({ used: true, days: 7, comps: 2400 });
    expect(row(rep, 'Star (2)')).toMatchObject({ games: 600, of: 2400, pick: 25 });
    expect(fake.calls.filter((u) => u.pathname.endsWith('/units')).map((u) => u.searchParams.get('b_patch'))).toEqual(['', 'b', 'c', 'd']);
    expect(fake.calls.filter((u) => u.pathname.endsWith('/traits')).map((u) => `${u.searchParams.get('b_patch')}:${u.searchParams.get('days')}`)).toEqual([':7', 'b:7', 'c:7']);
    expect(rep.notes.join(' ')).toMatch(/3 versions in these days \(19\.1, 19\.1b, 19\.1c\)/);
  });

  it('an older patch: MetaTFT answers with the current patch, and nothing is passed on', async () => {
    const fake = fakeMetaTFT();
    const rep = await read({ fake, patch: '18.5' });
    expect(rep.failed).toMatch(/only the current and the previous patch: asked for patch 18\.5, it answered with patch 19\.1c’s numbers/);
    expect(rep.rows).toEqual([]);
    expect(fake.calls).toHaveLength(1);
    expect(chosenMetaRows(rep, new Set())).toEqual([]);
  });

  it('a version with no game in the days asked is skipped, not taken for a missing patch', async () => {
    const empty: StatAnswer = { results: [], games: [], tft_set: 'TFTSet18' };
    const rep = await read({ fake: fakeMetaTFT({ answers: { 'units:18.7:22': empty } }) });
    expect(rep.failed).toMatch(/no ranked game of patch 18\.7 from 19 Nov on/);
  });

  it('MetaTFT down or busy: tried three times, then said plainly; the run goes on', async () => {
    const down = fakeMetaTFT({ down: true });
    const a = await read({ fake: down });
    expect(a.failed).toMatch(/MetaTFT could not be reached \(Failed to fetch\)/);
    expect(down.calls).toHaveLength(3);
    const busy = await read({ fake: fakeMetaTFT({ status: 503 }) });
    expect(busy.failed).toBe('MetaTFT answered HTTP 503');
  });

  it('the rank filter goes into the request; the names list is read once per session', async () => {
    const fake = fakeMetaTFT();
    await read({ fake, ranks: 'diamond' });
    await read({ fake, ranks: 'master' });
    const ranks = fake.calls.filter((u) => u.pathname.endsWith('/units') && u.searchParams.get('b_patch') === '').map((u) => u.searchParams.get('rank'));
    expect(ranks).toEqual(['DIAMOND,MASTER,GRANDMASTER,CHALLENGER', 'MASTER,GRANDMASTER,CHALLENGER']);
    expect(fake.calls.filter((u) => /latest_en_us/.test(u.pathname))).toHaveLength(1);
  });

  it('stops when the run stops', async () => {
    await expect(read({ stopped: () => true })).rejects.toThrow('stopped');
  });
});

describe('MetaTFT: what is passed on', () => {
  it('a row becomes four statistics, read by code, with what they rest on', async () => {
    const rep = await read();
    const azir = metaStats(row(rep, 'Azir'), rep);
    expect(azir.map((x) => `${x.metric}:${x.value}`)).toEqual(['avg_place:4.37', 'top4_rate:53.3', 'win_rate:11.4', 'pick_rate:9.7']);
    expect(azir[0]).toMatchObject({ id: 'metatft:unit:TFT18_Azir|avg_place', subject: 'Azir', matchedBy: 'metatft', meta: 'unit:TFT18_Azir', rank: 'Platinum+', patch: '18.7', subjectKey: 'azir', about: ['azir'], sample: '1,340,667 comps', values: {} });
    expect(azir[0].sources).toEqual([{ agent: 'metatft', url: 'https://www.metatft.com/units', site: 'metatft.com', title: 'MetaTFT · units · patch 18.7, Platinum+', quote: 'Azir: in 1,340,667 of 13,863,492 comps (9.7%) — average placement 4.37, top 4 53.3%, win 11.4% · ranked Platinum+ games of patch 18.7 from 19 Nov.', date: null }]);
    expect(metaStats(row(rep, '3-cost units'), rep)[0]).toMatchObject({ sample: expect.stringMatching(/^mean of \d+ units$/), sources: [expect.objectContaining({ quote: expect.stringMatching(/computed by code/) })] });
    expect(checkedBy(azir[0])).toBe('MetaTFT’s data, read by code');
    expect(checkedBy(metaStats(row(rep, '3-cost units'), rep)[0])).toBe('computed by code from MetaTFT’s data');
  });

  it('the evidence: MetaTFT’s named rows first, minus what the designer removed, plus rows they added', async () => {
    const rep = await read();
    const c = { feedback: [], stats: [], notConfirmed: [], crawlItems: [], metatft: rep };
    const base = evidenceOf(c, { removed: [], added: [], choice: {} }, catalog);
    expect(base.stats).toHaveLength(9 * 4);
    expect(base.stats.every((x) => x.matchedBy === 'metatft' && !x.added)).toBe(true);
    const lux = row(rep, 'Lux');
    const azirAvg = metaStatIds(row(rep, 'Azir'))[0];
    const picked = evidenceOf(c, { removed: [azirAvg], added: [metaAddId(lux.id)], choice: {} }, catalog);
    expect(picked.stats.some((x) => x.id === azirAvg)).toBe(false);
    expect(picked.stats.filter((x) => x.subject === 'Lux').map((x) => x.added)).toEqual([true, true, true, true]);
    expect(picked.stats).toHaveLength(9 * 4 - 1 + 4);
    // every MetaTFT number a page shows (to remove or restore), removed ones too
    expect(metaEvidenceStats(c, new Set([metaAddId(lux.id)]))).toHaveLength(10 * 4);
    // a failed read passes nothing on
    expect(evidenceOf({ ...c, metatft: { ...rep, failed: 'down' } }, { removed: [], added: [], choice: {} }, catalog).stats).toEqual([]);
    // the table the Quantitative Agent reads
    const csv = statsCsv(picked.stats).split('\n');
    expect(csv[0]).toBe('subject,metric,value,rank_band,patch,source,checked_by,sample');
    expect(csv).toContain('Azir,top-4 rate,53.3,Platinum+,18.7,metatft.com,"MetaTFT’s data, read by code","1,340,667 comps"');
    expect(csv.find((l) => l.startsWith('Lux,average placement'))).toMatch(/added by the designer/);
  });
});

describe('MetaTFT in a collection', () => {
  const emptyArchive = () => {
    const fetchImpl = (async () => new Response(JSON.stringify({ data: [], error: null }), { status: 200, headers: { 'Content-Type': 'application/json' } })) as typeof fetch;
    return new ArchiveClient({ fetchImpl, minIntervalMs: 0, sleep: async () => {} });
  };

  it('runs beside the crawler: its rows reach the page as they come and stay in the record', async () => {
    const fake = fakeMetaTFT();
    const deltas: CollectDelta[] = [];
    const events: CollectEvent[] = [];
    const s = { ...defaultSettings(), patch: '18.7', start: '2026-11-17', end: '2026-12-01', skipDays: 2, keywords: KEYWORDS, mode: 'crawler' as const, metatft: true };
    const run = await runCollection(s, { archive: emptyArchive(), clients: {}, catalog, now: () => NOW, metatft: { fetchImpl: fake.fetchImpl, gapMs: 0, sleep: async () => {} }, onDelta: (d) => deltas.push(d), onEvent: (e) => events.push(e) });
    expect(run.metatft?.comps).toBe(13863492);
    expect(deltas.filter((d) => d.type === 'metatft')).toHaveLength(1);
    expect(events.find((e) => e.who === 'metatft' && e.state === 'done')?.text).toBe('65 units · 9 rows named by a keyword passed on (36 statistics)');
    expect(events.find((e) => e.who === 'code' && e.state === 'done')?.text).toBe('0 feedback items and 36 statistics collected (36 from MetaTFT).');
    // the page: filled from the updates, the same as the finished record
    let view = startView(s, 'browser', 'crawler', NOW);
    for (const d of deltas) view = applyDelta(view, d);
    expect(view.metatft).toEqual(run.metatft);
    expect(toCollectionView(run, { where: 'browser', origin: 'crawler', file: null }).metatft).toEqual(run.metatft);
  });

  it('off: not asked at all', async () => {
    const fake = fakeMetaTFT();
    const s = { ...defaultSettings(), patch: '18.7', start: '2026-11-17', end: '2026-12-01', keywords: KEYWORDS, mode: 'crawler' as const, metatft: false };
    const run = await runCollection(s, { archive: emptyArchive(), clients: {}, catalog, now: () => NOW, metatft: { fetchImpl: fake.fetchImpl } });
    expect(run.metatft).toBeNull();
    expect(fake.calls).toHaveLength(0);
  });

  it('settings: on by default at Platinum+; anything else read safely; older saves upgraded', () => {
    expect(defaultSettings()).toMatchObject({ metatft: true, metaRanks: 'platinum' });
    expect(readSettings({ metatft: false, metaRanks: 'master' })).toMatchObject({ metatft: false, metaRanks: 'master' });
    expect(readSettings({ metatft: 'yes', metaRanks: 'bronze' })).toMatchObject({ metatft: true, metaRanks: 'platinum' });
    const old = migrateProject({ collection: { feedback: [], stats: [], notConfirmed: [], crawl: null, crawlItems: [], referee: null } });
    expect(old.collection?.metatft).toBeNull();
  });
});

describe('the recorded answers', () => {
  it('are as MetaTFT gave them: eight placements per unit or trait level, the patch and its comps', () => {
    for (const name of ['units-18.7.json', 'traits-18.7.json', 'units-18.7-d7.json', 'traits-18.7-d7.json']) {
      const a = recorded<StatAnswer>(name);
      expect(a.games?.[0]).toMatchObject({ patch: '18.7', b_patch_version: '' });
      expect(a.tft_set).toBe('TFTSet18');
      expect(a.results?.every((r) => (r.unit || r.trait) && r.places?.length === 8)).toBe(true);
    }
    expect(CURRENT.games?.[0]).toMatchObject({ patch: '19.1', b_patch_version: 'c' });
  });
});
