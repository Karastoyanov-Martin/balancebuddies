/*
 * Run the Task 2 Persona Creator from the command line and save every run (runs/setup/*.json).
 *
 *   npm run setup                                         rule-based, the Azir issue from the sample data (no key)
 *   npm run setup -- --client openrouter --runs 3         live: GPT-6 Luna, reasoning high; needs OPENROUTER_API_KEY
 *   npm run setup -- --client openrouter --reasoning medium --issue issue-riftbeast
 *
 * Options
 *   --issue ID        an issue Task 1 finds in the sample data: issue-azir (default), issue-riftbeast, issue-sentinel
 *   --input FILE      instead: a JSON file { issue, posts?, tables?: [{ name, text, note? }] } (posts and tables default
 *                     to the sample data)
 *   --client NAME     mock | openrouter (default mock = the rule-based Persona Creator)
 *   --model ID        default openai/gpt-6-luna
 *   --reasoning E     none | minimal | low | medium | high | xhigh | max (default high)
 *   --runs N          repeat N times (default 1)
 *   --out DIR         folder for the records (default runs/setup)
 *   --show-prompt     print the prompt of the first ask
 *   --quiet           only the one-line summary per run
 */
import { readFileSync } from 'node:fs';
import { qualAgent, quantAgent, synthAgent } from '../analysis';
import { parseCsv } from '../preprocess';
import { baselineData } from '../../data';
import { SAMPLE_FEEDBACK } from '../../mock/feedback';
import { COMP_BY_RANK_CSV, UNIT_STATS_CSV } from '../../mock/stats';
import { OpenAiCompatibleClient, REASONING_EFFORTS, type ReasoningEffort } from '../../negotiation/llm';
import { buildContext, runSetupAssistant, setupPrompt, type SetupClient, type SetupInput, type SetupRun } from './assistant';
import { RuleBasedSetupClient } from './rulebased';
import { SETUP_MODEL, SETUP_REASONING, saveSetupRun, setupClientFrom } from './server';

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

function inputFrom(args: Record<string, string | true>): SetupInput {
  if (typeof args.input === 'string') {
    const j = JSON.parse(readFileSync(args.input, 'utf8')) as Partial<SetupInput>;
    if (!j.issue) throw new Error(`${args.input} has no "issue".`);
    return { issue: j.issue, posts: j.posts ?? SAMPLE_FEEDBACK, tables: j.tables ?? SAMPLE_TABLES };
  }
  const id = typeof args.issue === 'string' ? args.issue : 'issue-azir';
  const issues = synthAgent(quantAgent(SAMPLE_TABLES.map((t) => parseCsv(t.text, t.name))), qualAgent(SAMPLE_FEEDBACK));
  const issue = issues.find((i) => i.id === id);
  if (!issue) throw new Error(`Task 1 finds no "${id}" in the sample data; try ${issues.map((i) => i.id).join(', ')}.`);
  return { issue, posts: SAMPLE_FEEDBACK, tables: SAMPLE_TABLES };
}

function print(run: SetupRun, quiet: boolean): void {
  const counts = (k: string) => run.checks.filter((c) => c.kind === k).length;
  const secs = ((new Date(run.finishedAt).getTime() - new Date(run.startedAt).getTime()) / 1000).toFixed(0);
  console.log(
    `${run.communities.length} communities (${run.communities.filter((c) => c.included).length} included) · sent back ${counts('sent_back')} · left out ${counts('left_out')} · open ${counts('open')} · ${run.usage.calls} call(s) · ${run.usage.cost != null ? `$${run.usage.cost.toFixed(4)}` : 'cost n/a'} · ${secs} s`,
  );
  if (quiet) return;
  for (const c of run.communities) {
    const scope = [c.scope?.rankBands.join('/') || 'all ranks', c.scope?.modes.join('/') || 'all modes'].join(' · ');
    console.log(`\n  ${c.included ? '●' : '○'} ${c.name} [${c.id}] — ${scope} — stake ${c.stake}${c.included ? '' : ` — not included: ${c.includeWhy}`}`);
    console.log(`    ${c.description}`);
    c.concerns.forEach((k, i) => {
      const n = c.concernNotes?.[i];
      console.log(`    K${i + 1} (${n?.direction ?? '?'}, ${n?.support ?? '?'}${n?.evidence.length ? ` → E${n.evidence.map((e) => e + 1).join(', E')}` : ''}): ${k}`);
    });
    c.evidence.forEach((e, i) => console.log(`    E${i + 1} [${c.evidenceNotes?.[i]?.kind}${c.evidenceNotes?.[i]?.fit === 'unknown' ? ', rank/mode not stated' : ''}] ${e.length > 150 ? `${e.slice(0, 149)}…` : e}\n        why: ${c.evidenceNotes?.[i]?.why}`));
  }
  if (run.checks.length) {
    console.log('\n  What code checked:');
    for (const c of run.checks) console.log(`    [${c.kind}] ${c.text}`);
  }
  if (run.note) console.log(`\n  Note: ${run.note}`);
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const input = inputFrom(args);
  const data = baselineData();
  const reasoning = (typeof args.reasoning === 'string' ? args.reasoning : SETUP_REASONING) as ReasoningEffort;
  if (!REASONING_EFFORTS.includes(reasoning)) throw new Error(`--reasoning must be one of ${REASONING_EFFORTS.join(', ')}.`);
  let client: SetupClient;
  if (args.client === 'openrouter') {
    const apiKey = process.env.OPENROUTER_API_KEY ?? process.env.LLM_API_KEY ?? '';
    const oc = new OpenAiCompatibleClient({ apiKey, model: typeof args.model === 'string' ? args.model : SETUP_MODEL, reasoning, probe: true, timeoutMs: 240_000 });
    await oc.prepare();
    console.log(`Persona Creator: ${oc.describe()}`);
    client = setupClientFrom(oc);
  } else client = new RuleBasedSetupClient();
  if (args['show-prompt']) console.log(setupPrompt(buildContext(input, data), data).user, '\n');
  const runs = Math.max(1, Number(args.runs) || 1);
  const root = typeof args.out === 'string' ? args.out.replace(/[\\/]runs[\\/]setup[\\/]?$/, '') : process.cwd();
  for (let r = 1; r <= runs; r++) {
    process.stdout.write(`\nrun ${r}/${runs} · ${input.issue.id} · ${client.model}${client.name === 'rule-based' ? '' : ` · reasoning ${reasoning}`}: `);
    const run = await runSetupAssistant(input, client, { data, reasoning: client.name === 'rule-based' ? null : reasoning, onStep: args.quiet ? undefined : (t) => process.stdout.write(`\n  … ${t}`) });
    if (!args.quiet) console.log('');
    print(run, !!args.quiet);
    console.log(`  saved ${saveSetupRun(run, root)}`);
  }
}

main().catch((e) => {
  console.error((e as Error).message);
  process.exit(1);
});
