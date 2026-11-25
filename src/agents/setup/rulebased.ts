/*
 * Core Task 2 · the rule-based Persona Creator (no model).
 *
 * It answers in the same shape as the live agent (SetupAnswer), so its answers go through the same checks and the same
 * conversion. Used as the test agent (BB_TEST_AGENTS, the tests), offline (the static build has no server) and by
 * Task 3 when Task 2 was never opened. Still issue-specific: each community's concern follows the issue's statistics
 * at that community's rank bands (lower placement = stronger), and its evidence comes only from the pool.
 */
import { baselineData } from '../../data';
import type { GameData } from '../../sim/types';
import type { Community } from '../analysis';
import {
  buildContext,
  checkAnswer,
  communityId,
  readableChecks,
  toCommunities,
  type AnswerCommunity,
  type Archetype,
  type Direction,
  type SetupAnswer,
  type SetupCheck,
  type SetupClient,
  type SetupContext,
  type SetupInput,
  type SetupRequest,
  type Stake,
} from './assistant';
import { BANDS, scopeFit, type Mode, type PoolItem, type RankBand } from './evidence';

interface Spec {
  archetype: Archetype;
  name: (main: string) => string;
  rep: (main: string) => string;
  who: (main: string) => string;
  rankBands: RankBand[];
  modes: Mode[];
  /** posts this community claims first, by their words */
  cue?: RegExp;
  temperament: string;
}

const SPECS: Spec[] = [
  {
    archetype: 'competitive',
    name: () => 'Competitive / high-rank',
    rep: () => 'Competitive rep',
    who: () => 'Diamond and Master+ ranked players who play to place.',
    rankBands: ['Diamond', 'Master+'],
    modes: ['Ranked'],
    temperament: 'Analytical, cites statistics, tolerant of bigger changes',
  },
  {
    archetype: 'casual',
    name: () => 'Casual / solo players',
    rep: () => 'Casual rep',
    who: () => 'Iron–Emerald ranked and Normal-mode players who play for fun.',
    rankBands: ['Iron–Gold', 'Plat–Emerald'],
    modes: ['Normal', 'Ranked'],
    temperament: 'Experience-focused, sensitive to frustration',
  },
  {
    archetype: 'friends',
    name: () => 'Friend groups (Double Up)',
    rep: () => 'Double Up rep',
    who: () => 'Players queuing together in Double Up who combine and support each other’s boards.',
    rankBands: [],
    modes: ['Double Up'],
    temperament: 'Cooperative, values shared fun over individual power',
  },
  {
    archetype: 'beginners',
    name: () => 'Beginners',
    rep: () => 'Beginner rep',
    who: () => 'New players who learn the game by copying guide comps.',
    rankBands: ['Iron–Gold'],
    modes: [],
    cue: /beginner|new player|guide|tooltip|first week|learn/i,
    temperament: 'Cautious, prefers small changes',
  },
  {
    archetype: 'comp_players',
    name: (m) => `${m} enjoyers`,
    rep: (m) => `${m} rep`,
    who: (m) => `Players who like ${m} and play it often.`,
    rankBands: [],
    modes: [],
    cue: /fantasy|\bcool\b|\bi (love|enjoy) |\bmain\b|favou?rite/i,
    temperament: 'Defensive of the comp, open to number tweaks',
  },
];

const CUT = /nerf|too (strong|high|much|easily|universal|oppressive)|oppressive|problem|unkillable|stomp|shred|outscale|snowball|pointless|quit|less fun|barely changed|every lobby|forced|two viable/i;
const KEEP = /\bfine\b|do not nerf|don't nerf|not overpowered|if you nerf|do not confuse/i;
const GUIDE = /guide|copy/i;

const joinList = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
const f2 = (x: number) => x.toFixed(2);

/** Where a community plays, in two or three words: "at Diamond+", "below Diamond", "in Double Up", "overall". */
export function whereShort(bands: RankBand[], modes: Mode[]): string {
  const at = BANDS.map((b, i) => (bands.includes(b) ? i : -1)).filter((i) => i >= 0);
  if (!at.length) return modes.length === 1 ? `in ${modes[0]}` : 'overall';
  const lo = at[0];
  const hi = at[at.length - 1];
  if (hi - lo + 1 !== at.length || at.length === BANDS.length) return at.length === BANDS.length ? 'overall' : `at ${at.map((i) => BANDS[i]).join(', ')}`;
  if (at.length === 1) return `at ${BANDS[lo]}`;
  if (hi === BANDS.length - 1) return `at ${BANDS[lo].split('–')[0]}+`;
  if (lo === 0) return `below ${BANDS[hi + 1].split('–')[0]}`;
  return `at ${BANDS[lo].split('–')[0]}–${BANDS[hi].split('–').pop()}`;
}

/** The rule-based answer for a context: one community per archetype, concerns from the statistics at its ranks. */
export function ruleAnswer(ctx: SetupContext): SetupAnswer {
  const posts = ctx.pool.items.filter((x) => x.kind === 'feedback');
  const stats = ctx.pool.items.filter((x) => x.kind === 'stat');
  const main = ctx.about.find((e) => e.id === ctx.issue.affected[0]) ?? ctx.about[0] ?? ctx.pool.entities.find((e) => e.direct);
  const M = main?.name ?? 'this composition';
  const unitRow = stats.find((s) => s.rank === 'all' && main && s.mentions.includes(main.id));
  const claimed = new Set<string>();
  // the communities with a cue claim their posts first
  const order = [...SPECS].sort((a, b) => Number(!!b.cue) - Number(!!a.cue));
  const drafts = new Map<Archetype, { spec: Spec; posts: PoolItem[]; rows: PoolItem[] }>();
  for (const spec of order) {
    const scope = { rankBands: spec.rankBands, modes: spec.modes };
    const mine = posts.filter((p) => (spec.cue ? spec.cue.test(p.text) && scopeFit(p, scope).fit !== 'no' : !claimed.has(p.id) && scopeFit(p, scope).fit === 'yes'));
    if (spec.cue) mine.forEach((p) => claimed.add(p.id));
    const rows = spec.rankBands.length ? stats.filter((s) => spec.rankBands.includes(s.rank as RankBand)) : [];
    drafts.set(spec.archetype, { spec, posts: mine.slice(0, 3), rows });
  }
  const used = new Set<string>();
  const suggested = ctx.issue.suggestedCommunities ?? [];
  const communities: AnswerCommunity[] = SPECS.map((spec) => {
    const d = drafts.get(spec.archetype)!;
    const id = communityId({ archetype: spec.archetype, name: spec.name(M) }, ctx, used);
    // the issue's main composition at this community's ranks (games-weighted)
    const rows = d.rows;
    const games = rows.reduce((a, r) => a + (r.games ?? 1), 0);
    const place = rows.length ? rows.reduce((a, r) => a + (r.place ?? 4.5) * (r.games ?? 1), 0) / games : null;
    // the main composition's rows at these ranks, for the words (the direction uses every row above)
    const mainComp = rows.length ? rows[0].text.split(' at ')[0] : null;
    const shownRows = rows.filter((r) => r.text.startsWith(`${mainComp} at `)).slice(0, 2);
    const range = shownRows.length ? (shownRows.length > 1 ? `${f2(Math.min(...shownRows.map((r) => r.place!)))}–${f2(Math.max(...shownRows.map((r) => r.place!)))}` : f2(shownRows[0].place!)) : '';
    const placeText = shownRows.length ? ` (${mainComp}: average placement ${range} there; 4.5 = neutral)` : '';
    const where = spec.rankBands.length ? `at ${joinList(spec.rankBands)}` : spec.modes.includes('Double Up') ? 'in Double Up' : 'in their games';
    const cutVotes = d.posts.filter((p) => CUT.test(p.text)).reduce((a, p) => a + Math.log(2 + (p.upvotes ?? 0)), 0);
    const keepVotes = d.posts.filter((p) => KEEP.test(p.text)).reduce((a, p) => a + Math.log(2 + (p.upvotes ?? 0)), 0);
    const at = whereShort(spec.rankBands, spec.modes);
    let direction: Direction;
    let text: string;
    let headline: string;
    if (spec.archetype === 'comp_players') {
      direction = 'keep';
      text = `Keep what makes ${M} fun to play: cut its numbers only a little, if at all.`;
      headline = `Keep ${M} fun to play`;
    } else if (spec.archetype === 'beginners' && d.posts.some((p) => GUIDE.test(p.text))) {
      direction = 'keep';
      text = `Keep ${M} playable for players who copy it from guides: cut it only a little.`;
      headline = `Keep ${M} playable from guides`;
    } else if (place != null) {
      direction = place >= 4.3 ? 'keep' : 'cut';
      text =
        place >= 4.3
          ? `Keep ${M} as it is ${where}${placeText}: it is balanced there, and every change hits all ranks.`
          : place <= 4.15
            ? `${M} is too strong ${where}${placeText}; it needs a cut.`
            : `${M} is a little too strong ${where}${placeText}; a small cut is enough.`;
      headline = place >= 4.3 ? `${M} is balanced ${at}` : place <= 4.15 ? `${M} too strong ${at}` : `${M} slightly too strong ${at}`;
    } else if (cutVotes || keepVotes) {
      direction = keepVotes > cutVotes ? 'keep' : 'cut';
      text = direction === 'keep' ? `Keep ${M} as it is ${where}: these players do not see it as a problem.` : `${M} is too strong ${where}; it needs a cut.`;
      headline = direction === 'keep' ? `${M} is no problem ${at}` : `${M} too strong ${at}`;
    } else {
      const strong = unitRow?.place != null && unitRow.place <= 4.15;
      direction = strong ? 'cut' : 'keep';
      text = strong ? `${M} is too strong ${where} (average placement ${unitRow!.place!.toFixed(1)} over all ranks); it needs a cut.` : `Keep ${M} close to as it is ${where}: nothing shows it as a problem for these players.`;
      headline = strong ? `${M} too strong ${at}` : `${M} is no problem ${at}`;
    }
    // evidence: the posts, then the main composition's rows at its ranks (or the unit's row over all ranks)
    const ev: { item: PoolItem; why: string }[] = [
      ...d.posts.map((p) => ({ item: p, why: `A ${[p.rank, p.mode].filter((x) => x !== 'unknown').join(' ') || 'player'} post about ${M}.` })),
      ...shownRows.map((r) => ({ item: r, why: `How ${mainComp} does at ${r.rank}.` })),
      ...(!shownRows.length && unitRow && spec.archetype !== 'friends' ? [{ item: unitRow, why: `${M} over all ranks.` }] : []),
    ].slice(0, 5);
    // a cut rests on posts or on rows that show the composition strong; a keep on rows or on posts that do not ask for a cut
    const cites = ev
      .filter(({ item }) => (direction === 'cut' ? (item.kind === 'stat' ? (item.place ?? 4.5) < 4.4 : CUT.test(item.text)) : item.kind === 'stat' || !CUT.test(item.text) || spec.archetype === 'comp_players' || spec.archetype === 'beginners'))
      .slice(0, 2)
      .map(({ item }) => item.id);
    const hasEvidence = d.posts.length > 0 || shownRows.length > 0;
    const isSuggested = suggested.length ? suggested.includes(id) : hasEvidence;
    const stake: Stake = isSuggested && (d.posts.length >= 2 || (place != null && place <= 4.15)) ? 'high' : isSuggested ? 'medium' : 'low';
    return {
      archetype: spec.archetype,
      name: spec.name(M),
      who: `${spec.who(M)}${shownRows.length ? ` ${mainComp} averages ${range} at their ranks (4.5 = neutral, lower = stronger).` : ''}`,
      rankBands: spec.rankBands,
      modes: spec.modes,
      included: isSuggested,
      includeWhy: isSuggested
        ? `${suggested.length ? 'Task 1 suggested it' : 'Evidence about this issue comes from these players'}${hasEvidence ? '' : ', though no post or row about this issue comes from them'}.`
        : suggested.length
          ? 'Task 1 did not suggest it for this issue.'
          : 'No post or statistics row about this issue comes from these players.',
      stake,
      stakeWhy: `${d.posts.length} post${d.posts.length === 1 ? '' : 's'} and ${shownRows.length} statistics row${shownRows.length === 1 ? '' : 's'} about this issue come from these players.`,
      concerns: [
        {
          text,
          headline: headline.trim(),
          about: main && ctx.about.some((e) => e.id === main.id) ? [main.id] : [],
          direction,
          support: cites.length ? 'evidence' : 'inferred',
          evidence: cites,
          basis: cites.length ? 'Rests on the posts and rank-band statistics listed for this community.' : `No post or row about this issue speaks for ${spec.name(M)}; this follows from who they are.`,
        },
      ],
      evidence: ev.map(({ item, why }) => ({ id: item.id, why })),
      representatives: [{ name: spec.rep(M), need: `${direction === 'cut' ? 'A cut to' : 'Keeping'} ${M} ${where}` }],
      temperament: spec.temperament,
    };
  });
  // a negotiation needs two sides: include the ones with the most evidence when fewer than two are in
  const included = communities.filter((c) => c.included).length;
  if (included < 2)
    [...communities]
      .filter((c) => !c.included)
      .sort((a, b) => b.evidence.length - a.evidence.length)
      .slice(0, 2 - included)
      .forEach((c) => {
        c.included = true;
        c.includeWhy = 'Included so that the negotiation has two sides.';
      });
  const none = communities.filter((c) => c.included && !c.evidence.length).map((c) => c.name);
  return {
    communities,
    note: none.length ? `No post or statistics row about this issue for ${joinList(none)}: their concerns follow only from who they are.` : '',
  };
}

const approxTokens = (s: string) => Math.ceil(s.length / 4);

/** The rule-based assistant as a client (test agent): its answer always passes the checks. */
export class RuleBasedSetupClient implements SetupClient {
  readonly name = 'rule-based';
  readonly model = 'rule-based-setup';
  async complete(req: SetupRequest) {
    const text = JSON.stringify(ruleAnswer(req.context));
    return { text, usage: { input: approxTokens(req.system) + approxTokens(req.user), output: approxTokens(text), cost: null } };
  }
}

/** The rule-based suggestion at once (no server, no model): for the static build and Task 3's fallback. */
export function suggestCommunitiesNow(input: SetupInput, data: GameData = baselineData()): { communities: Community[]; checks: SetupCheck[]; note: string } {
  const ctx = buildContext(input, data);
  const answer = ruleAnswer(ctx);
  const { problems, notes } = checkAnswer(answer, ctx);
  const { communities, leftOut } = toCommunities(answer, ctx, 'rule-based');
  return {
    communities,
    checks: readableChecks([...leftOut, ...problems.filter((p) => !p.byCode).map((p) => ({ kind: 'open' as const, text: p.text })), ...notes.map((text) => ({ kind: 'note' as const, text }))], ctx),
    note: answer.note,
  };
}
