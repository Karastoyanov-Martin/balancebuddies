/*
 * Core Task 2 · the Persona Creator (one model call, checked by code).
 *
 * In: the issue the designer picked in Task 1, and the evidence pool code built for it (evidence.ts: only posts and
 * statistics rows that name the issue's units or traits). Out: the player communities whose experience the issue
 * affects, in the shape Task 3 reads (`Community`): who they are, where they play (rank bands, modes), their concerns
 * about THIS issue — each naming a unit or trait with numbers on the table and a direction — and the evidence each
 * concern rests on, picked by ID from the pool, so no quote or number is ever written by the model.
 *
 * Code checks the answer (checkAnswer): IDs, each pick against the community's rank bands and modes, concerns that
 * name a unit or trait with numbers, statistics that point the way a concern says, at least two communities at the
 * table. Problems go back once with each one named (the fact-check pattern of Task 3); what is still wrong after that
 * is left out and listed for the designer (toCommunities). Model: GPT-6 Luna, reasoning high (server.ts).
 */
import type { Community, CommunityConcernNote, CommunityEvidenceNote, IssueCandidate } from '../analysis';
import { parseCsv } from '../preprocess';
import type { FeedbackPost } from '../../mock/feedback';
import type { LlmResponse } from '../../negotiation/llm';
import { paramValues } from '../../negotiation/params';
import { arr, ids, obj, parseJsonLoose, str, validateJson, type JsonSchema } from '../../negotiation/schema';
import { paramsFor } from '../../negotiation/template';
import type { GameData } from '../../sim/types';
import { BANDS, buildPool, evidenceText, itemLabel, MODES, nameRegex, poolLine, scopeFit, type Entity, type EvidencePool, type Mode, type PoolItem, type RankBand, type Scope, type TableInput } from './evidence';

/** 0.2: the agent is called the Persona Creator · 0.3: IDs only in evidence fields, items in words in every sentence */
export const SETUP_PROMPT_VERSION = 'bb-persona-creator/0.4';

/** What Task 1 hands over (IssueCandidate, kept loose: the Task 1 agents may add fields). */
export type SetupIssue = Pick<IssueCandidate, 'id' | 'title' | 'summary' | 'affected'> & Partial<Pick<IssueCandidate, 'conditions' | 'quant' | 'qual' | 'suggestedCommunities' | 'agreement' | 'agreementNote' | 'confidence'>>;

export interface SetupInput {
  issue: SetupIssue;
  posts: FeedbackPost[];
  /** statistics as CSV text (the store's sources) or parsed tables */
  tables: (TableInput | (ReturnType<typeof parseCsv> & { note?: string }))[];
}

// ───────────────────────── the communities to consider (common logic) ─────────────────────────

export const ARCHETYPES = ['competitive', 'casual', 'friends', 'beginners', 'comp_players', 'other'] as const;
export type Archetype = (typeof ARCHETYPES)[number];
const ARCHETYPE_HINT: Record<Archetype, string> = {
  competitive: 'high-rank ranked players who play to place (usually Diamond and Master+)',
  casual: 'players who play for fun in lower ranks or Normal games (usually Iron–Gold and Plat–Emerald; Normal or Ranked)',
  friends: 'friends who queue together in Double Up and combine their boards',
  beginners: 'new players still learning the game (usually Iron–Gold), who often copy compositions from guides',
  comp_players: 'players who play or enjoy the composition this issue is about',
  other: 'any further group the evidence shows has a stake in this issue (e.g. players of a rival composition), with a name of its own',
};

// ───────────────────────── context ─────────────────────────

export interface SetupParam {
  id: string;
  label: string;
  current: string;
  /** the unit or trait it belongs to */
  target: string;
}

export interface SetupContext {
  role: 'setup';
  issue: SetupIssue;
  pool: EvidencePool;
  params: SetupParam[];
  /** the issue's units and traits that have numbers on the table (what a concern may be about) */
  about: Entity[];
}

const isCsvText = (t: SetupInput['tables'][number]): t is TableInput => typeof (t as TableInput).text === 'string';

export function buildContext(input: SetupInput, data: GameData): SetupContext {
  const tables = input.tables.map((t) => (isCsvText(t) ? { ...parseCsv(t.text, t.name), note: t.note } : t));
  const pool = buildPool({ affected: input.issue.affected, posts: input.posts, tables, data });
  const specs = paramsFor(input.issue.affected, data);
  const params = specs.map((p) => ({ id: p.id, label: p.label, current: paramValues(data, p).join(' / '), target: p.target }));
  const targets = new Set(params.map((p) => p.target));
  return { role: 'setup', issue: input.issue, pool, params, about: pool.entities.filter((e) => e.direct && targets.has(e.id)) };
}

// ───────────────────────── the answer ─────────────────────────

export type Direction = 'cut' | 'keep' | 'increase';
export type Stake = 'high' | 'medium' | 'low';

export interface AnswerConcern {
  text: string;
  /** 3–7 words: the concern as a label (the brief overview shows it); answers before 0.4 have none */
  headline: string;
  about: string[];
  direction: Direction;
  support: 'evidence' | 'inferred';
  evidence: string[];
  basis: string;
}

export interface AnswerCommunity {
  archetype: Archetype;
  name: string;
  who: string;
  rankBands: RankBand[];
  modes: Mode[];
  included: boolean;
  includeWhy: string;
  stake: Stake;
  stakeWhy: string;
  concerns: AnswerConcern[];
  evidence: { id: string; why: string }[];
  representatives: { name: string; need: string }[];
  temperament: string;
}

export interface SetupAnswer {
  communities: AnswerCommunity[];
  note: string;
}

export function setupSchema(ctx: SetupContext): JsonSchema {
  const evidenceIds = ctx.pool.items.map((i) => i.id);
  return obj({
    communities: arr(
      obj({
        archetype: str(undefined, [...ARCHETYPES]),
        name: str('at most five words'),
        who: str('one or two sentences: who they are and how this issue shows up in their games'),
        rankBands: arr(str(undefined, BANDS), 'empty = every rank band'),
        modes: arr(str(undefined, MODES), 'empty = every mode'),
        included: { type: 'boolean' },
        includeWhy: str(),
        stake: str(undefined, ['high', 'medium', 'low']),
        stakeWhy: str(),
        concerns: arr(
          obj({
            text: str(),
            headline: str('3 to 7 words: this concern as a short label'),
            about: arr(ids(ctx.about.map((e) => e.id))),
            direction: str(undefined, ['cut', 'keep', 'increase']),
            support: str(undefined, ['evidence', 'inferred']),
            evidence: arr(ids(evidenceIds)),
            basis: str(),
          }),
        ),
        evidence: arr(obj({ id: ids(evidenceIds), why: str() })),
        representatives: arr(obj({ name: str(), need: str() })),
        temperament: str(),
      }),
    ),
    note: str('one or two sentences for the designer on how well the evidence covers the communities'),
  });
}

// ───────────────────────── prompt ─────────────────────────

export const SETUP_SYSTEM = `You are the Persona Creator in BalanceBuddies, a design-review tool for a TFT-style auto-battler (Teamfight Tactics Set 18, patch 18.5). A game designer has picked one balance issue. You suggest the player communities whose experience this issue affects. Each community you suggest gets an advocate agent in a negotiation about the issue's numbers, and that advocate argues only from what you give it: who the community is, its concerns and its evidence. Your concerns and evidence are the community's whole case.

Rules:
- A community is a real group of players, defined by where they play (rank bands, modes) and how they play. Say who they are in one or two sentences, including how this issue shows up in their games.
- Concerns are about THIS issue and its numbers. Each one names the unit or trait it is about and the direction the community wants (cut, keep or increase), and why. Not a general wish ("more variety", "an easy comp to learn"), but what this community needs from a change to this issue.
- Every number on the table changes for all rank bands and modes at once. Where the issue shows only at some ranks, a community at other ranks may want the numbers kept: say so.
- Evidence comes only from the EVIDENCE list, by ID. Every item there already names a unit or trait of this issue. Never invent quotes, numbers or IDs.
- IDs (P1, S1…) go only in the evidence fields. The designer never sees them, so in every sentence you write (who, includeWhy, stakeWhy, concerns, headlines, basis, why, note) describe an item in words instead, e.g. "the Master+ post", "the all-ranks Sentinel row".
- Evidence must speak for its community: a post from a rank band or mode outside the community's is not its voice, and a statistics row for another rank band does not describe its games. A row over all ranks may serve any community.
- Keep disagreements: do not soften one community's concern to fit another's. The negotiation settles it, and the designer weighs the communities, not you.
- The chair checks your answer by code (IDs; each item against its community's rank bands and modes; concerns that name a unit or trait with numbers; statistics that point the way a concern says) and sends it back once with the problems named.
- Be concise. Respond with JSON only, matching the provided schema.`;

const lines = (xs: string[]) => (xs.length ? xs.map((x) => `- ${x}`).join('\n') : '- (none)');

function entityLine(e: Entity, data: GameData | null): string {
  if (!data) return `${e.id} — ${e.name} — ${e.kind}`;
  if (e.kind === 'unit') {
    const u = data.units[e.id];
    return `${e.id} — ${e.name} — unit (${u?.cost ?? '?'}-cost; traits ${(u?.traits ?? []).map((t) => data.traits[t]?.name ?? t).join(', ')})`;
  }
  const t = data.traits[e.id];
  const members = Object.values(data.units).filter((u) => u.traits.includes(e.id)).map((u) => u.name);
  return `${e.id} — ${e.name} — trait (breakpoints ${(t?.breakpoints ?? []).join('/')}; units ${members.join(', ')})`;
}

export function setupPrompt(ctx: SetupContext, data: GameData | null = null): { system: string; user: string } {
  const i = ctx.issue;
  const direct = ctx.pool.entities.filter((e) => e.direct);
  const other = ctx.pool.entities.filter((e) => !e.direct);
  const noNumbers = direct.filter((e) => !ctx.about.some((a) => a.id === e.id));
  const posts = ctx.pool.items.filter((x) => x.kind === 'feedback');
  const stats = ctx.pool.items.filter((x) => x.kind === 'stat');
  const t1 = [...(i.quant ?? []), ...(i.qual ?? [])];
  const left = ctx.pool.left;
  const user = `ISSUE: ${i.title}
${i.summary}${i.conditions ? `\nWhere it shows: ${i.conditions}` : ''}${i.agreementNote ? `\nTask 1's agents: ${i.agreementNote}${i.confidence != null ? ` (confidence ${Math.round(i.confidence * 100)}%)` : ''}` : ''}
Task 1's evidence for the issue (every advocate sees it; not for you to cite):
${lines(t1)}

UNITS AND TRAITS OF THE ISSUE (id — name — kind):
${lines(direct.map((e) => entityLine(e, data)))}${noNumbers.length ? `\nNo numbers on the table for: ${noNumbers.map((e) => e.name).join(', ')} (its rules stay as they are).` : ''}${other.length ? `\nOther traits of the issue's units (context only, not part of this issue): ${other.map((e) => `${e.name} (${e.via})`).join(', ')}.` : ''}

THE NUMBERS A NEGOTIATION CAN CHANGE (each change applies to every rank band and mode at once):
${lines(ctx.params.map((p) => `${p.label} — current ${p.current} — about ${p.target}`))}

RANK BANDS (low to high): ${BANDS.join(', ')}. MODES: ${MODES.join(', ')}.

COMMUNITIES TO CONSIDER (every game has competitive and casual players; TFT also has Double Up). Use the archetype that fits; "other" for any further group the evidence shows:
${lines(ARCHETYPES.map((a) => `${a} — ${ARCHETYPE_HINT[a]}`))}${i.suggestedCommunities?.length ? `\nTask 1 suggested: ${i.suggestedCommunities.join(', ')} (a hint, not a rule).` : ''}

EVIDENCE YOU MAY CITE (feedback posts, most upvoted first, then statistics):
${lines([...posts, ...stats].map((x) => poolLine(x, ctx.pool.entities)))}
Left out by code: ${left.postsOffIssue} posts and ${left.rowsOffIssue} statistics rows that name no unit or trait of this issue; ${left.postsShortOrDuplicate} posts too short or near-duplicates.${left.tablesUnread.length ? ` Tables with nothing about the issue: ${left.tablesUnread.join(', ')}.` : ''}

TASK:
1. Suggest 3 to 6 communities, one per archetype (any number of "other"). Set included = true for those with a stake in this issue — at least two — and list the rest with included = false, saying why in includeWhy (e.g. nothing shows the issue in their games).
2. For each: name (at most five words), who, rankBands and modes (empty = all), stake (high, medium or low: how directly the issue hits their games) and stakeWhy.
3. concerns: one to three, the most important first. text: one sentence that names the unit or trait (and, where the evidence points to one, which of its numbers), the direction and why, for this community. headline: the same concern in 3 to 7 words, the label the designer scans in the overview — the unit or trait and what this community wants, specific to this community (e.g. "Riftbeast too strong at Diamond+", "Keep Riftbeast easy to copy from guides"); no two communities share a headline. about: ids of the units or traits it is about (only ones with numbers above). direction: cut, keep or increase. support: "evidence" with at least one ID from this community's own evidence list, or "inferred" when no item supports it and it follows only from who the community is (then evidence is empty and basis says so). basis: one sentence on what it rests on.
4. evidence: up to five items that speak for this community, strongest first, each with why (one short sentence: what it shows for this community). Prefer posts from its own rank bands and modes, more upvoted ones first, and statistics rows for its rank bands. Use an item for two communities only if it truly speaks for both. If nothing fits, leave it empty and say so in stakeWhy — do not stretch an item to fit.
5. representatives: one, with name and need (its focus in one sentence); two only if the community holds two different needs on this issue.
6. temperament: a few words on how this community argues.
7. note: one or two sentences for the designer on how well the evidence covers the communities (which have little or none).`;
  return { system: SETUP_SYSTEM, user };
}

/** The second ask: the same prompt, the earlier answer and the problems code found in it. */
export function setupRetryPrompt(ctx: SetupContext, data: GameData | null, previous: string, problems: string[]): { system: string; user: string } {
  const base = setupPrompt(ctx, data);
  return {
    system: base.system,
    user: `${base.user}

YOUR EARLIER ANSWER:
${previous}

THE CHAIR'S CHECK FOUND:
${lines(problems)}

Answer again in full. Fix each problem named — pick other evidence, change the scope or direction, or mark a concern inferred — and keep the rest as it was.`,
  };
}

// ───────────────────────── checks ─────────────────────────

export interface SetupCheck {
  /** sent_back: found in the first answer and sent back · fixed: how many the second answer fixed · left_out: code left
   * it out of the final answer · open: still in the final answer, for the designer to edit · note: for the designer */
  kind: 'sent_back' | 'fixed' | 'left_out' | 'open' | 'note';
  text: string;
  community?: string;
}

/** a problem in an answer; `byCode` = in a final answer, code leaves it out or repairs it (toCommunities) */
export interface Problem {
  text: string;
  byCode: boolean;
}

const NEUTRAL_FROM = 4.4;

/** Problems in an answer, in plain words (none = the answer passes), and notes for the designer. */
export function checkAnswer(a: SetupAnswer, ctx: SetupContext): { problems: Problem[]; notes: string[] } {
  const problems: Problem[] = [];
  const notes: string[] = [];
  const bad = (text: string, byCode = false) => problems.push({ text, byCode });
  const byId = new Map(ctx.pool.items.map((x) => [x.id, x]));
  const about = new Map(ctx.about.map((e) => [e.id, e]));
  const hasParams = ctx.params.length > 0;
  const seen = new Map<Archetype, string>();
  if (a.communities.filter((c) => c.included).length < 2) bad('At least two communities must be included: a negotiation needs two sides.');
  if (a.communities.length > 6) bad(`Suggest at most six communities (there are ${a.communities.length}).`);
  const usedBy = new Map<string, string[]>();
  a.communities.forEach((c, ci) => {
    const who = c.name.trim() || `community ${ci + 1}`;
    if (!c.name.trim()) bad(`Community ${ci + 1} has no name.`);
    if (c.archetype !== 'other') {
      if (seen.has(c.archetype)) bad(`${who} and ${seen.get(c.archetype)} are both "${c.archetype}": one community per archetype (give a second need as a second representative).`, true);
      else seen.set(c.archetype, who);
    }
    const scope: Scope = { rankBands: c.rankBands, modes: c.modes };
    const own = new Set<string>();
    for (const e of c.evidence) {
      const item = byId.get(e.id);
      if (!item) {
        bad(`${who} cites ${e.id}, which is not in the evidence list.`, true);
        continue;
      }
      own.add(e.id);
      const fit = scopeFit(item, scope);
      if (fit.fit === 'no') bad(`${who}: ${e.id} does not speak for it — ${fit.problem}.`, true);
      else if (c.included) usedBy.set(e.id, [...(usedBy.get(e.id) ?? []), who]);
      if (!e.why.trim()) bad(`${who}: say why ${e.id} speaks for it.`);
    }
    if (c.evidence.length > 5) notes.push(`${who}: more than five evidence items; the first five are kept.`);
    if (!c.concerns.length) bad(`${who} has no concern.`, true);
    if (c.concerns.length > 3) notes.push(`${who}: more than three concerns; the first three are kept.`);
    c.concerns.slice(0, 3).forEach((k, i) => {
      const ref = `${who}, concern ${i + 1}`;
      if (!k.text.trim()) bad(`${ref} has no text.`);
      if (hasParams) {
        const off = k.about.filter((x) => !about.has(x));
        const good = k.about.filter((x) => about.has(x));
        if (off.length && good.length) bad(`${ref} is about ${off.join(', ')}, which has no numbers on the table.`, true);
        if (!good.length) bad(`${ref} is about none of the issue's units or traits with numbers; name which one it is about.`, true);
        else if (!good.some((x) => nameRegex(about.get(x)!.name).test(k.text))) bad(`${ref} does not name ${good.map((x) => about.get(x)!.name).join(' or ')} in its text; say which unit or trait it is about.`);
      }
      if (k.support === 'evidence' && !k.evidence.length) bad(`${ref} says it rests on evidence but cites none; cite an item or mark it inferred.`, true);
      const outside = k.evidence.filter((x) => byId.has(x) && !own.has(x));
      if (outside.length) bad(`${ref} cites ${outside.join(', ')}, which is not in ${who}'s own evidence list; add it there (if it speaks for ${who}) or cite another.`, true);
      // the statistics a cut rests on must show the issue strong at this community's ranks
      const cited = k.evidence.map((x) => byId.get(x)).filter((x): x is PoolItem => !!x);
      const statsOnly = cited.length > 0 && cited.every((x) => x.kind === 'stat' && x.place != null);
      if (k.direction === 'cut' && statsOnly && cited.every((x) => x.place! >= NEUTRAL_FROM))
        bad(
          `${ref} asks for a cut, but the statistics it cites (${cited.map((x) => `${x.id}: ${x.place!.toFixed(2)}`).join(', ')}) show it near neutral (4.5) or weaker there; cite evidence that shows it too strong for ${who}, change the direction, or mark it inferred.`,
        );
    });
    if (!c.representatives.length) bad(`${who} has no representative.`, true);
    if (c.included && !c.evidence.length) notes.push(`${who} has no evidence about this issue: its concerns follow only from who the community is.`);
  });
  for (const [id, who] of usedBy) if (who.length > 1) notes.push(`${id} is used by ${who.join(' and ')}.`);
  if (!hasParams) notes.push("The issue names no unit or trait with numbers that can change, so concerns are judged from their text only (Task 1's affected list).");
  return { problems, notes };
}

/** Parse and validate an answer's text; returns the answer or the problems that make it unreadable. */
export function readAnswer(text: string, ctx: SetupContext): { answer: SetupAnswer | null; problems: string[] } {
  let raw: unknown;
  try {
    raw = parseJsonLoose(text);
  } catch (e) {
    return { answer: null, problems: [`The answer is not JSON (${(e as Error).message}).`] };
  }
  // answers saved before prompt 0.4 have no headline: read them with an empty one (the page then shortens the concern)
  const cs = (raw as { communities?: unknown } | null)?.communities;
  for (const c of Array.isArray(cs) ? (cs as { concerns?: unknown }[]) : [])
    for (const k of Array.isArray(c?.concerns) ? (c.concerns as unknown[]) : [])
      if (k && typeof k === 'object' && !('headline' in k)) (k as Record<string, unknown>).headline = '';
  const errs = validateJson(raw, setupSchema(ctx), '$', { relaxIds: true });
  if (errs.length) return { answer: null, problems: errs.slice(0, 12).map((e) => `The answer does not match the schema: ${e}.`) };
  return { answer: raw as SetupAnswer, problems: [] };
}

// ───────────────────────── into the shape Task 3 reads ─────────────────────────

/** A headline as a label: one line, no end stop; '' when it is too long to be one (the page shortens the concern instead). */
export function labelOf(text: string): string {
  const t = text.replace(/\s+/g, ' ').replace(/[.;:,\s]+$/, '').trim();
  return t && t.split(' ').length <= 10 ? t : '';
}

const POOL_ID = /\b[PS]\d+\b/g;

/**
 * Pool IDs (P1, S1…) mean nothing to people and to Task 3's agents. In a sentence, an ID becomes the community's own
 * evidence number (E1…, as its card shows it) when `own` has it, else the item in words; an ID not in the pool stays.
 */
export function readable(text: string, ctx: SetupContext, own?: Map<string, number>): string {
  const byId = new Map(ctx.pool.items.map((x) => [x.id, x]));
  return text.replace(POOL_ID, (id, at: number, all: string) => {
    const item = byId.get(id);
    if (!item) return id;
    const n = own?.get(id);
    if (n != null) return `E${n + 1}`;
    const words = itemLabel(item);
    // at the start of a sentence: "The Sentinel all-ranks statistics row shows…"
    return at === 0 || /[.!?:]\s*$/.test(all.slice(0, at)) ? words.charAt(0).toUpperCase() + words.slice(1) : words;
  });
}

/** What code checked, in words people can read (the IDs were for the model). */
export const readableChecks = (checks: SetupCheck[], ctx: SetupContext): SetupCheck[] => checks.map((c) => ({ ...c, text: readable(c.text, ctx) }));

const STAKE_WEIGHT: Record<Stake, number> = { high: 30, medium: 20, low: 10 };
const slug = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'community';

/** Stable ids: the archetype's own id, `<main unit or trait>_fans` for its players, or a slug of the name. */
export function communityId(c: Pick<AnswerCommunity, 'archetype' | 'name'>, ctx: SetupContext, used: Set<string>): string {
  const main = ctx.pool.entities.find((e) => e.direct && e.id === ctx.issue.affected[0]) ?? ctx.pool.entities.find((e) => e.direct);
  let id = c.archetype === 'other' ? slug(c.name) : c.archetype === 'comp_players' ? `${(main?.id ?? 'comp').replace(/_/g, '')}_fans` : c.archetype;
  if (c.archetype === 'other' && (ARCHETYPES as readonly string[]).includes(id)) id = `${id}_group`;
  let n = 2;
  const base = id;
  while (used.has(id)) id = `${base}_${n++}`;
  used.add(id);
  return id;
}

/**
 * The checked answer as Task 2's communities. What is still wrong is left out and listed: evidence that is unknown or
 * outside the community's scope, concerns about nothing with numbers, a second community of one archetype.
 */
export function toCommunities(a: SetupAnswer, ctx: SetupContext, origin: 'agent' | 'rule-based'): { communities: Community[]; leftOut: SetupCheck[] } {
  const byId = new Map(ctx.pool.items.map((x) => [x.id, x]));
  const about = new Map(ctx.about.map((e) => [e.id, e]));
  const hasParams = ctx.params.length > 0;
  const used = new Set<string>();
  const seen = new Set<Archetype>();
  const leftOut: SetupCheck[] = [];
  const out: Community[] = [];
  for (const c of a.communities) {
    const who = c.name.trim() || 'Unnamed community';
    if (c.archetype !== 'other' && seen.has(c.archetype)) {
      leftOut.push({ kind: 'left_out', community: who, text: `${who} left out: a second "${c.archetype}" community.` });
      continue;
    }
    seen.add(c.archetype);
    const scope: Scope = { rankBands: c.rankBands.filter((b) => BANDS.includes(b)), modes: c.modes.filter((m) => MODES.includes(m)) };
    // evidence: known, inside the scope, at most five
    const picks: { item: PoolItem; why: string; fit: 'yes' | 'unknown' }[] = [];
    for (const e of c.evidence) {
      const item = byId.get(e.id);
      if (!item) {
        leftOut.push({ kind: 'left_out', community: who, text: `${who}: ${e.id} left out (not in the evidence list).` });
        continue;
      }
      const fit = scopeFit(item, scope);
      if (fit.fit === 'no') {
        leftOut.push({ kind: 'left_out', community: who, text: `${who}: ${e.id} left out — ${fit.problem}.` });
        continue;
      }
      if (picks.some((p) => p.item.id === item.id)) continue;
      picks.push({ item, why: e.why.trim(), fit: fit.fit });
    }
    // a concern may cite an item that fits but is missing from the list: add it (within five)
    for (const k of c.concerns)
      for (const x of k.evidence) {
        const item = byId.get(x);
        if (item && !picks.some((p) => p.item.id === x) && scopeFit(item, scope).fit !== 'no' && picks.length < 5) {
          const f = scopeFit(item, scope);
          picks.push({ item, why: `Cited for: ${k.text}`, fit: f.fit === 'unknown' ? 'unknown' : 'yes' });
        }
      }
    const kept = picks.slice(0, 5);
    const index = new Map(kept.map((p, i) => [p.item.id, i]));
    const concerns: string[] = [];
    const concernLabels: string[] = [];
    const concernNotes: CommunityConcernNote[] = [];
    c.concerns.slice(0, 3).forEach((k, i) => {
      const good = hasParams ? k.about.filter((x) => about.has(x)) : k.about;
      if (hasParams && !good.length) {
        leftOut.push({ kind: 'left_out', community: who, text: `${who}: concern ${i + 1} left out — it is about none of the issue's units or traits with numbers ("${k.text}").` });
        return;
      }
      const ev = k.evidence.map((x) => index.get(x)).filter((x): x is number => x != null);
      if (k.support === 'evidence' && !ev.length) leftOut.push({ kind: 'left_out', community: who, text: `${who}: concern ${i + 1} kept as inferred — none of the evidence it cited could be kept.` });
      concerns.push(readable(k.text.trim(), ctx));
      concernLabels.push(labelOf(readable((k.headline ?? '').trim(), ctx)));
      concernNotes.push({ about: good, direction: k.direction, support: ev.length ? 'evidence' : 'inferred', basis: readable(k.basis.trim(), ctx, index), evidence: ev });
    });
    const id = communityId(c, ctx, used);
    let included = c.included;
    if (included && !concerns.length) {
      included = false;
      leftOut.push({ kind: 'left_out', community: who, text: `${who} is not included: none of its concerns could be kept.` });
    }
    const reps = (c.representatives.length ? c.representatives : [{ name: `${who} rep`, need: concerns[0] ?? c.who }]).slice(0, 2);
    const evidenceNotes: CommunityEvidenceNote[] = kept.map(({ item, why, fit }) => ({
      kind: item.kind,
      why: readable(why, ctx, index),
      source: item.source,
      rank: item.rank,
      mode: item.mode,
      fit,
      ...(item.postId ? { ref: item.postId } : {}),
    }));
    out.push({
      id,
      name: who,
      description: readable(c.who.trim(), ctx),
      concerns: concerns.length ? concerns : [''],
      concernLabels: concerns.length ? concernLabels : [''],
      evidence: kept.map((p) => evidenceText(p.item)),
      representatives: reps.map((r, i) => ({ id: `${id}-${i + 1}`, name: r.name.trim() || `${who} rep`, need: readable(r.need.trim(), ctx) })),
      weight: STAKE_WEIGHT[c.stake] ?? 10,
      included,
      temperament: c.temperament.trim(),
      scope,
      stake: c.stake,
      stakeWhy: readable(c.stakeWhy.trim(), ctx, index),
      includeWhy: readable(c.includeWhy.trim(), ctx, index),
      concernNotes: concerns.length ? concernNotes : [null],
      evidenceNotes,
      origin,
    });
  }
  return { communities: out, leftOut };
}

// ───────────────────────── one run ─────────────────────────

export interface SetupRequest {
  system: string;
  user: string;
  schemaName: string;
  schema: JsonSchema;
  temperature: number;
  maxTokens: number;
  context: SetupContext;
  /** 1 = first ask, 2 = the send-back */
  attempt: number;
}

/** what the assistant needs from a model client (OpenAiCompatibleClient via server.ts, or the rule-based one) */
export interface SetupClient {
  readonly name: string;
  readonly model: string;
  complete(req: SetupRequest): Promise<LlmResponse>;
}

export interface SetupCall {
  attempt: number;
  system: string;
  user: string;
  text: string;
  usage: LlmResponse['usage'];
  truncated?: boolean;
  reasoning?: string | null;
  /** what code found in this answer */
  problems: string[];
}

export interface SetupRun {
  schema: 'balancebuddies.setup-run/0.1';
  promptVersion: string;
  issueId: string;
  agent: { name: string; model: string; reasoning: string | null };
  startedAt: string;
  finishedAt: string;
  pool: EvidencePool;
  params: SetupParam[];
  communities: Community[];
  /** what code checked, in plain words */
  checks: SetupCheck[];
  /** the assistant's note for the designer */
  note: string;
  calls: SetupCall[];
  usage: { calls: number; input: number; output: number; cost: number | null };
}

export interface RunOptions {
  data: GameData;
  /** for the record */
  reasoning?: string | null;
  /** progress lines for the page */
  onStep?: (text: string) => void;
  now?: () => string;
}

const sum = (calls: SetupCall[]) => ({
  calls: calls.length,
  input: calls.reduce((a, c) => a + c.usage.input, 0),
  output: calls.reduce((a, c) => a + c.usage.output, 0),
  cost: calls.reduce<number | null>((a, c) => (c.usage.cost != null ? (a ?? 0) + c.usage.cost : a), null),
});

/** Ask, check, send back once with the problems named, keep what holds. */
export async function runSetupAssistant(input: SetupInput, client: SetupClient, opts: RunOptions): Promise<SetupRun> {
  const now = opts.now ?? (() => new Date().toISOString());
  const startedAt = now();
  const step = opts.onStep ?? (() => {});
  const ctx = buildContext(input, opts.data);
  const posts = ctx.pool.items.filter((x) => x.kind === 'feedback').length;
  step(`Code found ${posts} posts and ${ctx.pool.items.length - posts} statistics rows that name ${ctx.pool.entities.filter((e) => e.direct).map((e) => e.name).join(', ') || 'the issue'}.`);
  const schema = setupSchema(ctx);
  const calls: SetupCall[] = [];
  const ask = async (attempt: number, p: { system: string; user: string }) => {
    const res = await client.complete({ ...p, schemaName: 'setup_communities', schema, temperature: 0.3, maxTokens: 6000, context: ctx, attempt });
    const call: SetupCall = { attempt, system: p.system, user: p.user, text: res.text, usage: res.usage, ...(res.truncated ? { truncated: true } : {}), ...(res.reasoning ? { reasoning: res.reasoning } : {}), problems: [] };
    calls.push(call);
    const read = res.truncated ? { answer: null, problems: ['The answer was cut off before it ended.'] } : readAnswer(res.text, ctx);
    const checked = read.answer ? checkAnswer(read.answer, ctx) : { problems: read.problems.map((text) => ({ text, byCode: false })), notes: [] as string[] };
    call.problems = checked.problems.map((p) => p.text);
    return { answer: read.answer, ...checked, text: res.text };
  };
  step(`Asking ${client.model} for the communities…`);
  const first = await ask(1, setupPrompt(ctx, opts.data));
  let final = first;
  const checks: SetupCheck[] = [];
  if (first.problems.length) {
    step(`The check found ${first.problems.length} problem${first.problems.length === 1 ? '' : 's'}; sending the answer back once…`);
    const second = await ask(2, setupRetryPrompt(ctx, opts.data, first.text, first.problems.map((p) => p.text)));
    for (const p of first.problems) checks.push({ kind: 'sent_back', text: p.text });
    if (second.answer) {
      final = second;
      const still = new Set(second.problems.map((p) => p.text));
      checks.push({ kind: 'fixed', text: `The second answer fixed ${first.problems.filter((p) => !still.has(p.text)).length} of ${first.problems.length}${second.problems.length ? `; ${second.problems.length} remain` : ''}.` });
    } else if (!first.answer) throw new Error(`The Persona Creator's answer could not be read twice: ${second.problems[0]?.text ?? first.problems[0]?.text}`);
    else checks.push({ kind: 'fixed', text: 'The second answer could not be read, so the first one is used.' });
  }
  step('Checking every pick against its community…');
  const { communities, leftOut } = toCommunities(final.answer!, ctx, client.name === 'rule-based' ? 'rule-based' : 'agent');
  checks.push(
    ...leftOut,
    ...final.problems.filter((p) => !p.byCode).map((p) => ({ kind: 'open' as const, text: p.text })),
    ...final.notes.map((text) => ({ kind: 'note' as const, text })),
  );
  const shown = readableChecks(checks, ctx);
  return {
    schema: 'balancebuddies.setup-run/0.1',
    promptVersion: SETUP_PROMPT_VERSION,
    issueId: input.issue.id,
    agent: { name: client.name, model: client.model, reasoning: opts.reasoning ?? null },
    startedAt,
    finishedAt: now(),
    pool: ctx.pool,
    params: ctx.params,
    communities,
    checks: shown,
    note: readable(final.answer!.note.trim(), ctx),
    calls,
    usage: sum(calls),
  };
}
