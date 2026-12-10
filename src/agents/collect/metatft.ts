/*
 * Core Task 1 · collecting evidence: MetaTFT's statistics for the patch (conventional code, no model).
 *
 * MetaTFT (metatft.com) counts where every unit and trait finished in millions of ranked games. Its pages draw the
 * numbers with JavaScript, so a web search reads none of them; code reads MetaTFT's own data service instead, the same
 * answers its pages use (with MetaTFT's permission, December 2026):
 *   api-hc.metatft.com/tft-stat-api/units    each unit's comps by final placement, 1st to 8th
 *   api-hc.metatft.com/tft-stat-api/traits   each trait level's, the same
 *       ?queue=1100 (ranked) &patch=18.7 &b_patch=(a letter: b, c…) &days=N &rank=PLATINUM,EMERALD,…
 *   data.metatft.com/lookups/TFTSet18_latest_en_us.json   names, costs and trait levels
 * From the counts code works out each one's average placement, top-4 rate, win rate and share of comps — the numbers
 * MetaTFT's pages show (checked against them on 10 Dec 2026).
 *
 * What was found out about the service (10 Dec 2026), and what code does about it:
 *   - `days` counts whole days back from today: code asks back to the window's first day, so the skipped days stay
 *     out; the patch filter ends it at the next patch.
 *   - each version of a patch is kept apart (19.1, 19.1b, 19.1c): code asks for each and adds the counts up.
 *   - only the current and the previous patch are kept: for an older patch (or a version that does not exist) MetaTFT
 *     answers with the current patch's numbers; code sees it in the answer and passes nothing on from it.
 *   - trait numbers are kept for about a week only: code asks for the last 7 days at most, and keeps them only if those
 *     days hold at least half of the window's games (so not for a patch that ended more than a few days ago).
 *   - a unit can have several forms (Master Yi AD and AP, Lux's): they are counted together as the unit; two units
 *     with one name (Set 19's two Akalis) are told apart by a trait.
 *   - the answers are readable from any website (CORS), so this runs the same on the dev server and in the browser.
 * Requests go one after another with a short pause: 4 for a patch without letter versions, about 8 with them, and
 * MetaTFT's names list once per session.
 */
import { mentionsIn, type CatalogEntry } from '../investigate/pools';
import { addDays, daysBetween, today, type CollectWindow } from './patch';
import { METRIC_LABEL, type CollectedStat, type MetaRanks, type MetaReport, type MetaRow, type Metric } from './types';

export const METATFT_API = 'https://api-hc.metatft.com/tft-stat-api';
export const METATFT_DATA = 'https://data.metatft.com/lookups';
export const METATFT_SITE = 'https://www.metatft.com';
/** MetaTFT's id for ranked games */
export const RANKED_QUEUE = 1100;
/** below this many comps a row is not passed on unless the designer adds it (an average placement moves by about
 *  2.3/√n: ±0.1 at 500 comps) */
export const MIN_GAMES = 500;
/** MetaTFT keeps trait numbers for about this many days */
export const TRAIT_DAYS = 7;
/** a patch's versions as MetaTFT names them: 19.1, 19.1b, 19.1c… */
const LETTERS = ['', 'b', 'c', 'd', 'e', 'f'];

export const META_RANKS: Record<MetaRanks, { label: string; short: string; ranks: string[] }> = {
  all: { label: 'all ranks', short: 'All ranks', ranks: ['IRON', 'BRONZE', 'SILVER', 'GOLD', 'PLATINUM', 'EMERALD', 'DIAMOND', 'MASTER', 'GRANDMASTER', 'CHALLENGER'] },
  platinum: { label: 'Platinum+', short: 'Platinum+', ranks: ['PLATINUM', 'EMERALD', 'DIAMOND', 'MASTER', 'GRANDMASTER', 'CHALLENGER'] },
  diamond: { label: 'Diamond+', short: 'Diamond+', ranks: ['DIAMOND', 'MASTER', 'GRANDMASTER', 'CHALLENGER'] },
  master: { label: 'Master+', short: 'Master+', ranks: ['MASTER', 'GRANDMASTER', 'CHALLENGER'] },
};

/** one statistics answer (the fields code reads) */
export interface StatAnswer {
  results?: { unit?: string; trait?: string; places?: number[] }[];
  games?: { patch?: string; b_patch_version?: string; count?: number }[];
  updated?: number;
  tft_set?: string;
}

/** MetaTFT's names list (the fields code reads) */
export interface Lookup {
  units?: { apiName?: string; name?: string; cost?: number; assetNames?: string[]; traits?: string[] }[];
  traits?: { apiName?: string; name?: string; effects?: { minUnits?: number }[] }[];
}

export interface MetaOptions {
  patch: string;
  window: CollectWindow;
  keywords: string[];
  ranks: MetaRanks;
  catalog: CatalogEntry[];
  now?: Date;
  fetchImpl?: typeof fetch;
  /** other copies of MetaTFT's services (tests) */
  api?: string;
  data?: string;
  /** pause between two requests (ms); default 400 */
  gapMs?: number;
  sleep?: (ms: number) => Promise<void>;
  /** no new request once true */
  stopped?: () => boolean;
  onProgress?: (text: string) => void;
}

const sum = (xs: number[]) => xs.reduce((a, b) => a + b, 0);
const round = (x: number, d: number) => Math.round(x * 10 ** d) / 10 ** d;
const fmt = (n: number) => Math.round(n).toLocaleString('en-US');
const norm = (s: string) => s.toLowerCase().normalize('NFKD').replace(/[^a-z0-9]/g, '');
const eight = (xs: unknown): number[] => Array.from({ length: 8 }, (_, i) => Math.max(0, Number((xs as number[] | undefined)?.[i]) || 0));
/** a share in %: one decimal, two below 1% (so a rare unit does not read 0) */
const share = (x: number, of: number) => {
  if (!(of > 0)) return 0;
  const p = (100 * x) / of;
  return round(p, p < 1 ? 2 : 1);
};
const shortDay = (d: string) => new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });

/** average placement, top-4, win and pick rate of comps counted by placement (`of`: every comp counted) */
export function placeStats(places: number[], of: number): Pick<MetaRow, 'games' | 'of' | 'avg' | 'top4' | 'win' | 'pick'> {
  const p = eight(places);
  const n = sum(p);
  return {
    games: n,
    of,
    avg: n ? round(sum(p.map((c, i) => c * (i + 1))) / n, 2) : 0,
    top4: n ? round((100 * (p[0] + p[1] + p[2] + p[3])) / n, 1) : 0,
    win: n ? round((100 * p[0]) / n, 1) : 0,
    pick: share(n, of),
  };
}

// ───────────────────────── requests ─────────────────────────

/** what is sent: JSON wanted; from the dev server (Node) also who is asking. A browser sends its own User-Agent (an
 *  extra header there would make every request a CORS preflight). */
const HEADERS: Record<string, string> = typeof window === 'undefined' ? { Accept: 'application/json', 'User-Agent': 'BalanceBuddies/0.1 (TFT balance-design course prototype; reads MetaTFT with its permission)' } : { Accept: 'application/json' };

class MetaHttp {
  requests = 0;
  private last = 0;
  constructor(private readonly o: MetaOptions) {}

  private sleep(ms: number) {
    return (this.o.sleep ?? ((t: number) => new Promise<void>((r) => setTimeout(r, t))))(ms);
  }

  /** one GET as JSON: one at a time, a short pause between; a busy answer (429, 5xx) or no answer is tried twice more */
  async json<T>(url: string): Promise<T> {
    const backoff = [1500, 4000];
    let lastError = 'no answer';
    for (let attempt = 0; attempt <= backoff.length; attempt++) {
      if (this.o.stopped?.()) throw new Error('stopped');
      if (attempt) await this.sleep(backoff[attempt - 1]);
      const gap = (this.o.gapMs ?? 400) - (Date.now() - this.last);
      if (this.last && gap > 0) await this.sleep(gap);
      if (this.o.stopped?.()) throw new Error('stopped');
      this.last = Date.now();
      this.requests++;
      let res: Response;
      try {
        res = await (this.o.fetchImpl ?? fetch)(url, { headers: HEADERS });
      } catch (e) {
        lastError = `MetaTFT could not be reached (${(e as Error).message})`;
        continue;
      }
      if (res.status === 429 || res.status >= 500) {
        lastError = `MetaTFT answered HTTP ${res.status}`;
        continue;
      }
      if (!res.ok) throw new Error(`MetaTFT answered HTTP ${res.status}`);
      try {
        return (await res.json()) as T;
      } catch {
        lastError = 'MetaTFT sent something other than JSON';
      }
    }
    throw new Error(lastError);
  }
}

// ───────────────────────── names ─────────────────────────

interface NamedUnit {
  apiName: string;
  name: string;
  cost: number;
  traits: string[];
}
interface Names {
  unitByAsset: Map<string, NamedUnit>;
  unitByApi: Map<string, NamedUnit>;
  traitByApi: Map<string, { name: string; needs: number[] }>;
}

/** MetaTFT's names list → what code looks up (MetaTFT's unit ids are a unit's forms: DA_18_MasterYi_AD …) */
export function readLookup(lk: Lookup): Names {
  const names: Names = { unitByAsset: new Map(), unitByApi: new Map(), traitByApi: new Map() };
  for (const u of lk.units ?? []) {
    if (!u.apiName || !u.name) continue;
    const unit: NamedUnit = { apiName: u.apiName, name: u.name.trim(), cost: Number(u.cost) || 0, traits: (u.traits ?? []).filter((t) => typeof t === 'string') };
    names.unitByApi.set(u.apiName, unit);
    for (const a of u.assetNames ?? []) names.unitByAsset.set(a, unit);
  }
  for (const t of lk.traits ?? []) if (t.apiName && t.name) names.traitByApi.set(t.apiName, { name: t.name.trim(), needs: (t.effects ?? []).map((e) => Number(e.minUnits) || 0) });
  return names;
}

/** the names list, once per session and set (1.4 MB) */
const lookups = new Map<string, Promise<Names>>();
export const clearMetaNames = () => lookups.clear();
function namesFrom(http: MetaHttp, url: string): Promise<Names> {
  let p = lookups.get(url);
  if (!p) {
    p = http.json<Lookup>(url).then(readLookup);
    lookups.set(url, p);
    p.catch(() => lookups.delete(url));
  }
  return p;
}

/**
 * A trait level's name, by the units it needs: Riftbeast (7). Two levels that need the same count are told apart by
 * level — Pentakill (7, level 4) — and a level with no count is named by its level alone. A trait with one level
 * (and one in MetaTFT's numbers: `seen`) keeps its plain name: Avatar.
 */
export function traitLevelName(name: string, needs: number[], level: number, seen = 1): string {
  if (needs.length <= 1 && seen <= 1) return name;
  const need = needs[level - 1];
  if (!(need > 0)) return `${name} (level ${level})`;
  return needs.filter((n) => n === need).length > 1 ? `${name} (${need}, level ${level})` : `${name} (${need})`;
}

// ───────────────────────── the run ─────────────────────────

const version = (g: { patch?: string; b_patch_version?: string }) => `${g.patch ?? '?'}${g.b_patch_version ?? ''}`;

/** Read MetaTFT's unit and trait statistics for the patch. Never throws (but on stop): a failure is in `failed`. */
export async function readMetaTFT(o: MetaOptions): Promise<MetaReport> {
  const now = o.now ?? new Date();
  const api = (o.api ?? METATFT_API).replace(/\/+$/, '');
  const data = (o.data ?? METATFT_DATA).replace(/\/+$/, '');
  const http = new MetaHttp(o);
  const say = (t: string) => o.onProgress?.(t);
  const r = META_RANKS[o.ranks] ?? META_RANKS.platinum;
  const day = today(now);
  // whole days back from today, today included: back to the window's first day
  const days = Math.max(1, daysBetween(o.window.from, day) + 1);
  const tdays = Math.min(days, TRAIT_DAYS);
  const report: MetaReport = {
    patch: o.patch,
    ranks: o.ranks,
    rankLabel: r.label,
    versions: [],
    comps: 0,
    from: addDays(day, 1 - days),
    days,
    traits: { days: tdays, from: addDays(day, 1 - tdays), comps: 0, used: false },
    set: null,
    updated: null,
    rows: [],
    requests: 0,
    notes: [],
  };
  const ask = (what: 'units' | 'traits', letter: string, d: number) => `${api}/${what}?queue=${RANKED_QUEUE}&patch=${encodeURIComponent(o.patch)}&b_patch=${letter}&days=${d}&rank=${r.ranks.join(',')}&permit_filter_adjustment=false`;
  const add = (into: Map<string, number[]>, id: string, places: number[]) => {
    const p = into.get(id) ?? Array<number>(8).fill(0);
    eight(places).forEach((c, i) => (p[i] += c));
    into.set(id, p);
  };
  const seenUpdate = (a: StatAnswer) => {
    if (typeof a.updated === 'number' && Number.isFinite(a.updated)) {
      const t = new Date(a.updated).toISOString();
      if (!report.updated || t > report.updated) report.updated = t;
    }
  };
  const finish = (): MetaReport => ({ ...report, requests: http.requests });

  try {
    // 1. every unit, one version of the patch at a time, until MetaTFT answers with another patch
    const units = new Map<string, number[]>();
    const letters: string[] = [];
    let other: string | null = null;
    let empty = false;
    for (const letter of LETTERS) {
      say(`Asking MetaTFT for patch ${o.patch}${letter}’s units…`);
      const a = await http.json<StatAnswer>(ask('units', letter, days));
      const g = a.games?.[0];
      if (!g || !(Number(g.count) > 0)) {
        // the version has no ranked game in these days (MetaTFT knows it: an unknown one gets another patch's numbers)
        empty = true;
        continue;
      }
      if (g.patch !== o.patch || (g.b_patch_version ?? '') !== letter) {
        other = version(g);
        break;
      }
      letters.push(letter);
      report.versions.push({ version: `${o.patch}${letter}`, comps: Number(g.count) });
      report.set ??= a.tft_set ?? null;
      seenUpdate(a);
      for (const x of a.results ?? []) if (x.unit) add(units, x.unit, x.places ?? []);
    }
    report.comps = sum(report.versions.map((v) => v.comps));
    if (!report.versions.length) {
      report.failed =
        other && !empty
          ? `MetaTFT keeps only the current and the previous patch: asked for patch ${o.patch}, it answered with patch ${other}’s numbers, so none were passed on.`
          : `MetaTFT has no ranked game of patch ${o.patch} from ${shortDay(report.from)} on.`;
      return finish();
    }
    if (!report.set) {
      report.failed = 'MetaTFT’s answer named no set, so its units could not be named.';
      return finish();
    }

    // 2. every trait level, for the last week at most (MetaTFT keeps no older trait numbers)
    const traits = new Map<string, number[]>();
    const sinceEnd = o.window.ongoing ? 0 : daysBetween(o.window.to, day);
    if (sinceEnd > TRAIT_DAYS) {
      report.traits.why = `MetaTFT keeps trait numbers for about a week, and patch ${o.patch} ended ${sinceEnd} days ago (${shortDay(o.window.to)}): its trait statistics are gone, so only units are passed on.`;
    } else {
      for (const letter of letters) {
        say(`Asking MetaTFT for patch ${o.patch}${letter}’s traits…`);
        const a = await http.json<StatAnswer>(ask('traits', letter, tdays));
        const g = a.games?.[0];
        if (!g || !(Number(g.count) > 0) || g.patch !== o.patch || (g.b_patch_version ?? '') !== letter) continue;
        report.traits.comps += Number(g.count);
        for (const x of a.results ?? []) if (x.trait) add(traits, x.trait, x.places ?? []);
      }
      const perGame = report.traits.comps ? sum([...traits.values()].map(sum)) / report.traits.comps : 0;
      if (report.traits.comps < report.comps / 2) {
        const p = report.comps ? Math.round((100 * report.traits.comps) / report.comps) : 0;
        report.traits.why = `MetaTFT keeps trait numbers for about a week: its last ${tdays} days hold ${fmt(report.traits.comps)} of the ${fmt(report.comps)} games read for units (${p}%), too few to stand for the patch, so only units are passed on.`;
      } else if (perGame < 3) {
        report.traits.why = `MetaTFT’s trait numbers for these days look incomplete (${perGame.toFixed(1)} trait levels a game, where a game has 5 or more), so only units are passed on.`;
      } else report.traits.used = true;
    }

    // 3. names
    say('Reading MetaTFT’s names…');
    const names = await namesFrom(http, `${data}/${encodeURIComponent(report.set)}_latest_en_us.json`);

    // 4. rows: units (forms together), trait levels, each cost's mean
    const unknown: string[] = [];
    const byUnit = new Map<string, { unit: NamedUnit; ids: string[]; places: number[] }>();
    for (const [id, places] of units) {
      const unit = names.unitByAsset.get(id) ?? names.unitByApi.get(id);
      if (!unit) {
        unknown.push(id);
        continue;
      }
      // cost 0: summons, eggs and dummies, not units a player buys
      if (unit.cost <= 0) continue;
      const g = byUnit.get(unit.apiName) ?? { unit, ids: [], places: Array<number>(8).fill(0) };
      g.ids.push(id);
      places.forEach((c, i) => (g.places[i] += c));
      byUnit.set(unit.apiName, g);
    }
    const kindIds = (name: string, kind: CatalogEntry['kind']) => mentionsIn(name, o.catalog).filter((id) => o.catalog.find((e) => e.id === id)?.kind === kind);
    const unitRows: MetaRow[] = [...byUnit.values()]
      .map(({ unit, ids, places }): MetaRow => {
        const st = placeStats(places, report.comps);
        return { id: `unit:${unit.apiName}`, kind: 'unit', name: unit.name, base: unit.name, about: kindIds(unit.name, 'unit'), cost: unit.cost, places, ...st, ...(st.games < MIN_GAMES ? { few: true } : {}), keywords: [], ids: ids.sort() };
      })
      .filter((x) => x.games > 0)
      .sort((a, b) => (a.cost ?? 0) - (b.cost ?? 0) || a.avg - b.avg);
    // two units with one name (Set 19's K/DA and True Damage Akali): told apart by a trait only one of them has
    const byName = new Map<string, MetaRow[]>();
    for (const u of unitRows) byName.set(u.name, [...(byName.get(u.name) ?? []), u]);
    for (const same of byName.values()) {
      if (same.length < 2) continue;
      const traitsOf = (u: MetaRow) => byUnit.get(u.id.slice(5))?.unit.traits ?? [];
      for (const u of same) {
        const own = traitsOf(u).find((t) => same.every((o) => o === u || !traitsOf(o).includes(t)));
        u.name = `${u.base} (${own ?? u.id.slice(5)})`;
      }
    }
    const traitRows: MetaRow[] = [];
    if (report.traits.used) {
      // a trait's levels as MetaTFT counted them: DA_18_Riftbeast_3 is Riftbeast's third level
      const levels = [...traits].map(([id, places]) => {
        const m = id.match(/^(.+)_(\d+)$/);
        const known = !!m && names.traitByApi.has(m[1]);
        return { id, places, base: known ? m![1] : id, level: known ? Number(m![2]) : 1 };
      });
      const seen = new Map<string, number>();
      for (const x of levels) seen.set(x.base, (seen.get(x.base) ?? 0) + 1);
      for (const x of levels) {
        const t = names.traitByApi.get(x.base);
        if (!t) {
          unknown.push(x.id);
          continue;
        }
        const st = placeStats(x.places, report.traits.comps);
        if (!st.games) continue;
        const need = t.needs[x.level - 1];
        traitRows.push({ id: `trait:${x.id}`, kind: 'trait', name: traitLevelName(t.name, t.needs, x.level, seen.get(x.base)), base: t.name, about: kindIds(t.name, 'trait'), level: x.level, ...(need ? { need } : {}), places: x.places, ...st, ...(st.games < MIN_GAMES ? { few: true } : {}), keywords: [] });
      }
    }
    traitRows.sort((a, b) => a.base.localeCompare(b.base) || (a.level ?? 0) - (b.level ?? 0));

    // the designer's keywords: a unit or trait named by one (its name, or the catalog entry the keyword names)
    const kws = o.keywords.map((k) => ({ k, n: norm(k), ids: mentionsIn(k, o.catalog) }));
    for (const row of [...unitRows, ...traitRows]) row.keywords = kws.filter((x) => (x.n && x.n === norm(row.base)) || row.about.some((id) => x.ids.includes(id))).map((x) => x.k);

    // each cost's mean over its units with games enough (what "strong for a 3-cost" is measured against)
    const tierRows: MetaRow[] = [];
    for (const cost of [...new Set(unitRows.map((u) => u.cost ?? 0))].sort((a, b) => a - b)) {
      const g = unitRows.filter((u) => u.cost === cost && !u.few);
      if (!g.length) continue;
      const mean = (f: (u: MetaRow) => number, d: number) => round(sum(g.map(f)) / g.length, d);
      const pick = sum(g.map((u) => u.pick)) / g.length;
      tierRows.push({ id: `tier:${cost}`, kind: 'tier', name: `${cost}-cost units`, base: `${cost}-cost units`, about: [], cost, games: g.length, of: report.comps, avg: mean((u) => u.avg, 2), top4: mean((u) => u.top4, 1), win: mean((u) => u.win, 1), pick: round(pick, pick < 1 ? 2 : 1), keywords: [...new Set(g.flatMap((u) => u.keywords))] });
    }
    report.rows = [...unitRows, ...traitRows, ...tierRows];

    // what the designer should know
    const merged = unitRows.filter((u) => (u.ids?.length ?? 0) > 1);
    if (merged.length) report.notes.push(`Forms counted as one unit: ${merged.map((u) => `${u.name} (${u.ids!.length})`).join(', ')}.`);
    if (report.versions.length > 1) report.notes.push(`Patch ${o.patch} had ${report.versions.length} versions in these days (${report.versions.map((v) => v.version).join(', ')}); their games are added together.`);
    if (unknown.length) report.notes.push(`${unknown.length} id${unknown.length === 1 ? '' : 's'} MetaTFT’s names list does not know ${unknown.length === 1 ? 'was' : 'were'} left out (${unknown.slice(0, 4).join(', ')}${unknown.length > 4 ? '…' : ''}).`);
    const few = report.rows.filter((x) => x.few && x.keywords.length);
    if (few.length) report.notes.push(`Named by a keyword but in fewer than ${MIN_GAMES} comps, so not passed on: ${few.map((x) => x.name).join(', ')}.`);
    say(`${unitRows.length} units${traitRows.length ? ` and ${traitRows.length} trait levels` : ''} from ${fmt(report.comps)} ranked games`);
    return finish();
  } catch (e) {
    if ((e as Error).message === 'stopped' || o.stopped?.()) throw new Error('stopped');
    report.failed = (e as Error).message;
    return finish();
  }
}

// ───────────────────────── what is passed on ─────────────────────────

/** the four numbers of a row passed on as statistics */
export const META_METRICS: Metric[] = ['avg_place', 'top4_rate', 'win_rate', 'pick_rate'];
export const metaStatId = (rowId: string, m: Metric) => `metatft:${rowId}|${m}`;
export const metaStatIds = (r: Pick<MetaRow, 'id'>) => META_METRICS.map((m) => metaStatId(r.id, m));
/** the id under which the designer adds a row */
export const metaAddId = (rowId: string) => `meta:${rowId}`;
/** passed on unasked: a keyword names it and it has games enough */
export const metaDefault = (r: MetaRow) => r.keywords.length > 0 && !r.few;
/** the MetaTFT page that shows the row */
export const metaPage = (r: Pick<MetaRow, 'kind'>) => `${METATFT_SITE}/${r.kind === 'trait' ? 'traits' : 'units'}`;

/** where the rows' numbers come from, in words: "ranked Platinum+ games of patch 18.7 from 19 Nov" */
export function metaScope(rep: Pick<MetaReport, 'patch' | 'rankLabel' | 'from'>, from = rep.from): string {
  return `ranked ${rep.rankLabel} games of patch ${rep.patch} from ${shortDay(from)}`;
}

/** a row in one sentence (what the evidence quotes) */
export function metaRowText(r: MetaRow, rep: MetaReport): string {
  if (r.kind === 'tier') return `${r.name}: mean of the ${r.games} ${r.cost}-cost units with ${MIN_GAMES}+ comps (computed by code) — average placement ${r.avg.toFixed(2)}, top 4 ${r.top4}%, win ${r.win}%, in ${r.pick}% of comps · ${metaScope(rep)}.`;
  const from = r.kind === 'trait' ? rep.traits.from : rep.from;
  return `${r.name}: in ${fmt(r.games)} of ${fmt(r.of)} comps (${r.pick}%) — average placement ${r.avg.toFixed(2)}, top 4 ${r.top4}%, win ${r.win}% · ${metaScope(rep, from)}.`;
}

/** A row's statistics as the evidence passes them on (read by code: no agent, nothing to confirm). */
export function metaStats(r: MetaRow, rep: MetaReport): CollectedStat[] {
  const value: Record<string, number> = { avg_place: r.avg, top4_rate: r.top4, win_rate: r.win, pick_rate: r.pick };
  const source = { agent: 'metatft' as const, url: metaPage(r), site: 'metatft.com', title: `MetaTFT · ${r.kind === 'trait' ? 'traits' : 'units'} · patch ${rep.patch}, ${rep.rankLabel}`, quote: metaRowText(r, rep), date: null };
  return META_METRICS.map((m) => ({
    id: metaStatId(r.id, m),
    subject: r.name,
    names: {},
    matchedBy: 'metatft' as const,
    meta: r.id,
    sample: r.kind === 'tier' ? `mean of ${r.games} units` : `${fmt(r.games)} comps`,
    subjectKey: r.about[0] ?? norm(r.base),
    about: r.about,
    metric: m,
    metricLabel: METRIC_LABEL[m],
    rank: rep.ranks === 'all' ? 'all' : rep.rankLabel,
    patch: rep.patch,
    value: value[m],
    values: {},
    sources: [source],
  }));
}

/** The rows the designer has in the evidence: named by a keyword (with games enough) or added by hand. */
export function chosenMetaRows(rep: MetaReport | null | undefined, added: Set<string>): MetaRow[] {
  if (!rep || rep.failed) return [];
  return rep.rows.filter((r) => metaDefault(r) || added.has(metaAddId(r.id)));
}
