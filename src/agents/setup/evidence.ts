/*
 * Core Task 2 · the evidence pool (conventional code, no model).
 *
 * Before the Persona Creator is asked anything, code collects what it may cite for the selected issue: the feedback
 * posts and statistics rows that name one of the issue's own units or traits (Task 1's `affected`), each with its rank
 * band, mode, source and upvotes. Everything else stays out, so the agent cannot pick a Riftbeast quote for an Azir
 * issue. The other traits of the issue's units (the game data says which: Azir → Blackthorn, Summoner) are named to
 * the agent as context only: an item that names only one of them stays out, since a trait like Riftbeast would bring
 * in every Riftbeast post for a Sentinel issue. Later, code checks every pick against the community's own rank bands
 * and modes (scopeFit).
 */
import type { CsvTable } from '../preprocess';
import { preprocessFeedback } from '../preprocess';
import type { FeedbackPost } from '../../mock/feedback';
import type { GameData } from '../../sim/types';

export type RankBand = 'Iron–Gold' | 'Plat–Emerald' | 'Diamond' | 'Master+';
export type Mode = 'Ranked' | 'Normal' | 'Double Up';
/** low to high, as in Task 1 (analysis.ts RANK_BANDS; kept here so this module does not import the stand-ins) */
export const BANDS: RankBand[] = ['Iron–Gold', 'Plat–Emerald', 'Diamond', 'Master+'];
export const MODES: Mode[] = ['Ranked', 'Normal', 'Double Up'];

/** a unit or trait of the issue, as the game data names it */
export interface Entity {
  id: string;
  name: string;
  kind: 'unit' | 'trait';
  /** named in the issue (Task 1's `affected`); otherwise a trait of one of the issue's units */
  direct: boolean;
  /** for a trait of an issue unit: which unit */
  via?: string;
}

/** One thing the Persona Creator may cite. IDs are short (P1…, S1…) and only live inside one assistant run. */
export interface PoolItem {
  id: string;
  kind: 'feedback' | 'stat';
  /** the post's text, or the statistics row in words */
  text: string;
  /** where it comes from: "reddit/r/TeamfightTactics · u/azir_enjoyer", or the table's name */
  source: string;
  /** a rank band; 'all' = a row over every rank; 'unknown' = not stated */
  rank: RankBand | 'all' | 'unknown';
  mode: Mode | 'unknown';
  /** ids of the issue's units and traits it names */
  mentions: string[];
  upvotes?: number;
  date?: string;
  author?: string;
  /** the post's own id (feedback) */
  postId?: string;
  /** statistics: what the row is about, for sentences people read ("Executioner Azir at Diamond") */
  label?: string;
  /** average placement (statistics; 4.5 = neutral, lower = stronger) */
  place?: number;
  games?: number;
}

export interface EvidencePool {
  entities: Entity[];
  items: PoolItem[];
  /** what was left out, for the page */
  left: { postsOffIssue: number; postsShortOrDuplicate: number; rowsOffIssue: number; tablesUnread: string[] };
}

export interface TableInput {
  name: string;
  text: string;
  /** the source's note, e.g. "Simulated internal telemetry export" */
  note?: string;
}

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
/** a name inside a text: word boundaries, any spacing ("Elder Dragon", "elderdragon"), optional plural */
export function nameRegex(name: string): RegExp {
  const body = name
    .toLowerCase()
    .replace(/['’]/g, '')
    .split(/\s+/)
    .filter(Boolean)
    .map((w) => esc(w).split('').join("['’]?"))
    .join('\\s*');
  return new RegExp(`(?<![a-z0-9])${body}(?:s|es)?(?![a-z0-9])`, 'i');
}

/** The issue's units and traits, plus the traits of its units (from the game data). Unknown ids are ignored. */
export function issueEntities(affected: string[], data: GameData): Entity[] {
  const out: Entity[] = [];
  const seen = new Set<string>();
  for (const id of affected) {
    const u = data.units[id];
    const t = data.traits[id];
    if (u && !seen.has(id)) out.push({ id, name: u.name, kind: 'unit', direct: true });
    else if (t && !seen.has(id)) out.push({ id, name: t.name, kind: 'trait', direct: true });
    seen.add(id);
  }
  for (const id of affected) {
    const u = data.units[id];
    if (!u) continue;
    for (const tid of u.traits) {
      const t = data.traits[tid];
      if (!t || seen.has(tid)) continue;
      seen.add(tid);
      out.push({ id: tid, name: t.name, kind: 'trait', direct: false, via: u.name });
    }
  }
  return out;
}

const mentionsOf = (text: string, entities: Entity[]) => entities.filter((e) => nameRegex(e.name).test(text)).map((e) => e.id);
const n = (s: string | undefined) => parseFloat((s ?? '').replace('%', ''));
const rankOf = (s: string | undefined): RankBand | 'unknown' => (BANDS.includes(s as RankBand) ? (s as RankBand) : 'unknown');
const modeOf = (s: string | undefined): Mode | 'unknown' => (MODES.includes(s as Mode) ? (s as Mode) : 'unknown');
const thousands = (x: number) => Math.round(x).toLocaleString('en-US');
const sourceLine = (t: TableInput) => (t.note ? `${t.name} — ${t.note}` : t.name);

/** The feedback posts and statistics rows that name one of the issue's own units or traits. */
export function buildPool(args: { affected: string[]; posts: FeedbackPost[]; tables: (CsvTable & { note?: string })[]; data: GameData; maxPosts?: number; maxStats?: number }): EvidencePool {
  const entities = issueEntities(args.affected, args.data);
  const directIds = new Set(entities.filter((e) => e.direct).map((e) => e.id));
  const pre = preprocessFeedback(args.posts);
  const left: EvidencePool['left'] = { postsOffIssue: 0, postsShortOrDuplicate: pre.filtered.length + pre.duplicates.length, rowsOffIssue: 0, tablesUnread: [] };

  const posts: PoolItem[] = [];
  for (const p of pre.kept) {
    const mentions = mentionsOf(p.text, entities);
    if (!mentions.some((m) => directIds.has(m))) {
      left.postsOffIssue++;
      continue;
    }
    posts.push({
      id: '',
      kind: 'feedback',
      text: p.text,
      source: `${p.source} · ${p.author}`,
      rank: rankOf(p.rank),
      mode: modeOf(p.mode),
      mentions,
      upvotes: p.upvotes,
      date: p.date,
      author: p.author,
      postId: p.id,
    });
  }
  // the most upvoted first
  posts.sort((a, b) => (b.upvotes ?? 0) - (a.upvotes ?? 0));

  const stats: PoolItem[] = [];
  const bandOrder = (r: PoolItem['rank']) => (r === 'all' ? -1 : BANDS.indexOf(r as RankBand));
  for (const t of args.tables) {
    const h = new Set(t.headers);
    const src = sourceLine({ name: t.name, text: '', note: t.note });
    if (h.has('comp') && h.has('rank_band') && h.has('avg_place')) {
      const rows: PoolItem[] = [];
      for (const r of t.rows) {
        const mentions = mentionsOf(r.comp ?? '', entities);
        if (!mentions.some((m) => directIds.has(m))) {
          left.rowsOffIssue++;
          continue;
        }
        const place = n(r.avg_place);
        const games = n(r.games);
        rows.push({
          id: '',
          kind: 'stat',
          label: `${r.comp} at ${r.rank_band}`,
          text: `${r.comp} at ${r.rank_band}: average placement ${place.toFixed(2)} (4.5 = neutral, lower = stronger), top 4 ${n(r.top4_rate).toFixed(1)}%, pick rate ${n(r.pick_rate).toFixed(1)}%${Number.isFinite(games) ? `, ${thousands(games)} games` : ''}. The table does not say which mode.`,
          source: src,
          rank: rankOf(r.rank_band),
          mode: 'unknown',
          mentions,
          place,
          ...(Number.isFinite(games) ? { games } : {}),
        });
      }
      // grouped by composition, low ranks to high
      const comps = [...new Set(rows.map((r) => r.text.split(' at ')[0]))];
      rows.sort((a, b) => comps.indexOf(a.text.split(' at ')[0]) - comps.indexOf(b.text.split(' at ')[0]) || bandOrder(a.rank) - bandOrder(b.rank));
      stats.push(...rows);
    } else if (h.has('unit') && h.has('avg_place')) {
      for (const r of t.rows) {
        // a unit row counts only for the issue's own units
        const e = entities.find((x) => x.kind === 'unit' && x.direct && x.name.toLowerCase() === (r.unit ?? '').trim().toLowerCase());
        if (!e) {
          left.rowsOffIssue++;
          continue;
        }
        const place = n(r.avg_place);
        stats.push({
          id: '',
          kind: 'stat',
          label: `${r.unit} all-ranks`,
          text: `${r.unit}${r.cost ? ` (${r.cost}-cost)` : ''}, all ranks together: average placement ${place.toFixed(1)} (4.5 = neutral, lower = stronger)${r.top4_rate ? `, top 4 ${n(r.top4_rate).toFixed(1)}%` : ''}${r.pick_rate ? `, pick rate ${n(r.pick_rate).toFixed(1)}%` : ''}.`,
          source: src,
          rank: 'all',
          mode: 'unknown',
          mentions: [e.id],
          place,
        });
      }
    } else {
      // a table without a known shape: rows that name the issue, in words; rank band and mode if a cell says so
      let used = false;
      for (const r of t.rows) {
        const line = t.headers.map((k) => `${k}: ${r[k]}`).join(', ');
        const mentions = mentionsOf(Object.values(r).join(' '), entities);
        if (!mentions.some((m) => directIds.has(m))) {
          left.rowsOffIssue++;
          continue;
        }
        used = true;
        const cells = Object.values(r);
        const place = n(r.avg_place ?? r.average_placement ?? r.placement);
        stats.push({
          id: '',
          kind: 'stat',
          label: `${t.name}`,
          text: `${t.name}: ${line}.`,
          source: src,
          rank: rankOf(cells.find((c) => BANDS.includes(c as RankBand))),
          mode: modeOf(cells.find((c) => MODES.includes(c as Mode))),
          mentions,
          ...(Number.isFinite(place) ? { place } : {}),
        });
      }
      if (!used) left.tablesUnread.push(t.name);
    }
  }
  const keptPosts = posts.slice(0, args.maxPosts ?? 60);
  const keptStats = stats.slice(0, args.maxStats ?? 40);
  keptPosts.forEach((p, i) => (p.id = `P${i + 1}`));
  keptStats.forEach((s, i) => (s.id = `S${i + 1}`));
  return { entities, items: [...keptPosts, ...keptStats], left };
}

/** where a community plays; an empty list = every rank band / every mode */
export interface Scope {
  rankBands: RankBand[];
  modes: Mode[];
}

export type Fit = { fit: 'yes' } | { fit: 'unknown'; note: string } | { fit: 'no'; problem: string };

const list = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);

/**
 * Does an evidence item speak for a community? A rank band or mode the item states that lies outside the community's
 * is a misfit; a rank or mode the item does not state is allowed but noted; a row over all ranks fits any band.
 */
export function scopeFit(item: PoolItem, scope: Scope): Fit {
  const where = item.kind === 'feedback' ? 'the post is from' : 'the row is for';
  if (scope.rankBands.length && BANDS.includes(item.rank as RankBand) && !scope.rankBands.includes(item.rank as RankBand))
    return { fit: 'no', problem: `${where} ${item.rank}, outside ${list(scope.rankBands)}` };
  if (scope.modes.length && item.mode !== 'unknown' && !scope.modes.includes(item.mode)) return { fit: 'no', problem: `${where} ${item.mode}, outside ${list(scope.modes)}` };
  const unknown: string[] = [];
  if (scope.rankBands.length && item.rank === 'unknown') unknown.push('rank band');
  if (scope.modes.length && item.mode === 'unknown') unknown.push('mode');
  if (unknown.length) return { fit: 'unknown', note: `${item.kind === 'feedback' ? 'the post' : 'the row'} does not state its ${unknown.join(' or ')}` };
  return { fit: 'yes' };
}

/** An item in words, for sentences people read: "the Diamond Ranked post by u/frontline_frank", "the Sentinel all-ranks statistics row". */
export function itemLabel(item: PoolItem): string {
  if (item.kind === 'feedback') {
    const where = [item.rank, item.mode].filter((x) => x !== 'unknown').join(' ');
    return `the ${where ? `${where} ` : ''}post by ${item.author ?? 'an anonymous player'}`;
  }
  return `the ${item.label ?? item.text.split(':')[0]} statistics row`;
}

/** The line Task 2 shows and Task 3's agents read for one evidence item (the source stays with it). */
export function evidenceText(item: PoolItem): string {
  if (item.kind === 'feedback') {
    const who = [item.rank, item.mode].map((x) => (x === 'unknown' ? null : x)).filter(Boolean).join(', ') || 'rank and mode not stated';
    return `“${item.text}” — ${item.author ?? 'anonymous'} (${who}) · ${item.source.split(' · ')[0]}${item.date ? `, ${item.date}` : ''}${item.upvotes != null ? `, ${item.upvotes} upvotes` : ''}`;
  }
  return `${item.text} — ${item.source}`;
}

/** One line per item for the prompt: id, kind, where it is from, what it names, then the text. */
export function poolLine(item: PoolItem, entities: Entity[]): string {
  const name = (id: string) => entities.find((e) => e.id === id)?.name ?? id;
  const tags =
    item.kind === 'feedback'
      ? [item.source, item.rank === 'unknown' ? 'rank not stated' : item.rank, item.mode === 'unknown' ? 'mode not stated' : item.mode, item.date, `${item.upvotes ?? 0} upvotes`]
      : [item.source, item.rank === 'all' ? 'all ranks' : item.rank === 'unknown' ? 'rank not stated' : item.rank];
  return `${item.id} [${item.kind} · ${tags.filter(Boolean).join(' · ')} · names ${item.mentions.map(name).join(', ')}]: ${item.kind === 'feedback' ? `"${item.text}"` : item.text}`;
}
