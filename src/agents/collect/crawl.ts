/*
 * Core Task 1 · collecting evidence: the Reddit crawler (conventional code, no model, no key).
 *
 * For each subreddit: list every post of the patch window from the archive, keep the posts whose title or text
 * contains a keyword, then read comment threads — first the threads of matching posts (every comment there is about
 * the post's subject), then the megathreads (daily discussion, weekly rant, patch notes), where only comments that
 * contain a keyword count. A thread budget keeps the number of requests small. Every item keeps its date, author,
 * rank flair (→ rank band), score and address, and gets its ID (R1, R2…) the moment it is found: items are handed on
 * as they come (`onItems`), so the page and the agents do not wait for the whole crawl.
 */
import { ArchiveClient, keywordMatcher, modeFromText, plainText, postUrl, commentUrl, rankFromFlair, rankFromText, REMOVED, type RawComment, type RawPost } from './archive';
import { epoch, midPatchUpdates, type CollectWindow } from './patch';
import type { CrawlReport, SourceItem } from './types';

export interface CrawlOptions {
  subreddits: string[];
  keywords: string[];
  window: CollectWindow;
  /** comment threads read across all subreddits; default 24 */
  threadBudget?: number;
  /** comments kept per thread; default 60 */
  perThread?: number;
  /** comments of each thread handed on at once (the rest after every thread is read); default 10 */
  firstPerThread?: number;
  /** items kept in all; default 800 */
  maxItems?: number;
  onProgress?: (text: string) => void;
  /** new items, as they are found (in the order of their IDs) */
  onItems?: (items: SourceItem[]) => void;
  /** the counts so far */
  onReport?: (report: Omit<CrawlReport, 'items'>) => void;
}

const MEGA = /daily discussion|weekly|megathread|patch ?notes|patchnotes|\b[b-d]-?patch|mid-?patch|discussion thread|rant/i;
const day = (utc: number) => new Date(utc * 1000).toISOString().slice(0, 10);
const isBot = (author: string | undefined) => !author || /^automoderator$/i.test(author) || /bot$/i.test(author);

/** subreddit as the archive names it: "r/CompetitiveTFT" → "CompetitiveTFT" */
export const cleanSubreddit = (s: string) => s.trim().replace(/^\/?r\//i, '').replace(/[^A-Za-z0-9_]/g, '');

export function postItem(p: RawPost, sub: string, match: (t: string) => string[], window?: CollectWindow): Omit<SourceItem, 'id'> {
  const title = plainText(p.title);
  const body = REMOVED.test(p.selftext ?? '') ? '' : plainText(p.selftext);
  const text = body ? `${title}\n${body}` : title;
  const flair = p.author_flair_text ?? null;
  const rank = rankFromFlair(flair);
  return {
    key: `reddit:t3_${p.id}`,
    origin: 'crawler',
    kind: 'post',
    site: `reddit/r/${p.subreddit ?? sub}`,
    url: postUrl(p.subreddit ?? sub, p.id),
    title,
    author: p.author ? `u/${p.author}` : null,
    flair,
    rank: rank !== 'unknown' ? rank : rankFromText(text),
    mode: modeFromText(text),
    date: day(p.created_utc),
    score: typeof p.score === 'number' ? p.score : null,
    text,
    keywords: match(text),
    verified: 'archive',
    inWindow: window ? p.created_utc >= epoch(window.from) && p.created_utc < epoch(window.to) : null,
  };
}

export function commentItem(c: RawComment, post: { id: string; title: string; keywords: string[] }, sub: string, match: (t: string) => string[], window?: CollectWindow): Omit<SourceItem, 'id'> {
  const text = plainText(c.body);
  const flair = c.author_flair_text ?? null;
  const rank = rankFromFlair(flair);
  return {
    key: `reddit:t1_${c.id}`,
    origin: 'crawler',
    kind: 'comment',
    site: `reddit/r/${c.subreddit ?? sub}`,
    url: commentUrl(c.subreddit ?? sub, post.id, c.id),
    title: post.title,
    author: c.author ? `u/${c.author}` : null,
    flair,
    rank: rank !== 'unknown' ? rank : rankFromText(text),
    mode: modeFromText(text),
    date: day(c.created_utc),
    score: typeof c.score === 'number' ? c.score : null,
    text,
    keywords: match(text),
    threadKeywords: post.keywords,
    verified: 'archive',
    inWindow: window ? c.created_utc >= epoch(window.from) && c.created_utc < epoch(window.to) : null,
  };
}

/** how useful an item looks before any model reads it: its own keyword hits first, then its thread's, then score */
export function relevance(i: Omit<SourceItem, 'id'>): number {
  return i.keywords.length * 3 + (i.threadKeywords?.length ? 1 : 0) + Math.log10(Math.max(0, i.score ?? 0) + 1) + (i.kind === 'post' ? 0.5 : 0) + Math.min(1, i.text.length / 600);
}

export async function crawlReddit(archive: ArchiveClient, opts: CrawlOptions): Promise<CrawlReport> {
  const say = opts.onProgress ?? (() => {});
  const match = keywordMatcher(opts.keywords);
  const subs = [...new Set(opts.subreddits.map(cleanSubreddit).filter(Boolean))];
  const from = epoch(opts.window.from);
  const to = epoch(opts.window.to);
  const before = archive.requests;
  const report: CrawlReport = { subreddits: [], items: [], cut: 0, matchedPosts: 0, comments: 0, threads: [], requests: 0, failures: [], midPatch: [] };
  const listed: { sub: string; posts: RawPost[]; matched: RawPost[]; mega: RawPost[] }[] = [];
  const max = opts.maxItems ?? 800;
  const seen = new Set<string>();
  /** keep new items (unique, within the limit), give them their IDs and hand them on */
  const add = (fresh: Omit<SourceItem, 'id'>[]): number => {
    const out: SourceItem[] = [];
    for (const it of fresh) {
      if (seen.has(it.key)) continue;
      seen.add(it.key);
      if (report.items.length + out.length >= max) {
        report.cut++;
        continue;
      }
      out.push({ ...it, id: `R${report.items.length + out.length + 1}` });
    }
    report.items.push(...out);
    if (out.length) opts.onItems?.(out);
    return out.length;
  };
  const tell = () => {
    report.requests = archive.requests - before;
    const { items: _i, ...rest } = report;
    void _i;
    opts.onReport?.({ ...rest, subreddits: rest.subreddits.map((x) => ({ ...x })), threads: [...rest.threads], failures: [...rest.failures], midPatch: [...rest.midPatch] });
  };

  // 1. every post of the window, keyword matching by code
  for (const sub of subs) {
    const row = { name: sub, posts: 0, matched: 0, threads: 0, comments: 0, pages: 0 } as CrawlReport['subreddits'][number];
    report.subreddits.push(row);
    say(`r/${sub}: listing the posts from ${opts.window.from}…`);
    try {
      const { posts, pages, complete } = await archive.listPosts(sub, from, to);
      row.posts = posts.length;
      row.pages = pages;
      if (!complete) report.failures.push(`r/${sub}: more than ${posts.length} posts in the window; only the first ${posts.length} were read.`);
      const matched: RawPost[] = [];
      const mega: RawPost[] = [];
      const found: Omit<SourceItem, 'id'>[] = [];
      for (const p of posts) {
        const it = postItem(p, sub, match, opts.window);
        if (it.keywords.length && it.text.length >= 15) {
          matched.push(p);
          found.push(it);
        } else if (MEGA.test(p.title ?? '') || MEGA.test(p.link_flair_text ?? '')) mega.push(p);
      }
      // the most relevant posts first
      add(found.sort((x, y) => relevance(y) - relevance(x)));
      row.matched = matched.length;
      report.matchedPosts += matched.length;
      report.midPatch.push(...midPatchUpdates(posts.map((p) => ({ title: p.title ?? '', created: p.created_utc, flair: p.link_flair_text ?? null })), opts.window.from, opts.window.to));
      listed.push({ sub, posts, matched, mega });
      say(`r/${sub}: ${posts.length} posts in the window, ${matched.length} name a keyword.`);
    } catch (e) {
      row.failed = (e as Error).message;
      report.failures.push(`r/${sub}: ${(e as Error).message}`);
      if ((e as Error).message === 'stopped') throw e;
    }
    tell();
  }

  // 2. comment threads within the budget: in each subreddit two matching posts (most comments first) to one
  //    megathread (daily discussion, weekly rant, patch notes), the subreddits taking turns
  const budget = Math.max(0, opts.threadBudget ?? 24);
  const queue: { sub: string; post: RawPost; mega: boolean }[] = [];
  const byComments = (a: RawPost, b: RawPost) => (b.num_comments ?? 0) - (a.num_comments ?? 0);
  const perSub = listed.map((l) => {
    const matched = l.matched.filter((p) => (p.num_comments ?? 0) > 0).sort(byComments).map((post) => ({ sub: l.sub, post, mega: false }));
    const mega = l.mega.filter((p) => (p.num_comments ?? 0) > 2).sort(byComments).map((post) => ({ sub: l.sub, post, mega: true }));
    const out: typeof matched = [];
    while (matched.length || mega.length) out.push(...matched.splice(0, 2), ...mega.splice(0, 1));
    return out;
  });
  for (let k = 0; queue.length < budget && perSub.some((q) => q.length > k); k++) for (const q of perSub) if (q[k] && queue.length < budget) queue.push(q[k]);

  // each thread's best comments come at once; the rest wait until every thread is read, so the first items the
  // agents read come from many threads, not the first few
  const perThread = opts.perThread ?? 60;
  const first = Math.max(1, opts.firstPerThread ?? 10);
  const held: { sub: string; item: Omit<SourceItem, 'id'> }[] = [];
  let n = 0;
  for (const t of queue) {
    n++;
    say(`Reading comment threads ${n}/${queue.length}: “${(t.post.title ?? '').slice(0, 60)}”`);
    const row = report.subreddits.find((r) => r.name === t.sub)!;
    try {
      const comments = await archive.commentTree(t.post.id);
      const head = postItem(t.post, t.sub, match);
      const kept = comments
        .filter((c) => !isBot(c.author) && !REMOVED.test(c.body ?? '') && plainText(c.body).length >= 25 && c.created_utc >= from && c.created_utc < to)
        .map((c) => commentItem(c, { id: t.post.id, title: head.title, keywords: head.keywords }, t.sub, match, opts.window))
        .filter((c) => !t.mega || c.keywords.length > 0)
        .sort((a, b) => relevance(b) - relevance(a))
        .slice(0, perThread);
      const n = add(kept.slice(0, first));
      held.push(...kept.slice(first).map((item) => ({ sub: t.sub, item })));
      report.threads.push(t.post.id);
      row.threads++;
      row.comments += n;
      report.comments += n;
    } catch (e) {
      if ((e as Error).message === 'stopped') throw e;
      report.failures.push(`r/${t.sub}: the comments of “${(t.post.title ?? '').slice(0, 50)}” could not be read (${(e as Error).message}).`);
    }
    tell();
  }

  // 3. the comments that waited, the most relevant first
  if (held.length) {
    const start = report.items.length;
    add(held.sort((a, b) => relevance(b.item) - relevance(a.item)).map((h) => h.item));
    for (const it of report.items.slice(start)) {
      const row = report.subreddits.find((r) => `reddit/r/${r.name}`.toLowerCase() === it.site.toLowerCase());
      if (row) row.comments++;
      report.comments++;
    }
  }

  report.requests = archive.requests - before;
  report.midPatch = [...new Map(report.midPatch.map((m) => [`${m.date}|${m.title}`, m])).values()];
  tell();
  say(`${report.items.length} Reddit items from ${report.matchedPosts} matching posts and ${report.comments} comments.`);
  return report;
}
