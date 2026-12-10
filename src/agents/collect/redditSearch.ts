/*
 * Core Task 1 · collecting evidence: a collector's Reddit search, run on the Reddit archive.
 *
 * The web search engine behind the agents (Exa via OpenRouter) returns no Reddit pages: Reddit lets few search engines
 * in. So a query a collector marks Reddit-only is matched by code against every post of the patch's days in the
 * designer's subreddits (the listing the crawler reads; read once per run), the best matches are kept, and the comment
 * threads of the top ones are read. What comes back is real Reddit text with dates and authors, like the crawler's.
 *
 * Matching: the unit, trait and composition names in the query (and the designer's keywords) must appear; the
 * query's other words and opinion words ("nerf", "too strong", "unfun") rank the posts.
 */
import type { CatalogEntry } from '../investigate/pools';
import { keywordMatcher, plainText, REMOVED, type ArchiveClient, type RawPost } from './archive';
import { cleanSubreddit, commentItem, postItem, relevance } from './crawl';
import { epoch, type CollectWindow } from './patch';
import type { SourceItem } from './types';

export interface RedditSearchOptions {
  subreddits: string[];
  window: CollectWindow;
  /** the designer's keywords (they tag each item, and count as names in a query) */
  keywords: string[];
  catalog: CatalogEntry[];
  /** posts kept per query; default 6 */
  maxPosts?: number;
  /** comment threads read per query (the top posts'); default 2 */
  threads?: number;
  /** comments kept per thread; default 12 */
  perThread?: number;
}

export interface RedditSearchResult {
  items: Omit<SourceItem, 'id'>[];
  /** subreddits the archive did not list (it was busy): searched without them */
  missed: string[];
  /** the posts kept, for the run record */
  hits: { url: string; title: string; site: string; kept: boolean; why?: string }[];
  comments: number;
  /** what the query was matched on */
  terms: { names: string[]; words: string[] };
}

/** words that say nothing about which post is meant */
const NOISE = new Set(
  'tft teamfight tactics reddit subreddit patch patches set sets meta balance balanced balancing feedback opinion opinions player players discussion discussions forum forums review reviews thread threads post posts about what whats should would could change changes after before with from this that these those still into than more most very really people think game games play playing played october november december september january february march april june july august comp comps composition compositions strength strong weak nerf nerfs nerfed buff buffs buffed broken unfun overpowered good bad best worst feel feels feeling power level tier tiers ranked normal normals fans community sentiment reaction reactions complaints complaint praise analysis guide guides stats stat'.split(
    ' ',
  ),
);
/** words players use when they judge something */
const OPINION = /\b(nerf\w*|buff\w*|broken|busted|op|overpowered|oppressive|too (strong|weak|good|bad)|unfun|not fun|frustrat\w*|annoying|dominat\w*|useless|weak|strong|toxic|cancer|unbalanced|overtuned|undertuned|braindead|free (win|top))\b/i;

const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

/** the names (units, traits, the designer's keywords) and the other words of a query */
export function queryTerms(query: string, keywords: string[], catalog: CatalogEntry[]): { names: string[]; words: string[] } {
  const q = query.replace(/\br\/\w+/gi, ' ');
  const names = keywordMatcher([...keywords, ...catalog.map((e) => e.name)])(q);
  // names first, longest first, so "Elder Dragon" is one name and not "elder" + "dragon"
  let rest = ` ${q.toLowerCase()} `;
  for (const n of [...names].sort((a, b) => b.length - a.length)) rest = rest.replace(new RegExp(esc(n.toLowerCase()).replace(/'/g, "['’]?").replace(/\s+/g, '\\s*'), 'g'), ' ');
  const words = [...new Set(rest.split(/[^a-z']+/).map((w) => w.replace(/^'+|'+$/g, '')).filter((w) => w.length >= 4 && !NOISE.has(w)))];
  return { names: [...new Set(names)], words };
}

/** Search the patch's posts in the archive for a query; read the comment threads of the best matches. */
export async function searchRedditArchive(archive: ArchiveClient, query: string, opts: RedditSearchOptions): Promise<RedditSearchResult> {
  const maxPosts = opts.maxPosts ?? 6;
  const nThreads = opts.threads ?? 2;
  const perThread = opts.perThread ?? 12;
  const from = epoch(opts.window.from);
  const to = epoch(opts.window.to);
  const tag = keywordMatcher(opts.keywords);
  const terms = queryTerms(query, opts.keywords, opts.catalog);
  // a query with no name of its own looks for the designer's keywords
  const names = terms.names.length ? terms.names : terms.words.length >= 2 ? [] : opts.keywords;
  const hasName = keywordMatcher(names);
  const wordRes = terms.words.map((w) => new RegExp(`\\b${esc(w)}`, 'i'));
  const score = (text: string) => {
    const n = names.length ? hasName(text).length : 0;
    const w = wordRes.filter((r) => r.test(text)).length;
    return { n, w, s: n * 3 + w + (OPINION.test(text) ? 1 : 0) };
  };

  const subs = [...new Set(opts.subreddits.map(cleanSubreddit).filter(Boolean))];
  const found: { sub: string; p: RawPost; s: number }[] = [];
  const missed: string[] = [];
  let lastError: Error | null = null;
  for (const sub of subs) {
    let posts: RawPost[];
    try {
      ({ posts } = await archive.listPosts(sub, from, to));
    } catch (e) {
      if ((e as Error).message === 'stopped') throw e;
      // a busy archive: search the other subreddits; fail only when none could be listed
      missed.push(sub);
      lastError = e as Error;
      continue;
    }
    for (const p of posts) {
      if (REMOVED.test(p.title ?? '')) continue;
      const text = `${plainText(p.title)}\n${REMOVED.test(p.selftext ?? '') ? '' : plainText(p.selftext)}`;
      if (text.trim().length < 15) continue;
      const m = score(text);
      const ok = names.length ? m.n > 0 : m.w >= Math.min(2, wordRes.length) && m.w > 0;
      if (ok) found.push({ sub, p, s: m.s + Math.log10(1 + Math.max(0, p.num_comments ?? 0)) });
    }
  }
  if (missed.length === subs.length && lastError) throw lastError;
  found.sort((a, b) => b.s - a.s);
  const top = found.slice(0, maxPosts);
  const items: Omit<SourceItem, 'id'>[] = top.map(({ sub, p }) => ({ ...postItem(p, sub, tag, opts.window), origin: 'web' as const, query }));
  const hits = items.map((it) => ({ url: it.url, title: it.title, site: it.site.replace(/^reddit\//, ''), kept: true }));

  // the comment threads of the best matches that have comments
  let comments = 0;
  for (const { sub, p } of top.filter((x) => (x.p.num_comments ?? 0) > 0).slice(0, nThreads)) {
    const head = postItem(p, sub, tag);
    let raw: Awaited<ReturnType<ArchiveClient['commentTree']>>;
    try {
      raw = await archive.commentTree(p.id);
    } catch (e) {
      if ((e as Error).message === 'stopped') throw e;
      continue; // the post itself is kept; its comments could not be read
    }
    const kept = raw
      .filter((c) => c.author && !/^automoderator$/i.test(c.author) && !/bot$/i.test(c.author) && !REMOVED.test(c.body ?? '') && plainText(c.body).length >= 25 && c.created_utc >= from && c.created_utc < to)
      .map((c) => ({ ...commentItem(c, { id: p.id, title: head.title, keywords: head.keywords }, sub, tag, opts.window), origin: 'web' as const, query }))
      .sort((a, b) => score(b.text).s - score(a.text).s || relevance(b) - relevance(a))
      .slice(0, perThread);
    items.push(...kept);
    comments += kept.length;
  }
  return { items, missed, hits, comments, terms };
}
