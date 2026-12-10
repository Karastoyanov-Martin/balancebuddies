/*
 * Task 1 · evidence collection: the patch window, the Reddit archive client and crawler (with a fake archive), the
 * collectors' checks, the cross-check, whole runs with the rule-based collectors, and the hand-off to the analysts.
 */
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { askCollector, locate, placement, planProblems, qualFinds, qualProblems, quantFinds, quantProblems, rankKey, readPlan, settlePlan, valueIn, type CheckContext, type CollectClient, type QualAnswer, type QuantAnswer } from '../src/agents/collect/agents';
import { ArchiveClient, flattenTree, keywordMatcher, modeFromText, plainText, rankFromFlair, rankFromText, redditIds, urlKey } from '../src/agents/collect/archive';
import { crawlReddit } from '../src/agents/collect/crawl';
import { crossCheckQual, crossCheckQuant, sameSubject, statFrom } from '../src/agents/collect/crosscheck';
import { queryTerms, searchRedditArchive } from '../src/agents/collect/redditSearch';
import { refereeCandidates, refereePrompt } from '../src/agents/collect/referee';
import { detectPatchDates } from '../src/agents/collect/detect';
import { chosenOption, crawlAddId, evidenceOf, feedbackPosts, statsCsv } from '../src/agents/collect/evidence';
import { calendarDates, midPatchUpdates, nextPatch, normPatch, notesDay, windowLabel, windowOf } from '../src/agents/collect/patch';
import { RuleBasedCollectClient } from '../src/agents/collect/rulebased';
import { fallbackQueries, runCollection, sitesFor } from '../src/agents/collect/run';
import { defaultSettings, readSettings } from '../src/agents/collect/settings';
import type { CollectDelta, CollectSettings, NotConfirmed, QualFind, QuantFind, SourceItem } from '../src/agents/collect/types';
import { hitsFrom, linksIn, needsJavaScript, resolveHits, searchPlugin } from '../src/agents/collect/web';
import { buildPools, catalogOf } from '../src/agents/investigate/pools';
import { qualPrompt } from '../src/agents/investigate/qual';
import { baselineData } from '../src/data';
import { OpenAiCompatibleClient, readAnnotations } from '../src/negotiation/llm';
import { migrateProject, useProject } from '../src/store/project';
import { Collect } from '../src/ui/task1/Collect';
import { applyDelta, startView, toCollectionView } from '../src/ui/task1/collection';
import { Highlight } from '../src/ui/task1/collectUi';
import { hitRanges, matchesAll, searchTerms, snippet } from '../src/ui/task1/find';

const catalog = catalogOf(baselineData());
const utc = (iso: string) => Math.floor(Date.parse(iso) / 1000);
const NOW = new Date('2026-12-09T12:00:00Z');

// ───────────────────────── a fake Arctic Shift ─────────────────────────

interface FakePost { id: string; subreddit: string; title: string; selftext?: string; created_utc: number; score?: number; num_comments?: number; author?: string; author_flair_text?: string | null; link_flair_text?: string | null }
interface FakeComment { id: string; body: string; created_utc: number; score?: number; author?: string; author_flair_text?: string | null; link_id: string; replies?: FakeComment[] }

function fakeArchive(posts: FakePost[], trees: Record<string, FakeComment[]>, opts: { failFirst?: number; failIf?: (url: URL) => boolean } = {}) {
  let fails = opts.failFirst ?? 0;
  const calls: string[] = [];
  const toNode = (c: FakeComment): unknown => ({ kind: 't1', data: { ...c, replies: c.replies?.length ? { kind: 'Listing', data: { children: c.replies.map(toNode) } } : '' } });
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    calls.push(url.pathname + url.search);
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    if (fails > 0 || opts.failIf?.(url)) {
      if (fails > 0) fails--;
      return json(422, { data: null, error: 'Timeout. Maybe slow down a bit' });
    }
    const p = url.searchParams;
    if (url.pathname.endsWith('/posts/search')) {
      const after = Number(p.get('after'));
      const before = Number(p.get('before'));
      const limit = Number(p.get('limit') ?? 25);
      const rows = posts.filter((x) => x.subreddit === p.get('subreddit') && x.created_utc >= after && x.created_utc < before).sort((a, b) => a.created_utc - b.created_utc);
      return json(200, { data: rows.slice(0, limit), error: null });
    }
    if (url.pathname.endsWith('/comments/tree')) return json(200, { data: (trees[p.get('link_id') ?? ''] ?? []).map(toNode), error: null });
    if (url.pathname.endsWith('/posts/ids')) {
      const ids = (p.get('ids') ?? '').split(',');
      return json(200, { data: posts.filter((x) => ids.includes(x.id)), error: null });
    }
    if (url.pathname.endsWith('/comments/ids')) {
      const ids = (p.get('ids') ?? '').split(',');
      const flat = (cs: FakeComment[]): FakeComment[] => cs.flatMap((c) => [c, ...flat(c.replies ?? [])]);
      const all = Object.values(trees).flatMap((cs) => flat(cs));
      return json(200, { data: all.filter((c) => ids.includes(c.id)), error: null });
    }
    return json(404, { data: null, error: 'unknown endpoint' });
  }) as typeof fetch;
  const archive = new ArchiveClient({ fetchImpl, minIntervalMs: 0, sleep: async () => {} });
  return { archive, calls };
}

const POSTS: FakePost[] = [
  { id: 'p0', subreddit: 'CompetitiveTFT', title: 'Patch 18.5 Notes', selftext: 'The notes.', created_utc: utc('2026-10-20T19:00:00Z'), link_flair_text: 'Patch Notes', num_comments: 40 },
  { id: 'p1', subreddit: 'CompetitiveTFT', title: 'Azir feels oppressive in Emerald', selftext: 'The soldiers shred my frontline before I can do anything. Azir needs a nerf to his ability damage.', created_utc: utc('2026-10-24T10:00:00Z'), score: 120, num_comments: 3, author: 'hexer', author_flair_text: ':mast: Master', link_flair_text: 'Discussion' },
  { id: 'p2', subreddit: 'CompetitiveTFT', title: 'October 25, 2026 Daily Discussion Thread', selftext: '', created_utc: utc('2026-10-25T07:00:00Z'), num_comments: 3, link_flair_text: ':Ekko: Daily Discussion' },
  { id: 'p3', subreddit: 'CompetitiveTFT', title: 'Positioning advice', selftext: 'How do you position against assassins in general?', created_utc: utc('2026-10-26T07:00:00Z'), num_comments: 2 },
  { id: 'p4', subreddit: 'CompetitiveTFT', title: 'Riftbeast stats: 4.12 avg placement', selftext: 'From my tracker this patch: Riftbeast 7 has a 4.12 average placement and a 61.4% top 4 rate in Diamond.', created_utc: utc('2026-10-27T07:00:00Z'), num_comments: 0, score: 40 },
  { id: 'p5', subreddit: 'CompetitiveTFT', title: 'Azir before the patch', selftext: 'Azir is broken', created_utc: utc('2026-10-21T08:00:00Z'), num_comments: 0 },
  { id: 'p6', subreddit: 'CompetitiveTFT', title: 'Patchnotes TFT 18.6', selftext: '', created_utc: utc('2026-11-03T19:37:00Z'), link_flair_text: 'Patch Notes' },
  { id: 'q1', subreddit: 'TeamfightTactics', title: 'Riftbeast is the only comp in normals', selftext: 'Every normal game someone plays Riftbeast and stomps. It is not fun for casual players.', created_utc: utc('2026-10-28T12:00:00Z'), score: 300, num_comments: 1, author: 'cozy' },
];

const TREES: Record<string, FakeComment[]> = {
  p1: [
    { id: 'c1', link_id: 't3_p1', body: 'Agreed, Azir is way too strong right now, the soldiers do absurd damage.', created_utc: utc('2026-10-24T11:00:00Z'), score: 30, author: 'a1', author_flair_text: ':chal: Challenger', replies: [{ id: 'c2', link_id: 't3_p1', body: 'Honestly it is fine in high elo, people just do not position against it.', created_utc: utc('2026-10-24T12:00:00Z'), score: 12, author: 'a2' }] },
    { id: 'c3', link_id: 't3_p1', body: 'lol', created_utc: utc('2026-10-24T12:30:00Z'), author: 'a3' },
  ],
  p2: [
    { id: 'd1', link_id: 't3_p2', body: 'Is Sentinel still contested in every lobby? Feels like it goes into every comp.', created_utc: utc('2026-10-25T09:00:00Z'), score: 5, author: 'b1' },
    { id: 'd2', link_id: 't3_p2', body: 'What do you all think about the new cosmetics this week?', created_utc: utc('2026-10-25T10:00:00Z'), score: 2, author: 'b2' },
    { id: 'd3', link_id: 't3_p2', body: 'Riftbeast reroll is so strong in ranked, I climbed with it all week.', created_utc: utc('2026-10-25T11:00:00Z'), score: 8, author: 'b3', author_flair_text: ':diam: Diamond' },
  ],
  q1: [{ id: 'e1', link_id: 't3_q1', body: 'My friends quit because every Double Up game ends the same way with beasts.', created_utc: utc('2026-10-28T13:00:00Z'), score: 50, author: 'e' }],
};

const KEYWORDS = ['Azir', 'Riftbeast', 'Sentinel'];
// MetaTFT has its own tests (tests/metatft.test.ts): off here, so no run asks the real service
const settings = (over: Partial<CollectSettings> = {}): CollectSettings => ({ ...defaultSettings(), keywords: KEYWORDS, searches: 0, metatft: false, ...over });

// ───────────────────────── patch window ─────────────────────────

describe('patch window', () => {
  it('knows patch 18.5 and its neighbour', () => {
    const d = calendarDates('18.5')!;
    expect(d).toMatchObject({ patch: '18.5', start: '2026-10-21', end: '2026-11-04', next: '18.6', how: 'calendar' });
    expect(nextPatch('18.7')).toBe('19.1');
    expect(normPatch('Patch 18.05')).toBe('18.5');
    expect(normPatch('TFT18.6b')).toBe('18.6');
    expect(normPatch('azir')).toBeNull();
  });

  it('estimates an unknown patch of a known set, two weeks per patch', () => {
    const d = calendarDates('18.9')!;
    expect(d.how).toBe('estimate');
    expect(d.approx).toBe(true);
    expect(calendarDates('5.1')!.start).toBe('');
  });

  it('skips the settling days and ends at the next patch (or today)', () => {
    const w = windowOf('2026-10-21', '2026-11-04', 2, NOW);
    expect(w).toEqual({ from: '2026-10-23', to: '2026-11-04', days: 12, ongoing: false });
    expect(windowLabel(w)).toBe('23 Oct – 3 Nov 2026');
    const live = windowOf('2026-12-01', '2026-12-15', 2, NOW);
    expect(live).toMatchObject({ from: '2026-12-03', to: '2026-12-10', ongoing: true });
    expect(() => windowOf('2026-12-08', '2026-12-22', 3, NOW)).toThrow(/Nothing to collect yet/);
    expect(() => windowOf('2026-11-04', '2026-10-21', 0, NOW)).toThrow(/after the patch/);
  });

  it('reads the live day from the patch-notes post (posted the day before)', () => {
    const posts = POSTS.map((p) => ({ title: p.title, created: p.created_utc, flair: p.link_flair_text ?? null }));
    expect(notesDay('18.5', posts)).toBe('2026-10-20');
    expect(notesDay('18.6', posts)).toBe('2026-11-03');
    expect(notesDay('18.7', posts)).toBeNull();
  });

  it('lists mid-patch updates, not posts that talk about one', () => {
    const at = (iso: string) => Math.floor(Date.parse(iso) / 1000);
    const m = midPatchUpdates(
      [
        { title: 'B-Patch Notes', created: at('2026-10-27T14:00:00Z'), flair: 'News' },
        { title: "18.5 C-patch, Brambleback and Kha'Zix nerf", created: at('2026-10-27T03:00:00Z'), flair: 'Patch Notes' },
        { title: "Kha'Zix is completely unplayable after B-patch", created: at('2026-10-29T10:00:00Z'), flair: 'Discussion' },
        { title: 'B-patch before the window', created: at('2026-10-21T10:00:00Z'), flair: 'News' },
      ],
      '2026-10-23',
      '2026-11-04',
    );
    expect(m.map((x) => x.title)).toEqual(["18.5 C-patch, Brambleback and Kha'Zix nerf", 'B-Patch Notes']);
  });

  it('checks the calendar against Reddit', async () => {
    const { archive } = fakeArchive(POSTS, {});
    const d = await detectPatchDates('18.5', archive);
    expect(d).toMatchObject({ start: '2026-10-21', end: '2026-11-04', how: 'reddit' });
    expect(d!.note).toMatch(/18\.5 notes posted 2026-10-20/);
  });
});

// ───────────────────────── archive client and helpers ─────────────────────────

describe('Reddit archive', () => {
  it('reads Reddit addresses', () => {
    expect(redditIds('https://www.reddit.com/r/CompetitiveTFT/comments/1xd76my/october_23/')).toEqual({ post: '1xd76my', comment: null, subreddit: 'CompetitiveTFT' });
    expect(redditIds('https://old.reddit.com/r/TFT/comments/abc123/x/def456/?context=3')).toEqual({ post: 'abc123', comment: 'def456', subreddit: 'TFT' });
    expect(redditIds('https://redd.it/abc123')).toEqual({ post: 'abc123', comment: null, subreddit: null });
    expect(redditIds('https://www.metatft.com/units')).toBeNull();
    expect(urlKey('https://www.reddit.com/r/a/comments/abc123/x/')).toBe('reddit:t3_abc123');
    expect(urlKey('https://www.metatft.com/units/?utm_source=x&b=2&a=1#top')).toBe('url:metatft.com/units?a=1&b=2');
  });

  it('turns flairs and words into rank bands and modes', () => {
    expect(rankFromFlair(':mast: MASTER')).toBe('Master+');
    expect(rankFromFlair(':chal: Challenger')).toBe('Master+');
    expect(rankFromFlair(':diam: Diamond')).toBe('Diamond');
    expect(rankFromFlair(':Morgana: fan')).toBe('unknown');
    expect(rankFromText("I'm hardstuck plat and this comp is unbeatable")).toBe('Plat–Emerald');
    expect(rankFromText('Gold coins are nice')).toBe('unknown');
    expect(modeFromText('In Double Up my duo and I')).toBe('Double Up');
    expect(modeFromText('every normal game')).toBe('Normal');
  });

  it('cleans markdown and matches keywords as whole words', () => {
    expect(plainText('**Azir** is [busted](https://x.y) &amp; annoying\n\n\n> quote')).toBe('Azir is busted & annoying\n\nquote');
    const m = keywordMatcher(["Kha'Zix", 'Elder Dragon', 'Azir']);
    expect(m('khazix and elder dragons everywhere')).toEqual(["Kha'Zix", 'Elder Dragon']);
    expect(m('Aziraphale')).toEqual([]);
  });

  it('flattens nested comment trees and skips "more" stubs', () => {
    const flat = flattenTree([{ kind: 't1', data: { id: 'a', body: 'x', created_utc: 1, replies: { kind: 'Listing', data: { children: [{ kind: 't1', data: { id: 'b', body: 'y', created_utc: 2, replies: '' } }, { kind: 'more', data: { children: ['c'] } }] } } } }]);
    expect(flat.map((c) => c.id)).toEqual(['a', 'b']);
  });

  it('retries after "slow down" answers and pages through posts', async () => {
    const many: FakePost[] = Array.from({ length: 230 }, (_, i) => ({ id: `m${i}`, subreddit: 'X', title: `t${i}`, created_utc: utc('2026-10-23T00:00:00Z') + i * 60 }));
    const { archive, calls } = fakeArchive(many, {}, { failFirst: 2 });
    const waits: string[] = [];
    const a2 = new ArchiveClient({ fetchImpl: (archive as unknown as { opts: { fetchImpl: typeof fetch } }).opts.fetchImpl, minIntervalMs: 0, sleep: async () => {}, onWait: (t) => waits.push(t) });
    const r = await a2.listPosts('X', utc('2026-10-23T00:00:00Z'), utc('2026-11-04T00:00:00Z'));
    expect(r.posts).toHaveLength(230);
    expect(r.complete).toBe(true);
    expect(waits).toHaveLength(2);
    expect(calls.length).toBeGreaterThanOrEqual(5);
  });

  it('waits out a busy archive longer for listings (it fails at once, then answers) than for threads', async () => {
    const many: FakePost[] = Array.from({ length: 30 }, (_, i) => ({ id: `m${i}`, subreddit: 'X', title: `t${i}`, created_utc: utc('2026-10-23T00:00:00Z') + i * 60 }));
    const { archive } = fakeArchive(many, {}, { failFirst: 7 });
    expect((await archive.listPosts('X', utc('2026-10-23T00:00:00Z'), utc('2026-11-04T00:00:00Z'))).posts).toHaveLength(30);
    const { archive: a2 } = fakeArchive([], { m1: [] }, { failFirst: 7 });
    await expect(a2.commentTree('m1')).rejects.toThrow(/did not answer \(Timeout/);
  });

  it('gives up with a clear message when the archive keeps refusing', async () => {
    const { archive } = fakeArchive([], {}, { failFirst: 10 });
    const a2 = new ArchiveClient({ fetchImpl: (archive as unknown as { opts: { fetchImpl: typeof fetch } }).opts.fetchImpl, minIntervalMs: 0, sleep: async () => {}, retries: 2 });
    await expect(a2.listPosts('X', 0, 1)).rejects.toThrow(/did not answer/);
  });
});

// ───────────────────────── crawler ─────────────────────────

describe('crawler', () => {
  it('keeps keyword posts of the window, their threads, and keyword comments of megathreads', async () => {
    const { archive } = fakeArchive(POSTS, TREES);
    const w = windowOf('2026-10-21', '2026-11-04', 2, NOW);
    const r = await crawlReddit(archive, { subreddits: ['r/CompetitiveTFT', 'TeamfightTactics'], keywords: KEYWORDS, window: w });
    const keys = r.items.map((i) => i.key);
    // p5 (Azir, 21 Oct) is inside the patch but in the skipped days
    expect(keys).not.toContain('reddit:t3_p5');
    expect(keys).toEqual(expect.arrayContaining(['reddit:t3_p1', 'reddit:t3_p4', 'reddit:t3_q1', 'reddit:t1_c1', 'reddit:t1_c2', 'reddit:t1_d1', 'reddit:t1_d3', 'reddit:t1_e1']));
    // too short, or a megathread comment without a keyword
    expect(keys).not.toContain('reddit:t1_c3');
    expect(keys).not.toContain('reddit:t1_d2');
    // off-topic post
    expect(keys).not.toContain('reddit:t3_p3');
    const c1 = r.items.find((i) => i.key === 'reddit:t1_c1')!;
    expect(c1).toMatchObject({ kind: 'comment', rank: 'Master+', site: 'reddit/r/CompetitiveTFT', date: '2026-10-24', title: 'Azir feels oppressive in Emerald', inWindow: true });
    expect(c1.url).toBe('https://www.reddit.com/r/CompetitiveTFT/comments/p1/_/c1/');
    expect(r.items[0].id).toBe('R1');
    expect(r.subreddits.find((s) => s.name === 'CompetitiveTFT')).toMatchObject({ posts: 5, matched: 2 });
    expect(r.threads).toEqual(expect.arrayContaining(['p1', 'p2', 'q1']));
    expect(r.failures).toEqual([]);
  });

  it('hands each thread’s best comments on first, so the first items come from many threads', async () => {
    const at = (d: number, h = 0) => utc(`2026-10-${String(d).padStart(2, '0')}T${String(10 + h).padStart(2, '0')}:00:00Z`);
    const posts: FakePost[] = [
      { id: 'big1', subreddit: 'CompetitiveTFT', title: 'Azir is too strong', selftext: 'Azir is too strong this patch.', created_utc: at(24), num_comments: 15, score: 50 },
      { id: 'big2', subreddit: 'CompetitiveTFT', title: 'Riftbeast is unfun', selftext: 'Riftbeast ruins every lobby.', created_utc: at(25), num_comments: 15, score: 40 },
      { id: 'big3', subreddit: 'CompetitiveTFT', title: 'Sentinel everywhere', selftext: 'Sentinel goes into every comp.', created_utc: at(26), num_comments: 15, score: 30 },
      { id: 'daily', subreddit: 'CompetitiveTFT', title: 'October 27, 2026 Daily Discussion Thread', selftext: '', created_utc: at(27), num_comments: 9, link_flair_text: 'Daily Discussion' },
    ];
    const comments = (post: string, n: number, word: string) => Array.from({ length: n }, (_, k): FakeComment => ({ id: `${post}c${k}`, link_id: `t3_${post}`, body: `Comment ${k} on this thread: ${word} feels like it needs a change soon.`, created_utc: at(24, k % 8), score: n - k, author: `p${k}` }));
    const trees = { big1: comments('big1', 15, 'Azir'), big2: comments('big2', 15, 'Riftbeast'), big3: comments('big3', 15, 'Sentinel'), daily: comments('daily', 9, 'Azir') };
    const { archive } = fakeArchive(posts, trees);
    const w = windowOf('2026-10-21', '2026-11-04', 2, NOW);
    const batches: string[][] = [];
    const r = await crawlReddit(archive, { subreddits: ['CompetitiveTFT'], keywords: KEYWORDS, window: w, firstPerThread: 5, onItems: (xs) => batches.push(xs.map((i) => i.key)) });
    const thread = (key: string) => /t1_(\w+?)c\d+$/.exec(key)?.[1];
    // the posts, then 5 comments of each thread (two matching threads, then the megathread), then the rest
    expect(r.items.slice(0, 3).every((i) => i.kind === 'post')).toBe(true);
    const firstPass = r.items.slice(3, 23).map((i) => thread(i.key));
    expect(firstPass).toEqual([...Array(5).fill('big1'), ...Array(5).fill('big2'), ...Array(5).fill('daily'), ...Array(5).fill('big3')]);
    expect(r.items).toHaveLength(3 + 15 * 3 + 9);
    expect(batches.length).toBe(1 + 4 + 1);
    expect(r.comments).toBe(54);
    expect(r.subreddits[0].comments).toBe(54);
  });
});

// ───────────────────────── code's checks ─────────────────────────

const item = (over: Partial<SourceItem>): SourceItem => ({ id: 'R1', key: 'reddit:t1_x', origin: 'crawler', kind: 'comment', site: 'reddit/r/CompetitiveTFT', url: 'https://www.reddit.com/r/CompetitiveTFT/comments/a/_/x/', title: 'Azir thread', author: 'u/x', flair: null, rank: 'unknown', mode: 'unknown', date: '2026-10-25', score: 3, text: 'Azir is way too strong right now, the soldiers do absurd damage.', keywords: ['Azir'], verified: 'archive', inWindow: true, ...over });

describe("code's checks", () => {
  it('finds quotes exactly, across "…", and with small slips, but not invented ones', () => {
    const t = 'Agreed, Azir is way too strong right now, the soldiers do absurd damage. Also Sentinel is everywhere.';
    expect(locate('Azir is way too strong right now', t)).not.toBeNull();
    expect(locate('Azir is way too strong … absurd damage', t)).not.toBeNull();
    expect(locate('azir is way too strong right now the soldiers do absurd damage', t)).not.toBeNull();
    expect(locate('Azir is way too strong right now, his soldiers do absurd damage', t)).not.toBeNull();
    expect(locate('Azir should be nerfed into the ground immediately', t)).toBeNull();
  });

  it('places items in the patch by date, or by naming the patch', () => {
    expect(placement(item({}), '18.5')).toBe('in');
    expect(placement(item({ inWindow: false }), '18.5')).toBe('outside');
    expect(placement(item({ inWindow: null, kind: 'page', text: 'Tier list for TFT 18.5' }), '18.5')).toBe('in');
    expect(placement(item({ inWindow: null, kind: 'page', text: 'Tier list' }), '18.5')).toBe('unknown');
  });

  it('checks qualitative answers', () => {
    const a = item({});
    const old = item({ id: 'R2', key: 'reddit:t1_y', inWindow: false, date: '2026-10-21' });
    const ctx: CheckContext = { byId: new Map([a, old].map((i) => [i.id, i])), patch: '18.5', catalog };
    const ans: QualAnswer = {
      items: [
        { source: 'R1', quote: 'Azir is way too strong right now', tone: 'complaint', why: 'Azir too strong' },
        { source: 'R2', quote: 'Azir is way too strong right now', tone: 'complaint', why: '' },
        { source: 'R9', quote: 'Something else entirely here', tone: 'neutral', why: '' },
        { source: 'R1', quote: 'Azir needs a buff, he is the weakest unit', tone: 'complaint', why: '' },
      ],
      note: '',
    };
    const problems = qualProblems(ans, ctx);
    expect(problems).toHaveLength(3);
    expect(problems.join(' ')).toMatch(/outside the patch window/);
    expect(problems.join(' ')).toMatch(/R9 is not one of the items/);
    expect(problems.join(' ')).toMatch(/not in its text/);
    const { finds, leftOut } = qualFinds(ans, ctx, 'qualA');
    expect(finds).toHaveLength(1);
    expect(leftOut).toHaveLength(3);
  });

  it('checks statistics: the number must be in the quote and the quote in the source', () => {
    const page = item({ id: 'W1', key: 'url:metatft.com/units', origin: 'web', kind: 'page', site: 'metatft.com', title: 'TFT 18.5 unit stats', text: 'Patch 18.5 · Azir 4.45 avg placement, 52.1% top 4 · Riftbeast 4.12 avg', date: null, inWindow: null, verified: 'search' });
    const ctx: CheckContext = { byId: new Map([[page.id, page]]), patch: '18.5', catalog };
    const good: QuantAnswer['stats'][number] = { source: 'W1', subject: 'Azir', metric: 'avg_place', metricLabel: 'avg placement', value: 4.45, rank: 'all', patch: '18.5', quote: 'Azir 4.45 avg placement, 52.1% top 4' };
    const ans: QuantAnswer = {
      stats: [good, { ...good, value: 4.5 }, { ...good, patch: '18.4' }, { ...good, metric: 'top4_rate', value: 152.1, quote: 'Azir 4.45 avg placement' }, { ...good, subject: 'Sentinel' }],
      note: '',
    };
    const p = quantProblems(ans, ctx);
    expect(p.join(' ')).toMatch(/4\.5 for Azir is not written/);
    expect(p.join(' ')).toMatch(/patch 18\.4/);
    expect(p.join(' ')).toMatch(/does not name Sentinel/);
    expect(quantFinds(ans, ctx, 'quantA').finds).toHaveLength(1);
    expect(valueIn(52.1, '52.1% top 4')).toBe(true);
    expect(valueIn(0.521, '52.1% top 4')).toBe(false);
    expect(rankKey('Diamond+')).toBe('diamond+');
    expect(rankKey('Masters')).toBe('Master+');
    expect(rankKey('')).toBe('unknown');
  });

  it('a name counts as named when its words are there in any order (tftsearch.com: one row, two names)', () => {
    const page = item({ id: 'W2', key: 'url:tftsearch.com/comps/azir-blackthorn', origin: 'web', kind: 'page', site: 'tftsearch.com', title: 'Azir Blackthorn comp · TFT 18.5', text: 'Azir Blackthorn 18.5 / 4.51 / Top4 49.4% Top 1 14.0% 437 games', date: null, inWindow: null, verified: 'search' });
    const ctx: CheckContext = { byId: new Map([[page.id, page]]), patch: '18.5', catalog };
    const q = '18.5 / 4.51 / Top4 49.4% Top 1 14.0% 437 games';
    const stat = (subject: string): QuantAnswer['stats'][number] => ({ source: 'W2', subject, metric: 'avg_place', metricLabel: 'avg', value: 4.51, rank: 'all', patch: '18.5', quote: q });
    const ans: QuantAnswer = { stats: [stat('Blackthorn Azir comp'), stat('Azir (Blackthorn)'), stat('Azir Blackthorn'), stat('Sentinel Azir')], note: '' };
    expect(quantProblems(ans, ctx)).toEqual(['The quote for Sentinel Azir in W2 does not name Sentinel Azir: quote the row or sentence that names it.']);
    // "Azir Blackthorn" is the same statistic as "Azir (Blackthorn)" from the same collector: kept once
    expect(quantFinds(ans, ctx, 'quantB').finds.map((f) => f.subject)).toEqual(['Blackthorn Azir comp', 'Azir (Blackthorn)']);
  });

  it('sends an answer back once with the problems named, then keeps the better one', async () => {
    const a = item({});
    const ctx: CheckContext = { byId: new Map([[a.id, a]]), patch: '18.5', catalog };
    const answers = [
      { items: [{ source: 'R1', quote: 'Azir must be deleted from the game', tone: 'complaint', why: '' }], note: '' },
      { items: [{ source: 'R1', quote: 'Azir is way too strong right now', tone: 'complaint', why: '' }], note: 'ok' },
    ];
    const seen: string[] = [];
    const client: CollectClient = {
      name: 'test',
      model: 'test',
      complete: async (r) => (seen.push(r.user), { text: JSON.stringify(answers[r.attempt - 1]), usage: { input: 1, output: 1, cost: 0.001 } }),
      search: async () => ({ hits: [], text: '', usage: { input: 0, output: 0, cost: 0 } }),
    };
    const asked = await askCollector<QualAnswer>(client, 'qualA', { step: 'extract', schemaName: 's', schema: { type: 'object' }, maxTokens: 100, prompt: { system: 's', user: 'u' }, check: (x) => qualProblems(x, ctx), context: { step: 'extract', collector: 'qualA', settings: settings(), window: windowOf('2026-10-21', '2026-11-04', 2, NOW), items: [a], searches: 0 } });
    expect(asked.calls).toHaveLength(2);
    expect(seen[1]).toMatch(/What code found wrong/);
    expect(asked.answer.note).toBe('ok');
    expect(asked.checks.map((c) => c.kind)).toEqual(['sent_back', 'fixed']);
  });
});

// ───────────────────────── cross-check ─────────────────────────

const qf = (agent: 'qualA' | 'qualB', src: SourceItem, quote: string, chunk = 'c0'): QualFind => ({ agent, chunk, source: src, quote, span: locate(quote, src.text), tone: 'complaint', why: '' });
const sf = (agent: 'quantA' | 'quantB', over: Partial<QuantFind>): QuantFind => ({ agent, chunk: 'c0', source: item({ kind: 'page', site: 'metatft.com', url: 'https://metatft.com/a', key: 'url:metatft.com/a' }), subject: 'Azir', subjectKey: 'azir', metric: 'avg_place', metricLabel: 'avg', value: 4.45, rank: 'all', patch: '18.5', quote: 'Azir 4.45', ...over });

describe('cross-check', () => {
  it('keeps feedback both collectors picked, with the player’s own text', () => {
    const one = item({});
    const two = item({ id: 'R2', key: 'reddit:t1_z', text: 'Sentinel goes into every single comp, it is way too flexible.' });
    const r = crossCheckQual([qf('qualA', one, 'Azir is way too strong right now'), qf('qualA', two, 'Sentinel goes into every single comp')], [qf('qualB', one, 'the soldiers do absurd damage')], catalog);
    expect(r.feedback).toHaveLength(1);
    expect(r.feedback[0]).toMatchObject({ key: 'reddit:t1_x', text: one.text, by: ['qualA', 'qualB'], about: ['azir'] });
    expect(r.notConfirmed).toHaveLength(1);
    expect(r.notConfirmed[0]).toMatchObject({ why: 'one_agent', by: ['qualA'], id: 'nc:qualA:reddit:t1_z' });
    // what the designer can add: the item as it would be passed on
    expect(r.notConfirmed[0].feedback).toMatchObject({ id: 'reddit:t1_z', by: ['qualA'], text: two.text });
  });

  it('lists a find of one collector only once the other has read the same part', () => {
    const one = item({});
    const r = crossCheckQual([qf('qualA', one, 'Azir is way too strong right now', 'c1')], [], catalog, { final: (f) => f.chunk === 'c0' });
    expect(r.notConfirmed).toHaveLength(0);
  });

  it('needs overlapping quotes on a long web page', () => {
    const page = item({ kind: 'page', key: 'url:x.gg/a', text: 'Azir is too strong in low ranks. Unrelated part: Sentinel is fine and nobody should touch it at all.' });
    const meet = crossCheckQual([qf('qualA', page, 'Azir is too strong in low ranks')], [qf('qualB', page, 'Azir is too strong')], catalog);
    expect(meet.feedback).toHaveLength(1);
    const apart = crossCheckQual([qf('qualA', page, 'Azir is too strong in low ranks')], [qf('qualB', page, 'Sentinel is fine and nobody should touch it')], catalog);
    expect(apart.feedback).toHaveLength(0);
    expect(apart.notConfirmed.map((n) => n.detail).join(' ')).toMatch(/another part of this page/);
  });

  it('keeps statistics whose values agree, flags conflicts, lists the rest', () => {
    const r = crossCheckQuant(
      [sf('quantA', { value: 4.45 }), sf('quantA', { subject: 'Riftbeast', subjectKey: 'riftbeast', value: 4.12 }), sf('quantA', { subject: 'Sentinel', subjectKey: 'sentinel', metric: 'top4_rate', value: 55 })],
      [sf('quantB', { value: 4.47, rank: 'unknown', source: item({ kind: 'page', site: 'tactics.tools', url: 'https://tactics.tools/b' }) }), sf('quantB', { subject: 'Riftbeast', subjectKey: 'riftbeast', value: 4.4 })],
      catalog,
    );
    expect(r.stats).toHaveLength(1);
    expect(r.stats[0]).toMatchObject({ subject: 'Azir', value: 4.46, values: { quantA: 4.45, quantB: 4.47 }, matchedBy: 'code' });
    expect(r.stats[0].sources.map((s) => s.site)).toEqual(['metatft.com', 'tactics.tools']);
    expect(r.conflicts).toBe(1);
    const conflict = r.notConfirmed.find((n) => n.why === 'conflict')!;
    expect(conflict.detail).toMatch(/4\.12.*4\.4/);
    expect(conflict.options!.map((o) => o.value)).toEqual([4.12, 4.4]);
    const one = r.notConfirmed.filter((n) => n.why === 'one_agent');
    expect(one).toHaveLength(1);
    expect(one[0].stat).toMatchObject({ subject: 'Sentinel', value: 55, matchedBy: 'designer' });
  });

  it('one source row is one statistic, however each collector named it', () => {
    const row = item({ kind: 'page', site: 'tftsearch.com', key: 'url:tftsearch.com/azir', url: 'https://tftsearch.com/azir', text: 'Azir Blackthorn 18.5 / 4.51 / Top4 49.4% Top 1 14.0% 437 games' });
    const q = '18.5 / 4.51 / Top4 49.4% Top 1 14.0% 437 games';
    const a = [sf('quantA', { source: row, subject: 'Azir Blackthorn', subjectKey: 'azir blackthorn', value: 4.51, quote: q }), sf('quantA', { source: row, subject: 'Azir Blackthorn', subjectKey: 'azir blackthorn', metric: 'top4_rate', value: 49.4, quote: q }), sf('quantA', { source: row, subject: 'Azir Blackthorn', subjectKey: 'azir blackthorn', metric: 'games', value: 437, quote: q })];
    const b = [sf('quantB', { source: row, subject: 'Blackthorn Azir comp', subjectKey: 'blackthorn azir comp', value: 4.51, quote: q }), sf('quantB', { source: row, subject: 'Azir', subjectKey: 'azir', metric: 'top4_rate', value: 49.4, quote: q }), sf('quantB', { source: row, subject: 'Azir (Blackthorn)', subjectKey: 'azir blackthorn', metric: 'games', value: 437, quote: q })];
    const r = crossCheckQuant(a, b, catalog);
    expect(r.stats.map((x) => `${x.metric}:${x.value}:${x.matchedBy}`)).toEqual(['avg_place:4.51:same', 'top4_rate:49.4:same', 'games:437:same']);
    expect(r.stats[0].names).toEqual({ quantA: 'Azir Blackthorn', quantB: 'Blackthorn Azir comp' });
    expect(r.stats[0].subject).toBe('Blackthorn Azir comp');
    expect(r.notConfirmed).toEqual([]);
  });

  it('names code recognises: one name’s units and traits are part of the other’s', () => {
    expect(sameSubject('Azir', 'Azir Blackthorn', catalog)).toBe(true);
    expect(sameSubject('Blackthorn Azir comp', 'Azir (Blackthorn)', catalog)).toBe(true);
    expect(sameSubject('Azir', 'Sentinel', catalog)).toBe(false);
    expect(sameSubject('Top 1 rate', 'top 1 rate', catalog)).toBe(true);
  });

  it('the Referee is asked only about pairs code could not match, and can only join agreeing values', async () => {
    const row = item({ kind: 'page', site: 'x.gg', key: 'url:x.gg/1', url: 'https://x.gg/1' });
    const a = [sf('quantA', { source: row, subject: 'Azir', metric: 'win_rate', value: 14, quote: 'Top 1 14.0%' }), sf('quantA', { source: row, subject: 'Sentinel', subjectKey: 'sentinel', value: 3.9 })];
    const b = [sf('quantB', { source: row, subject: 'Azir', metric: 'other', metricLabel: 'top 1 rate', value: 14.0, quote: 'Top 1 14.0%' }), sf('quantB', { subject: 'Kha\'Zix', subjectKey: 'khazix', value: 3.9 })];
    const cross = crossCheckQuant(a, b, catalog);
    expect(cross.stats).toEqual([]);
    const cands = refereeCandidates(cross.leftA, cross.leftB, catalog);
    // same item + same value (different metric labels); Sentinel 3.9 and Kha'Zix 3.9 share neither item nor a name
    expect(cands).toHaveLength(1);
    expect(cands[0].a.metric).toBe('win_rate');
    const prompt = refereePrompt(cands, '18.5');
    expect(prompt.user).toMatch(/C1\n  A: Azir · win rate 14/);
  });
});

// ───────────────────────── web searches ─────────────────────────

describe('web searches', () => {
  it('asks OpenRouter for an Exa search restricted to the websites', () => {
    expect(searchPlugin(['reddit.com'], 8)).toEqual({ plugins: [{ id: 'web', engine: 'exa', max_results: 8, include_domains: ['reddit.com'] }] });
    expect(searchPlugin(null, 20)).toEqual({ plugins: [{ id: 'web', engine: 'exa', max_results: 10 }] });
    const oc = new OpenAiCompatibleClient({ apiKey: 'k', model: 'openai/gpt-6-luna' });
    const body = oc.buildBody({ role: 'checker', agent: null, system: 's', user: 'azir 18.5', schemaName: 'x', schema: { type: 'object' }, temperature: 0, maxTokens: 10, context: { role: 'checker' }, plain: true, extra: searchPlugin(null, 5) });
    expect(body.response_format).toBeUndefined();
    expect(body.plugins).toEqual([{ id: 'web', engine: 'exa', max_results: 5 }]);
    expect((body.provider as Record<string, unknown> | undefined)?.require_parameters).toBeUndefined();
  });

  it('reads the found pages from the annotations, then from the links the model wrote', () => {
    const ann = readAnnotations([{ type: 'url_citation', url_citation: { url: 'https://metatft.com/u', title: 'Units', content: 'Azir 4.45' } }, { type: 'url_citation', url_citation: { url: 'https://metatft.com/u', title: 'Units', content: 'Riftbeast 4.12' } }]);
    expect(ann).toEqual([{ url: 'https://metatft.com/u', title: 'Units', content: 'Azir 4.45 [...] Riftbeast 4.12' }]);
    expect(linksIn('- [A](https://a.gg/x) and https://b.gg/y.')).toEqual([{ url: 'https://a.gg/x', title: 'A' }, { url: 'https://b.gg/y', title: '' }]);
    const hits = hitsFrom(ann, '- [Units](https://www.metatft.com/u)\n- [Other](https://c.gg/z)');
    expect(hits).toHaveLength(2);
    expect(hits[1]).toEqual({ url: 'https://c.gg/z', title: 'Other', content: '' });
  });

  it('turns Reddit hits into archive items and drops what is outside the window or unchecked', async () => {
    const { archive } = fakeArchive(POSTS, TREES);
    const w = windowOf('2026-10-21', '2026-11-04', 2, NOW);
    const r = await resolveHits(
      [
        { url: 'https://www.reddit.com/r/CompetitiveTFT/comments/p1/azir/c1/', title: 'x', content: '', query: 'q' },
        { url: 'https://www.reddit.com/r/CompetitiveTFT/comments/p5/azir/', title: 'x', content: '', query: 'q' },
        { url: 'https://metatft.com/units', title: 'Units 18.5', content: 'TFT 18.5 unit stats: Azir 4.45 avg placement across all ranks this patch.', query: 'q' },
        { url: 'https://nothing.gg/a', title: 'x', content: '', query: 'q' },
      ],
      archive,
      { window: w, keywords: KEYWORDS, known: new Set() },
    );
    expect(r.items.map((i) => i.key)).toEqual(['reddit:t1_c1', 'url:metatft.com/units']);
    expect(r.items[0]).toMatchObject({ origin: 'web', verified: 'archive', date: '2026-10-24', id: 'W1' });
    expect(r.notes.get('https://www.reddit.com/r/CompetitiveTFT/comments/p5/azir/')).toMatch(/outside the patch window/);
    expect(r.notes.get('https://nothing.gg/a')).toMatch(/no page text/);
  });

  it('turns away pages a search engine cannot read numbers from, and pages that do not name the patch', async () => {
    const w = windowOf('2026-11-17', '2026-12-01', 2, NOW);
    // what MetaTFT serves without JavaScript (checked 10 Dec), and its current-patch view
    const metatft = { url: 'https://www.metatft.com/units', title: 'MetaTFT - Discover the TFT Meta with stats and data', content: 'MetaTFT - Discover the TFT Meta with stats and data. You need to enable JavaScript to run this app.', query: 'q' };
    const current = { url: 'https://www.metatft.com/comps', title: 'TFT Comps', content: 'Ranked 19.1c · Last 3 Days · Platinum+ · Rakan S 2.12 41.7% 54,896', query: 'q' };
    const report = { url: 'https://tft.example/patch-18-7-recap', title: 'Patch 18.7 recap', content: 'Patch 18.7 recap: Azir finished at a 4.31 average placement in Emerald+.', query: 'q' };
    const r = await resolveHits([metatft, current, report], null, { window: w, keywords: KEYWORDS, known: new Set(), patch: '18.7' });
    expect(needsJavaScript(metatft.content)).toBe(true);
    expect(r.items.map((i) => i.key)).toEqual(['url:tft.example/patch-18-7-recap']);
    expect(r.notes.get(metatft.url)).toMatch(/only after its JavaScript runs/);
    expect(r.notes.get(current.url)).toMatch(/does not name patch 18.7/);
  });

  it('builds the query plan and where each query may search', () => {
    expect(fallbackQueries(settings(), 'qual', 2)).toEqual([{ query: 'Azir TFT patch 18.5 reddit', reddit: true }, { query: 'Riftbeast TFT patch 18.5 reddit', reddit: true }]);
    expect(sitesFor(settings({ sitesOnly: false }), true)).toEqual(['reddit.com']);
    expect(sitesFor(settings({ sitesOnly: false }), false)).toBeNull();
    expect(sitesFor(settings({ sitesOnly: true, sites: ['reddit.com', 'metatft.com'] }), false)).toEqual(['reddit.com', 'metatft.com']);
    expect(sitesFor(settings({ sitesOnly: true, sites: ['metatft.com'] }), true)).toEqual(['metatft.com']);
  });
});

// ───────────────────────── whole runs ─────────────────────────

const ruleClients = () => {
  const a = new RuleBasedCollectClient('A');
  const b = new RuleBasedCollectClient('B');
  return { quantA: a, quantB: b, qualA: a, qualB: b };
};

describe('a collection', () => {
  it('crawler + agents: only what both collectors of a pair found is kept', async () => {
    const { archive } = fakeArchive(POSTS, TREES);
    const events: string[] = [];
    const run = await runCollection(settings(), { archive, clients: ruleClients(), catalog, now: () => NOW, onEvent: (e) => events.push(`${e.who}:${e.state}`) });
    expect(run.window).toMatchObject({ from: '2026-10-23', to: '2026-11-04' });
    expect(run.crawl!.items.length).toBeGreaterThan(5);
    expect(run.feedback.length).toBeGreaterThan(0);
    for (const f of run.feedback) expect(f.by).toEqual(['qualA', 'qualB']);
    // every kept text is a real item's text
    const texts = new Set(run.crawl!.items.map((i) => i.text));
    for (const f of run.feedback) expect(texts.has(f.text)).toBe(true);
    expect(run.feedback[0].id).toBe(run.feedback[0].key);
    // the stats post: both read 4.12 / 61.4 from "Riftbeast 7 has a 4.12 average placement and a 61.4% top 4 rate"
    expect(run.stats.map((s) => `${s.subject}:${s.metric}:${s.value}`)).toEqual(expect.arrayContaining(['Riftbeast:avg_place:4.12']));
    expect(run.pairs.qual!.confirmed).toBe(run.feedback.length);
    expect(events).toContain('crawler:done');
    expect(events).toContain('qual:done');
    expect(run.usage.archiveRequests).toBeGreaterThan(0);
  });

  it('crawler only: the keyword posts and comments themselves, no model', async () => {
    const { archive } = fakeArchive(POSTS, TREES);
    const run = await runCollection(settings({ mode: 'crawler' }), { archive, clients: {}, catalog, now: () => NOW });
    expect(Object.keys(run.agents)).toEqual([]);
    expect(run.stats).toEqual([]);
    expect(run.feedback.every((f) => f.by[0] === 'crawler')).toBe(true);
    expect(run.feedback.map((f) => f.key)).toEqual(expect.arrayContaining(['reddit:t3_p1', 'reddit:t1_d3']));
    expect(run.feedback.find((f) => f.key === 'reddit:t1_d2')).toBeUndefined();
  });

  it('agents only: each collector cites what its own searches found', async () => {
    const { archive } = fakeArchive(POSTS, TREES);
    const page = { url: 'https://www.metatft.com/units', title: 'TFT 18.5 unit stats', content: 'Patch 18.5 data. Azir has a 4.45 average placement in all ranks. Riftbeast has a 4.12 average placement.' };
    const thread = { url: 'https://www.reddit.com/r/CompetitiveTFT/comments/p1/azir/', title: 'Azir feels oppressive', content: '' };
    const searching = (v: 'A' | 'B'): CollectClient => {
      const rb = new RuleBasedCollectClient(v);
      return { name: 'test', model: `search-${v}`, complete: async (r) => rb.answer(r), search: async () => ({ hits: [page, thread], text: '', usage: { input: 10, output: 10, cost: 0.002 } }) };
    };
    const a = searching('A');
    const b = searching('B');
    const run = await runCollection(settings({ mode: 'agents', searches: 2 }), { archive, clients: { quantA: a, quantB: b, qualA: a, qualB: b }, catalog, now: () => NOW });
    expect(run.crawl).toBeNull();
    // statistics: web searches; the Reddit thread a search found came from the archive with its comments
    expect(run.agents.quantA!.searches.every((x) => !x.via && x.hits.some((h) => h.kept))).toBe(true);
    expect(run.agents.quantA!.web.map((i) => i.key)).toEqual(expect.arrayContaining(['reddit:t3_p1', 'reddit:t1_c1', 'url:metatft.com/units']));
    expect(run.stats.map((s) => s.subject)).toEqual(expect.arrayContaining(['Azir', 'Riftbeast']));
    // feedback: Reddit-only queries run on the archive (the web search engine returns no Reddit pages)
    const qual = run.agents.qualA!;
    expect(qual.queries).toHaveLength(2);
    expect(qual.searches.map((x) => x.via)).toEqual(['archive', 'archive']);
    expect(qual.searches[0]).toMatchObject({ query: 'Azir patch 18.5 reddit', usage: { cost: 0 } });
    expect(qual.searches[0].hits.map((h) => h.url)).toEqual(['https://www.reddit.com/r/CompetitiveTFT/comments/p1/']);
    expect(qual.searches[0].comments).toBeGreaterThan(0);
    expect(qual.web.map((i) => i.key)).toEqual(expect.arrayContaining(['reddit:t3_p1', 'reddit:t1_c1', 'reddit:t3_q1', 'reddit:t1_e1']));
    expect(qual.web.every((i) => i.origin === 'web' && i.verified === 'archive' && i.inWindow)).toBe(true);
    expect(run.feedback.some((f) => f.key === 'reddit:t1_c1')).toBe(true);
    // only the web searches cost anything: 2 per statistics collector
    expect(run.usage.searches).toBe(8);
    expect(run.agents.quantA!.usage.cost).toBeGreaterThan(0);
  });

  it('a Reddit search matches names and opinion words, not dates or the word Reddit', async () => {
    const { archive, calls } = fakeArchive(POSTS, TREES);
    const w = windowOf('2026-10-21', '2026-11-04', 2, NOW);
    expect(queryTerms('r/CompetitiveTFT patch 18.5 Elder Dragon Azir too strong opinions October 2026', KEYWORDS, catalog)).toEqual({ names: ['Azir', 'Elder Dragon'], words: [] });
    expect(queryTerms('Kha’Zix assassins frustrating', KEYWORDS, catalog).names).toEqual(["Kha'Zix"]);
    const r = await searchRedditArchive(archive, 'Riftbeast too strong reddit', { subreddits: ['CompetitiveTFT', 'TeamfightTactics'], window: w, keywords: KEYWORDS, catalog });
    // posts that name Riftbeast, in the window; the threads of the best ones with their comments
    expect(r.hits.map((h) => h.site)).toEqual(expect.arrayContaining(['r/CompetitiveTFT', 'r/TeamfightTactics']));
    expect(r.items.filter((i) => i.kind === 'post').map((i) => i.key).sort()).toEqual(['reddit:t3_p4', 'reddit:t3_q1']);
    expect(r.items.some((i) => i.key === 'reddit:t1_e1')).toBe(true);
    // the listing is read once, then shared by every search in the run
    const listings = calls.filter((c) => c.includes('posts/search')).length;
    await searchRedditArchive(archive, 'Azir nerf', { subreddits: ['CompetitiveTFT', 'TeamfightTactics'], window: w, keywords: KEYWORDS, catalog });
    expect(calls.filter((c) => c.includes('posts/search')).length).toBe(listings);
  });

  it('a subreddit the archive is too busy to list is left out of a Reddit search, not the whole search', async () => {
    const w = windowOf('2026-10-21', '2026-11-04', 2, NOW);
    const busy = fakeArchive(POSTS, TREES, { failIf: (u) => u.searchParams.get('subreddit') === 'CompetitiveTFT' });
    const r = await searchRedditArchive(busy.archive, 'Riftbeast too strong', { subreddits: ['CompetitiveTFT', 'TeamfightTactics'], window: w, keywords: KEYWORDS, catalog });
    expect(r.missed).toEqual(['CompetitiveTFT']);
    expect(r.items.filter((i) => i.kind === 'post').map((i) => i.key)).toEqual(['reddit:t3_q1']);
    const down = fakeArchive(POSTS, TREES, { failIf: (u) => u.pathname.endsWith('/posts/search') });
    await expect(searchRedditArchive(down.archive, 'Riftbeast', { subreddits: ['CompetitiveTFT', 'TeamfightTactics'], window: w, keywords: KEYWORDS, catalog })).rejects.toThrow(/did not answer/);
  });

  it('a Reddit search the archive did not answer runs again after the others', async () => {
    // the first listing (r/CompetitiveTFT) gets 8 "slow down" answers in a row, every try: the first searches go on
    // with r/TeamfightTactics, then run again after the others, when the archive answers
    const { archive } = fakeArchive(POSTS, TREES, { failFirst: 8 });
    const a = new RuleBasedCollectClient('A');
    const run = await runCollection(settings({ mode: 'agents', searches: 2 }), { archive, clients: { qualA: a, qualB: a }, catalog, now: () => NOW });
    const first = run.agents.qualA!.searches[0];
    expect(first).toMatchObject({ via: 'archive', retried: true });
    expect(first.error).toBeUndefined();
    expect(first.missed).toBeUndefined();
    expect(first.hits.map((h) => h.site)).toContain('r/CompetitiveTFT');
    expect(run.feedback.length).toBeGreaterThan(0);
    // an archive that never answers: the search says so, and the collector carries on
    const down = fakeArchive(POSTS, TREES, { failIf: (u) => u.pathname.endsWith('/posts/search') });
    const run2 = await runCollection(settings({ mode: 'agents', searches: 1 }), { archive: down.archive, clients: { qualA: a, qualB: a }, catalog, now: () => NOW });
    expect(run2.agents.qualA!.searches[0]).toMatchObject({ retried: true, error: expect.stringMatching(/did not answer/) });
    expect(run2.agents.qualA!.failed).toBeUndefined();
  });

  it('a statistics collector gets one Reddit search: the rest go to the web', () => {
    const plan = { queries: [{ query: 'Riftbeast too strong stats', reddit: true }, { query: 'Elder Dragon nerf stats', reddit: true }, { query: 'TFT 18.7 Azir average placement', reddit: false }] };
    expect(planProblems(plan, 5, true)[0]).toMatch(/at most one search a Reddit search/);
    expect(planProblems(plan, 5, false)).toEqual([]);
    expect(settlePlan(readPlan(plan, 5), true, '18.7')).toEqual([
      { query: 'Riftbeast too strong stats', reddit: true },
      { query: 'TFT 18.7 Elder Dragon nerf stats', reddit: false },
      { query: 'TFT 18.7 Azir average placement', reddit: false },
    ]);
  });

  it('a pair with a failed collector confirms nothing', async () => {
    const { archive } = fakeArchive(POSTS, TREES);
    const broken: CollectClient = { name: 'x', model: 'x', complete: async () => ({ text: 'not json', usage: { input: 0, output: 0, cost: 0 } }), search: async () => ({ hits: [], text: '', usage: { input: 0, output: 0, cost: 0 } }) };
    const c = ruleClients();
    const run = await runCollection(settings(), { archive, clients: { ...c, qualB: broken }, catalog, now: () => NOW });
    expect(run.agents.qualB!.failed).toMatch(/could be used/);
    expect(run.agents.qualB!.checks.some((x) => /could not be read twice/.test(x.text))).toBe(true);
    expect(run.feedback).toEqual([]);
    expect(run.notConfirmed.some((n) => n.pair === 'qual' && n.why === 'one_agent' && n.feedback)).toBe(true);
  });

  it('hands results on as they come: crawler items first, then each pair’s cross-check after every part', async () => {
    const { archive } = fakeArchive(POSTS, TREES);
    const log: string[] = [];
    const run = await runCollection(settings(), { archive, clients: ruleClients(), referee: new RuleBasedCollectClient('A'), catalog, now: () => NOW, chunkSize: 3, onDelta: (d) => log.push(d.type === 'pair' ? `pair:${d.pair}:${d.done ? 'done' : 'part'}` : d.type) });
    expect(log[0]).toBe('crawl');
    expect(log).toContain('crawlReport');
    expect(log.indexOf('crawl')).toBeLessThan(log.indexOf('pair:qual:part'));
    expect(log.filter((x) => x === 'pair:qual:part').length).toBeGreaterThan(2);
    expect(log[log.length - 1]).toBe('pair:qual:done');
    expect(log).toContain('pair:quant:done');
    // several parts read, and only what both collectors found is kept
    expect(run.agents.qualA!.chunks).toBe(Math.ceil(run.crawl!.items.length / 3));
    expect(run.agents.qualA!.chunks).toBeGreaterThan(2);
    for (const f of run.feedback) expect(f.by).toEqual(['qualA', 'qualB']);
    expect(run.referee).toBeNull();
  });

  it('refuses to run agents without any client, and crawler only without subreddits', async () => {
    const { archive } = fakeArchive(POSTS, TREES);
    await expect(runCollection(settings(), { archive, clients: {}, catalog, now: () => NOW })).rejects.toThrow(/OpenRouter key/);
    await expect(runCollection(settings({ mode: 'crawler', subreddits: [] }), { archive, clients: {}, catalog, now: () => NOW })).rejects.toThrow(/subreddit/);
  });
});

// ───────────────────────── hand-off and settings ─────────────────────────

describe('hand-off to the analysts', () => {
  it('kept feedback becomes posts and kept statistics a table the agents read', async () => {
    const { archive } = fakeArchive(POSTS, TREES);
    const run = await runCollection(settings(), { archive, clients: ruleClients(), catalog, now: () => NOW });
    const posts = feedbackPosts(run.feedback);
    expect(posts[0]).toMatchObject({ id: run.feedback[0].key, source: run.feedback[0].site });
    const csv = statsCsv(run.stats);
    expect(csv.split('\n')[0]).toBe('subject,metric,value,rank_band,patch,source,checked_by,sample');
    const pools = buildPools({ posts, tables: [{ name: 'web-stats 18.5.csv', text: csv }] }, baselineData());
    expect(pools.posts.length).toBeGreaterThan(0);
    expect(pools.stats.some((s) => s.kind === 'row' && /Riftbeast/.test(s.text))).toBe(true);
    const comment = pools.posts.find((p) => p.thread);
    if (comment) expect(qualPrompt(pools).user).toMatch(/comment in the thread/);
  });

  it('reads settings safely', () => {
    const s = readSettings({ patch: 'patch 18.6', keywords: [' Azir ', 'Azir', ''], subreddits: ['r/CompetitiveTFT', '!!'], sites: ['https://www.MetaTFT.com/units', 'bad'], searches: 99, skipDays: -3, mode: 'weird', agents: { quantA: { model: 'not a model', reasoning: 'ultra' } } });
    expect(s).toMatchObject({ patch: '18.6', start: '2026-11-04', end: '2026-11-17', keywords: ['Azir'], subreddits: ['CompetitiveTFT'], sites: ['metatft.com'], searches: 5, skipDays: 0, mode: 'crawler+agents' });
    expect(s.agents.quantA).toEqual({ model: 'openai/gpt-6-luna', reasoning: 'low' });
    expect(s).toMatchObject({ refereeOn: true, referee: { model: 'openai/gpt-6-luna', reasoning: 'low' } });
    expect(readSettings({ refereeOn: false, referee: { model: 'qwen/qwen4-35b-a3b', reasoning: 'none' } })).toMatchObject({ refereeOn: false, referee: { model: 'qwen/qwen4-35b-a3b', reasoning: 'none' } });
    expect(defaultSettings().agents.qualB.model).toBe('anthropic/claude-haiku-5.5');
  });
});

// ───────────────────────── the page: search, live updates, picks ─────────────────────────

describe('the Collect evidence page', () => {
  it('searches words in any order, all of them, and marks each', () => {
    expect(searchTerms('Azir  "elder dragon" azir')).toEqual(['azir', 'elder dragon']);
    expect(matchesAll('Elder Dragon counts as three; Azir is fine', searchTerms('azir "elder dragon"'))).toBe(true);
    expect(matchesAll('Azir is fine', searchTerms('azir sentinel'))).toBe(false);
    // a straight apostrophe finds a curly one, and the other way round
    expect(matchesAll('Kha’Zix one shots my backline', ["kha'zix"])).toBe(true);
    expect(hitRanges('Azir Blackthorn: azir', ['azir', 'azir blackthorn'])).toEqual([[0, 15], [17, 21]]);
    const long = `${'Filler words about nothing in particular. '.repeat(8)}Then Sentinel goes into every comp. ${'More filler at the end. '.repeat(8)}`;
    const cut = snippet(long, ['sentinel'], 120);
    expect(cut).toMatch(/^… .*Sentinel goes into every comp.* …$/);
    expect(cut.length).toBeLessThan(130);
    expect(snippet('short text', ['x'])).toBe('short text');
    const html = renderToStaticMarkup(createElement(Highlight, { text: 'Azir is strong, AZIR!', terms: ['azir'] }));
    expect(html).toBe('<mark class="t1c-hl">Azir</mark> is strong, <mark class="t1c-hl">AZIR</mark>!');
  });

  it('the updates during a run add up to the finished collection', async () => {
    const { archive } = fakeArchive(POSTS, TREES);
    const deltas: CollectDelta[] = [];
    const s = settings();
    const run = await runCollection(s, { archive, clients: ruleClients(), catalog, now: () => NOW, chunkSize: 3, onDelta: (d) => deltas.push(d) });
    const live = deltas.reduce(applyDelta, startView(s, 'browser', 'agents', NOW));
    const done = toCollectionView(run, { where: 'browser', origin: 'test', file: null });
    expect(live.state).toBe('running');
    expect(done.state).toBeUndefined();
    expect(live.crawlItems.map((i) => i.key)).toEqual(done.crawlItems.map((i) => i.key));
    expect(live.feedback.map((f) => f.id)).toEqual(done.feedback.map((f) => f.id));
    expect(live.stats.map((x) => x.id)).toEqual(done.stats.map((x) => x.id));
    expect(live.notConfirmed.map((n) => n.id).sort()).toEqual(done.notConfirmed.map((n) => n.id).sort());
    expect(live.crawl!.items).toBe(done.crawl!.items);
    // the page keeps no prompts or answers
    expect(JSON.stringify(done)).not.toMatch(/"system":|"user":/);
  });

  it('the evidence: confirmed, minus what the designer removed, plus what they added', async () => {
    const { archive } = fakeArchive(POSTS, TREES);
    const run = await runCollection(settings(), { archive, clients: ruleClients(), catalog, now: () => NOW });
    const view = toCollectionView(run, { where: 'browser', origin: 'test', file: null });
    expect(view.feedback.length).toBeGreaterThan(3);
    // what one collector found: the last confirmed item, as if the other had missed it
    const lone = view.feedback[view.feedback.length - 1];
    const one: NotConfirmed = { id: `nc:qualA:${lone.key}`, pair: 'qual', why: 'one_agent', by: ['qualA'], text: lone.text, detail: '', url: lone.url, site: lone.site, date: lone.date, feedback: { ...lone, by: ['qualA'] } };
    const c = { ...view, feedback: view.feedback.slice(0, -1), notConfirmed: [one], crawlItems: [...view.crawlItems, item({ id: 'R99', key: 'reddit:t1_zz', text: 'Sentinel is fine.', title: 'Sentinel thread' })] };
    const base = evidenceOf(c, { removed: [], added: [], choice: {} }, catalog);
    expect(base.feedback.map((f) => f.id)).toEqual(c.feedback.map((f) => f.id));
    const removed = c.feedback[0].id;
    const picked = evidenceOf(c, { removed: [removed], added: [one.id, crawlAddId('reddit:t1_zz'), crawlAddId(c.feedback[1].key)], choice: {} }, catalog);
    expect(picked.feedback.some((f) => f.id === removed)).toBe(false);
    expect(picked.feedback.find((f) => f.key === lone.key)).toMatchObject({ added: true, by: ['qualA', 'designer'] });
    expect(picked.feedback.find((f) => f.key === 'reddit:t1_zz')).toMatchObject({ added: true, by: ['crawler', 'designer'], text: 'Sentinel is fine.' });
    // a confirmed item added again is still there once
    expect(picked.feedback.filter((f) => f.key === c.feedback[1].key)).toHaveLength(1);
    expect(picked.feedback).toHaveLength(base.feedback.length - 1 + 2);
    // where the values differ, the designer's choice is what goes on
    const options = [statFrom([sf('quantA', { value: 4.12, subject: 'Riftbeast', subjectKey: 'riftbeast', quote: 'Riftbeast 4.12' })], catalog, 'designer'), statFrom([sf('quantB', { value: 4.4, subject: 'Riftbeast', subjectKey: 'riftbeast', quote: 'Riftbeast 4.4' })], catalog, 'designer')];
    const conflict: NotConfirmed = { id: 'nc:conflict:x', pair: 'quant', why: 'conflict', by: ['quantA', 'quantB'], text: 'Riftbeast', detail: '', url: null, site: null, date: null, options };
    const withConflict = { ...c, notConfirmed: [conflict] };
    const chosen = (choice: Record<string, 'quantA' | 'quantB'>) => evidenceOf(withConflict, { removed: [], added: ['nc:conflict:x'], choice }, catalog).stats.filter((x) => x.added);
    expect(chosen({ 'nc:conflict:x': 'quantB' })).toMatchObject([{ value: 4.4, matchedBy: 'designer', added: true }]);
    expect(chosen({})).toMatchObject([{ value: 4.12 }]);
    expect(chosenOption(conflict, {})!.value).toBe(4.12);
    expect(statsCsv([{ ...options[1], matchedBy: 'designer' }])).toMatch(/one collector, added by the designer/);
  });

  it('upgrades a collection saved by an older build, and ends a run the page was closed during', () => {
    const old = { collection: { feedback: [], stats: [], notConfirmed: [], crawl: null, state: 'running' }, collectSettings: defaultSettings() };
    const st = migrateProject(old) as unknown as { collection: Record<string, unknown> };
    expect(st.collection).toMatchObject({ crawlItems: [], referee: null, state: 'stopped' });
  });

  it('renders the page: settings in one line, the progress strip, the evidence bar and the tabs', async () => {
    const { archive } = fakeArchive(POSTS, TREES);
    const run = await runCollection(settings(), { archive, clients: ruleClients(), referee: new RuleBasedCollectClient('A'), catalog, now: () => NOW });
    // the server render reads the store's first state: put the collection there
    Object.assign(useProject.getInitialState(), { collection: toCollectionView(run, { where: 'browser', origin: 'test', file: null }), collectRemoved: [], collectAdded: [], collectChoice: {} });
    const html = renderToStaticMarkup(createElement(Collect));
    expect(html).toMatch(/Collect again/);
    expect(html).toMatch(/both found/);
    expect(html).toMatch(/Evidence for the analysis agents/);
    for (const tab of ['Feedback', 'Statistics', 'Crawler', 'Not confirmed', 'Removed']) expect(html).toContain(`>${tab}<`);
    Object.assign(useProject.getInitialState(), { collection: null });
    const empty = renderToStaticMarkup(createElement(Collect));
    expect(empty).toMatch(/Only what both find/);
    expect(empty).toMatch(/Collect evidence from Reddit and the web/);
  });
});
