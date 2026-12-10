/*
 * Core Task 1 · collecting evidence: which days belong to a patch.
 *
 * A patch runs from the day it goes live to the day the next patch goes live. Code knows the Set 18–19 patch dates
 * from a small built-in calendar (public patch schedules, checked on 9 Dec 2026), estimates dates for a patch it does not
 * know (patches come every two weeks), and can check them against the "patch notes" posts on r/CompetitiveTFT in the
 * Reddit archive (`detectPatchDates`, archive.ts). The designer can always change the dates. Evidence is collected
 * only from `from` (the live day plus a few settling days, so players have played the patch before they judge it) to
 * `to` (the next patch, or today while the patch is still live).
 */

export interface PatchInfo {
  patch: string;
  /** YYYY-MM-DD, the day the patch went live (Pacific time) */
  live: string;
  /** sources disagree by a day */
  approx?: boolean;
}

/**
 * Live dates of the patches around the prototype's data (patch 18.5). Sources: Riot's 2026 patch schedule, Liquipedia,
 * seemeta.com, esports.gg and gamewave.fr; 18.7, 19.1 and 19.2 differ by a day between Riot's schedule and its set
 * overview (marked approx).
 */
export const PATCH_CALENDAR: PatchInfo[] = [
  { patch: '18.1', live: '2026-08-26' },
  { patch: '18.2', live: '2026-09-10' },
  { patch: '18.3', live: '2026-09-23' },
  { patch: '18.4', live: '2026-10-07' },
  { patch: '18.5', live: '2026-10-21' },
  { patch: '18.6', live: '2026-11-04' },
  { patch: '18.7', live: '2026-11-17', approx: true },
  { patch: '19.1', live: '2026-12-01', approx: true },
  { patch: '19.2', live: '2026-12-15', approx: true },
];

export const DEFAULT_PATCH = '18.5';
/** days skipped after a patch goes live before evidence counts (players need a few days with it) */
export const DEFAULT_SKIP_DAYS = 2;

const DAY = 86_400_000;
const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s) && Number.isFinite(Date.parse(`${s}T00:00:00Z`));
export const addDays = (date: string, days: number): string => new Date(Date.parse(`${date}T00:00:00Z`) + days * DAY).toISOString().slice(0, 10);
export const daysBetween = (a: string, b: string): number => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / DAY);
export const today = (now: Date = new Date()): string => now.toISOString().slice(0, 10);

/** "18.5", "patch 18.5", "18.05", "TFT18.5" → "18.5"; null when it is not a patch number */
export function normPatch(s: string): string | null {
  const m = s.trim().match(/(\d{1,2})\s*[.,-]\s*(\d{1,2})\s*([a-z])?$/i) ?? s.trim().match(/(\d{1,2})\s*[.,-]\s*(\d{1,2})/);
  if (!m) return null;
  return `${Number(m[1])}.${Number(m[2])}`;
}

const order = (p: string) => {
  const [a, b] = p.split('.').map(Number);
  return a * 100 + b;
};

/** the next patch after `patch`: the calendar's next entry, else the same set's next number */
export function nextPatch(patch: string): string {
  const p = normPatch(patch) ?? patch;
  const later = PATCH_CALENDAR.filter((x) => order(x.patch) > order(p)).sort((a, b) => order(a.patch) - order(b.patch));
  if (later.length) return later[0].patch;
  const [a, b] = p.split('.').map(Number);
  return `${a}.${b + 1}`;
}

export interface PatchDates {
  patch: string;
  /** live day of the patch */
  start: string;
  /** live day of the next patch (the patch's last day is the day before) */
  end: string;
  next: string;
  /** where the dates come from */
  how: 'calendar' | 'estimate' | 'reddit' | 'designer';
  approx: boolean;
  note: string;
}

/**
 * Dates from the built-in calendar, or estimated from the nearest known patch (two weeks per patch within a set) when
 * the calendar does not list it. Null when the text is not a patch number.
 */
export function calendarDates(patch: string): PatchDates | null {
  const p = normPatch(patch);
  if (!p) return null;
  const next = nextPatch(p);
  const hit = PATCH_CALENDAR.find((x) => x.patch === p);
  const nextHit = PATCH_CALENDAR.find((x) => x.patch === next);
  if (hit) {
    const end = nextHit?.live ?? addDays(hit.live, 14);
    return { patch: p, start: hit.live, end, next, how: nextHit ? 'calendar' : 'estimate', approx: !!hit.approx || !!nextHit?.approx || !nextHit, note: nextHit ? `Patch ${p} went live on ${hit.live}; patch ${next} on ${nextHit.live}.` : `Patch ${p} went live on ${hit.live}; the next patch is estimated two weeks later.` };
  }
  // estimate from the closest known patch of the same set (biweekly)
  const [set, n] = p.split('.').map(Number);
  const sameSet = PATCH_CALENDAR.filter((x) => Number(x.patch.split('.')[0]) === set);
  if (!sameSet.length) return { patch: p, start: '', end: '', next, how: 'estimate', approx: true, note: `Patch ${p} is not in the built-in calendar: enter its dates.` };
  const ref = sameSet.reduce((best, x) => (Math.abs(Number(x.patch.split('.')[1]) - n) < Math.abs(Number(best.patch.split('.')[1]) - n) ? x : best));
  const start = addDays(ref.live, (n - Number(ref.patch.split('.')[1])) * 14);
  return { patch: p, start, end: addDays(start, 14), next, how: 'estimate', approx: true, note: `Patch ${p} is not in the built-in calendar: dates estimated from patch ${ref.patch} (two weeks per patch). Check them.` };
}

export interface CollectWindow {
  /** first day evidence counts (inclusive, UTC) */
  from: string;
  /** first day evidence no longer counts (exclusive, UTC): the next patch's live day, or tomorrow while the patch is live */
  to: string;
  days: number;
  /** the window ends today because the next patch is not out yet */
  ongoing: boolean;
}

/** The collection window: the live day + `skipDays` up to the next patch (or today). Throws when it is empty. */
export function windowOf(start: string, end: string, skipDays: number, now: Date = new Date()): CollectWindow {
  if (!isDate(start)) throw new Error('Enter the day the patch went live (YYYY-MM-DD).');
  if (!isDate(end)) throw new Error('Enter the day the next patch went live (YYYY-MM-DD).');
  if (daysBetween(start, end) <= 0) throw new Error('The next patch must come after the patch.');
  const skip = Math.max(0, Math.min(30, Math.round(skipDays) || 0));
  const from = addDays(start, skip);
  const tomorrow = addDays(today(now), 1);
  const ongoing = daysBetween(tomorrow, end) > 0;
  const to = ongoing ? tomorrow : end;
  const days = daysBetween(from, to);
  if (days <= 0) throw new Error(ongoing ? `Nothing to collect yet: the patch went live on ${start} and the first ${skip} day${skip === 1 ? '' : 's'} are skipped.` : `Skipping ${skip} days leaves nothing of the patch (${start} → ${end}).`);
  return { from, to, days, ongoing };
}

/** "23 Oct – 3 Nov 2026" (the last day included) */
export function windowLabel(w: Pick<CollectWindow, 'from' | 'to'>): string {
  const last = addDays(w.to, -1);
  const f = new Date(`${w.from}T00:00:00Z`);
  const l = new Date(`${last}T00:00:00Z`);
  const day = (d: Date, year: boolean) => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(year ? { year: 'numeric' } : {}), timeZone: 'UTC' });
  return w.from === last ? day(l, true) : `${day(f, f.getUTCFullYear() !== l.getUTCFullYear())} – ${day(l, true)}`;
}

/** epoch seconds of a window boundary (00:00 UTC) */
export const epoch = (date: string) => Math.floor(Date.parse(`${date}T00:00:00Z`) / 1000);

/** a patch number written in a title: "18.5", "18-5", "patch 18.5b" */
export function patchRegex(patch: string): RegExp {
  const [a, b] = (normPatch(patch) ?? patch).split('.');
  return new RegExp(`(?<![\\d.])${a}\\s*[.-]\\s*0?${b}(?![\\d])`, 'i');
}

export interface PatchPost {
  title: string;
  created: number;
  flair: string | null;
}

/**
 * From r/CompetitiveTFT posts around a patch: the day Riot's notes were posted for `patch` ("Patchnotes TFT 18.6",
 * "Patch 18.5 Notes"), so the patch went live the next day; and the mid-patch updates ("B-Patch Notes") inside a window.
 */
export function notesDay(patch: string, posts: PatchPost[]): string | null {
  const re = patchRegex(patch);
  const notes = posts
    .filter((p) => re.test(p.title) && (/notes|patchnotes/i.test(p.title) || /patch notes/i.test(p.flair ?? '')) && !/pbe|preview|rundown|thoughts|tier|b-?patch|c-?patch|mid-?patch/i.test(p.title))
    .sort((a, b) => a.created - b.created);
  if (!notes.length) return null;
  return new Date(notes[0].created * 1000).toISOString().slice(0, 10);
}

/** a post announcing a mid-patch update ("B-Patch Notes", "18.5 C-patch, Brambleback nerf"), not a post talking about one */
const announces = (p: PatchPost) =>
  /\b[b-d]-?patch|mid-?patch|hotfix/i.test(p.title) && (/patch notes|news|announcement/i.test(p.flair ?? '') || /^[\d.\s]*([b-d]-?patch|mid-?patch|hotfix)|[b-d]-?patch notes/i.test(p.title.trim()));

export function midPatchUpdates(posts: PatchPost[], from: string, to: string): { date: string; title: string }[] {
  const f = epoch(from);
  const t = epoch(to);
  return posts
    .filter((p) => p.created >= f && p.created < t && announces(p))
    .sort((a, b) => a.created - b.created)
    .map((p) => ({ date: new Date(p.created * 1000).toISOString().slice(0, 10), title: p.title }));
}
