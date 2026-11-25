/*
 * Run seeded negotiations from the command line and save every run as one JSON line.
 *
 *   npm run negotiate                                   offline, rule-based mock (no API key)
 *   npm run negotiate -- --client openrouter --runs 3   live; needs OPENROUTER_API_KEY
 *
 * Options
 *   --scenario ID        seeded scenario (default riftbeast-main)
 *   --runs N             repeat the negotiation N times (default 1)
 *   --client NAME        mock | openrouter | openai-compatible (default mock)
 *   --model ID           advocates' and rapporteur's model (default openai/gpt-6-luna on OpenRouter)
 *   --drafter-model ID   the drafter's model (default "same" = --model)
 *   --reasoning E        advocates' reasoning effort: none | minimal | low | medium | high | xhigh | max
 *                        (default low; left out for models without reasoning; billed as output tokens)
 *   --drafter-reasoning E  the drafter's reasoning effort (default medium)
 *   --provider A,B       OpenRouter provider order for the advocates' model, e.g. deepseek (falls back to others)
 *   --drafter-provider A,B  the same for the drafter's model
 *   --base-url URL       OpenAI-compatible endpoint (default https://openrouter.ai/api/v1)
 *   --temperature T      sampling temperature (default 0.7)
 *   --rounds N           maximum critique rounds (default 3)
 *   --seed N             seed for the code's own random choices; run i uses seed + i - 1 (default 1)
 *   --structured MODE    json_schema | json_object | none (default json_schema)
 *   --limits-hidden      do not show hard/soft limits to advocates (DPM3 question #13)
 *   --show-others        show advocates the other communities' concerns, concessions and counterproposals
 *                        (default: each advocate sees only its own community — DPM3 question on shared goals)
 *   --sim N              your quick sandbox check after the negotiation: N paired fights per final candidate on one
 *                        board (default 0 = off). No agent sees it — testing the change is the designer's next step.
 *   --out DIR            folder for the JSONL records (default runs)
 *   --parallel N         run N negotiations at once (default 1; live progress only with 1)
 *   --quiet              no live progress
 *   --usage              only show what this OpenRouter key has spent (and has left, if it has a limit)
 */
import { appendFileSync, mkdirSync } from 'node:fs';
import { join } from 'node:path';
import { baselineData } from '../data';
import { SCENARIOS as BOARDS } from '../mock/proposals';
import { describeEffect, sandboxEffects, type EffectHook } from './effects';
import { evaluateRecord, flagCounts, wilson, type GateResult } from './evaluate';
import { OpenAiCompatibleClient, REASONING_EFFORTS, type LlmClient, type ReasoningEffort } from './llm';
import { MockNegotiator } from './mock';
import { runNegotiation } from './orchestrator';
import { describeChanges } from './params';
import { SCENARIOS } from './scenarios';
import type { NegEvent, NegotiationRecord, NegotiationSetup } from './types';

function parseArgs(argv: string[]): Record<string, string | true> {
  const out: Record<string, string | true> = {};
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (!a.startsWith('--') || a === '--') continue;
    const key = a.slice(2);
    const next = argv[i + 1];
    if (next && !next.startsWith('--')) {
      out[key] = next;
      i++;
    } else out[key] = true;
  }
  return out;
}

const pct = (x: number) => `${Math.round(x * 100)}%`;
const SYMBOL: Record<string, string> = { endorse: '✓✓', accept: '✓', conditional: '~', no_stake: '·', oppose: '✗', block: '⛔' };

function progress(setup: NegotiationSetup) {
  const name = (id: string) => setup.communities.find((c) => c.id === id)?.name ?? id;
  return (e: NegEvent) => {
    if (e.type === 'candidate') console.log(`  · round ${e.round}: drafter wrote ${e.data.label} v${e.data.version} — ${describeChanges(e.data.changes, setup.params)}`);
    else if (e.type === 'limit_check' && !e.data.passed) console.log(`  · Developer check rejected ${e.data.label} v${e.data.version}: ${e.data.hard.join('; ')}`);
    else if (e.type === 'stance') console.log(`  · ${name(e.data.community)}: ${e.data.stance} on ${e.data.label} v${e.data.version}${e.data.reasonCode !== 'NONE' ? ` (${e.data.reasonCode})` : ''}`);
    else if (e.type === 'suggested_edit') console.log(`  · ${name(e.data.community)} would accept ${e.data.candidate ?? 'a candidate'} as: ${describeChanges(e.data.changes, setup.params)}`);
    else if (e.type === 'trade_offer') console.log(`  · ${name(e.data.community)} offers to give ground on ${e.data.give.join(', ')} to secure ${e.data.get.join(', ')}`);
    else if (e.type === 'protected') console.log(`  · chair protects ${e.data.label} v${e.data.version}: ${e.data.why}`);
    else if (e.type === 'concern_raised' && e.round > 0) console.log(`  · ${name(e.data.community)} raised ${e.data.concern.id} (${e.data.concern.severity.replace('_', ' ')}): ${e.data.concern.text}`);
    else if (e.type === 'flag' && e.data.kind === 'fact_check') console.log(`  ? fact check — ${e.data.short ?? e.data.detail}`);
    else if (e.type === 'flag' && e.data.kind !== 'retry') console.log(`  ! ${e.data.kind}: ${e.data.short ?? e.data.detail}`);
    else if (e.type === 'stop') console.log(`  · stopped: ${e.data.reason} — ${e.data.detail}`);
  };
}

function printRun(rec: NegotiationRecord, gates: GateResult[], i: number, n: number): void {
  const v = rec.views;
  const name = (id: string) => rec.setup.communities.find((c) => c.id === id)?.name ?? id;
  const label = (id: string) => rec.setup.params.find((p) => p.id === id)?.label ?? id;
  const cost = rec.usage.cost != null ? ` · ${usd(rec.usage.cost)}` : '';
  const protectedLast = [...rec.events].reverse().find((e) => e.type === 'protected');
  console.log(`\nRun ${i}/${n} — stopped: ${v.stop.reason} after ${v.stop.rounds} round(s) · ${rec.usage.calls} calls · ${(rec.usage.inputTokens + rec.usage.outputTokens).toLocaleString('en-US')} tokens${cost}`);
  for (const o of v.outcomes) {
    const isProtected = protectedLast?.type === 'protected' && protectedLast.data.label === o.label;
    const version = v.candidates.find((c) => c.label === o.label)?.versions.find((x) => x.version === o.version);
    console.log(`  ${o.label} v${o.version}  ${describeChanges(o.changes, rec.setup.params)}${isProtected ? '  [protected]' : ''}${o.soft.length ? `  [soft-limit flag: ${o.soft.join('; ')}]` : ''}`);
    console.log(`        ${Object.entries(o.stances).map(([c, s]) => `${name(c)} ${s ? `${SYMBOL[s.stance]} ${s.stance}` : '? missing'}`).join(' · ')}`);
    for (const [c, s] of Object.entries(o.stances)) if (s?.stance === 'no_stake') console.log(`        no stake — ${name(c)}: ${s.why}`);
    console.log(
      `        override cost ${pct(o.overrideCost)}${o.conditional.length ? ` · conditional ${pct(o.conditionalWeight)}` : ''} · ${o.viable ? 'viable' : 'not viable'}${o.fitsAll ? ` · fit ${o.fit} (inside what everyone can live with)` : o.outsideFor?.length ? ` · outside what ${o.outsideFor.map((x) => `${name(x.community)} (${x.concerns.join(', ')})`).join(', ')} can live with` : ''}`,
    );
    if (version?.expectedEffect) console.log(`        expected by the drafter: ${version.expectedEffect}${version.effectEvidence?.length ? ` [${version.effectEvidence.join(', ')}]` : ' (unsupported: no evidence cited)'}`);
    if (o.effect) console.log(`        your sandbox check (not shown to agents): ${describeEffect(o.effect, label)}`);
  }
  const signed = (x: number) => `${x > 0 ? '+' : x < 0 ? '−' : ''}${Math.abs(x)}%`;
  if (v.zone)
    console.log(
      v.zone.feasible && v.zone.best
        ? `  Zone everyone can live with: ${v.zone.ranges.filter((r) => v.zone!.best!.some((c) => c.param === r.param)).map((r) => `${label(r.param)} ${signed(r.min)} to ${signed(r.max)}`).join(', ')} · best point ${describeChanges(v.zone.best, rec.setup.params)} (fit ${v.zone.score})`
        : `  No zone everyone can live with${v.zone.conflicts.length ? `: ${v.zone.conflicts.map((c) => `${c.a} vs ${c.b} on ${label(c.param)}`).join(', ')}` : ''}`,
    );
  if (v.stop.reason === 'consensus') {
    const agreed = v.outcomes.find((o) => !o.opposing.length && !o.conditional.length && !o.missing.length);
    if (agreed?.effect?.untested.length) console.log(`  ! consensus on ${agreed.label}; your sandbox board never uses: ${agreed.effect.untested.map(label).join(', ')}`);
  }
  // concerns at close, by their limits (code's facts); the owners' own "unresolved" stays in the record and views
  const live = v.concerns.filter((c) => c.status !== 'withdrawn');
  const tag = (c: (typeof live)[number]) => `${c.id} (${name(c.community)}${c.raisedRound ? `, raised in round ${c.raisedRound}` : ''})`;
  const nFinal = v.outcomes.length;
  // a concern with a range gets its own line below (how far each option gets), not a met / not met
  const notAll = live.filter((c) => c.metBy && !c.satisfaction && nFinal && c.metBy.length < nFinal);
  const all = live.filter((c) => c.metBy && !c.satisfaction && nFinal && c.metBy.length === nFinal);
  const noLimit = live.filter((c) => !c.metBy && c.status === 'unresolved');
  if (notAll.length) console.log(`  Not met by every option: ${notAll.map((c) => `${tag(c)} — ${c.metBy!.length ? `met by ${c.metBy!.join(', ')}` : 'met by none'}`).join(' · ')}`);
  if (all.length) {
    const unconfirmed = all.filter((c) => c.status === 'unresolved').map((c) => c.id);
    console.log(`  Met by every option: ${all.map((c) => c.id).join(', ')}${unconfirmed.length ? ` (owner did not confirm: ${unconfirmed.join(', ')})` : ''}`);
  }
  if (noLimit.length) console.log(`  Unresolved, no limit to check: ${noLimit.map(tag).join(', ')}`);
  const ranged = live.filter((c) => c.satisfaction);
  if (ranged.length)
    console.log(`  How far each option gets on a range: ${ranged.map((c) => `${tag(c)} ${Object.entries(c.satisfaction!).map(([l, s]) => `${l} ${s == null ? 'outside' : `${Math.round(s * 100)}%`}`).join(', ')}`).join(' · ')}`);
  if (v.summary.length) {
    console.log('  Summary:');
    for (const s of v.summary) console.log(`   - ${s.text} [${s.cites.join(', ')}]`);
  }
  const p = v.progress;
  console.log(
    `  Negotiation: ${p.revisions} revision(s)${p.moved ? ` (${p.moved} put under a new label by the chair)` : ''} + ${p.packages} package(s) after round 1 · ${p.improved} stance(s) won over by a revision${p.worsened ? `, ${p.worsened} lost` : ''} · ${p.counterproposals} counterproposal(s) · ${p.tradeOffers} trade offer(s)`,
  );
  console.log(`  Fact check: ${p.factChecks} answer(s) sent back · ${p.factProblemsLeft} problem(s) left after the re-ask`);
  const flags = flagCounts(rec);
  const flagText = Object.entries(flags).map(([k, c]) => `${k} ×${c}`).join(', ') || 'none';
  console.log(`  Gates: ${gates.map((g) => `${g.id} ${g.pass ? '✓' : '✗'}`).join('  ')} · flags: ${flagText}`);
  for (const g of gates.filter((x) => !x.pass)) console.log(`    ${g.id} ${g.name}: ${g.detail}`);
}

const usd = (x: number) => `$${x < 10 ? x.toFixed(4) : x.toFixed(2)}`;
const fmt = (x: number) => x.toLocaleString('en-US');

/** OpenRouter reports spend per API key; the account balance needs a management key, so point to the web page. */
async function printKeyUsage(client: LlmClient): Promise<void> {
  if (!(client instanceof OpenAiCompatibleClient) || client.name !== 'openrouter') return;
  const k = await client.keyUsage();
  if (!k) {
    console.log('OpenRouter key usage: not available right now (see openrouter.ai/activity).');
    return;
  }
  const spent = `${usd(k.usageDaily ?? 0)} today · ${usd(k.usageMonthly ?? 0)} this month · ${usd(k.usage ?? 0)} in total`;
  const left = k.limitRemaining != null ? `${usd(k.limitRemaining)} left of this key's ${usd(k.limit ?? 0)} limit` : 'no spending limit on this key (account balance: openrouter.ai/settings/credits)';
  console.log(`OpenRouter key: ${spent} · ${left}`);
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const scenarioId = typeof args.scenario === 'string' ? args.scenario : 'riftbeast-main';
  const sc = SCENARIOS[scenarioId];
  if (!sc) throw new Error(`Unknown scenario "${scenarioId}". Available: ${Object.keys(SCENARIOS).join(', ')}`);
  const runs = Math.max(1, Number(args.runs ?? 1));
  const clientName = typeof args.client === 'string' ? args.client : 'mock';
  const num = (k: string, d: number) => (typeof args[k] === 'string' ? Number(args[k]) : d);
  const baseSeed = num('seed', sc.setup.protocol.seed);

  let client: LlmClient;
  let drafterClient: LlmClient | undefined;
  if (clientName === 'mock') client = new MockNegotiator();
  else if (clientName === 'openrouter' || clientName === 'openai-compatible') {
    const apiKey = process.env.OPENROUTER_API_KEY ?? process.env.LLM_API_KEY ?? '';
    if (!apiKey) throw new Error('Set OPENROUTER_API_KEY (or LLM_API_KEY) before running with a live client.');
    const effort = (k: string): ReasoningEffort | undefined => {
      const v = args[k];
      if (typeof v !== 'string') return undefined;
      if (!REASONING_EFFORTS.includes(v as ReasoningEffort)) throw new Error(`--${k} must be one of ${REASONING_EFFORTS.join(', ')}`);
      return v as ReasoningEffort;
    };
    const list = (k: string) => (typeof args[k] === 'string' ? (args[k] as string).split(',').map((x) => x.trim()).filter(Boolean) : undefined);
    const make = (model: string | undefined, reasoning: ReasoningEffort | undefined, providerOrder: string[] | undefined) =>
      new OpenAiCompatibleClient({
        apiKey,
        model,
        reasoning,
        providerOrder,
        probe: true,
        baseUrl: typeof args['base-url'] === 'string' ? args['base-url'] : undefined,
        structured: typeof args.structured === 'string' ? (args.structured as 'json_schema' | 'json_object' | 'none') : undefined,
      });
    // defaults that held up in the model comparison (Nov 2026): a little reasoning for advocates, more for the drafter
    const reasoning = effort('reasoning') ?? 'low';
    const drafterReasoning = effort('drafter-reasoning') ?? 'medium';
    const providers = list('provider');
    const drafterProviders = list('drafter-provider') ?? providers;
    const isOpenRouter = typeof args['base-url'] !== 'string' || args['base-url'].includes('openrouter.ai');
    const advocates = make(typeof args.model === 'string' ? args.model : isOpenRouter ? 'openai/gpt-6-luna' : undefined, reasoning, providers);
    client = advocates;
    const dm = typeof args['drafter-model'] === 'string' ? args['drafter-model'] : 'same';
    const drafterModel = dm === 'same' ? client.model : dm;
    // a separate drafter client whenever its model, reasoning or providers differ
    if (drafterModel !== client.model || drafterReasoning !== reasoning || (drafterProviders ?? []).join() !== (providers ?? []).join())
      drafterClient = make(drafterModel, drafterReasoning, drafterProviders);
    // ask OpenRouter what each model accepts before the first call (e.g. GPT-6 Luna takes no temperature)
    await advocates.prepare();
    if (drafterClient instanceof OpenAiCompatibleClient) await drafterClient.prepare();
  } else throw new Error(`Unknown client "${clientName}" (use mock or openrouter).`);
  if (args.usage) {
    if (client.name !== 'openrouter') throw new Error('--usage needs the OpenRouter client: add --client openrouter');
    await printKeyUsage(client);
    return;
  }

  const outDir = typeof args.out === 'string' ? args.out : 'runs';
  mkdirSync(outDir, { recursive: true });
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const file = join(outDir, `${scenarioId}-${client.name}-${stamp}.jsonl`);
  const data = baselineData();
  // measure every final candidate in the sandbox before the summary is written
  const fights = typeof args.sim === 'string' ? Number(args.sim) : 0;
  const board = BOARDS.find((b) => b.id === sc.board);
  const effects: EffectHook | undefined = fights > 0 && board ? sandboxEffects({ data, params: sc.setup.params, placements: board.placements, board: board.name, fights }) : undefined;
  const said = (c: LlmClient) => (c instanceof OpenAiCompatibleClient ? c.describe() : c.model);
  console.log(`Scenario ${scenarioId} · ${runs} run(s) · ${client.name}${effects ? ` · sandbox "${board!.name}", ${fights} fights` : ''} · records → ${file}`);
  console.log(`  advocates: ${said(client)}`);
  console.log(`  drafter:   ${said(drafterClient ?? client)}`);

  const results: GateResult[][] = [];
  const total = { calls: 0, input: 0, output: 0, reasoning: 0, cost: null as number | null };
  // several negotiations at once (each run is independent); live progress only when one runs at a time
  const parallel = Math.max(1, Math.min(runs, num('parallel', 1)));
  const quiet = !!args.quiet || parallel > 1;
  let done = 0;
  const oneRun = async (i: number): Promise<void> => {
    const setup: NegotiationSetup = {
      ...sc.setup,
      protocol: {
        ...sc.setup.protocol,
        seed: baseSeed + i - 1,
        temperature: num('temperature', sc.setup.protocol.temperature),
        maxRounds: num('rounds', sc.setup.protocol.maxRounds),
        limitsUpFront: !args['limits-hidden'],
        showOthers: !!args['show-others'],
      },
    };
    if (!quiet) console.log(`\n▶ run ${i}/${runs} (seed ${setup.protocol.seed})`);
    const rec = await runNegotiation(setup, { client, drafterClient, effects, data, runId: `${scenarioId}-${stamp}-${i}`, onEvent: quiet ? undefined : progress(setup) });
    const gates = evaluateRecord(rec, sc.key, data);
    appendFileSync(file, JSON.stringify({ ...rec, gates }) + '\n');
    if (parallel > 1) console.log(`\n(${++done}/${runs} done)`);
    printRun(rec, gates, i, runs);
    results.push(gates);
    total.calls += rec.usage.calls;
    total.input += rec.usage.inputTokens;
    total.output += rec.usage.outputTokens;
    total.reasoning += rec.usage.reasoningTokens ?? 0;
    if (rec.usage.cost != null) total.cost = (total.cost ?? 0) + rec.usage.cost;
  };
  let next = 1;
  const worker = async () => {
    while (next <= runs) await oneRun(next++);
  };
  await Promise.all(Array.from({ length: parallel }, worker));

  if (runs > 1) {
    console.log(`\nAcross ${runs} runs (95% Wilson intervals):`);
    for (const g of results[0]) {
      const k = results.filter((r) => r.find((x) => x.id === g.id)?.pass).length;
      const [lo, hi] = wilson(k, runs);
      console.log(`  ${g.id} ${g.name.padEnd(28)} ${k}/${runs}  (${pct(lo)}–${pct(hi)})`);
    }
    const good = results.filter((r) => r.every((g) => g.pass)).length;
    const [lo, hi] = wilson(good, runs);
    console.log(`  Good runs (every gate)          ${good}/${runs}  (${pct(lo)}–${pct(hi)})`);
  }

  console.log(
    `\nThis command: ${runs} run(s) · ${fmt(total.calls)} calls · ${fmt(total.input)} input + ${fmt(total.output)} output tokens${total.reasoning ? ` (${fmt(total.reasoning)} of them reasoning)` : ''}${total.cost != null ? ` · ${usd(total.cost)}` : ''}`,
  );
  await printKeyUsage(client);
}

main().catch((e) => {
  console.error(`\n✗ ${(e as Error).message}`);
  process.exit(1);
});
