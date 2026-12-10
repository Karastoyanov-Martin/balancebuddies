/*
 * A fake MetaTFT for the tests: its data service and names list answered from answers recorded on 10 Dec 2026
 * (tests/fixtures/metatft), behaving as the real one was seen to behave — a patch or version it does not keep is
 * answered with the current patch's numbers (19.1c), and trait numbers exist for the last week only.
 */
import { readFileSync } from 'node:fs';
import type { Lookup, StatAnswer } from '../src/agents/collect/metatft';

export const recorded = <T>(name: string): T => JSON.parse(readFileSync(`tests/fixtures/metatft/${name}`, 'utf8')) as T;

/** MetaTFT's answer for a patch it no longer keeps: the current patch's (trimmed to three units) */
export const CURRENT: StatAnswer = {
  results: [
    { unit: 'DA_19_Ahri', places: [23558, 22450, 23919, 23074, 22300, 21768, 20841, 19215] },
    { unit: 'DA_19_Ashe', places: [20117, 19876, 19012, 18874, 18233, 17654, 16991, 15880] },
  ],
  games: [{ patch: '19.1', b_patch_version: 'c', count: 1522908 }],
  updated: 1796881736140,
  tft_set: 'TFTSet19',
};

export interface FakeMeta {
  fetchImpl: typeof fetch;
  /** every URL asked, in order */
  calls: URL[];
}

/**
 * answers: `${kind}:${patch}${letter}:${days}` → answer, with `*` for any number of days; the 18.7 answers recorded
 * on 10 Dec are there by default (units for 7 or 22 days, traits for 7). Anything else gets the current patch.
 */
export function fakeMetaTFT(opts: { answers?: Record<string, StatAnswer>; lookups?: Record<string, Lookup>; down?: boolean; status?: number } = {}): FakeMeta {
  const calls: URL[] = [];
  const answers: Record<string, StatAnswer> = {
    'units:18.7:22': recorded('units-18.7.json'),
    'traits:18.7:22': recorded('traits-18.7.json'),
    'units:18.7:7': recorded('units-18.7-d7.json'),
    'traits:18.7:7': recorded('traits-18.7-d7.json'),
    ...opts.answers,
  };
  const lookups: Record<string, Lookup> = { TFTSet18: recorded('lookup-TFTSet18.json'), ...opts.lookups };
  const fetchImpl = (async (input: RequestInfo | URL) => {
    const url = new URL(String(input));
    calls.push(url);
    if (opts.down) throw new TypeError('Failed to fetch');
    const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
    if (opts.status) return json(opts.status, { message: 'busy' });
    const set = url.pathname.match(/\/(TFTSet\d+)_latest_en_us\.json$/)?.[1];
    if (set) return lookups[set] ? json(200, lookups[set]) : json(404, { message: 'not found' });
    const kind = url.pathname.split('/').pop();
    const p = url.searchParams;
    const key = `${kind}:${p.get('patch')}${p.get('b_patch') ?? ''}`;
    const body = answers[`${key}:${p.get('days')}`] ?? answers[`${key}:*`] ?? CURRENT;
    return json(200, body);
  }) as typeof fetch;
  return { fetchImpl, calls };
}
