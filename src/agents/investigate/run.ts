/*
 * Core Task 1 · one investigation: code builds the evidence pools, the Quantitative and Qualitative Agents read them
 * in parallel (each answer checked by code and sent back once), and the Synthesizing Agent compares the two checked
 * reports and writes the issue candidates (checked and sent back the same way). Every agent call, every check and the
 * reports are kept in the run record (saved by the dev server under runs/analysis/).
 */
import type { IssueCandidate } from '../analysis';
import type { GameData } from '../../sim/types';
import { askChecked, askCheckedNow, usageOf, type AgentCall, type AgentClient, type Asked, type Check, type Role } from './common';
import { buildPools, type InvestigationInput, type InvestigationPools } from './pools';
import { quantSpec, toFindings, type Finding, type QuantAnswer } from './quant';
import { qualSpec, toThemes, type Disagreement, type QualAnswer, type Theme } from './qual';
import { RuleBasedInvestigationClient } from './rulebased';
import { readable, synthSpec, toIssues, type SynthAnswer, type SynthContext } from './synth';

/** 0.1: first live Task 1 agents (24 Nov) */
export const INVESTIGATION_PROMPT_VERSION = 'bb-task1-agents/0.1';

export interface AgentInfo {
  name: string;
  model: string;
  reasoning: string | null;
}

export interface AgentPart {
  agent: AgentInfo;
  startedAt: string;
  finishedAt: string;
  /** the agent's note for the next agent / the designer */
  note: string;
  /** what code did with its answer, in words */
  checks: Check[];
  calls: AgentCall[];
  usage: ReturnType<typeof usageOf>;
  /** the answer could not be read (the run went on without this side) */
  failed?: string;
}

export interface InvestigationRun {
  schema: 'balancebuddies.investigation/0.1';
  promptVersion: string;
  startedAt: string;
  finishedAt: string;
  pools: InvestigationPools;
  quant: AgentPart & { findings: Finding[] };
  qual: AgentPart & { themes: Theme[]; disagreements: Disagreement[] };
  synth: AgentPart & { issues: IssueCandidate[]; unused: { id: string; why: string }[] };
  usage: ReturnType<typeof usageOf>;
}

export type InvestigationEvent = { agent: 'code' | Role; state: 'start' | 'thinking' | 'checking' | 'sent_back' | 'done' | 'failed'; text: string };

export interface InvestigateOptions {
  data: GameData;
  reasoning?: Partial<Record<Role, string | null>>;
  onEvent?: (e: InvestigationEvent) => void;
  now?: () => string;
}

const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? '' : 's'}`;

export function poolsLine(pools: InvestigationPools): string {
  const f = pools.feedback;
  return `Code read ${plural(pools.tables.read.length, 'table')} (${plural(pools.stats.length, 'statistics row')}) and kept ${f.kept} of ${plural(f.total, 'post')} (${f.short} too short, ${plural(f.duplicates, 'near-duplicate')}).`;
}

const info = (c: { name: string; model: string }, reasoning: string | null | undefined): AgentInfo => ({ name: c.name, model: c.model, reasoning: c.name === 'rule-based' ? null : reasoning ?? null });

/** checks and notes with every ID in words */
function words<T extends AgentPart>(part: T, ctx: Pick<SynthContext, 'pools' | 'findings' | 'themes' | 'disagreements'>): T {
  return { ...part, note: readable(part.note, ctx), checks: part.checks.map((c) => ({ ...c, text: readable(c.text, ctx) })) };
}

function quantPart(asked: Asked<QuantAnswer> | Error, pools: InvestigationPools, agent: AgentInfo, startedAt: string, finishedAt: string): InvestigationRun['quant'] {
  if (asked instanceof Error) return { agent, startedAt, finishedAt, note: '', checks: [{ kind: 'open', text: asked.message }], calls: [], usage: usageOf([]), failed: asked.message, findings: [] };
  const { findings, leftOut } = toFindings(asked.answer, pools);
  return { agent, startedAt, finishedAt, note: asked.answer.note.trim(), checks: [...asked.checks, ...leftOut], calls: asked.calls, usage: usageOf(asked.calls), findings };
}

function qualPart(asked: Asked<QualAnswer> | Error, pools: InvestigationPools, agent: AgentInfo, startedAt: string, finishedAt: string): InvestigationRun['qual'] {
  if (asked instanceof Error) return { agent, startedAt, finishedAt, note: '', checks: [{ kind: 'open', text: asked.message }], calls: [], usage: usageOf([]), failed: asked.message, themes: [], disagreements: [] };
  const { themes, disagreements, leftOut } = toThemes(asked.answer, pools);
  return { agent, startedAt, finishedAt, note: asked.answer.note.trim(), checks: [...asked.checks, ...leftOut], calls: asked.calls, usage: usageOf(asked.calls), themes, disagreements };
}

function synthPart(asked: Asked<SynthAnswer>, ctx: SynthContext, agent: AgentInfo, startedAt: string, finishedAt: string, origin: 'agent' | 'rule-based'): InvestigationRun['synth'] {
  const { issues, leftOut } = toIssues(asked.answer, ctx, origin);
  const unused = asked.answer.unused.filter((u) => ctx.findings.some((f) => f.id === u.id) || ctx.themes.some((t) => t.id === u.id)).map((u) => ({ id: u.id, why: readable(u.why.trim(), ctx) }));
  return { agent, startedAt, finishedAt, note: asked.answer.note.trim(), checks: [...asked.checks, ...leftOut], calls: asked.calls, usage: usageOf(asked.calls), issues, unused };
}

function record(pools: InvestigationPools, quant: InvestigationRun['quant'], qual: InvestigationRun['qual'], synth: InvestigationRun['synth'], startedAt: string, finishedAt: string): InvestigationRun {
  const ctx = { pools, findings: quant.findings, themes: qual.themes, disagreements: qual.disagreements };
  const all = [...quant.calls, ...qual.calls, ...synth.calls];
  return {
    schema: 'balancebuddies.investigation/0.1',
    promptVersion: INVESTIGATION_PROMPT_VERSION,
    startedAt,
    finishedAt,
    pools,
    quant: words(quant, ctx),
    qual: words(qual, ctx),
    synth: words(synth, ctx),
    usage: usageOf(all),
  };
}

const findingsLine = (n: number) => `${plural(n, 'finding')} kept after the check.`;
const themesLine = (t: number, d: number) => `${plural(t, 'theme')}${d ? ` and ${plural(d, 'disagreement')}` : ''} kept after the check.`;

/** One investigation with live (or test) agents. */
export async function runInvestigation(input: InvestigationInput, clients: Record<Role, AgentClient>, opts: InvestigateOptions): Promise<InvestigationRun> {
  const now = opts.now ?? (() => new Date().toISOString());
  const emit = opts.onEvent ?? (() => {});
  const startedAt = now();
  const pools = buildPools(input, opts.data);
  emit({ agent: 'code', state: 'done', text: poolsLine(pools) });
  if (!pools.stats.length && !pools.posts.length) throw new Error('There is no evidence to analyse: add statistics or feedback in step 1.');

  const analyst = async <A>(role: 'quant' | 'qual', spec: Parameters<typeof askChecked<A>>[1]) => {
    const t0 = now();
    emit({ agent: role, state: 'start', text: role === 'quant' ? `Reading ${plural(pools.stats.length, 'statistics row')}…` : `Reading ${plural(pools.posts.length, 'post')}…` });
    try {
      const asked = await askChecked(clients[role], spec, (state, text) => emit({ agent: role, state, text }));
      return { asked, t0, t1: now() };
    } catch (e) {
      emit({ agent: role, state: 'failed', text: (e as Error).message });
      return { asked: e as Error, t0, t1: now() };
    }
  };
  const [q, l] = await Promise.all([
    pools.stats.length ? analyst<QuantAnswer>('quant', quantSpec(pools)) : Promise.resolve({ asked: new Error('No statistics to read.'), t0: now(), t1: now() }),
    pools.posts.length ? analyst<QualAnswer>('qual', qualSpec(pools)) : Promise.resolve({ asked: new Error('No player feedback to read.'), t0: now(), t1: now() }),
  ]);
  const quant = quantPart(q.asked, pools, info(clients.quant, opts.reasoning?.quant), q.t0, q.t1);
  const qual = qualPart(l.asked, pools, info(clients.qual, opts.reasoning?.qual), l.t0, l.t1);
  if (!quant.failed) emit({ agent: 'quant', state: 'done', text: findingsLine(quant.findings.length) });
  if (!qual.failed) emit({ agent: 'qual', state: 'done', text: themesLine(qual.themes.length, qual.disagreements.length) });
  if (quant.failed && qual.failed) throw new Error(`Neither analyst's answer could be read. ${quant.failed} ${qual.failed}`);

  const ctx: SynthContext = { pools, findings: quant.findings, themes: qual.themes, disagreements: qual.disagreements, notes: { quant: quant.note, qual: qual.note }, input };
  const s0 = now();
  emit({ agent: 'synth', state: 'start', text: `Comparing ${plural(quant.findings.length, 'finding')} with ${plural(qual.themes.length, 'theme')}…` });
  const asked = await askChecked(clients.synth, synthSpec(ctx), (state, text) => emit({ agent: 'synth', state, text }));
  const synth = synthPart(asked, ctx, info(clients.synth, opts.reasoning?.synth), s0, now(), clients.synth.name === 'rule-based' ? 'rule-based' : 'agent');
  emit({ agent: 'synth', state: 'done', text: `${plural(synth.issues.length, 'issue candidate')} ready.` });
  return record(pools, quant, qual, synth, startedAt, now());
}

/** One investigation with the rule-based agents, at once (in the page: offline, no key, the demo shortcut). */
export function investigateNow(input: InvestigationInput, data: GameData, now: () => string = () => new Date().toISOString()): InvestigationRun {
  const t = now();
  const rb = new RuleBasedInvestigationClient();
  const complete = rb.answer.bind(rb);
  const pools = buildPools(input, data);
  const agent = info(rb, null);
  const tryAsk = <A>(f: () => Asked<A>): Asked<A> | Error => {
    try {
      return f();
    } catch (e) {
      return e as Error;
    }
  };
  const quant = quantPart(pools.stats.length ? tryAsk(() => askCheckedNow(complete, quantSpec(pools))) : new Error('No statistics to read.'), pools, agent, t, t);
  const qual = qualPart(pools.posts.length ? tryAsk(() => askCheckedNow(complete, qualSpec(pools))) : new Error('No player feedback to read.'), pools, agent, t, t);
  const ctx: SynthContext = { pools, findings: quant.findings, themes: qual.themes, disagreements: qual.disagreements, notes: { quant: quant.note, qual: qual.note }, input };
  const synth = synthPart(askCheckedNow(complete, synthSpec(ctx)), ctx, agent, t, t, 'rule-based');
  return record(pools, quant, qual, synth, t, now());
}
