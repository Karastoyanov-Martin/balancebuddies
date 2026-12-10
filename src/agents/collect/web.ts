/*
 * Core Task 1 · collecting evidence: an agent's own web searches.
 *
 * Each collector plans its own queries; code runs each one through OpenRouter's web search (the Exa engine, so every
 * result comes back with the page text the search engine read, and the website filter works with any model) and keeps
 * only what the search engine returned — the model's own words are never treated as a source. Reddit results are then
 * looked up in the Reddit archive: code takes the post's or comment's real text, date, author and rank flair from
 * there, drops what lies outside the patch window, and reads the comments of a few threads the crawler did not read.
 */
import type { LlmUsage, WebAnnotation } from '../../negotiation/llm';
import { ArchiveClient, keywordMatcher, modeFromText, plainText, rankFromText, redditIds, REMOVED, siteOf, urlKey, type RawComment, type RawPost } from './archive';
import { commentItem, postItem, relevance } from './crawl';
import { epoch, patchRegex, type CollectWindow } from './patch';
import type { CollectorId, SearchRecord, SourceItem } from './types';

export interface SearchRequest {
  collector: CollectorId;
  query: string;
  /** restrict results to these domains (null = the whole web) */
  sites: string[] | null;
  maxResults: number;
}

export interface SearchHit {
  url: string;
  title: string;
  /** the text the search engine returned ('' = none) */
  content: string;
}

export interface SearchAnswer {
  hits: SearchHit[];
  text: string;
  usage: LlmUsage;
}

/** what the search call asks the model to do with the results (the user message is the query itself) */
export const SEARCH_SYSTEM = `You run web searches for a game designer's research assistant. The user message is a search query; the search results are given to you. List every result you were given, one per line, as: - [title](url) — date if the result shows one — the result's most relevant sentence, copied word for word. Do not add results you were not given and do not answer the query yourself.`;

/** The OpenRouter request fields for one web search (Exa: page text with every result, works with every model). */
export function searchPlugin(sites: string[] | null, maxResults: number): Record<string, unknown> {
  return { plugins: [{ id: 'web', engine: 'exa', max_results: Math.max(1, Math.min(10, maxResults)), ...(sites?.length ? { include_domains: sites } : {}) }] };
}

/** markdown links and bare addresses in a model's text (a fallback when no annotation came back) */
export function linksIn(text: string): { url: string; title: string }[] {
  const out = new Map<string, { url: string; title: string }>();
  for (const m of text.matchAll(/\[([^\]]{1,300})\]\((https?:\/\/[^)\s]+)\)/g)) if (!out.has(m[2])) out.set(m[2], { url: m[2], title: m[1] });
  for (const m of text.matchAll(/(?<![(\[])(https?:\/\/[^\s)\]>"']+)/g)) if (!out.has(m[1])) out.set(m[1], { url: m[1].replace(/[.,;]+$/, ''), title: '' });
  return [...out.values()];
}

/** annotations first (they carry the search engine's text), then links the model wrote that no annotation covers */
export function hitsFrom(annotations: WebAnnotation[], text: string): SearchHit[] {
  const out = new Map<string, SearchHit>();
  for (const a of annotations) {
    const k = urlKey(a.url);
    const prev = out.get(k);
    if (!prev) out.set(k, { url: a.url, title: a.title, content: a.content });
    else if (a.content && !prev.content.includes(a.content)) prev.content = prev.content ? `${prev.content} [...] ${a.content}` : a.content;
  }
  for (const l of linksIn(text)) {
    const k = urlKey(l.url);
    if (!out.has(k)) out.set(k, { url: l.url, title: l.title, content: '' });
  }
  return [...out.values()];
}

/** search-engine text → readable text: "[...]" separators kept as paragraph breaks, markdown removed */
const pageText = (s: string) => plainText(s.replace(/\s*\[\.\.\.\]\s*/g, '\n…\n'));

export interface ResolveOptions {
  window: CollectWindow;
  keywords: string[];
  /** keys of items the crawler already has (not read twice) */
  known: Set<string>;
  /** comment threads of found Reddit posts to read (per agent); default 3 */
  threads?: number;
  /** comments kept per such thread; default 25 */
  perThread?: number;
  /** first id number (W1…) */
  firstId?: number;
  /** the patch collected: a page has no date, so it must name the patch to be of use */
  patch?: string;
}

/** a page that shows its content only after its JavaScript runs (stats dashboards such as MetaTFT): the search
 *  engine reads the frame ("You need to enable JavaScript to run this app"), not the numbers */
export const needsJavaScript = (text: string) => text.length < 600 && /\b(enable|turn on|requires?|need)\b[^.]{0,20}\bjavascript\b/i.test(text);

export interface Resolved {
  items: SourceItem[];
  /** per search hit: kept or why not */
  notes: Map<string, string>;
}

/**
 * Turn one agent's search hits into items it may cite: Reddit hits from the archive (dated, real text), other pages
 * with the search engine's text. Hits outside the window, without text, or already read by the crawler are left out
 * (the crawler's copy is cited as R…).
 */
export async function resolveHits(hits: (SearchHit & { query: string })[], archive: ArchiveClient | null, opts: ResolveOptions): Promise<Resolved> {
  const match = keywordMatcher(opts.keywords);
  const notes = new Map<string, string>();
  const items: Omit<SourceItem, 'id'>[] = [];
  const from = epoch(opts.window.from);
  const to = epoch(opts.window.to);
  const inWin = (utc: number) => utc >= from && utc < to;

  const reddit = hits.map((h) => ({ h, ids: redditIds(h.url) })).filter((x) => x.ids) as { h: SearchHit & { query: string }; ids: NonNullable<ReturnType<typeof redditIds>> }[];
  const pages = hits.filter((h) => !redditIds(h.url));

  // Reddit: real text and dates from the archive
  if (reddit.length) {
    if (!archive) for (const r of reddit) notes.set(r.h.url, 'Reddit results need the archive, which is off');
    else {
      const commentIds = [...new Set(reddit.map((r) => r.ids.comment).filter((x): x is string => !!x))];
      let comments: RawComment[] = [];
      let posts: RawPost[] = [];
      try {
        comments = await archive.commentsByIds(commentIds);
        const postIds = [...new Set([...reddit.map((r) => r.ids.post), ...comments.map((c) => (c.link_id ?? '').replace(/^t3_/, '')).filter(Boolean)])];
        posts = await archive.postsByIds(postIds);
      } catch (e) {
        if ((e as Error).message === 'stopped') throw e;
        for (const r of reddit) notes.set(r.h.url, `the Reddit archive did not answer (${(e as Error).message})`);
      }
      const postById = new Map(posts.map((p) => [p.id, p]));
      const commentById = new Map(comments.map((c) => [c.id, c]));
      const threads: RawPost[] = [];
      for (const { h, ids } of reddit) {
        if (notes.has(h.url)) continue;
        const post = postById.get(ids.post);
        const sub = post?.subreddit ?? ids.subreddit ?? 'reddit';
        if (ids.comment) {
          const c = commentById.get(ids.comment);
          if (!c || !post) {
            notes.set(h.url, 'not in the Reddit archive');
            continue;
          }
          const head = postItem(post, sub, match);
          const it = commentItem(c, { id: post.id, title: head.title, keywords: head.keywords }, sub, match, opts.window);
          if (REMOVED.test(c.body ?? '') || it.text.length < 15) notes.set(h.url, 'deleted or too short');
          else if (!inWin(c.created_utc)) notes.set(h.url, `written on ${it.date}, outside the patch window`);
          else if (opts.known.has(it.key)) notes.set(h.url, 'the crawler already has it');
          else {
            items.push({ ...it, origin: 'web', query: h.query });
            notes.set(h.url, 'kept (from the Reddit archive)');
          }
        } else {
          if (!post) {
            notes.set(h.url, 'not in the Reddit archive');
            continue;
          }
          const it = postItem(post, sub, match, opts.window);
          if (!inWin(post.created_utc)) notes.set(h.url, `posted on ${it.date}, outside the patch window`);
          else {
            if (!opts.known.has(it.key)) items.push({ ...it, origin: 'web', query: h.query });
            notes.set(h.url, opts.known.has(it.key) ? 'the crawler already has it' : 'kept (from the Reddit archive)');
            if ((post.num_comments ?? 0) > 0) threads.push(post);
          }
        }
      }
      // the comments of a few found threads (the crawler's own threads are not read twice)
      const maxThreads = opts.threads ?? 3;
      for (const post of threads.filter((p) => !opts.known.has(`thread:${p.id}`)).slice(0, maxThreads)) {
        try {
          const sub = post.subreddit ?? 'reddit';
          const head = postItem(post, sub, match);
          const cs = (await archive.commentTree(post.id))
            .filter((c) => !REMOVED.test(c.body ?? '') && plainText(c.body).length >= 25 && inWin(c.created_utc) && !/^automoderator$/i.test(c.author ?? ''))
            .map((c) => commentItem(c, { id: post.id, title: head.title, keywords: head.keywords }, sub, match, opts.window))
            .filter((c) => !opts.known.has(c.key))
            .sort((a, b) => relevance(b) - relevance(a))
            .slice(0, opts.perThread ?? 25);
          items.push(...cs.map((c) => ({ ...c, origin: 'web' as const, query: `comments of “${head.title.slice(0, 60)}”` })));
        } catch (e) {
          if ((e as Error).message === 'stopped') throw e;
        }
      }
    }
  }

  // other pages: the search engine's text (no date: code later needs the page to name the patch)
  for (const h of pages) {
    const text = pageText(h.content);
    if (text.length < 40) {
      notes.set(h.url, 'the search returned no page text to check against');
      continue;
    }
    if (needsJavaScript(text)) {
      notes.set(h.url, 'the page shows its numbers only after its JavaScript runs: the search engine read none');
      continue;
    }
    if (opts.patch && !patchRegex(opts.patch).test(`${h.title}\n${text}`)) {
      notes.set(h.url, `the page text does not name patch ${opts.patch} (a page has no date, so it must)`);
      continue;
    }
    items.push({
      key: urlKey(h.url),
      origin: 'web',
      kind: 'page',
      site: siteOf(h.url),
      url: h.url,
      title: plainText(h.title) || siteOf(h.url),
      author: null,
      flair: null,
      rank: rankFromText(text),
      mode: modeFromText(text),
      date: null,
      score: null,
      text,
      keywords: match(`${h.title}\n${text}`),
      verified: 'search',
      inWindow: null,
      query: h.query,
    });
    notes.set(h.url, 'kept (page text from the search engine)');
  }

  const unique = new Map<string, Omit<SourceItem, 'id'>>();
  for (const it of items) if (!unique.has(it.key)) unique.set(it.key, it);
  const first = opts.firstId ?? 1;
  return { items: [...unique.values()].map((it, i) => ({ ...it, id: `W${first + i}` })), notes };
}

/** what a search record shows per hit */
export function recordHits(hits: SearchHit[], notes: Map<string, string>): SearchRecord['hits'] {
  return hits.map((h) => {
    const why = notes.get(h.url) ?? '';
    return { url: h.url, title: h.title, site: siteOf(h.url), kept: why.startsWith('kept'), ...(why && !why.startsWith('kept') ? { why } : {}) };
  });
}

