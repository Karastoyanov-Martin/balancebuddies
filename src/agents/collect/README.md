# Task 1 · step 1 — collecting evidence

The first step of Core Task 1 gathers the evidence the analysis agents read: player feedback and gameplay statistics
from the days a patch was live. Prompt version `bb-task1-collect/0.1`.

## What the designer sets (page: `src/ui/task1/Collect.tsx`)

Patch, dates and keywords stay in view; *Look in* (subreddits, web searches, website filter) and *Agents* (how, the
models, the Referee) open in sheets. After a run the settings fold into one line (**Settings** opens them again).

- **Patch** (default 18.5) and its days: the day it went live and the day the next patch went live. They come from a
  small built-in calendar (`patch.ts`, public patch schedules), and **Check on Reddit** (`detect.ts`) looks for Riot's
  patch-notes posts on r/CompetitiveTFT (posted the day before a patch goes live). The designer can change both dates.
- **Skip first N days** (default 2): evidence from the first days after the patch went live does not count, so players
  have played the patch before they judge it and the statistics have settled. The window ends at the next patch (or today).
- **Keywords** (units, traits, comps…), **subreddits** (r/CompetitiveTFT, r/TeamfightTactics), and a **website filter**:
  when it is on, the agents' web searches stay on the listed websites.
- **MetaTFT** (on by default) and its ranks: all, Platinum+ (default, as on MetaTFT), Diamond+ or Master+ ranked games.
- **How**: *Crawler + agents* (default), *Agents only* (no crawler: each agent's own Reddit searches on the archive and
  web searches), or *Crawler only* (no model, no key).
- **Agents & models**: the model and reasoning effort of each of the four collectors (any OpenRouter model that answers
  in a JSON schema; GPT-6 Luna for A and Claude Haiku 5.5 for B by default, so the two collectors of a pair do not share
  one model's blind spots), how many web searches each may run (0–5, default 3), and the **Referee** (on by default,
  GPT-6 Luna, reasoning low).

## What runs (`run.ts`)

```
crawler (code)        Reddit archive → every post of the window → keyword match → comment threads → R1, R2…
                      each item handed on the moment it is found
4 collectors (agents) each plans its own searches: Reddit ones run on the archive (code matches them against the
                      window's posts), web ones on OpenRouter web search (Exa); reads the crawler's items 40 at a time
                      as they arrive (the first 200), and its own results (W1…) → copies out feedback or statistics
code                  checks every answer and sends it back once → after every part read, each pair's cross-check
                      again → the page shows what both found so far
referee (agent)       at the end: statistics code could not match — the same one under two names?
MetaTFT (code)        meanwhile: every unit's and trait level's placements in the patch's ranked games, read from
                      MetaTFT's data service → the ones the keywords name are passed on as statistics
```

**Results as they come.** The run reports what changed (`CollectDelta` in `types.ts`): the crawler's new items, its
report, and each pair's cross-check after every part either collector read. The dev server streams them as JSON lines,
the browser run calls the page directly, and the page applies them a few times a second
(`src/ui/task1/collection.ts`). A find of one collector counts as *not confirmed* only once the other collector has read
the same part (or, for its own search results, has finished), so nothing is listed as unconfirmed just because the other
collector has not got there yet.

**The crawler** (`crawl.ts`, `archive.ts`). Reddit closed its free API (unauthenticated `.json` requests answer 403 since
May 2026) and blocks the Wayback Machine from post pages since August 2025, so the crawler reads Reddit through
**Arctic Shift** (`https://arctic-shift.photon-reddit.com`), a free community archive of real Reddit posts and comments:
no key, answers browsers (CORS), no uptime guarantee. Its keyword searches time out on busy subreddits, so code lists
every post of the window (pages of 100) and matches the keywords itself (whole words, any spacing, plurals). When the
archive is busy it refuses a request at once with "Timeout. Maybe slow down a bit" — on 10 Dec about half of the
listings, at any pace and in any form — and answers the next try, so a listing is tried up to 8 times (2–20 s apart);
a subreddit that still does not answer is left out of that Reddit search (and named in the run's details), and a
Reddit search that did not get every subreddit runs once more after the collector's other searches. Then it reads
comment threads within a budget (24): in each subreddit two threads of matching posts (every comment there is about the
post's subject) to one megathread (daily discussion, weekly rant, patch notes; only comments with a keyword count), the
subreddits taking turns. The items are handed on in this order: the matching posts (most relevant first), then the 10
best comments of each thread as it is read, then the remaining comments (most relevant first) once every thread is read
— so the 200 items the agents read come from many threads, not the first few. Rank
bands come from rank flairs (":mast: Master" → Master+) or a player's own words ("I'm hardstuck plat"); modes from the
text. Requests go one at a time with a pause; "slow down" answers are retried after longer pauses. The archive reports a
score of 0–1 for some posts, so upvotes are not reliable for every item.

**The collectors** (`agents.ts`, `web.ts`, `redditSearch.ts`, `live.ts`). Two Quantitative Collectors (statistics:
average placement, top-4 / win / pick / play rate, games) and two Qualitative Collectors (player feedback), all four in
parallel, each on its own. Each one:
1. plans up to N searches of its own, each either Reddit-only or web;
2. **Reddit searches run on the archive** (`redditSearch.ts`): the web search engine returns no Reddit pages (Reddit lets
   few search engines in — in a live run all eight Reddit-only web searches came back empty), so code matches the
   query against every post of the window in the designer's subreddits (the crawler's listing, read once per run):
   the unit, trait and composition names in the query (or the designer's keywords) must appear, its other words and
   opinion words ("nerf", "too strong", "unfun") rank the posts; the 6 best are kept and the comments of the top 2
   threads read. Free, real and dated. **Web searches** run through OpenRouter's web search with the **Exa** engine
   (`plugins: [{ id: 'web', engine: 'exa', include_domains }]`): every result comes back with the page text the search
   engine read, and the website filter works with every model. Only what a search returned can be cited — never the
   model's own words. Reddit links in web results are looked up in the archive (real text, date, author, flair),
   results outside the window are dropped, and the comment threads of up to three found posts are read;
3. reads the crawler's items (R…) and its own results (W…) and copies out what the designer needs, citing the item ID
   and quoting it word for word.

**Code's checks** (one send-back with every problem named, then what still fails is left out):
- the item exists and lies in the patch window (by its date; an undated page must name the patch);
- the quote is in the item (exactly, across "…", or the same words with a missing comma or capital — an invented
  sentence fails);
- statistics: the value is written in the quote as written (54.2 for "54.2%"; never computed), the quote names the
  subject, the value is possible for the metric, and the source does not say another patch.

**The cross-check** (`crosscheck.ts`) keeps only what both collectors of a pair found:
- feedback: the same post or comment (for a long web page: quotes that overlap). What is passed on is the player's own
  text from the source, not an agent's words;
- statistics, in three steps:
  1. **the same row**: both read the same page or post, the same metric and the same number, quoting the same row (or
     names that share a word) — one statistic, whatever each collector called it ("Azir Blackthorn" / "Blackthorn Azir
     comp");
  2. **the same name**: names code recognises as the same subject (a unit or trait both name, or one name's words inside
     the other's) for compatible ranks with values that agree (average placement within 0.05, a rate within 1 point,
     games within 2%) — from the same source or two different ones (an independent confirmation);
  3. **the Referee** (`referee.ts`, optional, a third agent): one call at the end with the pairs left over that could be
     the same statistic (the same item and the same number under two metric labels, or a shared unit or trait with
     agreeing values; at most 40). It decides same or not, with a name and a reason; it can only join values that already
     agree, so it cannot make a number up.
  The same subject and metric with values that disagree is a conflict.
Everything else is listed as **Not confirmed** with who found it and why; it is not passed on unless the designer adds it.

Code's check that a statistic's quote names its subject accepts the name as written or each of its words in any order
(in the quote or the page title), so "Blackthorn Azir comp" is named by a row titled "Azir Blackthorn comp".

*Crawler only* keeps every keyword-matching post and comment the crawler found (real and dated; no agent read them).

**MetaTFT** (`metatft.ts`, code, no model). MetaTFT's pages draw their numbers with JavaScript, so a web search reads
none of them (that is why the collectors found no statistics for 18.7). Code reads MetaTFT's own data service instead,
with MetaTFT's permission — the answers its pages use: each unit's and each trait level's comps by final placement, 1st
to 8th, in ranked games (`api-hc.metatft.com/tft-stat-api/units` and `/traits`, `?queue=1100&patch=…&b_patch=…&days=…
&rank=…`), and its names list (`data.metatft.com/lookups/TFTSet18_latest_en_us.json`). From the counts code works out
average placement, top-4 rate, win rate and share of comps — MetaTFT's own numbers (checked against its pages, 10 Dec).
What was found out about the service, and what code does about it:
- `days` counts back from today: code asks back to the window's first day, so the skipped days stay out;
- each version of a patch is kept apart (19.1, 19.1b, 19.1c): code asks for each and adds their counts;
- only the current and the previous patch are kept: for an older patch MetaTFT answers with the current patch's
  numbers, which code sees in the answer — nothing is passed on and the run says why;
- trait numbers are kept for about a week: code asks for the last 7 days at most and uses them only if those days hold
  at least half of the window's games (so a patch that ended more than a week ago gets units only);
- a unit's forms (Master Yi AD and AP, Lux's) are one unit; units with one name are told apart by a trait;
- its answers are readable from any website (CORS): the dev server and the browser ask the same way, and when the dev
  server cannot reach MetaTFT the page asks it itself (the server's saved record then lacks MetaTFT's numbers).
3–8 requests a run (one per patch version and table, the names list once per session), one at a time.
The units and traits the keywords name are passed on — four statistics each (average placement, top 4, win rate,
share of comps), with what they rest on (`1,340,667 comps`) — plus the mean of each named unit's cost (the 14 3-cost
units' mean placement, what "strong for a 3-cost" is measured against). Rows under 500 comps are not passed on unasked.
They need no confirming: MetaTFT counted every game, and no agent read them. The collectors are told code covers MetaTFT
and look for what it does not show (compositions, augments, items, other sites' samples).

## What the designer gets

A strip shows the crawler, each collector (what it found so far) and each pair's cross-check; **Details** opens what was
searched, read and checked. The results (`src/ui/task1/CollectResults.tsx`) fill while the run goes on, as a list beside
the selected item, in five tabs:
- **Feedback** and **Statistics**: what is passed on (MetaTFT's numbers marked *MetaTFT*);
- **Crawler**: every post and comment the crawler found, in its order (the agents read the first 200);
- **MetaTFT**: every unit, trait level and cost mean MetaTFT's numbers give, with its placements 1st–8th; add any row
  to pass its four numbers on, or take one out;
- **Not confirmed**: what one collector found, or values that differ;
- **Removed**.
The search marks its words in the list and in the item (all words must appear; "quoted phrases" stay together);
**Filters** narrows by source, rank, mode, unit/trait, keyword, tone, dates, metric, how a statistic was matched.

The evidence passed on (`evidenceOf` in `evidence.ts`) is what both collectors confirmed, minus what the designer removed,
plus what the designer added by hand after checking the source: a find of one collector, one collector's value where the
two differ, or any of the crawler's posts and comments as it is. It becomes two evidence sources: the feedback as posts
(comments keep their thread's title) and the statistics as a table (`subject, metric, value, rank_band, patch, source,
checked_by`; `checked_by` says when the designer added a value), which the Quantitative Agent reads row by row. The bar
above the results shows what goes on, with the uploads and samples, and **Send to agents**.

## Run it

- **Dev server** (`npm run dev`, `/api/collect` in `vite.config.ts`, `server.ts`): the agents with
  `OPENROUTER_API_KEY`; *Crawler only* without a key. Every run is saved under `runs/collect/` (settings, crawl report,
  every search, prompt, answer and check, the cross-check).
- **Hosted** (GitHub Pages): runs in the browser with the key from the Overview page; the full record can be downloaded
  from the run's details.
- **Free test**: `BB_TEST_AGENTS=1` uses rule-based test collectors (`rulebased.ts`; they search nothing and copy out
  keyword sentences and numbers by simple rules, B slightly differently from A). `BB_ARCHIVE_URL` points the dev
  server's crawler at another copy of the archive's API.
- Tests: `tests/collect.test.ts` (a fake archive, the checks, the cross-check and the Referee, whole runs in every mode,
  the updates during a run adding up to the finished collection, the designer's picks, the search, the page, the hand-off).

Cost: about $0.007 per web search (Exa; Reddit searches on the archive are free) plus tokens; with the default models
and reasoning low a run costs roughly $0.10–0.20, more with higher reasoning (the Referee adds one small call, only when
there are pairs code could not match).

## Limits

- Arctic Shift is a free community service with no uptime guarantee; when it does not answer, the crawler reports it
  and the agents can still search the web. Very recent posts may not be in the archive yet.
- Stats sites mostly show the current patch: a page counts only if it names the patch, so past-patch statistics can be
  scarce. The sample statistics (metabot.gg snapshot for 18.5) stay available under *Upload documents*.
- Requiring both collectors to agree makes an invented item very unlikely to get through, at the cost of missing some
  real ones: the cross-check trades recall for trust. *Not confirmed* shows what was dropped, and the designer can add
  what they have checked.
- The page keeps the crawler's items with their text trimmed to 1,200 characters (at most 800) in the browser's storage;
  *Open* shows the whole post.
