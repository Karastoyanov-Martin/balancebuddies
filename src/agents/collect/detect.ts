/*
 * Core Task 1 · collecting evidence: checking a patch's dates against Reddit. Riot's patch notes are posted on
 * r/CompetitiveTFT the day before the patch goes live ("Patchnotes TFT 18.6", flair "Patch Notes"), so code lists the
 * posts around the calendar's (or the estimated) date and takes the notes' day + 1. When no notes post turns up, the
 * calendar's date stays.
 */
import type { ArchiveClient } from './archive';
import { addDays, calendarDates, epoch, notesDay, type PatchDates } from './patch';

export async function detectPatchDates(patch: string, archive: ArchiveClient, subreddit = 'CompetitiveTFT'): Promise<PatchDates | null> {
  const cal = calendarDates(patch);
  if (!cal || !cal.start) return cal;
  const around = async (p: string, est: string) => {
    const { posts } = await archive.listPosts(subreddit, epoch(addDays(est, -7)), epoch(addDays(est, 3)), 3);
    const d = notesDay(p, posts.map((x) => ({ title: x.title ?? '', created: x.created_utc, flair: x.link_flair_text ?? null })));
    return d ? addDays(d, 1) : null;
  };
  const start = await around(cal.patch, cal.start);
  // the next patch may not exist yet (the patch is still live)
  const end = Date.parse(`${cal.end}T00:00:00Z`) <= Date.now() ? await around(cal.next, cal.end) : null;
  if (!start && !end) return { ...cal, note: `${cal.note} No patch-notes post was found on r/${subreddit} to check them.` };
  const found = [start ? `${cal.patch} notes posted ${addDays(start, -1)}` : '', end ? `${cal.next} notes posted ${addDays(end, -1)}` : ''].filter(Boolean).join(', ');
  return {
    ...cal,
    start: start ?? cal.start,
    end: end ?? cal.end,
    how: 'reddit',
    approx: !(start && end),
    note: `Checked on r/${subreddit}: ${found} (a patch goes live the day after its notes).${!start || !end ? ' The other date is from the calendar.' : ''}`,
  };
}
