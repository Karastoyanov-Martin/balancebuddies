/*
 * Run the Task 1 agents from the command line and save every run (runs/analysis/*.json).
 *
 *   npm run investigate                                      rule-based, the sample data (no key)
 *   npm run investigate -- --client openrouter --runs 3      live: GPT-6 Luna (analysts medium, synthesis medium)
 *   npm run investigate -- --client openrouter --reasoning high   the Synthesizing Agent on high
 *
 * Options
 *   --input FILE      a JSON file { posts?, tables?: [{ name, text, note? }] } (each defaults to the sample data)
 *   --client NAME     mock | openrouter (default mock = the rule-based agents)
 *   --reasoning E     the Synthesizing Agent's reasoning: none | minimal | low | medium | high | xhigh | max
 *   --runs N          repeat N times (default 1)
 *   --show-prompt     print the three first prompts
 *   --quiet           only the one-line summary per run
 */
import { readFileSync } from 'node:fs';
import { baselineData } from '../../data';
import { SAMPLE_FEEDBACK } from '../../mock/feedback';
import { COMP_BY_RANK_CSV, UNIT_STATS_CSV } from '../../mock/stats';
import { REASONING_EFFORTS, type ReasoningEffort } from '../../negotiation/llm';
import type { InvestigationInput } from './pools';
import { runInvestigation, type InvestigationRun } from './run';
import { ANALYST_REASONING, liveClients, saveInvestigation, SYNTH_REASONING, testClients } from './server';

function parseArgs(argv: string[]): Record<string, string | true> {
  const out: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--')) continue;
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) {
      out[a.slice(2)] = next;
      i++;
    } else out[a.slice(2)] = true;
  }
  return out;
}

const SAMPLE_TABLES = [
  { name: 'unit_stats_18.5.csv', text: UNIT_STATS_CSV, note: 'Real public snapshot (metabot.gg, patch 18.5)' },
  { name: 'comp_by_rank_18.5.csv', text: COMP_BY_RANK_CSV, note: 'Simulated internal telemetry export' },
];

function inputFrom(args: Record<string, string | true>): InvestigationInput {
  if (typeof args.input === 'string') {
    const j = JSON.parse(readFileSync(args.input, 'utf8')) as Partial<InvestigationInput>;
    return { posts: j.posts ?? SAMPLE_FEEDBACK, tables: j.tables ?? SAMPLE_TABLES };
  }
  return { posts: SAMPLE_FEEDBACK, tables: SAMPLE_TABLES };
}

const secs = (a: string, b: string) => ((new Date(b).getTime() - new Date(a).getTime()) / 1000).toFixed(0);

function print(run: InvestigationRun, quiet: boolean): void {
  const sent = (p: InvestigationRun['quant' | 'qual' | 'synth']) => p.checks.filter((c) => c.kind === 'sent_back').length;
  console.log(
    `${run.quant.findings.length} findings · ${run.qual.themes.length} themes · ${run.qual.disagreements.length} disagreements → ${run.synth.issues.length} issues · sent back ${sent(run.quant)}/${sent(run.qual)}/${sent(run.synth)} · ${run.usage.calls} calls · ${run.usage.cost != null ? `$${run.usage.cost.toFixed(4)}` : 'cost n/a'} · ${secs(run.startedAt, run.finishedAt)} s (analysts ${secs(run.quant.startedAt, run.quant.finishedAt)}/${secs(run.qual.startedAt, run.qual.finishedAt)} s, synthesis ${secs(run.synth.startedAt, run.synth.finishedAt)} s)`,
  );
  if (quiet) return;
  console.log('\n  Quantitative Agent');
  for (const f of run.quant.findings) console.log(`    ${f.id} [${f.severity} · ${f.kind}] ${f.title} — ${f.summary}`);
  console.log('\n  Qualitative Agent');
  for (const t of run.qual.themes) console.log(`    ${t.id} [${t.tone} · wants ${t.wants}] ${t.title} — ${t.concern}`);
  for (const d of run.qual.disagreements) console.log(`    ${d.id} ${d.about} — ${d.sideA.who} vs ${d.sideB.who}`);
  console.log('\n  Synthesizing Agent');
  for (const i of run.synth.issues) console.log(`    ${i.id} [${i.agreement} · ${Math.round(i.confidence * 100)}%] ${i.title} — rests on ${[...(i.basis?.findings ?? []), ...(i.basis?.themes ?? []), ...(i.basis?.disagreements ?? [])].join(', ')}`);
  for (const u of run.synth.unused) console.log(`    not used: ${u.id} — ${u.why}`);
  for (const [k, p] of [['quant', run.quant], ['qual', run.qual], ['synth', run.synth]] as const) for (const c of p.checks) console.log(`    [${k} ${c.kind}] ${c.text}`);
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const live = args.client === 'openrouter';
  const reasoning = (REASONING_EFFORTS.includes(args.reasoning as ReasoningEffort) ? args.reasoning : SYNTH_REASONING) as ReasoningEffort;
  const runs = Math.max(1, Number(args.runs) || 1);
  const key = process.env.OPENROUTER_API_KEY ?? process.env.LLM_API_KEY ?? '';
  if (live && !key) throw new Error('Set OPENROUTER_API_KEY (or LLM_API_KEY) to run the live agents.');
  const input = inputFrom(args);
  for (let r = 1; r <= runs; r++) {
    const clients = live ? await liveClients(key, reasoning) : testClients();
    process.stdout.write(`Run ${r}/${runs} (${live ? `Luna: analysts ${ANALYST_REASONING}, synthesis ${reasoning}` : 'rule-based'}) … `);
    const run = await runInvestigation(input, clients, { data: baselineData(), reasoning: live ? { quant: ANALYST_REASONING, qual: ANALYST_REASONING, synth: reasoning } : undefined });
    print(run, !!args.quiet);
    if (args['show-prompt'] && r === 1) for (const p of [run.quant, run.qual, run.synth]) console.log(`\n--- ${p.agent.name} ---\n${p.calls[0]?.system}\n\n${p.calls[0]?.user}`);
    console.log(`  saved ${saveInvestigation(run, process.cwd())}\n`);
  }
}

main().catch((e) => {
  console.error((e as Error).message);
  process.exit(1);
});
