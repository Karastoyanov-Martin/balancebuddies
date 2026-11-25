/*
 * Core Task 1 · the Synthesizing Agent (GPT-6 Luna, reasoning medium by default). Reads the two checked reports — the
 * Quantitative Agent's findings (F1…) and the Qualitative Agent's themes and disagreements (T1…, D1…) — with code's
 * list of where they name the same units and traits, and produces the balance-issue candidates the designer chooses
 * from: what the problem is, where it shows, whether statistics and feedback agree, which findings and themes it rests
 * on, and the units and traits a change could touch. Code checks the IDs, that "agree" has both sources, that each
 * issue is about units and traits its own evidence names, and that no two issues share their main unit or trait.
 *
 * Out: `IssueCandidate[]` — the shape Tasks 2 and 3 read (id `issue-<main id>`, title, summary, conditions,
 * agreement, confidence, quant/qual lines, affected, suggested communities) plus `basis`: the findings, themes and
 * disagreements it rests on, for the page.
 */
import type { IssueCandidate } from '../analysis';
import { arr, ids, obj, str, type JsonSchema } from '../../negotiation/schema';
import { listWords, readJson, retryPrompt, type AgentSpec, type Check } from './common';
import { itemName, related, type CatalogEntry, type InvestigationInput, type InvestigationPools } from './pools';
import type { Finding } from './quant';
import type { Disagreement, Theme } from './qual';

export const COMMUNITY_KINDS = ['competitive', 'casual', 'friends', 'beginners', 'comp_players', 'other'] as const;
export type CommunityKind = (typeof COMMUNITY_KINDS)[number];
export type Agreement = 'agree' | 'partial' | 'conflict';
export type Confidence = 'high' | 'medium' | 'low';

export interface SynthAnswerIssue {
  title: string;
  summary: string;
  conditions: string;
  main: string;
  affected: string[];
  findings: string[];
  themes: string[];
  disagreements: string[];
  agreement: Agreement;
  agreementNote: string;
  confidence: Confidence;
  communities: CommunityKind[];
}
export interface SynthAnswer {
  issues: SynthAnswerIssue[];
  unused: { id: string; why: string }[];
  note: string;
}

export interface SynthContext {
  pools: InvestigationPools;
  findings: Finding[];
  themes: Theme[];
  disagreements: Disagreement[];
  notes: { quant: string; qual: string };
  /** for the rule-based synthesis (the low-fidelity prototype's rules read the raw evidence) */
  input?: InvestigationInput;
}

export const MAX_ISSUES = 5;

/** the units and traits both reports talk about, and their traits and units */
export function reportEntities(ctx: SynthContext): CatalogEntry[] {
  const named = [...ctx.findings.flatMap((f) => f.entities), ...ctx.themes.flatMap((t) => t.entities), ...ctx.disagreements.flatMap((d) => d.entities)];
  const ids = related(named, ctx.pools.catalog);
  return ctx.pools.catalog.filter((e) => ids.has(e.id));
}

/** Where the two reports meet: for each unit or trait, the findings and themes that name it. */
export function crossReference(ctx: SynthContext): { id: string; name: string; findings: string[]; themes: string[]; disagreements: string[] }[] {
  const out = new Map<string, { id: string; name: string; findings: string[]; themes: string[]; disagreements: string[] }>();
  const add = (id: string, k: 'findings' | 'themes' | 'disagreements', ref: string) => {
    const e = ctx.pools.catalog.find((x) => x.id === id);
    if (!e) return;
    const row = out.get(id) ?? { id, name: e.name, findings: [], themes: [], disagreements: [] };
    if (!row[k].includes(ref)) row[k].push(ref);
    out.set(id, row);
  };
  for (const f of ctx.findings) for (const e of f.entities) add(e, 'findings', f.id);
  for (const t of ctx.themes) for (const e of t.entities) add(e, 'themes', t.id);
  for (const d of ctx.disagreements) for (const e of d.entities) add(e, 'disagreements', d.id);
  return [...out.values()].sort((a, b) => b.findings.length + b.themes.length - (a.findings.length + a.themes.length));
}

export function synthSchema(ctx: SynthContext): JsonSchema {
  const ents = reportEntities(ctx).map((e) => e.id);
  return obj({
    issues: arr(
      obj({
        title: str('the issue in one line, at most 14 words'),
        summary: str('2–3 sentences: what the problem is and what shows it'),
        conditions: str('where it shows: rank bands, modes, fight length, game stage — only what the reports say'),
        main: ids(ents, 'the one unit or trait the issue is about'),
        affected: arr(ids(ents), 'every unit and trait a change for this issue could touch'),
        findings: arr(ids(ctx.findings.map((f) => f.id)), 'the statistics findings it rests on'),
        themes: arr(ids(ctx.themes.map((t) => t.id)), 'the feedback themes it rests on'),
        disagreements: arr(ids(ctx.disagreements.map((d) => d.id)), 'the players’ disagreements about it'),
        agreement: str('do statistics and feedback agree?', ['agree', 'partial', 'conflict']),
        agreementNote: str('one or two sentences: where they agree or conflict'),
        confidence: str(undefined, ['high', 'medium', 'low']),
        communities: arr(str(undefined, [...COMMUNITY_KINDS]), 'the player groups it affects'),
      }),
      `the balance-issue candidates, the most important first (at most ${MAX_ISSUES})`,
    ),
    unused: arr(obj({ id: ids([...ctx.findings.map((f) => f.id), ...ctx.themes.map((t) => t.id)]), why: str('one sentence') }), 'each finding or theme used in no issue'),
    note: str('one or two sentences for the designer: what this report cannot tell yet'),
  });
}

export const SYNTH_SYSTEM = `You are the Synthesizing Agent in BalanceBuddies, a design-review tool for a TFT-style auto-battler (Teamfight Tactics Set 18, patch 18.5). Two agents analysed the evidence separately and code checked their reports: the Quantitative Agent's findings from gameplay statistics (F1…) and the Qualitative Agent's themes and disagreements from player feedback (T1…, D1…). You compare them and write the balance-issue candidates a game designer will choose from. An issue is one balance problem — a unit, trait or composition that is too strong or too weak somewhere, or a design that frustrates players — with the evidence for it from both sides.

What to do:
- Match findings and themes about the same units and traits (code lists where the reports meet). Where both sources point the same way, they agree. Where only one source shows it, it is partial. Where they point different ways — a unit players call overpowered that places near neutral, or players split on it — it is a conflict.
- conditions: where it shows (rank bands, modes, fight length, game stage) — only what the reports say.
- main: the one unit or trait the issue is about (for a composition, its key trait or unit). affected: every unit and trait a balance change for this issue could touch, from the findings and themes it rests on. No two issues share a main.
- confidence: high when both sources agree on broad evidence; medium when partial or thin; low when they conflict or rest on very little.
- communities: the player groups the issue affects — competitive (high-rank ranked), casual, friends (Double Up), beginners, comp_players (players of that composition), other.
- unused: every finding or theme you used in no issue, with one sentence why (positive feedback to keep, noise, too thin…).
- At most ${MAX_ISSUES} issues, the most important first (how strongly and broadly the evidence shows it). Fewer is fine.
- IDs (F1, T1, D1…) and unit or trait ids go only in their fields. In every sentence, write in words.`;

export function synthPrompt(ctx: SynthContext): { system: string; user: string } {
  const name = (id: string) => ctx.pools.catalog.find((e) => e.id === id)?.name ?? id;
  const names = (xs: string[]) => xs.map(name).join(', ') || 'none';
  const posts = new Map(ctx.pools.posts.map((p) => [p.id, p]));
  const who = (bands: string[], modes: string[]) => [bands.join(', ') || 'every rank', modes.join(', ') || 'every mode'].join(' · ');
  const f = ctx.findings
    .map((x) => `${x.id} · [${x.severity} · ${x.kind} · ${x.rankBands.join(', ') || 'every rank'} · about: ${names(x.entities)}] ${x.title}. ${x.summary}${x.context ? ` Context: ${x.context}` : ''}`)
    .join('\n');
  const t = ctx.themes
    .map((x) => {
      const ps = x.evidence.map((id) => posts.get(id)!).filter(Boolean);
      const up = ps.reduce((a, p) => a + p.upvotes, 0);
      return `${x.id} · [${x.tone} · wants: ${x.wants} · ${who(x.rankBands, x.modes)} · ${ps.length} post${ps.length === 1 ? '' : 's'}, ${up} upvotes · about: ${names(x.entities)}] ${x.title}. ${x.concern}${x.context ? ` Context: ${x.context}` : ''}`;
    })
    .join('\n');
  const d = ctx.disagreements.map((x) => `${x.id} · [about: ${names(x.entities)}] ${x.about} — ${x.sideA.who}: ${x.sideA.view} / ${x.sideB.who}: ${x.sideB.view}`).join('\n');
  const meet = crossReference(ctx)
    .map((r) => `- ${r.name} (${r.id}): statistics ${r.findings.join(', ') || '—'} · feedback ${[...r.themes, ...r.disagreements].join(', ') || '—'}`)
    .join('\n');
  const ents = reportEntities(ctx).map((e) => `${e.id} — ${e.name} (${e.kind})`).join('\n');
  const user = `## Quantitative Agent: findings from the statistics
${f || '(no findings)'}
Its note: ${ctx.notes.quant || '—'}

## Qualitative Agent: themes from the player feedback
${t || '(no themes)'}
${d ? `\nDisagreements between players:\n${d}` : ''}
Its note: ${ctx.notes.qual || '—'}

## Where the reports meet (code: the units and traits each finding and theme names)
${meet || '(they name no unit or trait in common)'}

## Units and traits (ids for main and affected)
${ents || '(none)'}

Write the balance-issue candidates.`;
  return { system: SYNTH_SYSTEM, user };
}

export function checkSynth(a: SynthAnswer, ctx: SynthContext): string[] {
  const problems: string[] = [];
  const F = new Map(ctx.findings.map((x) => [x.id, x]));
  const T = new Map(ctx.themes.map((x) => [x.id, x]));
  const D = new Map(ctx.disagreements.map((x) => [x.id, x]));
  const known = new Set(reportEntities(ctx).map((e) => e.id));
  const name = (id: string) => ctx.pools.catalog.find((e) => e.id === id)?.name ?? id;
  if (!a.issues.length && (ctx.findings.length || ctx.themes.length)) problems.push('The answer has no issue candidates, but the reports have findings and themes.');
  const mains = new Map<string, number>();
  a.issues.slice(0, MAX_ISSUES).forEach((x, i) => {
    const at = `Issue ${i + 1} ("${x.title}")`;
    const unknown = [...x.findings.filter((id) => !F.has(id)), ...x.themes.filter((id) => !T.has(id)), ...x.disagreements.filter((id) => !D.has(id))];
    if (unknown.length) problems.push(`${at} cites ${unknown.join(', ')}, which ${unknown.length === 1 ? 'is' : 'are'} not in the reports.`);
    const fs = x.findings.filter((id) => F.has(id));
    const ts = x.themes.filter((id) => T.has(id));
    const ds = x.disagreements.filter((id) => D.has(id));
    if (!fs.length && !ts.length) {
      problems.push(`${at} rests on no finding and no theme.`);
      return;
    }
    if (x.agreement === 'agree' && (!fs.length || !ts.length)) problems.push(`${at} says statistics and feedback agree, but cites only ${fs.length ? 'findings' : 'themes'}: call it partial, or cite the ${fs.length ? 'themes' : 'findings'} that agree.`);
    const bad = [x.main, ...x.affected].filter((e) => !known.has(e));
    if (bad.length) problems.push(`${at} names ${[...new Set(bad)].join(', ')}, which ${bad.length === 1 ? 'is' : 'are'} not a unit or trait id from the list.`);
    const allowed = related([...fs.flatMap((id) => F.get(id)!.entities), ...ts.flatMap((id) => T.get(id)!.entities), ...ds.flatMap((id) => D.get(id)!.entities)], ctx.pools.catalog);
    if (known.has(x.main) && !allowed.has(x.main)) problems.push(`${at} is about ${name(x.main)}, but none of the findings and themes it cites is about ${name(x.main)}.`);
    const off = x.affected.filter((e) => known.has(e) && e !== x.main && !allowed.has(e));
    if (off.length) problems.push(`${at} lists ${off.map(name).join(', ')} as affected, but none of its findings and themes is about ${off.length === 1 ? 'it' : 'them'}.`);
    if (mains.has(x.main)) problems.push(`${at} and issue ${mains.get(x.main)! + 1} are both about ${name(x.main)}: merge them, or give each its own main unit or trait.`);
    else mains.set(x.main, i);
  });
  return problems;
}

export const readSynth = (text: string, ctx: SynthContext) => readJson<SynthAnswer>(text, synthSchema(ctx));

export function synthSpec(ctx: SynthContext): AgentSpec<SynthAnswer> {
  const prompt = synthPrompt(ctx);
  return {
    role: 'synth',
    schemaName: 'issue_candidates',
    schema: synthSchema(ctx),
    maxTokens: 6000,
    prompt,
    retry: (prev, problems) => retryPrompt(prompt, prev, problems),
    read: (t) => readSynth(t, ctx),
    check: (a) => checkSynth(a, ctx),
    context: ctx,
  };
}

// ───────────────────────── IDs into words ─────────────────────────

const REF = /\b([FTDSP])(\d+)\b/g;

/** Any ID in a sentence, in words: findings and themes by title, rows and posts by what they are. */
export function readable(text: string, ctx: Pick<SynthContext, 'pools' | 'findings' | 'themes' | 'disagreements'>): string {
  return text.replace(REF, (m, k: string) => {
    if (k === 'F') {
      const f = ctx.findings.find((x) => x.id === m);
      return f ? `the finding "${f.title}"` : m;
    }
    if (k === 'T') {
      const t = ctx.themes.find((x) => x.id === m);
      return t ? `the theme "${t.title}"` : m;
    }
    if (k === 'D') {
      const d = ctx.disagreements.find((x) => x.id === m);
      return d ? `the disagreement about ${d.about.replace(/\.$/, '').replace(/^./, (c) => c.toLowerCase())}` : m;
    }
    return itemName(m, ctx.pools) ?? m;
  });
}

// ───────────────────────── into the shape Tasks 2 and 3 read ─────────────────────────

const CONFIDENCE: Record<Confidence, number> = { high: 0.85, medium: 0.65, low: 0.4 };

export function toIssues(a: SynthAnswer, ctx: SynthContext, origin: 'agent' | 'rule-based'): { issues: IssueCandidate[]; leftOut: Check[] } {
  const F = new Map(ctx.findings.map((x) => [x.id, x]));
  const T = new Map(ctx.themes.map((x) => [x.id, x]));
  const D = new Map(ctx.disagreements.map((x) => [x.id, x]));
  const known = new Set(reportEntities(ctx).map((e) => e.id));
  const posts = new Map(ctx.pools.posts.map((p) => [p.id, p]));
  const name = (id: string) => ctx.pools.catalog.find((e) => e.id === id)?.name ?? id;
  const words = (s: string) => readable(s.trim(), ctx);
  const issues: IssueCandidate[] = [];
  const leftOut: Check[] = [];
  if (a.issues.length > MAX_ISSUES) leftOut.push({ kind: 'note', text: `Only the first ${MAX_ISSUES} of ${a.issues.length} issue candidates are kept.` });
  for (const x of a.issues.slice(0, MAX_ISSUES)) {
    const title = words(x.title);
    const findings = [...new Set(x.findings.filter((id) => F.has(id)))];
    const themes = [...new Set(x.themes.filter((id) => T.has(id)))];
    const disagreements = [...new Set(x.disagreements.filter((id) => D.has(id)))];
    if (!findings.length && !themes.length) {
      leftOut.push({ kind: 'left_out', text: `"${title}" was left out: it rests on no finding and no theme.` });
      continue;
    }
    const allowed = related([...findings.flatMap((id) => F.get(id)!.entities), ...themes.flatMap((id) => T.get(id)!.entities), ...disagreements.flatMap((id) => D.get(id)!.entities)], ctx.pools.catalog);
    let main = known.has(x.main) && allowed.has(x.main) ? x.main : x.affected.find((e) => known.has(e) && allowed.has(e));
    if (!main) {
      leftOut.push({ kind: 'left_out', text: `"${title}" was left out: none of the units and traits it names is in the findings and themes it rests on.` });
      continue;
    }
    if (issues.some((i) => i.id === `issue-${main}`)) {
      leftOut.push({ kind: 'left_out', text: `"${title}" was left out: an issue above is already about ${name(main!)}.` });
      continue;
    }
    if (main !== x.main) leftOut.push({ kind: 'note', text: `"${title}": its main unit or trait became ${name(main)} (the one it named is not in its evidence).` });
    const affected = [main, ...x.affected.filter((e) => e !== main && known.has(e) && allowed.has(e))];
    // the label must match the evidence: one source cannot agree, and a thin or split issue is not "high"
    let agreement = x.agreement;
    if (agreement === 'agree' && (!findings.length || !themes.length)) {
      agreement = 'partial';
      leftOut.push({ kind: 'note', text: `"${title}": "agree" became "partial" — it rests on ${findings.length ? 'statistics' : 'feedback'} only.` });
    }
    let confidence = CONFIDENCE[x.confidence];
    if ((agreement !== 'agree' || findings.length + themes.length < 2) && confidence > CONFIDENCE.medium) {
      confidence = CONFIDENCE.medium;
      leftOut.push({ kind: 'note', text: `"${title}": confidence lowered to medium — ${agreement !== 'agree' ? `the sources ${agreement === 'conflict' ? 'conflict' : 'only partly agree'}` : 'it rests on one finding or theme'}.` });
    }
    const quant = findings.map((id) => {
      const f = F.get(id)!;
      return `${words(f.title)}. ${words(f.summary)}`;
    });
    const qual = [
      ...themes.map((id) => {
        const t = T.get(id)!;
        const ps = t.evidence.map((p) => posts.get(p)).filter(Boolean);
        const whoBits = [t.rankBands.length ? t.rankBands.join(', ') : '', t.modes.length ? t.modes.join(', ') : ''].filter(Boolean).join(' · ');
        return `${words(t.title)}: ${words(t.concern)} (${ps.length} post${ps.length === 1 ? '' : 's'}${whoBits ? `, ${whoBits}` : ''})`;
      }),
      ...disagreements.map((id) => {
        const d = D.get(id)!;
        return `Players disagree: ${words(d.about)} ${d.sideA.who}: ${words(d.sideA.view)} ${d.sideB.who}: ${words(d.sideB.view)}`;
      }),
    ];
    const communities = [...new Set(x.communities.filter((c) => c !== 'other').map((c) => (c === 'comp_players' ? `${main}_fans` : c)))];
    issues.push({
      id: `issue-${main}`,
      title,
      summary: words(x.summary),
      conditions: words(x.conditions),
      agreement,
      agreementNote: words(x.agreementNote),
      confidence,
      quant,
      qual,
      affected,
      suggestedCommunities: communities.length ? communities : ['competitive', 'casual'],
      basis: { findings, themes, disagreements },
      origin,
    });
  }
  const used = new Set(issues.flatMap((i) => [...(i.basis?.findings ?? []), ...(i.basis?.themes ?? [])]));
  const explained = new Set(a.unused.map((u) => u.id));
  const silent = [...ctx.findings.map((f) => f.id), ...ctx.themes.map((t) => t.id)].filter((id) => !used.has(id) && !explained.has(id));
  if (silent.length) leftOut.push({ kind: 'note', text: `Not used and not explained: ${listWords(silent.map((id) => readable(id, ctx)))}.` });
  return { issues, leftOut };
}
