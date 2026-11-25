/*
 * Core Task 1 · the Quantitative Agent (GPT-6 Luna, reasoning medium). Reads every statistics row code could read and
 * reports the notable patterns — what over- or under-performs, where (rank bands), popularity that is not strength,
 * units that beat their cost tier — each citing the rows it rests on. Code checks that every number it writes is in
 * those rows, that the units and traits it names are the rows' own, and that each rank band it names has a row.
 */
import { arr, ids, obj, str, type JsonSchema } from '../../negotiation/schema';
import { readJson, retryPrompt, type AgentSpec, type Check } from './common';
import { BANDS, related, unsupportedNumbers, type CatalogEntry, type InvestigationPools, type RankBand, type StatItem } from './pools';

export const QUANT_KINDS = ['over', 'under', 'rank_split', 'popular_not_strong', 'cost_outlier', 'other'] as const;
export type QuantKind = (typeof QUANT_KINDS)[number];
export type Severity = 'high' | 'medium' | 'low';

export interface QuantAnswerFinding {
  title: string;
  kind: QuantKind;
  summary: string;
  context: string;
  rankBands: RankBand[];
  entities: string[];
  severity: Severity;
  evidence: string[];
}
export interface QuantAnswer {
  findings: QuantAnswerFinding[];
  note: string;
}

/** a checked finding, as the Synthesizing Agent and the page read it */
export interface Finding extends QuantAnswerFinding {
  /** F1… (this run only) */
  id: string;
}

export const MAX_FINDINGS = 8;

/** the units and traits the statistics name, and their traits and units (what a finding may be about) */
export function statEntities(pools: InvestigationPools): CatalogEntry[] {
  const ids = related(pools.stats.flatMap((s) => s.mentions), pools.catalog);
  return pools.catalog.filter((e) => ids.has(e.id));
}

export function quantSchema(pools: InvestigationPools): JsonSchema {
  return obj({
    findings: arr(
      obj({
        title: str('a short headline, at most 12 words'),
        kind: str('the kind of pattern', [...QUANT_KINDS]),
        summary: str('1–2 sentences: the pattern and its numbers; every number from the rows cited in evidence'),
        context: str('one sentence: what in the game could explain it (trait levels, unit cost, fight length) — or "" '),
        rankBands: arr(str(undefined, BANDS), 'where it shows; empty = at every rank'),
        entities: arr(ids(statEntities(pools).map((e) => e.id)), 'the units and traits the pattern is about'),
        severity: str('how much it matters for balance', ['high', 'medium', 'low']),
        evidence: arr(ids(pools.stats.map((s) => s.id)), 'the rows it rests on: 1 to 8 IDs'),
      }),
      `the notable patterns, the most important first (at most ${MAX_FINDINGS})`,
    ),
    note: str('one or two sentences for the Synthesizing Agent: what these statistics cannot show'),
  });
}

export const QUANT_SYSTEM = `You are the Quantitative Agent in BalanceBuddies, a design-review tool for a TFT-style auto-battler (Teamfight Tactics Set 18, patch 18.5). A game designer asked the system to investigate balance. You read the gameplay statistics and report the notable patterns: compositions or units that over- or under-perform, differences between rank bands, popularity that does not match strength, units that beat their cost tier — and what in the game could explain them. A Synthesizing Agent compares your report with a Qualitative Agent's reading of player feedback, so report what the numbers show, not what players feel.

How to read the statistics:
- Average placement runs from 1 to 8; 4.5 is neutral; lower is stronger. A top-4 rate above 50% is better than average.
- Pick rate is popularity, not power: a high pick rate with a near-neutral placement is a pattern of its own (popular, not strong).
- A difference of about 0.1 placement is noise; 0.3 or more is a pattern.
- Rows marked "computed by code" are summaries you may cite like any row.

Rules:
- Every finding cites the rows it rests on by ID in evidence (1 to 8). Every number in its title and summary must appear in those rows (rounded the way you write it) or be the difference between two of their numbers.
- entities: the units and traits the pattern is about, by id from the list. A composition's name names them ("Riftbeast Elder Dragon" = the Riftbeast trait and the Elder Dragon unit). Only ones a cited row names, or the traits of a unit it names.
- rankBands: where the pattern shows; empty when it shows at every rank. Each band you list needs a cited row at that band or an all-ranks row.
- context: one sentence on what in the game could explain the pattern (trait levels, unit cost, long fights), only from the game rules you know — or "" when the numbers do not say.
- At most ${MAX_FINDINGS} findings, the most important first. Include the weakest compositions when they could be candidates for compensation.
- IDs (S1…) go only in evidence. In every sentence, name a row in words ("Riftbeast Elder Dragon at Master+").`;

const entityLine = (e: CatalogEntry, catalog: CatalogEntry[]) => {
  const name = (id: string) => catalog.find((x) => x.id === id)?.name ?? id;
  return e.kind === 'unit' ? `${e.id} — ${e.name} (unit, ${e.cost}-cost; traits: ${(e.traits ?? []).map(name).join(', ') || 'none'})` : `${e.id} — ${e.name} (trait)`;
};

export function quantPrompt(pools: InvestigationPools): { system: string; user: string } {
  const ents = statEntities(pools);
  const user = `## Statistics (${pools.stats.length} rows from ${pools.tables.read.join(', ') || 'no table'})
${pools.stats.map((s) => `${s.id} · ${s.text} [${s.source}]`).join('\n')}
${pools.tables.unread.length ? `\nTables code could not read: ${pools.tables.unread.join(', ')}.` : ''}${pools.statsCut ? `\n${pools.statsCut} more rows were left out of this list.` : ''}

## Units and traits these rows name (ids for entities)
${ents.map((e) => entityLine(e, pools.catalog)).join('\n') || '(none)'}

Report the notable patterns in these statistics.`;
  return { system: QUANT_SYSTEM, user };
}

/** Code's checks of the Quantitative Agent's answer: each problem in words, to send back. */
export function checkQuant(a: QuantAnswer, pools: InvestigationPools): string[] {
  const problems: string[] = [];
  const byId = new Map(pools.stats.map((s) => [s.id, s]));
  const known = new Set(statEntities(pools).map((e) => e.id));
  if (!a.findings.length && pools.stats.length) problems.push('The answer has no findings, but there are statistics to read.');
  a.findings.slice(0, MAX_FINDINGS).forEach((f, i) => {
    const at = `Finding ${i + 1} ("${f.title}")`;
    const unknown = f.evidence.filter((x) => !byId.has(x));
    if (unknown.length) problems.push(`${at} cites ${unknown.join(', ')}, which ${unknown.length === 1 ? 'is' : 'are'} not in the list.`);
    const rows = f.evidence.map((x) => byId.get(x)).filter((x): x is StatItem => !!x);
    if (!rows.length) {
      problems.push(`${at} cites no row: every finding needs the rows it rests on.`);
      return;
    }
    const allowed = related(rows.flatMap((r) => r.mentions), pools.catalog);
    const bad = f.entities.filter((e) => !known.has(e));
    if (bad.length) problems.push(`${at} names ${bad.join(', ')}, which ${bad.length === 1 ? 'is' : 'are'} not a unit or trait id from the list.`);
    const off = f.entities.filter((e) => known.has(e) && !allowed.has(e));
    if (off.length) problems.push(`${at} is about ${off.map((e) => pools.catalog.find((x) => x.id === e)?.name ?? e).join(', ')}, but none of its rows names ${off.length === 1 ? 'it' : 'them'}.`);
    const nums = unsupportedNumbers(`${f.title} ${f.summary}`, rows);
    if (nums.length) problems.push(`${at} writes ${nums.join(', ')}, which ${nums.length === 1 ? 'is' : 'are'} not in its rows (nor a difference of two of their numbers). Cite the rows that hold ${nums.length === 1 ? 'it' : 'them'}, or leave ${nums.length === 1 ? 'it' : 'them'} out.`);
    const bands = f.rankBands.filter((b) => !rows.some((r) => r.rank === b || r.rank === 'all'));
    if (bands.length) problems.push(`${at} says it shows at ${bands.join(', ')}, but cites no row there.`);
  });
  return problems;
}

export const readQuant = (text: string, pools: InvestigationPools) => readJson<QuantAnswer>(text, quantSchema(pools));

export function quantSpec(pools: InvestigationPools): AgentSpec<QuantAnswer> {
  const prompt = quantPrompt(pools);
  return {
    role: 'quant',
    schemaName: 'quant_findings',
    schema: quantSchema(pools),
    maxTokens: 5000,
    prompt,
    retry: (prev, problems) => retryPrompt(prompt, prev, problems),
    read: (t) => readQuant(t, pools),
    check: (a) => checkQuant(a, pools),
    context: { pools },
  };
}

/**
 * The checked report: unknown IDs dropped; a finding left out when no row of its own is left, or when it still writes
 * numbers its rows do not hold. Findings get F1… in order.
 */
export function toFindings(a: QuantAnswer, pools: InvestigationPools): { findings: Finding[]; leftOut: Check[] } {
  const byId = new Map(pools.stats.map((s) => [s.id, s]));
  const known = new Set(statEntities(pools).map((e) => e.id));
  const findings: Finding[] = [];
  const leftOut: Check[] = [];
  if (a.findings.length > MAX_FINDINGS) leftOut.push({ kind: 'note', text: `Only the first ${MAX_FINDINGS} of ${a.findings.length} findings are kept.` });
  for (const f of a.findings.slice(0, MAX_FINDINGS)) {
    const evidence = [...new Set(f.evidence.filter((x) => byId.has(x)))].slice(0, 8);
    const rows = evidence.map((x) => byId.get(x)!);
    if (!rows.length) {
      leftOut.push({ kind: 'left_out', text: `"${f.title}" was left out: it cites no row from the statistics.` });
      continue;
    }
    const nums = unsupportedNumbers(`${f.title} ${f.summary}`, rows);
    if (nums.length) {
      leftOut.push({ kind: 'left_out', text: `"${f.title}" was left out: it writes ${nums.join(', ')}, which its rows do not hold.` });
      continue;
    }
    const allowed = related(rows.flatMap((r) => r.mentions), pools.catalog);
    const entities = [...new Set(f.entities.filter((e) => known.has(e) && allowed.has(e)))];
    if (entities.length < f.entities.length) leftOut.push({ kind: 'note', text: `"${f.title}": units or traits its rows do not name were removed from it.` });
    const rankBands = f.rankBands.filter((b) => rows.some((r) => r.rank === b || r.rank === 'all'));
    findings.push({ ...f, id: `F${findings.length + 1}`, title: f.title.trim(), summary: f.summary.trim(), context: f.context.trim(), evidence, entities, rankBands });
  }
  return { findings, leftOut };
}
