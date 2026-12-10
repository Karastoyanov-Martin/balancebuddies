/*
 * Core Task 1 · collecting evidence: the Referee, a third agent for the statistics' cross-check.
 *
 * Code matches two collectors' statistics when they come from the same source row, or under names it recognises as the
 * same (crosscheck.ts). What is left can still be one statistic written two ways — "Azir Blackthorn" and "Blackthorn
 * Azir comp", or "Top 1 14.0%" filed as win rate by one collector and as "top 1 rate" by the other. Code lists such
 * candidates (the same source item and value, or agreeing values under names that share a unit or trait) and asks the
 * Referee once per run whether each pair is the same statistic. The Referee can only join two finds whose values code
 * already found to agree; it never sees a value it could change. One short call, only when there are candidates.
 */
import { arr, ids, obj, str, type JsonSchema } from '../../negotiation/schema';
import { mentionsIn, type CatalogEntry } from '../investigate/pools';
import { agrees, ranksFit, sameNumber } from './crosscheck';
import { METRIC_LABEL, type QuantFind } from './types';

export interface RefereeCandidate {
  id: string;
  a: QuantFind;
  b: QuantFind;
}

export interface RefereeAnswer {
  pairs: { id: string; same: boolean; name: string; why: string }[];
  note: string;
}

/** at most this many pairs go to the Referee */
export const MAX_CANDIDATES = 40;

const metric = (f: QuantFind) => (f.metric === 'other' ? f.metricLabel : METRIC_LABEL[f.metric]);

/** pairs code could not match but that may be one statistic */
export function refereeCandidates(leftA: QuantFind[], leftB: QuantFind[], catalog: CatalogEntry[]): RefereeCandidate[] {
  const out: RefereeCandidate[] = [];
  const seen = new Set<string>();
  for (const a of leftA)
    for (const b of leftB) {
      const sameRow = a.source.key === b.source.key && sameNumber(a.value, b.value);
      const shared = mentionsIn(a.subject, catalog).some((id) => mentionsIn(b.subject, catalog).includes(id));
      const sameMeasure = a.metric === b.metric && agrees(a.metric, a.value, b.value) && ranksFit(a.rank, b.rank);
      if (!sameRow && !(shared && sameMeasure)) continue;
      const k = `${a.agent}${a.source.key}${a.subject}${a.metric}${a.value}|${b.subject}${b.metric}${b.value}`;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push({ id: `C${out.length + 1}`, a, b });
      if (out.length >= MAX_CANDIDATES) return out;
    }
  return out;
}

export function refereeSchema(candidateIds: string[]): JsonSchema {
  return obj({
    pairs: arr(obj({ id: ids(candidateIds, 'the candidate ID'), same: { type: 'boolean', description: 'true: both describe the same statistic' }, name: str('a clear name for it when same (e.g. "Azir (Blackthorn comp)"), else ""'), why: str('one short sentence') })),
    note: str(),
  });
}

export function refereePrompt(cands: RefereeCandidate[], patch: string): { system: string; user: string } {
  const system = `You are the Referee in BalanceBuddies, a design-review tool for Teamfight Tactics (TFT). Two collectors read gameplay statistics for patch ${patch} on their own and wrote down what they found. Code keeps a statistic only when both collectors found it, but they sometimes name the same thing differently ("Azir Blackthorn" / "Blackthorn Azir comp") or file the same number under different labels ("Top 1 14.0%" as win rate / as "top 1 rate").

For each candidate pair below, decide whether both lines describe the same statistic: the same unit, trait, composition, augment or item; the same measure; the same rank split; patch ${patch}. Read the quotes: they are the source's own words. Say same: false when they could be two different things (a unit and a composition with that unit, two different rank splits, two different measures that happen to share a number).
- same: true or false.
- name: when same, one clear name for it (e.g. "Azir (Blackthorn comp)"); otherwise "".
- why: one short sentence.
note: one sentence for the designer.`;
  const line = (f: QuantFind) => `${f.subject} · ${metric(f)} ${f.value} · rank ${f.rank || 'unknown'} · ${f.source.site}${f.source.title ? ` “${f.source.title.slice(0, 70)}”` : ''} · quote: “${f.quote}”`;
  const user = `## Candidate pairs (${cands.length})\n${cands.map((c) => `${c.id}\n  A: ${line(c.a)}\n  B: ${line(c.b)}`).join('\n')}\n\nAnswer in the JSON format.`;
  return { system, user };
}
