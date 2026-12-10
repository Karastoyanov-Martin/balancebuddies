/*
 * Core Task 1 · the Qualitative Agent (GPT-6 Luna, reasoning medium). Reads the player feedback left after code removed
 * short posts and near-duplicates, and reports recurring concerns (what players say, the experience behind it, who
 * says it and what they ask for) and where groups of players disagree — each citing the posts it rests on. Code
 * checks that the posts exist, that each post's rank band and mode fit who the theme says raises it, and that the
 * units and traits a theme is about are named in its posts.
 */
import { arr, ids, obj, str, type JsonSchema } from '../../negotiation/schema';
import { readJson, retryPrompt, type AgentSpec, type Check } from './common';
import { BANDS, MODES, related, type CatalogEntry, type InvestigationPools, type Mode, type PostItem, type RankBand } from './pools';

export type Tone = 'negative' | 'mixed' | 'positive';
export type Wants = 'change' | 'keep' | 'mixed' | 'unclear';

export interface QualAnswerTheme {
  title: string;
  concern: string;
  context: string;
  tone: Tone;
  wants: Wants;
  rankBands: RankBand[];
  modes: Mode[];
  entities: string[];
  evidence: string[];
}
export interface QualSide {
  who: string;
  view: string;
  evidence: string[];
}
export interface QualAnswerDisagreement {
  about: string;
  entities: string[];
  sideA: QualSide;
  sideB: QualSide;
}
export interface QualAnswer {
  themes: QualAnswerTheme[];
  disagreements: QualAnswerDisagreement[];
  note: string;
}

export interface Theme extends QualAnswerTheme {
  /** T1… (this run only) */
  id: string;
}
export interface Disagreement extends QualAnswerDisagreement {
  /** D1… (this run only) */
  id: string;
}

export const MAX_THEMES = 8;

/** the units and traits the posts name, and their traits and units */
export function postEntities(pools: InvestigationPools): CatalogEntry[] {
  const ids = related(pools.posts.flatMap((p) => p.mentions), pools.catalog);
  return pools.catalog.filter((e) => ids.has(e.id));
}

export function qualSchema(pools: InvestigationPools): JsonSchema {
  const postIds = pools.posts.map((p) => p.id);
  const entityIds = postEntities(pools).map((e) => e.id);
  const side = obj({
    who: str('who holds this view, e.g. "Master+ ranked players"'),
    view: str('their view, one sentence in your words'),
    evidence: arr(ids(postIds), 'the posts that hold this view'),
  });
  return obj({
    themes: arr(
      obj({
        title: str('a short headline, at most 10 words'),
        concern: str('1–2 sentences in your words: what these players say'),
        context: str('one sentence: the experience behind it — when and why it bothers (or pleases) them'),
        tone: str(undefined, ['negative', 'mixed', 'positive']),
        wants: str('what they ask for', ['change', 'keep', 'mixed', 'unclear']),
        rankBands: arr(str(undefined, BANDS), 'who raises it; empty = every rank or not stated'),
        modes: arr(str(undefined, MODES), 'in which modes; empty = every mode or not stated'),
        entities: arr(ids(entityIds), 'the units and traits it is about; may be empty'),
        evidence: arr(ids(postIds), 'the posts it rests on: 1 to 8 IDs'),
      }),
      `the recurring concerns, the most important first (at most ${MAX_THEMES})`,
    ),
    disagreements: arr(
      obj({
        about: str('what players disagree on, one sentence'),
        entities: arr(ids(entityIds)),
        sideA: side,
        sideB: side,
      }),
      'where groups of players disagree about the same thing; may be empty',
    ),
    note: str('one or two sentences for the Synthesizing Agent: what this feedback cannot show (who is missing, thin themes)'),
  });
}

export const QUAL_SYSTEM = `You are the Qualitative Agent in BalanceBuddies, a design-review tool for a TFT-style auto-battler (Teamfight Tactics Set 18, patch 18.5). A game designer asked the system to investigate balance. You read player feedback (posts from Reddit, the official forum and patch-notes comments, after code removed very short posts and near-duplicates) and report what players are concerned about: the recurring concerns, the context behind complaints (when and why something bothers them), and where groups of players disagree. A Synthesizing Agent compares your report with a Quantitative Agent's statistics, so report what players experience and ask for, and leave the numbers to the statistics.

How to read the feedback:
- Upvotes show how many players agree with a post: a highly upvoted post weighs more than several unnoticed ones.
- A post's rank band and mode say who is speaking; "unknown" means the post does not say.
- Code grouped the posts by keywords (shown as a hint). Regroup them as you see fit: a theme is one concern, not one keyword.
- Positive feedback matters too: what players enjoy and ask to keep.

Rules:
- Every theme cites the posts it rests on by ID in evidence (1 to 8). rankBands and modes say who raises it: every cited post with a known rank band must be within the bands you list (empty = every rank, or not stated), and the same for modes.
- entities: the units and traits the theme is about, by id from the list — only ones its posts name, the traits of a unit they name, or the units of a trait they name. A theme about the game in general (e.g. few viable compositions) may have none.
- wants: what these players ask for — change it, keep it, mixed, or unclear.
- disagreements: only real disagreements in these posts about the same thing. Each side says who holds the view, the view in one sentence, and its posts; a post belongs to one side only.
- Write concerns and context in your own words; do not quote posts (code shows the posts next to your themes).
- At most ${MAX_THEMES} themes, the most important first (by how many players raise it and how strongly).
- IDs (P1…) go only in evidence fields. In every sentence, name posts and players in words ("Master+ ranked players").`;

const postLine = (p: PostItem, themes: Map<string, string>) =>
  `${p.id} · [${p.rank === 'unknown' ? 'rank not stated' : p.rank} · ${p.mode === 'unknown' ? 'mode not stated' : p.mode} · ${p.source} · ${p.upvotes} upvotes · ${p.date}${p.thread ? ` · comment in the thread “${p.thread.slice(0, 90)}”` : ''} · code's theme: ${themes.get(p.theme) ?? p.theme}] ${p.text}`;

export function qualPrompt(pools: InvestigationPools): { system: string; user: string } {
  const themes = new Map(pools.themes.map((t) => [t.id, t.label]));
  const f = pools.feedback;
  const ents = postEntities(pools);
  const user = `## Player feedback (${pools.posts.length} posts; code removed ${f.short} very short posts and ${f.duplicates} near-duplicates of ${f.total}${f.cut ? `, and left out ${f.cut} less upvoted ones` : ''})
${pools.posts.map((p) => postLine(p, themes)).join('\n')}

## Units and traits these posts name (ids for entities)
${ents.map((e) => `${e.id} — ${e.name} (${e.kind})`).join('\n') || '(none)'}

Report the recurring concerns and disagreements in this feedback.`;
  return { system: QUAL_SYSTEM, user };
}

/** a post outside who the theme says raises it */
function misfit(p: PostItem, t: Pick<QualAnswerTheme, 'rankBands' | 'modes'>): string | null {
  if (t.rankBands.length && p.rank !== 'unknown' && !t.rankBands.includes(p.rank)) return `a ${p.rank} post`;
  if (t.modes.length && p.mode !== 'unknown' && !t.modes.includes(p.mode)) return `a ${p.mode} post`;
  return null;
}

export function checkQual(a: QualAnswer, pools: InvestigationPools): string[] {
  const problems: string[] = [];
  const byId = new Map(pools.posts.map((p) => [p.id, p]));
  const known = new Set(postEntities(pools).map((e) => e.id));
  const name = (id: string) => pools.catalog.find((x) => x.id === id)?.name ?? id;
  if (!a.themes.length && pools.posts.length) problems.push('The answer has no themes, but there is feedback to read.');
  a.themes.slice(0, MAX_THEMES).forEach((t, i) => {
    const at = `Theme ${i + 1} ("${t.title}")`;
    const unknown = t.evidence.filter((x) => !byId.has(x));
    if (unknown.length) problems.push(`${at} cites ${unknown.join(', ')}, which ${unknown.length === 1 ? 'is' : 'are'} not in the list.`);
    const posts = t.evidence.map((x) => byId.get(x)).filter((x): x is PostItem => !!x);
    if (!posts.length) {
      problems.push(`${at} cites no post: every theme needs the posts it rests on.`);
      return;
    }
    for (const p of posts) {
      const m = misfit(p, t);
      if (m) problems.push(`${at} cites ${p.id}, ${m}, but says it is raised by ${[t.rankBands.join(', '), t.modes.join(', ')].filter(Boolean).join(' · ')} players. Widen who raises it, or leave that post out.`);
    }
    const allowed = related(posts.flatMap((p) => p.mentions), pools.catalog);
    const bad = t.entities.filter((e) => !known.has(e));
    if (bad.length) problems.push(`${at} names ${bad.join(', ')}, which ${bad.length === 1 ? 'is' : 'are'} not a unit or trait id from the list.`);
    const off = t.entities.filter((e) => known.has(e) && !allowed.has(e));
    if (off.length) problems.push(`${at} is about ${off.map(name).join(', ')}, but none of its posts names ${off.length === 1 ? 'it' : 'them'}.`);
  });
  a.disagreements.forEach((d, i) => {
    const at = `Disagreement ${i + 1} ("${d.about}")`;
    for (const [k, s] of [['the first side', d.sideA], ['the second side', d.sideB]] as const) {
      const unknown = s.evidence.filter((x) => !byId.has(x));
      if (unknown.length) problems.push(`${at}: ${k} cites ${unknown.join(', ')}, which ${unknown.length === 1 ? 'is' : 'are'} not in the list.`);
      if (!s.evidence.some((x) => byId.has(x))) problems.push(`${at}: ${k} cites no post.`);
    }
    const both = d.sideA.evidence.filter((x) => d.sideB.evidence.includes(x));
    if (both.length) problems.push(`${at} puts ${both.join(', ')} on both sides; a post belongs to one side.`);
  });
  return problems;
}

export const readQual = (text: string, pools: InvestigationPools) => readJson<QualAnswer>(text, qualSchema(pools));

export function qualSpec(pools: InvestigationPools): AgentSpec<QualAnswer> {
  const prompt = qualPrompt(pools);
  return {
    role: 'qual',
    schemaName: 'qual_themes',
    schema: qualSchema(pools),
    maxTokens: 5000,
    prompt,
    retry: (prev, problems) => retryPrompt(prompt, prev, problems),
    read: (t) => readQual(t, pools),
    check: (a) => checkQual(a, pools),
    context: { pools },
  };
}

/**
 * The checked report: unknown IDs dropped; posts outside who a theme names left out of it; a theme or a disagreement
 * left out when no post of its own is left. Themes get T1…, disagreements D1….
 */
export function toThemes(a: QualAnswer, pools: InvestigationPools): { themes: Theme[]; disagreements: Disagreement[]; leftOut: Check[] } {
  const byId = new Map(pools.posts.map((p) => [p.id, p]));
  const known = new Set(postEntities(pools).map((e) => e.id));
  const themes: Theme[] = [];
  const disagreements: Disagreement[] = [];
  const leftOut: Check[] = [];
  if (a.themes.length > MAX_THEMES) leftOut.push({ kind: 'note', text: `Only the first ${MAX_THEMES} of ${a.themes.length} themes are kept.` });
  for (const t of a.themes.slice(0, MAX_THEMES)) {
    const cited = [...new Set(t.evidence.filter((x) => byId.has(x)))];
    const evidence = cited.filter((x) => !misfit(byId.get(x)!, t)).slice(0, 8);
    if (evidence.length < cited.length) leftOut.push({ kind: 'left_out', text: `"${t.title}": ${cited.length - evidence.length} post${cited.length - evidence.length === 1 ? '' : 's'} from players outside who it names ${cited.length - evidence.length === 1 ? 'was' : 'were'} left out of it.` });
    if (!evidence.length) {
      leftOut.push({ kind: 'left_out', text: `"${t.title}" was left out: no post of its own is left.` });
      continue;
    }
    const allowed = related(evidence.flatMap((x) => byId.get(x)!.mentions), pools.catalog);
    const entities = [...new Set(t.entities.filter((e) => known.has(e) && allowed.has(e)))];
    if (entities.length < t.entities.length) leftOut.push({ kind: 'note', text: `"${t.title}": units or traits its posts do not name were removed from it.` });
    themes.push({ ...t, id: `T${themes.length + 1}`, title: t.title.trim(), concern: t.concern.trim(), context: t.context.trim(), evidence, entities });
  }
  for (const d of a.disagreements) {
    const sideA = { ...d.sideA, evidence: [...new Set(d.sideA.evidence.filter((x) => byId.has(x)))] };
    const sideB = { ...d.sideB, evidence: [...new Set(d.sideB.evidence.filter((x) => byId.has(x) && !sideA.evidence.includes(x)))] };
    if (!sideA.evidence.length || !sideB.evidence.length) {
      leftOut.push({ kind: 'left_out', text: `The disagreement "${d.about}" was left out: one side has no post of its own.` });
      continue;
    }
    const entities = [...new Set(d.entities.filter((e) => known.has(e)))];
    disagreements.push({ ...d, id: `D${disagreements.length + 1}`, about: d.about.trim(), entities, sideA, sideB });
  }
  return { themes, disagreements, leftOut };
}
