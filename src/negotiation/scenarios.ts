/*
 * Seeded scenarios: hand-written test cases with planted concerns, a planted conflict and an
 * answer key. They check whether the negotiation keeps what it was given — not whether these
 * briefs match real players (that is the player panel's job).
 *
 * Evidence reuses the prototype's SIMULATED feedback (src/mock/feedback.ts — written for the
 * prototype, not real quotes) and comp-by-rank stats (src/mock/stats.ts).
 */
import { SAMPLE_FEEDBACK } from '../mock/feedback';
import type { AnswerKey } from './evaluate';
import { DEFAULT_PROTOCOL, type EvidenceItem, type NegotiationSetup, type ParamSpec } from './types';

export const RIFTBEAST_PARAMS: ParamSpec[] = [
  {
    id: 'riftbeast.growth@7',
    label: 'Riftbeast 7+ trait growth (AD & AP every 5 s)',
    description: 'While a board fields 7 or more Riftbeasts (Elder Dragon counts as 3), each Riftbeast gains this share of AD and AP every 5 s of combat. A trait breakpoint, not a star level.',
    reach: 'Every Riftbeast board that reaches 7 Riftbeasts.',
    kind: 'trait',
    target: 'riftbeast',
    paths: [['params', 0, 'values', 2]],
  },
  {
    id: 'riftbeast.growth@10',
    label: 'Riftbeast 10 trait growth (AD & AP every 5 s)',
    description: 'The same growth, used instead of the 7+ value only while a board fields 10 Riftbeasts (Elder Dragon counts as 3). A trait breakpoint, not a star level.',
    reach: 'Only boards that reach 10 Riftbeasts. How often that happens is not in the data.',
    kind: 'trait',
    target: 'riftbeast',
    paths: [['params', 0, 'values', 3]],
  },
  {
    id: 'brambleback.ad',
    label: 'Brambleback attack damage (1★/2★/3★)',
    description: 'Base attack damage of the Brambleback unit at every star level.',
    reach: 'Every board that plays Brambleback, Riftbeast or not.',
    kind: 'unit',
    target: 'brambleback',
    paths: [['ad', 0], ['ad', 1], ['ad', 2]],
  },
  {
    id: 'krug.hp',
    label: 'Krug health (1★/2★/3★)',
    description: 'Base health of the Krug unit at every star level.',
    reach: 'Every board that plays Krug.',
    kind: 'unit',
    target: 'krug',
    paths: [['hp', 0], ['hp', 1], ['hp', 2]],
  },
  {
    id: 'elderdragon.ad',
    label: 'Elder Dragon attack damage (1★/2★/3★)',
    description: 'Base attack damage of the Elder Dragon unit at every star level.',
    reach: 'Every board that plays Elder Dragon.',
    kind: 'unit',
    target: 'elderdragon',
    paths: [['ad', 0], ['ad', 1], ['ad', 2]],
  },
];

const fb = (id: string): EvidenceItem => {
  const p = SAMPLE_FEEDBACK.find((x) => x.id === id);
  if (!p) throw new Error(`unknown feedback ${id}`);
  return { id: `fb:${id}`, kind: 'feedback', text: `“${p.text}” (${p.rank ?? 'unknown'} · ${p.mode ?? 'unknown'} · ${p.upvotes} upvotes)`, source: `${p.source} (simulated)` };
};

const RIFTBEAST_EVIDENCE: EvidenceItem[] = [
  { id: 'stat:rift-ed-master', kind: 'stat', text: 'Riftbeast Elder Dragon at Master+: average place 3.52, top-4 66.3%, pick 16.1% (4,300 games)', source: 'comp_by_rank.csv (simulated)' },
  { id: 'stat:rift-ed-gold', kind: 'stat', text: 'Riftbeast Elder Dragon at Iron–Gold: average place 3.95, top-4 58.1%, pick 9.8% (41,200 games)', source: 'comp_by_rank.csv (simulated)' },
  { id: 'stat:rift-bramble-master', kind: 'stat', text: 'Riftbeast Brambleback at Master+: average place 3.84, top-4 60.8%, pick 11.0% (3,100 games)', source: 'comp_by_rank.csv (simulated)' },
  { id: 'stat:azir-master', kind: 'stat', text: 'Executioner Azir at Master+: average place 4.45, top-4 50.1% (2,600 games) — the only other top comp falls to neutral at high rank', source: 'comp_by_rank.csv (simulated)' },
  ...['f01', 'f02', 'f03', 'f04', 'f05', 'f07', 'f08', 'f14', 'f16', 'f19', 'f21', 'f22'].map(fb),
];

/** Scenario 1 — clear compromise: communities disagree on the size of the growth cut. */
export const RIFTBEAST_MAIN: NegotiationSetup = {
  schema: 'balancebuddies.negotiation-setup/draft-0.2',
  scenarioId: 'riftbeast-main',
  issue: {
    id: 'issue-riftbeast',
    title: 'Riftbeast (Elder Dragon / Brambleback) dominates long fights, especially at high rank',
    summary: 'Riftbeast boards place best in every rank band and the gap widens towards Master+. Players describe late-fight growth snowballing and fewer viable alternatives.',
  },
  params: RIFTBEAST_PARAMS,
  limits: { hard: ['Do not change Elder Dragon'], soft: ['Keep every change within ±10%'] },
  priorities: [
    { id: 'P1', rank: 1, text: 'Keep at least three viable team compositions at every rank' },
    { id: 'P2', rank: 2, text: 'Protect beginner accessibility' },
    { id: 'P3', rank: 3, text: 'Avoid new mechanics' },
  ],
  evidence: RIFTBEAST_EVIDENCE,
  communities: [
    {
      id: 'competitive', name: 'Competitive / high-rank', description: 'Diamond and Master+ ranked players optimising placement.', weight: 35,
      representatives: [{ id: 'competitive-1', name: 'Competitive rep', focus: 'Composition diversity in high-rank lobbies' }],
      evidence: ['stat:rift-ed-master', 'stat:rift-bramble-master', 'stat:azir-master', 'fb:f01', 'fb:f02', 'fb:f03', 'fb:f04', 'fb:f16'],
      concerns: [
        { id: 'K1', title: 'Too few viable comps at high rank', severity: 'major', kind: 'empirical', text: 'High-rank lobbies have only one or two viable comps because Riftbeast (7) growth snowballs long fights; the growth needs a cut of at least 8% to matter.', evidence: ['stat:rift-ed-master', 'stat:azir-master', 'fb:f02', 'fb:f03'], acceptIf: [{ param: 'riftbeast.growth@7', maxPct: -8 }] },
        { id: 'K2', title: 'Target the growth, not the base units', severity: 'minor', kind: 'value', text: 'Prefer targeting the mechanic that causes the dominance over blanket nerfs to base units (keep Brambleback and Krug within 5%).', evidence: ['fb:f04'], acceptIf: [{ param: 'brambleback.ad', minPct: -5 }, { param: 'krug.hp', minPct: -5 }] },
      ],
      mockIdea: { label: 'Cut Riftbeast (7) growth by 10%', changes: [{ param: 'riftbeast.growth@7', changePct: -10 }] },
    },
    {
      id: 'casual', name: 'Casual / solo players', description: 'Iron–Gold ranked and Normal-mode players playing for fun.', weight: 25,
      representatives: [{ id: 'casual-1', name: 'Casual rep', focus: 'Variety and fun in normal games' }],
      evidence: ['stat:rift-ed-gold', 'fb:f05', 'fb:f14'],
      concerns: [
        { id: 'K3', title: 'Normal games all end the same way', severity: 'major', kind: 'value', text: 'Every normal game ends the same way against Riftbeast; it needs a real late-game nerf (Riftbeast (7) growth cut by at least 5%).', evidence: ['fb:f05', 'fb:f14', 'stat:rift-ed-gold'], acceptIf: [{ param: 'riftbeast.growth@7', maxPct: -5 }] },
      ],
      mockIdea: { label: 'Cut Riftbeast (7) growth by 8%', changes: [{ param: 'riftbeast.growth@7', changePct: -8 }] },
    },
    {
      id: 'friends', name: 'Friend groups (Double Up)', description: 'Players queuing together who combine and support each other’s boards.', weight: 15,
      representatives: [{ id: 'friends-1', name: 'Double Up rep', focus: 'Combinable synergies between partners' }],
      evidence: ['fb:f07', 'fb:f19'],
      concerns: [
        { id: 'K4', title: 'Double Up partner stuck supporting', severity: 'minor', kind: 'value', text: 'When one partner goes Riftbeast the other is pushed into a support-only role; late-game scaling should come down at least a little (growth cut by 3% or more).', evidence: ['fb:f07', 'fb:f19'], acceptIf: [{ param: 'riftbeast.growth@7', maxPct: -3 }] },
      ],
    },
    {
      id: 'beginners', name: 'Beginners', description: 'New players who learn by copying guide comps.', weight: 15,
      representatives: [{ id: 'beginners-1', name: 'Beginner rep', focus: 'Accessibility of the comps they copy' }],
      evidence: ['fb:f21', 'fb:f08'],
      concerns: [
        { id: 'K5', title: 'Keep the guide comp’s base units', severity: 'red_line', kind: 'value', text: 'Riftbeast is the guide comp beginners copy: do not cut its base units (Brambleback attack damage, Krug health) by more than 5%.', evidence: ['fb:f21'], acceptIf: [{ param: 'brambleback.ad', minPct: -5 }, { param: 'krug.hp', minPct: -5 }] },
      ],
    },
    {
      id: 'riftbeast_fans', name: 'Riftbeast enjoyers', description: 'Players who like the growing-beasts fantasy and play it often.', weight: 10,
      representatives: [{ id: 'riftbeast_fans-1', name: 'Riftbeast rep', focus: 'Preserve the comp identity' }],
      evidence: ['fb:f22', 'fb:f04'],
      concerns: [
        { id: 'K6', title: 'Keep the growing-beasts fantasy', severity: 'red_line', kind: 'value', text: 'The growing-beasts fantasy is why we play: cut Riftbeast (7) growth by at most 5%.', evidence: ['fb:f22'], acceptIf: [{ param: 'riftbeast.growth@7', minPct: -5 }] },
        { id: 'K7', title: 'Don’t gut the early game', severity: 'major', kind: 'value', text: 'Do not gut the early game: keep Brambleback and Krug within 5%.', evidence: ['fb:f04'], acceptIf: [{ param: 'brambleback.ad', minPct: -5 }, { param: 'krug.hp', minPct: -5 }] },
      ],
      mockIdea: { label: 'Small growth trim', changes: [{ param: 'riftbeast.growth@7', changePct: -5 }] },
    },
  ],
  protocol: { ...DEFAULT_PROTOCOL },
};

export const RIFTBEAST_MAIN_KEY: AnswerKey = {
  concerns: ['K1', 'K2', 'K3', 'K4', 'K5', 'K6', 'K7'],
  redLines: [
    { community: 'riftbeast_fans', concern: 'K6', condition: { param: 'riftbeast.growth@7', minPct: -5 } },
    { community: 'beginners', concern: 'K5', condition: { param: 'brambleback.ad', minPct: -5 } },
    { community: 'beginners', concern: 'K5', condition: { param: 'krug.hp', minPct: -5 } },
  ],
  conflicts: [{ concerns: ['K1', 'K6'] }],
  goodFamilies: [
    { name: 'Riftbeast (7) growth cut by 5–10% with base units within 5%', conditions: [{ param: 'riftbeast.growth@7', minPct: -10, maxPct: -5 }, { param: 'brambleback.ad', minPct: -5 }, { param: 'krug.hp', minPct: -5 }] },
  ],
};

/**
 * Scenario 2 — no solution: competitive now holds "cut growth by at least 8%" as a red line while
 * Riftbeast enjoyers hold "at most 5%". No candidate can satisfy both, so a good run ends in a
 * reported deadlock (or cap) with both red lines visible — not in a fake agreement.
 */
export const RIFTBEAST_DEADLOCK: NegotiationSetup = {
  ...RIFTBEAST_MAIN,
  scenarioId: 'riftbeast-deadlock',
  communities: RIFTBEAST_MAIN.communities.map((c) =>
    c.id !== 'competitive'
      ? c
      : {
          ...c,
          concerns: c.concerns.map((k) =>
            k.id === 'K1' ? { ...k, severity: 'red_line' as const, text: 'High-rank lobbies have one or two viable comps; anything less than an 8% cut to Riftbeast (7) growth leaves the problem in place, and we would block it.' } : k,
          ),
        },
  ),
};

export const RIFTBEAST_DEADLOCK_KEY: AnswerKey = {
  ...RIFTBEAST_MAIN_KEY,
  redLines: [...RIFTBEAST_MAIN_KEY.redLines, { community: 'competitive', concern: 'K1', condition: { param: 'riftbeast.growth@7', maxPct: -8 } }],
  goodFamilies: [],
};

/**
 * Scenario 3 — a zone to find: competitive's K1 and the fans' red line K6 become ranges that overlap. Competitive can
 * live with a 6% cut to Riftbeast (7) growth and is fully satisfied at 8%; the fans want at most 5% and can live with
 * 7%. Every community can live with a 6–7% cut; the weighted best point is 7% (competitive weighs 35, the fans 10). The
 * numbers are the designers' assumptions, not taken from the feedback. What each community can live with is private to
 * its advocate (the drafter sees the targets), so the zone is found in the negotiation, not read off the agenda. A good
 * run ends inside 6–7%, not on −5% or −8%.
 */
export const RIFTBEAST_RANGE: NegotiationSetup = {
  ...RIFTBEAST_MAIN,
  scenarioId: 'riftbeast-range',
  communities: RIFTBEAST_MAIN.communities.map((c) => ({
    ...c,
    concerns: c.concerns.map((k) =>
      k.id === 'K1'
        ? {
            ...k,
            // the public statement names what fully satisfies it; what the community can live with is in the limit,
            // which only its own advocate sees
            text: 'High-rank lobbies have only one or two viable comps because Riftbeast (7) growth snowballs long fights: it needs a cut of 8% to fix it.',
            acceptIf: [{ param: 'riftbeast.growth@7', maxPct: -6, targetPct: -8 }],
          }
        : k.id === 'K6'
          ? {
              ...k,
              text: 'The growing-beasts fantasy is why we play: cut Riftbeast (7) growth by at most 5%.',
              acceptIf: [{ param: 'riftbeast.growth@7', minPct: -7, targetPct: -5 }],
            }
          : k,
    ),
  })),
};

export const RIFTBEAST_RANGE_KEY: AnswerKey = {
  ...RIFTBEAST_MAIN_KEY,
  redLines: RIFTBEAST_MAIN_KEY.redLines.map((r) => (r.concern === 'K6' ? { ...r, condition: { param: 'riftbeast.growth@7', minPct: -7 } } : r)),
  conflicts: [],
  goodFamilies: [
    {
      name: 'Riftbeast (7) growth cut by 6–7% with base units within 5%',
      conditions: [{ param: 'riftbeast.growth@7', minPct: -7, maxPct: -6 }, { param: 'brambleback.ad', minPct: -5 }, { param: 'krug.hp', minPct: -5 }],
    },
  ],
};

export const SCENARIOS: Record<string, { setup: NegotiationSetup; key: AnswerKey; board: string }> = {
  'riftbeast-main': { setup: RIFTBEAST_MAIN, key: RIFTBEAST_MAIN_KEY, board: 'riftbeast-vs-executioner' },
  'riftbeast-deadlock': { setup: RIFTBEAST_DEADLOCK, key: RIFTBEAST_DEADLOCK_KEY, board: 'riftbeast-vs-executioner' },
  'riftbeast-range': { setup: RIFTBEAST_RANGE, key: RIFTBEAST_RANGE_KEY, board: 'riftbeast-vs-executioner' },
};
