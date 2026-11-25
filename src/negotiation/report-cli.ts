/*
 * Sum up saved negotiation runs.
 *
 *   npm run report -- runs                                  every negotiation record in the folder, one section each
 *   npm run report -- runs/riftbeast-main-openrouter-2026-11-23T08-00-00-000Z.jsonl runs/riftbeast-deadlock-….jsonl
 *
 * Writes report-<time>.md next to the first input and prints it.
 */
import { readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { reportMarkdown, summariseBatch, type ReportRecord } from './report';

function files(args: string[]): string[] {
  return args.flatMap((a) => {
    if (statSync(a).isDirectory())
      return readdirSync(a)
        .filter((f) => f.endsWith('.jsonl') && !f.startsWith('claimcheck-'))
        .sort()
        .map((f) => join(a, f));
    return [a];
  });
}

function main(): void {
  const inputs = process.argv.slice(2).filter((a) => a !== '--');
  if (!inputs.length) throw new Error('Give a folder or record files, e.g. npm run report -- runs');
  const paths = files(inputs);
  const batches = paths.map((p) => {
    const recs = readFileSync(p, 'utf8')
      .split('\n')
      .filter((l) => l.trim())
      .map((l) => JSON.parse(l) as ReportRecord)
      .filter((r) => r.views && r.events);
    return summariseBatch(p.split(/[\\/]/).pop()!.replace(/\.jsonl$/, ''), recs);
  });
  const md = reportMarkdown(batches.filter((b) => b.runs > 0));
  const out = join(statSync(inputs[0]).isDirectory() ? inputs[0] : dirname(inputs[0]), `report-${new Date().toISOString().replace(/[:.]/g, '-')}.md`);
  writeFileSync(out, md);
  console.log(md);
  console.log(`Report → ${out}`);
}

try {
  main();
} catch (e) {
  console.error(`\n✗ ${(e as Error).message}`);
  process.exit(1);
}
