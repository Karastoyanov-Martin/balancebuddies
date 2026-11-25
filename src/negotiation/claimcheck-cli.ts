/*
 * Offline test of the fact-checker agent on saved negotiation records (no negotiation is re-run).
 *
 *   npm run claimcheck -- runs/<file>.jsonl                      drafter answers and summaries, GPT-6 Luna
 *   npm run claimcheck -- runs/<file>.jsonl --roles drafter,rapporteur,critique --model deepseek/deepseek-v4.1-flash-1017
 *
 * Options
 *   --roles A,B        which answers to check: drafter, rapporteur, critique, round0 (default drafter,rapporteur)
 *   --client NAME      openrouter | openai-compatible | mock (default openrouter; mock finds nothing)
 *   --model ID         the checker's model (default openai/gpt-6-luna). Best a different model from the agents it
 *                      checks: fine for records made with gpt-4.1(-mini); for Luna records use another model
 *   --reasoning E      reasoning effort for the checker (none … max; default medium)
 *   --provider A,B     OpenRouter provider order
 *   --limit N          check at most N answers (default: all)
 *   --concurrency N    checks running at once (default 6)
 *   --out DIR          where the results go (default: next to the first record file)
 *
 * Writes claimcheck-<time>.jsonl (every finding) and claimcheck-<time>.md (a table to mark real / false alarm).
 */
import { appendFileSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { answersToCheck, checkAnswer, reviewMarkdown, summarise, type CheckedAnswer } from './claimcheck';
import { OpenAiCompatibleClient, REASONING_EFFORTS, type LlmClient, type ReasoningEffort } from './llm';
import { MockNegotiator } from './mock';
import type { NegotiationRecord } from './types';

function parse(argv: string[]): { files: string[]; opts: Record<string, string | true> } {
  const files: string[] = [];
  const opts: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--') continue;
    if (!a.startsWith('--')) {
      files.push(a);
      continue;
    }
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) {
      opts[a.slice(2)] = next;
      i++;
    } else opts[a.slice(2)] = true;
  }
  return { files, opts };
}

async function main(): Promise<void> {
  const { files, opts } = parse(process.argv.slice(2));
  if (!files.length) throw new Error('Give one or more record files, e.g. npm run claimcheck -- runs/riftbeast-main-openrouter-….jsonl');
  const str = (k: string) => (typeof opts[k] === 'string' ? (opts[k] as string) : undefined);
  const roles = (str('roles') ?? 'drafter,rapporteur').split(',').map((r) => r.trim());
  const limit = str('limit') ? Number(str('limit')) : Infinity;
  const reasoning = (str('reasoning') ?? 'medium') as ReasoningEffort;
  if (reasoning && !REASONING_EFFORTS.includes(reasoning)) throw new Error(`--reasoning must be one of ${REASONING_EFFORTS.join(', ')}`);

  let client: LlmClient;
  const clientName = str('client') ?? 'openrouter';
  if (clientName === 'mock') client = new MockNegotiator();
  else {
    const apiKey = process.env.OPENROUTER_API_KEY ?? process.env.LLM_API_KEY ?? '';
    if (!apiKey) throw new Error('Set OPENROUTER_API_KEY (or LLM_API_KEY) first.');
    const c = new OpenAiCompatibleClient({
      apiKey,
      model: str('model') ?? 'openai/gpt-6-luna',
      reasoning,
      providerOrder: str('provider')?.split(',').map((x) => x.trim()),
      probe: true,
      baseUrl: str('base-url'),
    });
    await c.prepare();
    client = c;
  }

  const records: NegotiationRecord[] = files.flatMap((f) =>
    readFileSync(f, 'utf8')
      .split('\n')
      .filter((l) => l.trim())
      .map((l) => JSON.parse(l) as NegotiationRecord),
  );
  const todo = records.flatMap((rec) => answersToCheck(rec, roles).map((call) => ({ rec, call }))).slice(0, limit);
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const outDir = str('out') ?? dirname(files[0]);
  const jsonl = join(outDir, `claimcheck-${stamp}.jsonl`);
  const md = join(outDir, `claimcheck-${stamp}.md`);
  console.log(`Checking ${todo.length} answer(s) (${roles.join(', ')}) from ${records.length} run(s) with ${client instanceof OpenAiCompatibleClient ? client.describe() : client.model}`);

  const results: CheckedAnswer[] = [];
  const concurrency = Math.max(1, Number(str('concurrency') ?? 6));
  let next = 0;
  const one = async ({ rec, call }: (typeof todo)[number]) => {
    const r = await checkAnswer(client, rec, call);
    results.push(r);
    appendFileSync(jsonl, JSON.stringify(r) + '\n');
    const where = `${r.run.split('-').pop()} · ${r.role} r${r.round} try ${r.attempt}${r.agent && r.agent !== r.role ? ` (${r.agent})` : ''}`;
    const knownText = r.known.length ? ` · known errors found ${r.known.filter((k) => k.found).length}/${r.known.length}` : '';
    console.log(`  ${where}: ${r.error ? `failed — ${r.error}` : `${r.findings.length} finding(s)`}${knownText}`);
    for (const f of r.findings) console.log(`      ${f.severity === 'major' ? '!' : '·'} ${[f.candidate, f.concern].filter(Boolean).join('/') || f.field}: “${f.claim}” — ${f.fact}`);
  };
  // checks are independent: run several at once (one at a time took ~23 s each with reasoning)
  await Promise.all(Array.from({ length: Math.min(concurrency, todo.length) }, async () => {
    while (next < todo.length) await one(todo[next++]);
  }));
  writeFileSync(md, reviewMarkdown(results, client.model));
  const s = summarise(results);
  console.log(`\n${s.answers} answer(s) checked${s.failed ? ` (${s.failed} failed)` : ''}`);
  for (const [role, b] of Object.entries(s.byRole)) console.log(`  ${role.padEnd(11)} ${b.withFindings}/${b.answers} with findings · ${b.major} major · ${b.minor} minor`);
  if (s.known) console.log(`  errors code already knew about (drafter statuses against limits): found ${s.knownFound}/${s.known}`);
  console.log(`  ${s.input.toLocaleString('en-US')} input + ${s.output.toLocaleString('en-US')} output tokens${s.cost != null ? ` · $${s.cost.toFixed(4)}` : ''}`);
  console.log(`Findings → ${jsonl}\nReview table → ${md}`);
}

main().catch((e) => {
  console.error(`\n✗ ${(e as Error).message}`);
  process.exit(1);
});
