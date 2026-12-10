/*
 * Core Task 1 · collecting evidence: the Reddit archive (conventional code, no model).
 *
 * Reddit closed its free API (unauthenticated .json requests answer 403 since May 2026), so the crawler reads Reddit
 * through Arctic Shift (https://arctic-shift.photon-reddit.com), a free community archive of Reddit posts and
 * comments: no key, answers browsers too (CORS), no uptime guarantee. What works reliably (tested 9 Dec 2026): listing
 * a subreddit's posts between two dates, a post's comment tree, and posts/comments by id. Its keyword searches time
 * out on busy subreddits, so code lists every post of the window and does the keyword matching itself.
 *
 * Requests go one after another with a pause between them, and a "slow down" / timeout answer is retried after a
 * longer pause, so a collection never floods the free service.
 */
import { nameRegex, type Mode, type RankBand } from '../setup/evidence';

export const ARCHIVE = 'https://arctic-shift.photon-reddit.com/api';

export interface ArchiveOptions {
  fetchImpl?: typeof fetch;
  /** pause between two requests (ms); default 1100 */
  minIntervalMs?: number;
  /** retries after "slow down", a timeout, 429 or 5xx; default 3 */
  retries?: number;
  sleep?: (ms: number) => Promise<void>;
  /** no new request once true */
  stopped?: () => boolean;
  /** told when the archive asked to wait (for the page) */
  onWait?: (text: string) => void;
  base?: string;
}

export class ArchiveError extends Error {}

/** a raw archive post (the fields code reads) */
export interface RawPost {
  id: string;
  title?: string;
  selftext?: string;
  created_utc: number;
  score?: number;
  num_comments?: number;
  author?: string;
  author_flair_text?: string | null;
  link_flair_text?: string | null;
  subreddit?: string;
  permalink?: string;
}

/** a raw archive comment */
export interface RawComment {
  id: string;
  body?: string;
  created_utc: number;
  score?: number;
  author?: string;
  author_flair_text?: string | null;
  link_id?: string;
  parent_id?: string;
  subreddit?: string;
  permalink?: string;
}

const BACKOFF = [2500, 6000, 12000, 20000];
/** The archive's post listing often fails at once with "Timeout. Maybe slow down a bit" when it is busy (about half of
 *  the listings sent one by one, seconds apart, on 10 Dec), then answers on the next try: listings get more, shorter
 *  waits. */
const LIST_BACKOFF = [2000, 3000, 5000, 8000, 12000, 16000, 20000];

export class ArchiveClient {
  private readonly opts: ArchiveOptions;
  private chain: Promise<unknown> = Promise.resolve();
  private last = 0;
  /** requests sent (retries included) */
  requests = 0;

  constructor(opts: ArchiveOptions = {}) {
    this.opts = opts;
  }

  private sleep(ms: number) {
    return (this.opts.sleep ?? ((t: number) => new Promise<void>((r) => setTimeout(r, t))))(ms);
  }

  /** One GET, queued behind every other request of this client; returns the `data` array. */
  get<T>(path: string, params: Record<string, string | number | undefined>, backoff: number[] = BACKOFF.slice(0, this.opts.retries ?? 3)): Promise<T[]> {
    const run = this.chain.then(() => this.fetchWithRetry<T>(path, params, backoff));
    this.chain = run.catch(() => undefined);
    return run;
  }

  private async fetchWithRetry<T>(path: string, params: Record<string, string | number | undefined>, backoff: number[]): Promise<T[]> {
    const q = new URLSearchParams();
    for (const [k, v] of Object.entries(params)) if (v !== undefined && v !== '') q.set(k, String(v));
    const url = `${(this.opts.base ?? ARCHIVE).replace(/\/+$/, '')}/${path}?${q.toString()}`;
    const fetchImpl = this.opts.fetchImpl ?? fetch;
    const retries = backoff.length;
    let lastError = 'no answer';
    for (let attempt = 0; attempt <= retries; attempt++) {
      if (this.opts.stopped?.()) throw new ArchiveError('stopped');
      if (attempt > 0) {
        const wait = backoff[attempt - 1];
        this.opts.onWait?.(`The Reddit archive asked to slow down; trying again in ${Math.round(wait / 1000)} s…`);
        await this.sleep(wait);
        if (this.opts.stopped?.()) throw new ArchiveError('stopped');
      }
      const gap = (this.opts.minIntervalMs ?? 1100) - (Date.now() - this.last);
      if (gap > 0) await this.sleep(gap);
      this.last = Date.now();
      this.requests++;
      let res: Response;
      try {
        res = await fetchImpl(url, { headers: { Accept: 'application/json' } });
      } catch (e) {
        lastError = `the archive could not be reached (${(e as Error).message})`;
        continue;
      }
      let body: { data?: unknown; error?: unknown } | null = null;
      try {
        body = (await res.json()) as { data?: unknown; error?: unknown };
      } catch {
        body = null;
      }
      const err = body && body.error ? String(body.error) : '';
      if (res.ok && !err) {
        const data = body?.data;
        if (Array.isArray(data)) return data as T[];
        if (data && typeof data === 'object') return [data as T];
        return [];
      }
      lastError = err || `HTTP ${res.status}`;
      const busy = res.status === 429 || res.status >= 500 || /time ?out|timed out|slow down|rate/i.test(err);
      if (!busy) throw new ArchiveError(`The Reddit archive refused the request: ${lastError}`);
    }
    throw new ArchiveError(`The Reddit archive did not answer (${lastError}).`);
  }

  /** Every post of a subreddit between two epoch seconds, oldest first (pages of 100). */
  /** listings and threads already read in this run: the crawler and every collector's Reddit searches share them */
  private lists = new Map<string, Promise<{ posts: RawPost[]; pages: number; complete: boolean }>>();
  private trees = new Map<string, Promise<RawComment[]>>();

  /** Every post of a subreddit between two moments (pages of 100, oldest first); read once per client. */
  listPosts(subreddit: string, after: number, before: number, maxPages = 40): Promise<{ posts: RawPost[]; pages: number; complete: boolean }> {
    const k = `${subreddit.toLowerCase()}|${after}|${before}|${maxPages}`;
    let p = this.lists.get(k);
    if (!p) {
      p = this.listUncached(subreddit, after, before, maxPages);
      this.lists.set(k, p);
      p.catch(() => this.lists.delete(k));
    }
    return p;
  }

  private async listUncached(subreddit: string, after: number, before: number, maxPages: number): Promise<{ posts: RawPost[]; pages: number; complete: boolean }> {
    const posts: RawPost[] = [];
    const seen = new Set<string>();
    let cursor = after;
    let pages = 0;
    while (pages < maxPages) {
      const page = await this.get<RawPost>(
        'posts/search',
        {
          subreddit,
          after: cursor,
          before,
          limit: 100,
          sort: 'asc',
          fields: 'id,title,selftext,created_utc,score,num_comments,author,author_flair_text,link_flair_text,subreddit',
        },
        this.opts.retries === undefined ? LIST_BACKOFF : LIST_BACKOFF.slice(0, this.opts.retries),
      );
      pages++;
      let added = 0;
      for (const p of page) {
        if (!p || !p.id || seen.has(p.id)) continue;
        seen.add(p.id);
        posts.push(p);
        added++;
      }
      if (page.length < 100 || !added) return { posts, pages, complete: true };
      cursor = Math.max(cursor, ...page.map((p) => p.created_utc ?? cursor));
    }
    return { posts, pages, complete: false };
  }

  /** A post's comments, flattened (collapsed "more" stubs are skipped); read once per client. */
  commentTree(postId: string, limit = 500): Promise<RawComment[]> {
    const k = `${postId}|${limit}`;
    let p = this.trees.get(k);
    if (!p) {
      p = this.treeUncached(postId, limit);
      this.trees.set(k, p);
      p.catch(() => this.trees.delete(k));
    }
    return p;
  }

  private async treeUncached(postId: string, limit: number): Promise<RawComment[]> {
    const nodes = await this.get<unknown>('comments/tree', { link_id: postId, limit });
    return flattenTree(nodes);
  }

  async postsByIds(ids: string[]): Promise<RawPost[]> {
    if (!ids.length) return [];
    const out: RawPost[] = [];
    for (let i = 0; i < ids.length; i += 400) out.push(...(await this.get<RawPost>('posts/ids', { ids: ids.slice(i, i + 400).join(',') })));
    return out;
  }

  async commentsByIds(ids: string[]): Promise<RawComment[]> {
    if (!ids.length) return [];
    const out: RawComment[] = [];
    for (let i = 0; i < ids.length; i += 400) out.push(...(await this.get<RawComment>('comments/ids', { ids: ids.slice(i, i + 400).join(',') })));
    return out;
  }
}

/** The tree endpoint's nested Reddit listing (kind/data, replies as a listing or an array) → plain comments. */
export function flattenTree(nodes: unknown): RawComment[] {
  const out: RawComment[] = [];
  const walk = (x: unknown) => {
    if (!x) return;
    if (Array.isArray(x)) return x.forEach(walk);
    if (typeof x !== 'object') return;
    const o = x as Record<string, unknown>;
    if (o.kind === 'more') return;
    if (o.kind === 'Listing') return walk((o.data as Record<string, unknown> | undefined)?.children);
    const d = (o.data && typeof o.data === 'object' ? o.data : o) as Record<string, unknown>;
    if (typeof d.id === 'string' && typeof d.body === 'string') out.push(d as unknown as RawComment);
    const replies = d.replies;
    if (replies && typeof replies === 'object') {
      const r = replies as Record<string, unknown>;
      walk(Array.isArray(r) ? r : (r.data as Record<string, unknown> | undefined)?.children ?? r.children);
    }
    if (Array.isArray(o.children)) walk(o.children);
  };
  walk(nodes);
  return out;
}

// ───────────────────────── Reddit helpers ─────────────────────────

/** The post id (and comment id) in a Reddit address; null when it is not a Reddit thread. */
export function redditIds(url: string): { post: string; comment: string | null; subreddit: string | null } | null {
  let u: URL;
  try {
    u = new URL(url.trim());
  } catch {
    return null;
  }
  const host = u.hostname.toLowerCase();
  if (host === 'redd.it') {
    const id = u.pathname.split('/').filter(Boolean)[0];
    return id && /^[a-z0-9]{1,12}$/i.test(id) ? { post: id.toLowerCase(), comment: null, subreddit: null } : null;
  }
  if (!/(^|\.)reddit\.com$/.test(host)) return null;
  const parts = u.pathname.split('/').filter(Boolean);
  const c = parts.indexOf('comments');
  if (c < 0 || !parts[c + 1] || !/^[a-z0-9]{1,12}$/i.test(parts[c + 1])) return null;
  const sub = parts[0] === 'r' && parts[1] ? parts[1] : null;
  const comment = parts[c + 3] && /^[a-z0-9]{1,15}$/i.test(parts[c + 3]) ? parts[c + 3].toLowerCase() : null;
  return { post: parts[c + 1].toLowerCase(), comment, subreddit: sub };
}

export const postUrl = (sub: string, post: string) => `https://www.reddit.com/r/${sub}/comments/${post}/`;
export const commentUrl = (sub: string, post: string, comment: string) => `https://www.reddit.com/r/${sub}/comments/${post}/_/${comment}/`;

/** "https://www.metatft.com/units?x=1#y" → "metatft.com/units?x=1" (who an address is, for matching two agents' finds) */
export function urlKey(url: string): string {
  const ids = redditIds(url);
  if (ids) return ids.comment ? `reddit:t1_${ids.comment}` : `reddit:t3_${ids.post}`;
  try {
    const u = new URL(url.trim());
    const host = u.hostname.toLowerCase().replace(/^(www|m|old|new)\./, '');
    const path = u.pathname.replace(/\/+$/, '');
    const q = [...u.searchParams.entries()].filter(([k]) => !/^utm_|^ref$|^fbclid$/i.test(k)).sort(([a], [b]) => a.localeCompare(b));
    return `url:${host}${path}${q.length ? `?${new URLSearchParams(q).toString()}` : ''}`;
  } catch {
    return `url:${url.trim().toLowerCase()}`;
  }
}

export function siteOf(url: string): string {
  try {
    return new URL(url).hostname.toLowerCase().replace(/^(www|m|old|new)\./, '');
  } catch {
    return url;
  }
}

/** a rank band from a flair such as ":mast: Master" or ":chal: Challenger" */
export function rankFromFlair(flair: string | null | undefined): RankBand | 'unknown' {
  const f = (flair ?? '').toLowerCase();
  if (!f) return 'unknown';
  if (/challenger|grandmaster|\bgm\b|master/.test(f)) return 'Master+';
  if (/diamond/.test(f)) return 'Diamond';
  if (/emerald|platinum|\bplat\b/.test(f)) return 'Plat–Emerald';
  if (/\bgold\b|silver|bronze|\biron\b/.test(f)) return 'Iron–Gold';
  return 'unknown';
}

const BAND_WORDS: [RegExp, RankBand][] = [
  [/challenger|grandmaster|master/, 'Master+'],
  [/diamond|\bdia\b/, 'Diamond'],
  [/emerald|platinum|\bplat\b/, 'Plat–Emerald'],
  [/\bgold\b|silver|bronze|\biron\b/, 'Iron–Gold'],
];

/** a rank band a player states about themself ("I'm hardstuck diamond", "as a master player") */
export function rankFromText(text: string): RankBand | 'unknown' {
  const m = text.toLowerCase().match(/\b(?:i'?m|i am|im|as an?|hit|reached|peaked|stuck in|hardstuck|hard stuck|climbed to|got to|currently)\s+(?:hard ?stuck\s+)?(?:in\s+)?(?:low\s+|high\s+|mid\s+)?(challenger|grandmaster|master|diamond|emerald|platinum|plat|gold|silver|bronze|iron)\b/);
  if (!m) return 'unknown';
  for (const [re, band] of BAND_WORDS) if (re.test(m[1])) return band;
  return 'unknown';
}

/** the mode a text is about, when it says so */
export function modeFromText(text: string): Mode | 'unknown' {
  const t = text.toLowerCase();
  if (/double ?up|\bduo ?q|\bduos?\b/.test(t)) return 'Double Up';
  if (/\bnormals?\b|unranked|normal games?/.test(t)) return 'Normal';
  if (/\branked\b|\blp\b|ladder|\bclimb(?:ing|ed)?\b/.test(t)) return 'Ranked';
  return 'unknown';
}

const ENTITIES: Record<string, string> = { '&amp;': '&', '&lt;': '<', '&gt;': '>', '&quot;': '"', '&#39;': "'", '&#x200B;': '', '&nbsp;': ' ' };

/** Reddit markdown → plain readable text (links keep their words, quotes and emphasis marks go). */
export function plainText(md: string | undefined | null): string {
  return (md ?? '')
    .replace(/&(amp|lt|gt|quot|#39|#x200B|nbsp);/g, (m) => ENTITIES[m] ?? m)
    .replace(/!\[[^\]]*\]\([^)]*\)/g, '')
    .replace(/\[([^\]]+)\]\((?:https?:)?[^)]*\)/g, '$1')
    .replace(/^[ \t]{0,3}(#{1,6}|>+)[ \t]?/gm, '')
    .replace(/(\*\*|__|~~|`)/g, '')
    .replace(/(^|\s)\*(\S[^*]*\S)\*(?=\s|$)/g, '$1$2')
    .replace(/\r/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export const REMOVED = /^\s*\[(deleted|removed)\]\s*$/i;

/** Which of the keywords a text contains (whole words, any spacing, optional plural). */
export function keywordMatcher(keywords: string[]): (text: string) => string[] {
  const list = [...new Set(keywords.map((k) => k.trim()).filter(Boolean))].map((k) => ({ k, re: nameRegex(k) }));
  return (text: string) => list.filter((x) => x.re.test(text)).map((x) => x.k);
}
