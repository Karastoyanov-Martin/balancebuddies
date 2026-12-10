/*
 * Core Task 1 · the evidence both analysts read, built by code (conventional preprocessing, no model).
 *
 * Statistics: every row of every table the code can read, in words, with a short ID (S1…), plus a few numbers code
 * derives so an analyst can cite them instead of computing them (a composition over all rank bands weighted by games,
 * the mean of each cost tier). Feedback: the posts left after filtering short posts and near-duplicates, most upvoted
 * first, with a short ID (P1…), and the keyword theme code put each one in (a hint, not a verdict). Each item lists the
 * units and traits of the game data it names, so code can check what an analyst says an item is about.
 *
 * The IDs live inside one investigation run only; people never see them (`readable` turns them into words).
 */
import type { FeedbackPost } from '../../mock/feedback';
import { THEMES } from '../../mock/feedback';
import type { GameData } from '../../sim/types';
import { themeOf } from '../analysis';
import { parseCsv, preprocessFeedback, type CsvTable } from '../preprocess';
import { BANDS, MODES, nameRegex, type Mode, type RankBand } from '../setup/evidence';

export { BANDS, MODES, type Mode, type RankBand };

/** a unit or trait of the game data */
export interface CatalogEntry {
  id: string;
  name: string;
  kind: 'unit' | 'trait';
  /** units: cost and traits; traits: the units that have it */
  cost?: number;
  traits?: string[];
  units?: string[];
}

export interface StatItem {
  id: string;
  /** comp = a composition at one rank band; comp_all = a composition over all bands (code); unit = a unit over all
   *  ranks; tier = a cost tier's mean (code); row = a row of a table code cannot read, in words */
  kind: 'comp' | 'comp_all' | 'unit' | 'tier' | 'row';
  /** what it is about, for sentences people read ("Executioner Azir at Diamond") */
  label: string;
  /** the row in words */
  text: string;
  /** the table's name (and its note) */
  source: string;
  rank: RankBand | 'all' | 'unknown';
  mentions: string[];
  /** every number of the row (for the number check) */
  numbers: number[];
  place?: number;
  top4?: number;
  pick?: number;
  games?: number;
  cost?: number;
  comp?: string;
  unit?: string;
}

export interface PostItem {
  id: string;
  postId: string;
  source: string;
  author: string;
  rank: RankBand | 'unknown';
  mode: Mode | 'unknown';
  date: string;
  text: string;
  upvotes: number;
  mentions: string[];
  /** code's keyword theme (a hint for the qualitative agent) */
  theme: string;
  /** a comment's thread title (collected Reddit comments) */
  thread?: string;
}

export interface InvestigationPools {
  catalog: CatalogEntry[];
  stats: StatItem[];
  posts: PostItem[];
  tables: { read: string[]; unread: string[] };
  /** posts: all, kept, too short, near-duplicates, kept but beyond the limit */
  feedback: { total: number; kept: number; short: number; duplicates: number; cut: number };
  /** statistics rows beyond the limit */
  statsCut: number;
  /** code's keyword themes: label and the posts in each */
  themes: { id: string; label: string; posts: string[] }[];
}

export interface TableInput {
  name: string;
  text: string;
  note?: string;
}
export interface InvestigationInput {
  tables: (TableInput | (CsvTable & { note?: string }))[];
  posts: FeedbackPost[];
}

const isCsvText = (t: InvestigationInput['tables'][number]): t is TableInput => typeof (t as TableInput).text === 'string';
const n = (s: string | undefined) => parseFloat((s ?? '').replace(/[%,]/g, ''));
const thousands = (x: number) => Math.round(x).toLocaleString('en-US');
const rankOf = (s: string | undefined): RankBand | 'unknown' => (BANDS.includes(s as RankBand) ? (s as RankBand) : 'unknown');
const modeOf = (s: string | undefined): Mode | 'unknown' => (MODES.includes(s as Mode) ? (s as Mode) : 'unknown');
const round = (x: number, d: number) => Math.round(x * 10 ** d) / 10 ** d;

/** Every unit and trait of the game data, by name. */
export function catalogOf(data: GameData): CatalogEntry[] {
  const units: CatalogEntry[] = Object.entries(data.units).map(([id, u]) => ({ id, name: u.name, kind: 'unit', cost: u.cost, traits: [...u.traits] }));
  const traits: CatalogEntry[] = Object.entries(data.traits).map(([id, t]) => ({ id, name: t.name, kind: 'trait', units: units.filter((u) => u.traits!.includes(id)).map((u) => u.id) }));
  return [...units, ...traits].sort((a, b) => a.name.localeCompare(b.name));
}

const regexCache = new Map<string, RegExp>();
/** the catalog entries a text names (word boundaries, any spacing, optional plural) */
export function mentionsIn(text: string, catalog: CatalogEntry[]): string[] {
  const out: string[] = [];
  for (const e of catalog) {
    let r = regexCache.get(e.name);
    if (!r) regexCache.set(e.name, (r = nameRegex(e.name)));
    if (r.test(text)) out.push(e.id);
  }
  return out;
}

/** Ids related to a set of named ids: the ids themselves, the traits of named units and the units of named traits. */
export function related(ids: Iterable<string>, catalog: CatalogEntry[]): Set<string> {
  const byId = new Map(catalog.map((e) => [e.id, e]));
  const out = new Set<string>();
  for (const id of ids) {
    const e = byId.get(id);
    if (!e) continue;
    out.add(id);
    for (const x of e.traits ?? []) out.add(x);
    for (const x of e.units ?? []) out.add(x);
  }
  return out;
}

const sourceLine = (name: string, note?: string) => (note ? `${name} — ${note}` : name);

export function buildPools(input: InvestigationInput, data: GameData, limits: { posts?: number; stats?: number } = {}): InvestigationPools {
  const catalog = catalogOf(data);
  const tables = input.tables.map((t) => (isCsvText(t) ? { ...parseCsv(t.text, t.name), note: t.note } : t));
  const stats: Omit<StatItem, 'id'>[] = [];
  const read: string[] = [];
  const unread: string[] = [];
  for (const t of tables) {
    const h = new Set(t.headers);
    const src = sourceLine(t.name, t.note);
    if (h.has('comp') && h.has('rank_band') && h.has('avg_place')) {
      read.push(t.name);
      const byComp = new Map<string, Omit<StatItem, 'id'>[]>();
      for (const r of t.rows) {
        const place = n(r.avg_place);
        const top4 = n(r.top4_rate);
        const pick = n(r.pick_rate);
        const games = n(r.games);
        const rank = rankOf(r.rank_band);
        const item: Omit<StatItem, 'id'> = {
          kind: 'comp',
          label: `${r.comp} at ${r.rank_band}`,
          text: `${r.comp} at ${r.rank_band}: average placement ${place.toFixed(2)}, top 4 ${top4.toFixed(1)}%, pick rate ${pick.toFixed(1)}%${Number.isFinite(games) ? `, ${thousands(games)} games` : ''}.`,
          source: src,
          rank,
          mentions: mentionsIn(r.comp ?? '', catalog),
          numbers: [place, top4, pick, ...(Number.isFinite(games) ? [games] : [])].filter(Number.isFinite),
          place,
          top4,
          pick,
          ...(Number.isFinite(games) ? { games } : {}),
          comp: r.comp,
        };
        byComp.set(r.comp, [...(byComp.get(r.comp) ?? []), item]);
      }
      for (const [comp, rows] of byComp) {
        rows.sort((a, b) => BANDS.indexOf(a.rank as RankBand) - BANDS.indexOf(b.rank as RankBand));
        stats.push(...rows);
        // over all bands, weighted by games (code's arithmetic, so an analyst can cite it)
        const w = rows.map((r) => r.games ?? 1);
        const total = w.reduce((a, b) => a + b, 0);
        if (rows.length > 1 && total > 0) {
          const place = round(rows.reduce((a, r, i) => a + r.place! * w[i], 0) / total, 2);
          const top4 = round(rows.reduce((a, r, i) => a + r.top4! * w[i], 0) / total, 1);
          const games = rows.every((r) => r.games != null) ? total : undefined;
          stats.push({
            kind: 'comp_all',
            label: `${comp} over all rank bands`,
            text: `${comp}, all ${rows.length} rank bands weighted by games (computed by code): average placement ${place.toFixed(2)}, top 4 ${top4.toFixed(1)}%${games ? `, ${thousands(games)} games` : ''}.`,
            source: src,
            rank: 'all',
            mentions: rows[0].mentions,
            numbers: [place, top4, ...(games ? [games] : [])],
            place,
            top4,
            ...(games ? { games } : {}),
            comp,
          });
        }
      }
    } else if (h.has('unit') && h.has('avg_place')) {
      read.push(t.name);
      const units: Omit<StatItem, 'id'>[] = [];
      for (const r of t.rows) {
        const place = n(r.avg_place);
        const top4 = n(r.top4_rate);
        const pick = n(r.pick_rate);
        const cost = n(r.cost);
        units.push({
          kind: 'unit',
          label: `${r.unit} over all ranks`,
          text: `${r.unit}${Number.isFinite(cost) ? ` (${cost}-cost)` : ''}, all ranks together: average placement ${place.toFixed(1)}${Number.isFinite(top4) ? `, top 4 ${top4.toFixed(1)}%` : ''}${Number.isFinite(pick) ? `, pick rate ${pick.toFixed(1)}%` : ''}.`,
          source: src,
          rank: 'all',
          mentions: mentionsIn(r.unit ?? '', catalog).filter((id) => catalog.find((e) => e.id === id)?.kind === 'unit'),
          numbers: [place, top4, pick, cost].filter(Number.isFinite),
          place,
          ...(Number.isFinite(top4) ? { top4 } : {}),
          ...(Number.isFinite(pick) ? { pick } : {}),
          ...(Number.isFinite(cost) ? { cost } : {}),
          unit: r.unit,
        });
      }
      units.sort((a, b) => (a.cost ?? 0) - (b.cost ?? 0) || a.place! - b.place!);
      stats.push(...units);
      // each cost tier's mean (code), so "beats its cost tier" can cite a number
      for (const c of [...new Set(units.map((u) => u.cost).filter((x): x is number => x != null))].sort()) {
        const g = units.filter((u) => u.cost === c);
        const place = round(g.reduce((a, u) => a + u.place!, 0) / g.length, 2);
        const pick = round(g.reduce((a, u) => a + (u.pick ?? 0), 0) / g.length, 1);
        stats.push({
          kind: 'tier',
          label: `${c}-cost units`,
          text: `${c}-cost units (${g.length} in the table), all ranks (computed by code): mean average placement ${place.toFixed(2)}, mean pick rate ${pick.toFixed(1)}%.`,
          source: src,
          rank: 'all',
          mentions: [],
          numbers: [place, pick, g.length, c],
          place,
          pick,
          cost: c,
        });
      }
    } else {
      // a table without a known shape: each row in words, its rank band if a cell says so
      if (!t.rows.length) {
        unread.push(t.name);
        continue;
      }
      read.push(t.name);
      for (const r of t.rows) {
        const cells = Object.values(r);
        const line = t.headers.map((k) => `${k}: ${r[k]}`).join(', ');
        stats.push({
          kind: 'row',
          label: t.name,
          text: `${t.name}: ${line}.`,
          source: src,
          rank: (() => {
            const b = cells.find((c) => BANDS.includes(c as RankBand));
            return b ? (b as RankBand) : 'unknown';
          })(),
          mentions: mentionsIn(cells.join(' '), catalog),
          numbers: cells.map(n).filter(Number.isFinite),
        });
      }
    }
  }

  const pre = preprocessFeedback(input.posts);
  const kept = pre.kept.slice(0, limits.posts ?? 120);
  const posts: PostItem[] = kept.map((p, i) => ({
    id: `P${i + 1}`,
    postId: p.id,
    source: p.source,
    author: p.author,
    rank: rankOf(p.rank),
    mode: modeOf(p.mode),
    date: p.date,
    text: p.text,
    upvotes: p.upvotes,
    mentions: mentionsIn(p.text, catalog),
    theme: themeOf(p.text),
    ...(p.thread ? { thread: p.thread } : {}),
  }));
  const maxStats = limits.stats ?? 200;
  const statItems: StatItem[] = stats.slice(0, maxStats).map((s, i) => ({ ...s, id: `S${i + 1}` }));
  const themes = THEMES.map((t) => ({ id: t.id, label: t.label, posts: posts.filter((p) => p.theme === t.id).map((p) => p.id) })).filter((t) => t.posts.length);
  return {
    catalog,
    stats: statItems,
    posts,
    tables: { read, unread },
    feedback: { total: pre.total, kept: pre.kept.length, short: pre.filtered.length, duplicates: pre.duplicates.length, cut: pre.kept.length - kept.length },
    statsCut: Math.max(0, stats.length - maxStats),
    themes,
  };
}

/** A stat or post as the people reading the page would name it. */
export function itemName(id: string, pools: InvestigationPools): string | null {
  const s = pools.stats.find((x) => x.id === id);
  if (s) return `the ${s.label} row`;
  const p = pools.posts.find((x) => x.id === id);
  if (p) return `the post by ${p.author}${p.rank !== 'unknown' ? ` (${p.rank})` : ''}`;
  return null;
}

// ───────────────────────── the number check ─────────────────────────

/** the numbers written in a text: "3.52", "66.3%", "41,200", "41.2k", "−0.43" */
export function numbersIn(text: string): { raw: string; value: number; decimals: number }[] {
  const out: { raw: string; value: number; decimals: number }[] = [];
  const re = /(?<![\w.])[-−+]?\d{1,3}(?:,\d{3})+(?:\.\d+)?k?|(?<![\w.])[-−+]?\d+(?:\.\d+)?k?/g;
  for (const m of text.matchAll(re)) {
    let raw = m[0];
    const k = raw.endsWith('k');
    if (k) raw = raw.slice(0, -1);
    const clean = raw.replace(/,/g, '').replace('−', '-').replace('+', '');
    const value = parseFloat(clean) * (k ? 1000 : 1);
    if (!Number.isFinite(value)) continue;
    const decimals = k ? -2 : (clean.split('.')[1] ?? '').length;
    out.push({ raw: m[0], value: Math.abs(value), decimals });
  }
  return out;
}

const closeTo = (written: { value: number; decimals: number }, v: number) => {
  if (written.decimals < 0) return Math.abs(written.value - v) <= 50; // "41.2k" ≈ 41,200
  const tol = 0.5 * 10 ** -written.decimals + 1e-9;
  return Math.abs(written.value - Math.abs(v)) <= tol;
};

/**
 * The numbers in a text that the cited rows do not contain. Allowed: any number of a cited row (rounded as written),
 * a difference between two numbers of the cited rows, small whole numbers (counts, trait levels, star levels ≤ 10),
 * 4.5 (neutral placement) and the patch number.
 */
export function unsupportedNumbers(text: string, cited: StatItem[]): string[] {
  const vals = cited.flatMap((c) => c.numbers);
  const diffs: number[] = [];
  for (let i = 0; i < vals.length; i++) for (let j = i + 1; j < vals.length; j++) diffs.push(Math.abs(vals[i] - vals[j]));
  const bad: string[] = [];
  for (const w of numbersIn(text)) {
    if (w.decimals === 0 && w.value <= 10) continue;
    if (closeTo(w, 4.5) || /18\.5/.test(w.raw)) continue;
    if (vals.some((v) => closeTo(w, v)) || diffs.some((d) => closeTo(w, d))) continue;
    bad.push(w.raw);
  }
  return [...new Set(bad)];
}
