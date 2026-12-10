/*
 * Task 1 · step 1: the collected evidence, as it comes. Tabs: what is passed on (Feedback, Statistics), everything the
 * crawler found, every row MetaTFT counted, what only one collector found (Not confirmed) and what the designer
 * removed. Each tab is a list beside the selected item; the search marks its words in both, and Filters narrows the
 * list. The designer removes confirmed items, and adds what only one collector found, anything the crawler found, or
 * any MetaTFT row.
 */
import { memo, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { chosenOption, crawlAddId, evidenceOf, metaEvidenceStats } from '../../agents/collect/evidence';
import { MIN_GAMES, metaAddId, metaDefault, metaPage, metaScope } from '../../agents/collect/metatft';
import { addDays } from '../../agents/collect/patch';
import { COLLECTOR_NAME, SHORT, type CollectedFeedback, type CollectedStat, type CollectorId, type MetaReport, type MetaRow, type NotConfirmed, type SourceItem } from '../../agents/collect/types';
import { useProject, type CollectionView } from '../../store/project';
import { Icon } from '../common';
import { addCrawlItems, addItems, addMetaRows, CATALOG, removeItems, restoreItems, takeOutMetaRows, unaddItems } from './collection';
import { bodyOf, Highlight, metricName, NAME_OF, plural, Popover, SearchIcon, shortDate, siteShort, TONE_CLS, valueText } from './collectUi';
import { matchesAll, searchTerms, snippet } from './find';

type Tab = 'feedback' | 'stats' | 'crawler' | 'metatft' | 'not' | 'removed';
type Filters = Record<string, string>;

interface Facet<T> {
  key: string;
  label: string;
  options: (items: T[]) => [string, string][];
  test: (x: T, v: string) => boolean;
}
interface Sort<T> {
  label: string;
  cmp?: (a: T, b: T) => number;
}

/** what every row and detail needs to know about the collection */
interface Ctx {
  c: CollectionView;
  added: Set<string>;
  /** source keys of the feedback passed on */
  inEvidence: Set<string>;
  /** a crawler item's place in the crawler's order (the agents read the first 200) */
  order: Map<string, number>;
  /** what one qualitative collector found, by source key */
  oneByKey: Map<string, NotConfirmed>;
  choice: Record<string, CollectorId>;
  /** MetaTFT rows with a number passed on, and every row by id */
  metaIn: Set<string>;
  metaRow: Map<string, MetaRow>;
}

const RANKS = ['Iron–Gold', 'Plat–Emerald', 'Platinum+', 'Diamond', 'Diamond+', 'Master+', 'all', 'unknown'];
const GAME_MODES = ['Ranked', 'Normal', 'Double Up', 'unknown'];
const uniq = (xs: string[]) => [...new Set(xs)].sort((a, b) => a.localeCompare(b));
const byDate = (dir: 1 | -1) => (a: { date: string | null }, b: { date: string | null }) => dir * (a.date ?? '').localeCompare(b.date ?? '');

// ───────────────────────── facets ─────────────────────────

const rankFacet = <T extends { rank: string }>(): Facet<T> => ({ key: 'rank', label: 'Rank', options: (xs) => RANKS.filter((r) => xs.some((x) => x.rank === r)).map((r) => [r, r === 'unknown' ? 'not stated' : r === 'all' ? 'all ranks' : r]), test: (x, v) => x.rank === v });
const siteFacet = <T extends { site: string }>(): Facet<T> => ({ key: 'site', label: 'Source', options: (xs) => uniq(xs.map((x) => x.site)).map((s) => [s, siteShort(s)]), test: (x, v) => x.site === v });

const FEEDBACK_FACETS: Facet<CollectedFeedback>[] = [
  siteFacet(),
  rankFacet(),
  { key: 'mode', label: 'Mode', options: (xs) => GAME_MODES.filter((m) => xs.some((f) => f.mode === m)).map((m) => [m, m === 'unknown' ? 'not stated' : m]), test: (f, v) => f.mode === v },
  { key: 'about', label: 'About', options: (xs) => uniq(xs.flatMap((f) => f.about)).map((a): [string, string] => [a, NAME_OF.get(a) ?? a]).sort((a, b) => a[1].localeCompare(b[1])), test: (f, v) => f.about.includes(v) },
  { key: 'keyword', label: 'Keyword', options: (xs) => uniq(xs.flatMap((f) => f.keywords)).map((k) => [k, k]), test: (f, v) => f.keywords.includes(v) },
  { key: 'tone', label: 'Tone', options: (xs) => ['complaint', 'praise', 'mixed', 'neutral'].filter((t) => xs.some((f) => f.tone === t)).map((t) => [t, t]), test: (f, v) => f.tone === v },
  { key: 'by', label: 'Found by', options: (xs) => ([['both', 'both collectors'], ['crawler', 'the crawler'], ['added', 'added by you']] as [string, string][]).filter(([k]) => xs.some((f) => byKind(f) === k)), test: (f, v) => byKind(f) === v },
];
const byKind = (f: CollectedFeedback) => (f.added ? 'added' : f.by.includes('crawler') ? 'crawler' : 'both');

const MATCHED: Record<CollectedStat['matchedBy'], string> = { metatft: 'MetaTFT', same: 'same row', code: 'same name', referee: 'Referee', designer: 'added by you' };
const STAT_FACETS: Facet<CollectedStat>[] = [
  { key: 'metric', label: 'Metric', options: (xs) => uniq(xs.map((x) => metricName(x))).map((m) => [m, m]), test: (x, v) => metricName(x) === v },
  rankFacet(),
  { key: 'about', label: 'About', options: (xs) => uniq(xs.flatMap((x) => x.about)).map((a): [string, string] => [a, NAME_OF.get(a) ?? a]).sort((a, b) => a[1].localeCompare(b[1])), test: (x, v) => x.about.includes(v) },
  { key: 'matched', label: 'From', options: (xs) => (Object.keys(MATCHED) as CollectedStat['matchedBy'][]).filter((m) => xs.some((x) => x.matchedBy === m)).map((m) => [m, m === 'metatft' ? 'MetaTFT (code)' : `collectors: ${MATCHED[m]}`]), test: (x, v) => x.matchedBy === v },
];

/** MetaTFT's cost means after the units they are read against */
const tierLast = (x: CollectedStat) => (x.meta?.startsWith('tier:') ? 1 : 0);
const META_KIND: Record<MetaRow['kind'], string> = { unit: 'units', trait: 'trait levels', tier: 'cost tiers (code’s means)' };
const META_FACETS = (ctx: Ctx): Facet<MetaRow>[] => [
  { key: 'kind', label: 'Kind', options: (xs) => (['unit', 'trait', 'tier'] as const).filter((k) => xs.some((r) => r.kind === k)).map((k) => [k, META_KIND[k]]), test: (r, v) => r.kind === v },
  { key: 'cost', label: 'Cost', options: (xs) => [...new Set(xs.map((r) => r.cost).filter((c): c is number => c != null))].sort((a, b) => a - b).map((c) => [String(c), `${c}-cost`]), test: (r, v) => String(r.cost) === v },
  { key: 'evidence', label: 'Evidence', options: () => [['in', 'in the evidence'], ['out', 'not in the evidence']], test: (r, v) => ctx.metaIn.has(r.id) === (v === 'in') },
  { key: 'keyword', label: 'Keyword', options: (xs) => uniq(xs.flatMap((r) => r.keywords)).map((k) => [k, k]), test: (r, v) => r.keywords.includes(v) },
  { key: 'games', label: 'Games', options: (xs) => (xs.some((r) => r.few) ? [['enough', `${MIN_GAMES}+ comps`], ['few', `fewer than ${MIN_GAMES}`]] : []), test: (r, v) => !!r.few === (v === 'few') },
];

const CRAWL_FACETS = (ctx: Ctx): Facet<SourceItem>[] => [
  siteFacet(),
  { key: 'kind', label: 'Kind', options: (xs) => (['post', 'comment'] as const).filter((k) => xs.some((i) => i.kind === k)).map((k) => [k, `${k}s`]), test: (i, v) => i.kind === v },
  { key: 'keyword', label: 'Keyword', options: (xs) => uniq(xs.flatMap((i) => [...i.keywords, ...(i.threadKeywords ?? [])])).map((k) => [k, k]), test: (i, v) => i.keywords.includes(v) || !!i.threadKeywords?.includes(v) },
  rankFacet(),
  { key: 'evidence', label: 'Evidence', options: () => [['in', 'in the evidence'], ['out', 'not in the evidence']], test: (i, v) => ctx.inEvidence.has(i.key) === (v === 'in') },
];

const WHY: Record<NotConfirmed['why'], { cls: string; text: string }> = {
  one_agent: { cls: 'warn', text: 'one collector only' },
  conflict: { cls: 'bad', text: 'values differ' },
  left_out: { cls: '', text: 'left out by code' },
};
const NOT_FACETS = (ctx: Ctx): Facet<NotConfirmed>[] => [
  { key: 'pair', label: 'Kind', options: () => [['qual', 'feedback'], ['quant', 'statistics']], test: (n, v) => n.pair === v },
  { key: 'why', label: 'Why', options: (xs) => (Object.keys(WHY) as NotConfirmed['why'][]).filter((w) => xs.some((n) => n.why === w)).map((w) => [w, WHY[w].text]), test: (n, v) => n.why === v },
  { key: 'state', label: 'Added', options: () => [['added', 'added by you'], ['open', 'not added']], test: (n, v) => ctx.added.has(n.id) === (v === 'added') },
];

// ───────────────────────── the results card ─────────────────────────

type Removed = { kind: 'feedback'; f: CollectedFeedback } | { kind: 'stat'; x: CollectedStat };

export function Results({ c }: { c: CollectionView }) {
  const removed = useProject((p) => p.collectRemoved);
  const addedIds = useProject((p) => p.collectAdded);
  const choice = useProject((p) => p.collectChoice);
  const ev = useMemo(() => evidenceOf(c, { removed, added: addedIds, choice }, CATALOG), [c, removed, addedIds, choice]);
  const ctx: Ctx = useMemo(() => {
    const oneByKey = new Map<string, NotConfirmed>();
    for (const n of c.notConfirmed) if (n.feedback) oneByKey.set(n.feedback.key, n);
    const metaIn = new Set(ev.stats.filter((x) => x.matchedBy === 'metatft' && x.meta).map((x) => x.meta!));
    return { c, added: new Set(addedIds), inEvidence: new Set(ev.feedback.map((f) => f.key)), order: new Map(c.crawlItems.map((i, k) => [i.key, k])), oneByKey, choice, metaIn, metaRow: new Map((c.metatft?.rows ?? []).map((r) => [r.id, r])) };
  }, [c, addedIds, ev, choice]);
  const gone = useMemo(() => new Set(removed), [removed]);
  const removedItems: Removed[] = useMemo(
    () => [...c.feedback.filter((f) => gone.has(f.id)).map((f) => ({ kind: 'feedback' as const, f })), ...[...metaEvidenceStats(c, new Set(addedIds)), ...c.stats].filter((x) => gone.has(x.id)).map((x) => ({ kind: 'stat' as const, x }))],
    [c, gone, addedIds],
  );

  const crawlerOnly = c.origin === 'crawler';
  const hasCrawler = c.settings.mode !== 'agents';
  const running = c.state === 'running';
  const meta = c.metatft ?? null;
  const metaOn = !!meta || (running && c.settings.metatft);
  const tabs: { id: Tab; label: string; n: number; title: string }[] = [
    { id: 'feedback', label: 'Feedback', n: ev.feedback.length, title: crawlerOnly ? 'The crawler’s posts and comments that name a keyword' : 'Player feedback passed on: what both Qualitative Collectors found, and what you added' },
    ...(crawlerOnly && !metaOn ? [] : [{ id: 'stats' as Tab, label: 'Statistics', n: ev.stats.length, title: `Statistics passed on: ${metaOn ? 'MetaTFT’s numbers for what your keywords name, ' : ''}${crawlerOnly ? '' : 'what both Quantitative Collectors found with agreeing values, '}and what you added` }]),
    ...(hasCrawler && !crawlerOnly ? [{ id: 'crawler' as Tab, label: 'Crawler', n: c.crawlItems.length, title: 'Every post and comment the crawler found, in its order (the agents read the first 200)' }] : []),
    ...(metaOn ? [{ id: 'metatft' as Tab, label: 'MetaTFT', n: meta?.rows.length ?? 0, title: 'Every unit and trait level MetaTFT counted in the patch’s ranked games, worked out by code; what your keywords name is passed on' }] : []),
    ...(crawlerOnly ? [] : [{ id: 'not' as Tab, label: 'Not confirmed', n: c.notConfirmed.length, title: 'Found by one collector only, or with values that differ: not passed on unless you add it' }]),
    { id: 'removed', label: 'Removed', n: removedItems.length, title: 'What you removed: not passed on' },
  ];
  const [tab, setTab] = useState<Tab>('feedback');
  const current = tabs.some((t) => t.id === tab) ? tab : 'feedback';
  const [q, setQ] = useState('');
  const [filters, setFilters] = useState<Record<Tab, Filters>>({ feedback: {}, stats: {}, crawler: {}, metatft: {}, not: {}, removed: {} });
  const [sorts, setSorts] = useState<Record<Tab, string>>({ feedback: 'found', stats: 'subject', crawler: 'found', metatft: 'found', not: 'found', removed: 'found' });
  const dates = { from: c.window.from, to: addDays(c.window.to, -1) };
  const common = {
    q,
    setQ,
    filters: filters[current],
    setFilters: (f: Filters) => setFilters((all) => ({ ...all, [current]: f })),
    sort: sorts[current],
    setSort: (s: string) => setSorts((all) => ({ ...all, [current]: s })),
    dates,
  };
  const goCrawler = hasCrawler && !crawlerOnly && c.crawlItems.length ? () => setTab('crawler') : undefined;

  return (
    <section className="card t1c-res">
      <div className="t1c-tabs" role="tablist">
        {tabs.map((t) => (
          <button key={t.id} type="button" role="tab" aria-selected={current === t.id} className={current === t.id ? 'on' : ''} onClick={() => setTab(t.id)} title={t.title}>
            {t.label}
            <span key={t.n} className={`t1c-count ${running ? 'bump' : ''}`}>{t.n}</span>
          </button>
        ))}
        <span className="grow" />
        {running && (
          <span className="t1c-live" title="The lists fill while the collection runs">
            <span className="t1c-live-dot" /> live
          </span>
        )}
      </div>

      {current === 'feedback' && (
        <Browser<CollectedFeedback>
          key="feedback"
          {...common}
          items={ev.feedback}
          id={(f) => f.id}
          text={(f) => `${f.title} ${f.text} ${f.author}`}
          date={(f) => f.date || null}
          facets={crawlerOnly ? FEEDBACK_FACETS.filter((x) => x.key !== 'tone' && x.key !== 'by') : FEEDBACK_FACETS}
          sorts={{ found: { label: 'Found order' }, newest: { label: 'Newest first', cmp: byDate(-1) }, oldest: { label: 'Oldest first', cmp: byDate(1) }, upvotes: { label: 'Most upvoted', cmp: (a, b) => b.upvotes - a.upvotes } }}
          row={(f, terms) => <FeedbackRow f={f} terms={terms} />}
          detail={(f, terms) => <FeedbackDetail f={f} terms={terms} ctx={ctx} />}
          empty={
            running ? (
              <Waiting text={crawlerOnly ? 'The crawler’s posts and comments appear here as it finds them.' : 'Nothing confirmed yet. Both Qualitative Collectors read the crawler’s items 40 at a time; what both quote appears here.'} action={goCrawler && <button type="button" className="btn xs" onClick={goCrawler}>See the crawler’s {plural(c.crawlItems.length, 'item')}</button>} />
            ) : (
              <None text={crawlerOnly ? 'No post or comment in the window names a keyword.' : 'No feedback was found by both Qualitative Collectors. “Not confirmed” lists what one of them found: you can add it.'} />
            )
          }
          bulk={(shown) => (
            <button type="button" className="btn xs ghost danger" disabled={!shown.length} onClick={() => takeOut(shown, ctx)} title="Leave these out of what the analysis agents read (you can restore them)">
              <Icon.trash /> Remove {shown.length === ev.feedback.length ? 'all' : `the ${shown.length} shown`}
            </button>
          )}
        />
      )}

      {current === 'stats' && (
        <Browser<CollectedStat>
          key="stats"
          {...common}
          items={ev.stats}
          id={(x) => x.id}
          text={(x) => `${x.subject} ${Object.values(x.names).join(' ')} ${metricName(x)} ${x.sources.map((s) => `${s.site} ${s.quote}`).join(' ')}`}
          facets={STAT_FACETS}
          sorts={{ subject: { label: 'Subject', cmp: (a, b) => tierLast(a) - tierLast(b) || a.subject.localeCompare(b.subject) || metricName(a).localeCompare(metricName(b)) }, metric: { label: 'Metric', cmp: (a, b) => metricName(a).localeCompare(metricName(b)) || a.value - b.value }, found: { label: 'Found order' } }}
          row={(x, terms) => <StatRow x={x} terms={terms} />}
          detail={(x, terms) => <StatDetail x={x} terms={terms} ctx={ctx} />}
          empty={
            running ? (
              <Waiting text={metaOn ? 'Nothing yet. MetaTFT’s numbers for what your keywords name appear here once code has read them, and a collectors’ statistic once both report it with agreeing values.' : 'Nothing confirmed yet. A statistic appears here once both Quantitative Collectors report it with agreeing values.'} />
            ) : (
              <None
                text={[
                  meta ? (meta.failed ? `MetaTFT: ${meta.failed}` : 'No keyword names a MetaTFT unit or trait with games enough: add rows in the MetaTFT tab.') : '',
                  crawlerOnly ? '' : 'No statistic was reported by both Quantitative Collectors with agreeing values; “Not confirmed” lists what one of them found.',
                  'The sample statistics (Samples, below) are always available.',
                ].filter(Boolean).join(' ')}
              />
            )
          }
          bulk={(shown) => (
            <button type="button" className="btn xs ghost danger" disabled={!shown.length} onClick={() => takeOutStats(shown, ctx)}>
              <Icon.trash /> Remove {shown.length === ev.stats.length ? 'all' : `the ${shown.length} shown`}
            </button>
          )}
        />
      )}

      {current === 'crawler' && (
        <Browser<SourceItem>
          key="crawler"
          {...common}
          items={c.crawlItems}
          id={(i) => i.key}
          text={(i) => `${i.title} ${i.text} ${i.author ?? ''}`}
          date={(i) => i.date}
          facets={CRAWL_FACETS(ctx)}
          sorts={{ found: { label: 'Crawler’s order' }, newest: { label: 'Newest first', cmp: byDate(-1) }, oldest: { label: 'Oldest first', cmp: byDate(1) }, upvotes: { label: 'Most upvoted', cmp: (a, b) => (b.score ?? 0) - (a.score ?? 0) } }}
          note={<>Everything the crawler found in the patch’s days. The agents read the first 200; add anything you want passed on as it is.</>}
          row={(i, terms) => <CrawlRow i={i} terms={terms} n={ctx.order.get(i.key) ?? 0} inEvidence={ctx.inEvidence.has(i.key)} added={ctx.added.has(crawlAddId(i.key))} />}
          detail={(i, terms) => <CrawlDetail i={i} terms={terms} ctx={ctx} />}
          empty={running ? <Waiting text="Waiting for the crawler’s first items: it reads the archive about one request a second." /> : <None text="The crawler found nothing: no post of the window names a keyword." />}
          bulk={(shown) => {
            const can = shown.filter((i) => !ctx.inEvidence.has(i.key));
            return (
              <button type="button" className="btn xs" disabled={!can.length} onClick={() => addCrawlItems(can.map((i) => i.key))} title="Pass these on to the analysis agents as they are">
                <Icon.plus /> Add {can.length === c.crawlItems.length ? 'all' : `the ${can.length} shown`}
              </button>
            );
          }}
        />
      )}

      {current === 'metatft' && (
        <Browser<MetaRow>
          key="metatft"
          {...common}
          items={meta?.rows ?? []}
          id={(r) => r.id}
          text={(r) => `${r.name} ${r.kind === 'unit' ? 'unit' : r.kind === 'trait' ? 'trait' : 'tier'} ${r.keywords.join(' ')}`}
          facets={META_FACETS(ctx)}
          sorts={{ found: { label: 'Units, traits, tiers' }, place: { label: 'Best average placement', cmp: (a, b) => a.avg - b.avg }, played: { label: 'Most played', cmp: (a, b) => b.pick - a.pick || b.games - a.games }, name: { label: 'Name', cmp: (a, b) => a.name.localeCompare(b.name) } }}
          note={meta && !meta.failed ? <MetaNote rep={meta} /> : undefined}
          row={(r, terms) => <MetaRowItem r={r} terms={terms} inEvidence={ctx.metaIn.has(r.id)} added={ctx.added.has(metaAddId(r.id))} />}
          detail={(r, terms) => <MetaDetail r={r} terms={terms} ctx={ctx} />}
          empty={!meta ? <Waiting text="Reading MetaTFT’s numbers for the patch: a few requests, a few seconds." /> : <None text={meta.failed ?? 'MetaTFT counted nothing for these days.'} />}
          bulk={(shown) => {
            const can = shown.filter((r) => !ctx.metaIn.has(r.id));
            const out = shown.filter((r) => ctx.metaIn.has(r.id));
            return (
              <>
                <button type="button" className="btn xs" disabled={!can.length} onClick={() => addMetaRows(can.map((r) => r.id))} title="Pass their numbers on to the analysis agents (average placement, top 4, win rate, share of comps)">
                  <Icon.plus /> Add {can.length === shown.length && shown.length === (meta?.rows.length ?? 0) ? 'all' : plural(can.length, 'shown row')}
                </button>
                {out.length > 0 && (
                  <button type="button" className="btn xs ghost danger" onClick={() => takeOutMetaRows(out.map((r) => r.id))} title="Leave their numbers out (you can add them again)">
                    <Icon.trash /> Take out {plural(out.length, 'row')}
                  </button>
                )}
              </>
            );
          }}
        />
      )}

      {current === 'not' && (
        <Browser<NotConfirmed>
          key="not"
          {...common}
          items={c.notConfirmed}
          id={(n) => n.id}
          text={(n) => `${n.text} ${n.detail} ${n.site ?? ''} ${n.feedback?.text ?? ''}`}
          date={(n) => n.date}
          facets={NOT_FACETS(ctx)}
          note={<>Found by one collector only, or with values that differ. Not passed on unless you add it — check the source first.</>}
          row={(n, terms) => <NotRow n={n} terms={terms} added={ctx.added.has(n.id)} />}
          detail={(n, terms) => <NotDetail n={n} terms={terms} ctx={ctx} />}
          empty={running ? <Waiting text="Finds of one collector appear here once the other has read the same items." /> : <None text="Nothing here: everything either collector found was confirmed by the other." />}
          bulk={(shown) => {
            const can = shown.filter((n) => !ctx.added.has(n.id) && !n.options && (n.feedback || n.stat));
            return (
              <button type="button" className="btn xs" disabled={!can.length} onClick={() => addItems(can.map((n) => n.id))} title="Add these to the evidence (where the values differ, choose one value in each item)">
                <Icon.plus /> Add {plural(can.length, 'shown item')}
              </button>
            );
          }}
        />
      )}

      {current === 'removed' && (
        <Browser<Removed>
          key="removed"
          {...common}
          items={removedItems}
          id={(r) => (r.kind === 'feedback' ? r.f.id : r.x.id)}
          text={(r) => (r.kind === 'feedback' ? `${r.f.title} ${r.f.text}` : `${r.x.subject} ${metricName(r.x)}`)}
          facets={[]}
          row={(r, terms) => (r.kind === 'feedback' ? <FeedbackRow f={r.f} terms={terms} /> : <StatRow x={r.x} terms={terms} />)}
          detail={(r, terms) => (
            <div className="t1c-d">
              <div className="t1c-d-bar">
                <span className="t1c-d-kicker">Removed · not passed on</span>
                <span className="grow" />
                <button type="button" className="btn xs" onClick={() => restoreItems([r.kind === 'feedback' ? r.f.id : r.x.id])}><Icon.reset /> Restore</button>
              </div>
              {r.kind === 'feedback' ? <FeedbackBody f={r.f} terms={terms} /> : <StatBody x={r.x} terms={terms} />}
            </div>
          )}
          empty={<None text="Nothing removed." />}
          bulk={(shown) => (
            <button type="button" className="btn xs" disabled={!shown.length} onClick={() => restoreItems(shown.length === removedItems.length ? 'all' : shown.map((r) => (r.kind === 'feedback' ? r.f.id : r.x.id)))}>
              <Icon.reset /> Restore {shown.length === removedItems.length ? 'all' : `the ${shown.length} shown`}
            </button>
          )}
        />
      )}
    </section>
  );
}

/** remove confirmed feedback, take back what the designer added */
function takeOut(fs: CollectedFeedback[], ctx: Ctx): void {
  const added = fs.filter((f) => f.added);
  removeItems(fs.filter((f) => !f.added).map((f) => f.id));
  if (added.length) unaddItems(added.flatMap((f) => [crawlAddId(f.key), ...(ctx.oneByKey.get(f.key) ? [ctx.oneByKey.get(f.key)!.id] : [])]));
}

function takeOutStats(xs: CollectedStat[], ctx: Ctx): void {
  // MetaTFT's numbers go to Removed one by one (a row added by hand stays added: its other numbers stay in)
  removeItems(xs.filter((x) => !x.added || x.matchedBy === 'metatft').map((x) => x.id));
  const back = xs.filter((x) => x.added && x.matchedBy !== 'metatft').map((x) => ctx.c.notConfirmed.find((n) => n.pair === 'quant' && ctx.added.has(n.id) && chosenOption(n, ctx.choice)?.id === x.id)?.id);
  if (back.some(Boolean)) unaddItems(back.filter(Boolean) as string[]);
}

const Waiting = ({ text, action }: { text: string; action?: ReactNode }) => (
  <div className="t1c-none">
    <span className="spinner" />
    <span>{text}</span>
    {action}
  </div>
);
const None = ({ text }: { text: string }) => (
  <div className="t1c-none">
    <span>{text}</span>
  </div>
);

// ───────────────────────── list and detail ─────────────────────────

interface BrowserProps<T> {
  items: T[];
  id: (x: T) => string;
  text: (x: T) => string;
  date?: (x: T) => string | null;
  facets: Facet<T>[];
  sorts?: Record<string, Sort<T>>;
  row: (x: T, terms: string[]) => ReactNode;
  detail: (x: T, terms: string[]) => ReactNode;
  empty: ReactNode;
  bulk?: (shown: T[]) => ReactNode;
  note?: ReactNode;
  q: string;
  setQ: (q: string) => void;
  filters: Filters;
  setFilters: (f: Filters) => void;
  sort: string;
  setSort: (s: string) => void;
  dates: { from: string; to: string };
}

function Browser<T>({ items, id, text, date, facets, sorts, row, detail, empty, bulk, note, q, setQ, filters, setFilters, sort, setSort, dates }: BrowserProps<T>) {
  const terms = useMemo(() => searchTerms(q), [q]);
  const from = filters.from || dates.from;
  const to = filters.to || dates.to;
  const datesOn = !!date && (from !== dates.from || to !== dates.to);
  const live = facets.filter((f) => f.options(items).length > 1 || filters[f.key]);
  // a few hundred items at most: filtered on every render, so a filter on what is in the evidence stays current
  const inDates = (x: T) => {
    const d = datesOn && date ? date(x) : null;
    return !d || (d >= from && d <= to);
  };
  let shown = items.filter((x) => (!terms.length || matchesAll(text(x), terms)) && facets.every((f) => !filters[f.key] || f.test(x, filters[f.key])) && inDates(x));
  const cmp = sorts?.[sort]?.cmp;
  if (cmp) shown = [...shown].sort(cmp);
  const [sel, setSel] = useState<string | null>(null);
  const selected = shown.find((x) => id(x) === sel) ?? shown[0] ?? null;
  const selId = selected ? id(selected) : null;
  const listRef = useRef<HTMLDivElement>(null);
  const detailRef = useRef<HTMLDivElement>(null);

  // the selected item's text starts at its first match
  useEffect(() => {
    const el = detailRef.current;
    if (!el) return;
    el.scrollTop = 0;
    const m = el.querySelector('mark');
    if (m) el.scrollTop = Math.max(0, (m as HTMLElement).offsetTop - 90);
  }, [selId, q]);

  const move = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault();
    const k = shown.findIndex((x) => id(x) === selId);
    const next = shown[Math.min(shown.length - 1, Math.max(0, k + (e.key === 'ArrowDown' ? 1 : -1)))];
    if (!next) return;
    setSel(id(next));
    (listRef.current?.querySelector(`[data-id="${CSS.escape(id(next))}"]`) as HTMLElement | null)?.scrollIntoView({ block: 'nearest' });
  };

  const active = live.filter((f) => filters[f.key]);
  const nFilters = active.length + (datesOn ? 1 : 0);
  const clearAll = () => setFilters({});
  const optionLabel = (f: Facet<T>, v: string) => f.options(items).find(([k]) => k === v)?.[1] ?? v;

  return (
    <>
      <div className="t1c-tools">
        <label className="t1c-search">
          <SearchIcon />
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="Search the text…" aria-label="Search the text" />
          {q && (
            <button type="button" aria-label="Clear the search" onClick={() => setQ('')}>
              <Icon.x />
            </button>
          )}
        </label>
        {(live.length > 0 || date) && (
          <Popover
            label="Filters"
            width={320}
            button={(open, toggle) => (
              <button type="button" className={`btn sm ${nFilters ? 'active' : ''} ${open ? 'open' : ''}`} onClick={toggle}>
                <Icon.filter /> Filters{nFilters ? ` · ${nFilters}` : ''}
              </button>
            )}
          >
            {() => (
              <div className="t1c-filters">
                {live.map((f) => (
                  <label key={f.key} className="field">
                    {f.label}
                    <select className="select" value={filters[f.key] ?? ''} onChange={(e) => setFilters({ ...filters, [f.key]: e.target.value })}>
                      <option value="">all</option>
                      {f.options(items).map(([v, t]) => <option key={v} value={v}>{t}</option>)}
                    </select>
                  </label>
                ))}
                {date && (
                  <div className="field">
                    Dates
                    <span className="row" style={{ gap: 4 }}>
                      <input className="input" type="date" value={from} min={dates.from} max={to} onChange={(e) => setFilters({ ...filters, from: e.target.value })} aria-label="From" />
                      <span className="tiny muted">–</span>
                      <input className="input" type="date" value={to} min={from} max={dates.to} onChange={(e) => setFilters({ ...filters, to: e.target.value })} aria-label="To" />
                    </span>
                  </div>
                )}
                {nFilters > 0 && <button type="button" className="btn xs ghost" onClick={clearAll}><Icon.x /> Clear filters</button>}
              </div>
            )}
          </Popover>
        )}
        {sorts && (
          <select className="select t1c-sort" value={sort} onChange={(e) => setSort(e.target.value)} aria-label="Order">
            {Object.entries(sorts).map(([k, s]) => <option key={k} value={k}>{s.label}</option>)}
          </select>
        )}
        {active.map((f) => (
          <span key={f.key} className="chip blue t1c-fchip">
            {f.label}: {optionLabel(f, filters[f.key])}
            <button type="button" aria-label={`Clear ${f.label}`} onClick={() => setFilters({ ...filters, [f.key]: '' })}><Icon.x /></button>
          </span>
        ))}
        {datesOn && (
          <span className="chip blue t1c-fchip">
            {shortDate(from)} – {shortDate(to)}
            <button type="button" aria-label="Clear the dates" onClick={() => setFilters({ ...filters, from: '', to: '' })}><Icon.x /></button>
          </span>
        )}
        <span className="grow" />
        <span className="tiny muted t1c-shown">{shown.length === items.length ? plural(items.length, 'item') : `${shown.length} of ${items.length}`}</span>
        {bulk?.(shown)}
      </div>
      {note && <div className="t1c-note tiny muted">{note}</div>}
      {!items.length ? (
        <div className="t1c-body empty">{empty}</div>
      ) : (
        <div className="t1c-body">
          <div className="t1c-list" ref={listRef} tabIndex={0} onKeyDown={move} role="listbox" aria-label="Items">
            {shown.map((x) => {
              const k = id(x);
              return (
                <div key={k} data-id={k} role="option" aria-selected={k === selId} className={`t1c-item ${k === selId ? 'on' : ''}`} onClick={() => setSel(k)}>
                  {row(x, terms)}
                </div>
              );
            })}
            {!shown.length && (
              <div className="t1c-none">
                <span>Nothing matches {q ? 'the search' : ''}{q && nFilters ? ' and ' : ''}{nFilters ? 'the filters' : ''}.</span>
                <button type="button" className="btn xs" onClick={() => (setQ(''), clearAll())}>Show everything</button>
              </div>
            )}
          </div>
          <div className="t1c-detail" ref={detailRef}>
            {selected ? detail(selected, terms) : <div className="t1c-none muted"><span>Select an item to read it here.</span></div>}
          </div>
        </div>
      )}
    </>
  );
}

// ───────────────────────── rows ─────────────────────────

function Finders({ by, added }: { by: CollectedFeedback['by']; added?: boolean }) {
  if (added) return <span className="t1c-by you" title="You added it">you</span>;
  if (by.includes('crawler')) return <span className="t1c-by crawl" title="Found by the crawler (code); no agent read it">crawler</span>;
  return (
    <span className="t1c-by" title={`Found by ${by.map((x) => COLLECTOR_NAME[x as CollectorId] ?? x).join(' and ')}`}>
      <Icon.check />
      {by.map((x) => SHORT[x as CollectorId] ?? '').join(' ')}
    </span>
  );
}

const FeedbackRow = memo(function FeedbackRow({ f, terms }: { f: CollectedFeedback; terms: string[] }) {
  const body = bodyOf(f);
  return (
    <>
      <div className="t1c-item-top">
        <span className="t1c-date">{shortDate(f.date)}</span>
        <span className="t1c-src one-line">{siteShort(f.site)}{f.kind === 'comment' ? ' · comment' : f.kind === 'page' ? ' · page' : ''}</span>
        {f.tone && <span className={`t1c-tone ${TONE_CLS[f.tone]}`}>{f.tone}</span>}
        <span className="grow" />
        <Finders by={f.by} added={f.added} />
      </div>
      <div className="t1c-item-text">
        <Highlight text={snippet(f.kind === 'post' && f.title ? `${f.title} — ${body}` : body, terms, 180)} terms={terms} />
      </div>
    </>
  );
});

const MatchTag = ({ m, added }: { m: CollectedStat['matchedBy']; added?: boolean }) => <span className={`t1c-match ${m}`} title={m === 'metatft' ? 'Read by code from MetaTFT’s data: no agent involved' : undefined}>{MATCHED[m]}{m === 'metatft' && added ? ' · added' : ''}</span>;

const StatRow = memo(function StatRow({ x, terms }: { x: CollectedStat; terms: string[] }) {
  return (
    <>
      <div className="t1c-item-top">
        <b className="t1c-stat-s one-line"><Highlight text={x.subject} terms={terms} /></b>
        <span className="grow" />
        <span className="t1c-stat-v">{valueText(x)}</span>
      </div>
      <div className="t1c-item-top t1c-sub">
        <span className="one-line">{metricName(x)} · {x.rank === 'all' ? 'all ranks' : x.rank === 'unknown' ? 'rank not stated' : x.rank}{x.sample ? ` · ${x.sample}` : ''}</span>
        <span className="grow" />
        <MatchTag m={x.matchedBy} added={x.added} />
      </div>
    </>
  );
});

const CrawlRow = memo(function CrawlRow({ i, terms, n, inEvidence, added }: { i: SourceItem; terms: string[]; n: number; inEvidence: boolean; added: boolean }) {
  const body = bodyOf(i);
  return (
    <>
      <div className="t1c-item-top">
        <span className="t1c-date">{shortDate(i.date)}</span>
        <span className="t1c-src one-line">{siteShort(i.site)} · {i.kind}</span>
        {n >= 200 && <span className="t1c-tag" title="Beyond the first 200 items the agents read">not read</span>}
        <span className="grow" />
        {inEvidence && <span className={`t1c-by ${added ? 'you' : ''}`} title={added ? 'You added it' : 'In the evidence'}>{added ? 'added' : <><Icon.check /> in</>}</span>}
      </div>
      <div className="t1c-item-text">
        <Highlight text={snippet(i.kind === 'post' && i.title ? `${i.title} — ${body}` : body, terms, 180)} terms={terms} />
      </div>
    </>
  );
});

const NotRow = memo(function NotRow({ n, terms, added }: { n: NotConfirmed; terms: string[]; added: boolean }) {
  const f = n.feedback;
  const x = n.stat ?? n.options?.[0];
  return (
    <>
      <div className="t1c-item-top">
        <span className={`t1c-why ${WHY[n.why].cls}`}>{WHY[n.why].text}</span>
        {n.date && <span className="t1c-date">{shortDate(n.date)}</span>}
        <span className="t1c-src one-line">{n.site ? siteShort(n.site) : n.pair === 'quant' ? 'statistic' : 'feedback'}</span>
        <span className="grow" />
        {added ? <span className="t1c-by you">added</span> : <span className="t1c-tag" title={n.by.map((b) => COLLECTOR_NAME[b]).join(', ')}>{n.by.map((b) => SHORT[b]).join(' · ') || 'code'}</span>}
      </div>
      <div className="t1c-item-text">
        {f ? (
          <Highlight text={snippet(f.kind === 'post' && f.title ? `${f.title} — ${bodyOf(f)}` : bodyOf(f), terms, 180)} terms={terms} />
        ) : x ? (
          <>
            <b><Highlight text={x.subject} terms={terms} /></b> · {metricName(x)} <b>{n.options ? n.options.map((o) => valueText(o)).join(' vs ') : valueText(x)}</b>
          </>
        ) : (
          <Highlight text={snippet(n.text, terms, 180)} terms={terms} />
        )}
      </div>
    </>
  );
});

// ───────────────────────── details ─────────────────────────

function kindLine(x: { kind: string; site: string }): string {
  const where = siteShort(x.site);
  return x.kind === 'comment' ? `Comment on ${where}` : x.kind === 'post' ? `Post on ${where}` : `Page on ${where}`;
}

function FeedbackBody({ f, terms }: { f: CollectedFeedback; terms: string[] }) {
  const quotes = Object.entries(f.quotes) as [CollectorId, string][];
  return (
    <>
      {f.kind !== 'comment' && f.title && <h4 className="t1c-d-title"><Highlight text={f.title} terms={terms} /></h4>}
      {f.kind === 'comment' && f.title && <div className="t1c-d-thread">in “<Highlight text={f.title} terms={terms} />”</div>}
      <div className="t1c-d-meta">
        <span>{shortDate(f.date)}</span>
        <span>{f.author}</span>
        {f.rank !== 'unknown' && <span className="chip blue">{f.rank}</span>}
        {f.mode !== 'unknown' && <span className="chip">{f.mode}</span>}
        {f.upvotes > 1 && <span>{f.upvotes} upvotes</span>}
      </div>
      <div className="t1c-d-text"><Highlight text={bodyOf(f)} terms={terms} /></div>
      {quotes.length > 0 && (
        <div className="t1c-d-sec">
          <div className="t1c-d-label">What each collector quoted</div>
          {quotes.map(([id, qt]) => (
            <div key={id} className="quote small">
              <b>{SHORT[id]}</b> “<Highlight text={qt} terms={terms} />”{f.why[id] ? <span className="muted"> — {f.why[id]}</span> : null}
            </div>
          ))}
        </div>
      )}
      {(f.tone || f.about.length > 0 || f.keywords.length > 0) && (
        <div className="t1c-d-chips">
          {f.tone && <span className={`chip ${TONE_CLS[f.tone]}`}>{f.tone}</span>}
          {f.about.map((a) => <span key={a} className="chip purple">{NAME_OF.get(a) ?? a}</span>)}
          {f.keywords.filter((k) => !f.about.some((a) => (NAME_OF.get(a) ?? '').toLowerCase() === k.toLowerCase())).map((k) => <span key={k} className="chip">{k}</span>)}
        </div>
      )}
    </>
  );
}

function FeedbackDetail({ f, terms, ctx }: { f: CollectedFeedback; terms: string[]; ctx: Ctx }) {
  return (
    <div className="t1c-d">
      <div className="t1c-d-bar">
        <span className="t1c-d-kicker">{kindLine(f)}</span>
        <Finders by={f.by} added={f.added} />
        <span className="grow" />
        <a className="btn xs" href={f.url} target="_blank" rel="noreferrer">Open ↗</a>
        {f.added ? (
          <button type="button" className="btn xs" onClick={() => takeOut([f], ctx)}>Take out</button>
        ) : (
          <button type="button" className="btn xs danger" onClick={() => removeItems([f.id])} title="Leave it out of what the analysis agents read (you can restore it)"><Icon.trash /> Remove</button>
        )}
      </div>
      <FeedbackBody f={f} terms={terms} />
    </div>
  );
}

const MATCH_WHY: Record<CollectedStat['matchedBy'], string> = {
  metatft: 'Read by code from MetaTFT’s data: MetaTFT counted where it finished in every ranked game of these days, and code worked the number out from those counts. No agent was involved, so there is nothing to confirm.',
  same: 'Both collectors read it in the same row of the same page, with the same value: one statistic, whatever each called it.',
  code: 'Code recognises both names as the same subject, and the values agree.',
  referee: 'The Referee judged the two names to be the same statistic (the values already agreed).',
  designer: 'Found by one collector only; you added it.',
};

function StatBody({ x, terms }: { x: CollectedStat; terms: string[] }) {
  const names = Object.entries(x.names) as [CollectorId, string][];
  const values = Object.entries(x.values) as [CollectorId, number][];
  const differ = names.length > 1 && names[0][1] !== names[1][1];
  return (
    <>
      <div className="t1c-big">
        <span className="t1c-big-v">{valueText(x)}</span>
        <span className="t1c-big-m">
          <b><Highlight text={x.subject} terms={terms} /></b>
          <span>{metricName(x)} · {x.rank === 'all' ? 'all ranks' : x.rank === 'unknown' ? 'rank not stated' : x.rank}{x.patch ? ` · patch ${x.patch}` : ''}</span>
        </span>
      </div>
      {(differ || (values.length > 1 && values[0][1] !== values[1][1])) && (
        <div className="t1c-d-names small">
          {values.map(([id, v]) => (
            <span key={id}>
              <b>{SHORT[id]}</b> {x.names[id] ? <>“<Highlight text={x.names[id]!} terms={terms} />”</> : null} {v}
            </span>
          ))}
        </div>
      )}
      <div className="t1c-d-why small">
        <MatchTag m={x.matchedBy} added={x.added} /> {x.matchedBy === 'referee' && x.why ? `${MATCH_WHY.referee} “${x.why}”` : x.meta?.startsWith('tier:') ? 'Computed by code from MetaTFT’s data: the mean of the cost’s units with games enough, the line a unit of that cost is compared with.' : MATCH_WHY[x.matchedBy]}
      </div>
      <div className="t1c-d-sec">
        <div className="t1c-d-label">Where it was read</div>
        {x.sources.map((s, k) => (
          <div key={k} className="t1c-d-src">
            <div className="row" style={{ gap: 6 }}>
              <b className="small">{s.agent === 'metatft' ? 'MetaTFT' : SHORT[s.agent]}</b>
              <a className="small" href={s.url} target="_blank" rel="noreferrer">{siteShort(s.site)} ↗</a>
              <span className="tiny muted one-line grow">{s.title}</span>
              {s.date && <span className="tiny muted">{shortDate(s.date)}</span>}
            </div>
            <div className="quote small">“<Highlight text={s.quote} terms={terms} />”</div>
          </div>
        ))}
      </div>
    </>
  );
}

function StatDetail({ x, terms, ctx }: { x: CollectedStat; terms: string[]; ctx: Ctx }) {
  const row = x.meta ? ctx.metaRow.get(x.meta) : undefined;
  return (
    <div className="t1c-d">
      <div className="t1c-d-bar">
        <span className="t1c-d-kicker">{x.matchedBy === 'metatft' ? 'Statistic · MetaTFT' : 'Statistic'}</span>
        <span className="grow" />
        {row && <a className="btn xs" href={metaPage(row)} target="_blank" rel="noreferrer">MetaTFT ↗</a>}
        {x.added && x.matchedBy !== 'metatft' ? (
          <button type="button" className="btn xs" onClick={() => takeOutStats([x], ctx)}>Take out</button>
        ) : (
          <button type="button" className="btn xs danger" onClick={() => removeItems([x.id])}><Icon.trash /> Remove</button>
        )}
      </div>
      <StatBody x={x} terms={terms} />
      {row && ctx.c.metatft && <MetaNumbers r={row} rep={ctx.c.metatft} title={`The whole row · ${row.name}`} />}
    </div>
  );
}

function CrawlDetail({ i, terms, ctx }: { i: SourceItem; terms: string[]; ctx: Ctx }) {
  const n = ctx.order.get(i.key) ?? 0;
  const added = ctx.added.has(crawlAddId(i.key)) || (ctx.oneByKey.get(i.key) && ctx.added.has(ctx.oneByKey.get(i.key)!.id));
  const inEvidence = ctx.inEvidence.has(i.key);
  const one = ctx.oneByKey.get(i.key);
  return (
    <div className="t1c-d">
      <div className="t1c-d-bar">
        <span className="t1c-d-kicker">{kindLine(i)} · #{n + 1}</span>
        <span className="grow" />
        <a className="btn xs" href={i.url} target="_blank" rel="noreferrer">Open ↗</a>
        {inEvidence && !added ? (
          <span className="t1c-by" title="Both Qualitative Collectors quoted it"><Icon.check /> in the evidence</span>
        ) : added ? (
          <button type="button" className="btn xs" onClick={() => unaddItems([crawlAddId(i.key), ...(one ? [one.id] : [])])}>Take out</button>
        ) : (
          <button type="button" className="btn xs primary" onClick={() => addCrawlItems([i.key])} title="Pass it on to the analysis agents as it is"><Icon.plus /> Add to evidence</button>
        )}
      </div>
      {i.kind === 'post' && i.title && <h4 className="t1c-d-title"><Highlight text={i.title} terms={terms} /></h4>}
      {i.kind === 'comment' && i.title && <div className="t1c-d-thread">in “<Highlight text={i.title} terms={terms} />”</div>}
      <div className="t1c-d-meta">
        <span>{shortDate(i.date)}</span>
        {i.author && <span>{i.author}</span>}
        {i.rank !== 'unknown' && <span className="chip blue">{i.rank}</span>}
        {i.mode !== 'unknown' && <span className="chip">{i.mode}</span>}
        {(i.score ?? 0) > 1 && <span>{i.score} upvotes</span>}
      </div>
      <div className="t1c-d-text"><Highlight text={bodyOf(i)} terms={terms} /></div>
      <div className="t1c-d-chips">
        {[...new Set([...i.keywords, ...(i.threadKeywords ?? [])])].map((k) => <span key={k} className="chip">{k}</span>)}
      </div>
      <p className="tiny muted t1c-d-foot">
        {n < 200 ? 'The agents read it.' : 'Beyond the first 200 items the agents read: no agent saw it.'}
        {one && !inEvidence ? ` ${COLLECTOR_NAME[one.by[0]]} quoted it; the other did not.` : ''}
      </p>
    </div>
  );
}

function NotDetail({ n, terms, ctx }: { n: NotConfirmed; terms: string[]; ctx: Ctx }) {
  const added = ctx.added.has(n.id);
  const pick = (who: CollectorId) => addItems([n.id], { [n.id]: who });
  const chosen = added ? chosenOption(n, ctx.choice) : null;
  return (
    <div className="t1c-d">
      <div className="t1c-d-bar">
        <span className={`t1c-why ${WHY[n.why].cls}`}>{WHY[n.why].text}</span>
        <span className="t1c-d-kicker" title={n.by.map((b) => COLLECTOR_NAME[b]).join(' and ')}>{n.by.length ? `Collector ${n.by.map((b) => SHORT[b]).join(' and ')} · ${n.pair === 'quant' ? 'statistics' : 'feedback'}` : 'Code'}</span>
        <span className="grow" />
        {n.url && <a className="btn xs" href={n.url} target="_blank" rel="noreferrer">Open ↗</a>}
        {!n.options && (n.feedback || n.stat) && (added ? <button type="button" className="btn xs" onClick={() => unaddItems([n.id])}>Take out</button> : <button type="button" className="btn xs primary" onClick={() => addItems([n.id])}><Icon.plus /> Add to evidence</button>)}
      </div>
      {n.feedback ? (
        <FeedbackBody f={n.feedback} terms={terms} />
      ) : n.stat ? (
        <StatBody x={n.stat} terms={terms} />
      ) : n.options ? (
        <div className="t1c-d-title">{n.options[0].subject} · {metricName(n.options[0])}</div>
      ) : (
        <div className="t1c-d-text"><Highlight text={n.text} terms={terms} /></div>
      )}
      <p className="small muted t1c-d-foot">{n.detail}</p>
      {n.options && (
        <div className="t1c-d-sec">
          <div className="t1c-d-label">The values differ: add one?</div>
          <div className="t1c-options">
            {n.options.map((o) => {
              const who = (Object.keys(o.values)[0] ?? 'quantA') as CollectorId;
              const on = !!chosen && chosen.id === o.id;
              return (
                <div key={o.id} className={`t1c-option ${on ? 'on' : ''}`}>
                  <div className="row" style={{ gap: 6 }}>
                    <b>{SHORT[who]}</b>
                    <span className="t1c-stat-v">{valueText(o)}</span>
                    <span className="tiny muted one-line grow">{metricName(o)} · {siteShort(o.sources[0]?.site ?? '')}</span>
                  </div>
                  {o.sources[0] && <div className="quote tiny">“<Highlight text={o.sources[0].quote} terms={terms} />”</div>}
                  {on ? (
                    <button type="button" className="btn xs" onClick={() => unaddItems([n.id])}>Take out</button>
                  ) : (
                    <button type="button" className="btn xs" onClick={() => pick(who)}><Icon.plus /> Add {SHORT[who]}’s value</button>
                  )}
                </div>
              );
            })}
          </div>
        </div>
      )}
    </div>
  );
}

// ───────────────────────── MetaTFT ─────────────────────────

const fmtN = (n: number) => Math.round(n).toLocaleString('en-US');
const ORD = ['1st', '2nd', '3rd', '4th', '5th', '6th', '7th', '8th'];

/** what the MetaTFT tab's numbers are, above its list */
function MetaNote({ rep }: { rep: MetaReport }) {
  return (
    <>
      Code’s numbers from MetaTFT’s counts: {metaScope(rep)}, {fmtN(rep.comps)} comps{rep.versions.length > 1 ? ` (${rep.versions.map((v) => v.version).join(' + ')})` : ''}. What your keywords name is passed on; add any other row.
      {rep.traits.used && rep.traits.days < rep.days ? ` Trait levels: the last ${rep.traits.days} days only (MetaTFT keeps no older trait numbers).` : ''}
      {!rep.traits.used && rep.traits.why ? <span className="warn-text"> {rep.traits.why}</span> : null}
    </>
  );
}

const MetaKindLine = ({ r }: { r: MetaRow }) => <>{r.kind === 'unit' ? `${r.cost}-cost unit` : r.kind === 'trait' ? (r.need ? `trait · ${r.need} units` : 'trait') : 'cost tier · code’s mean'}</>;

const MetaRowItem = memo(function MetaRowItem({ r, terms, inEvidence, added }: { r: MetaRow; terms: string[]; inEvidence: boolean; added: boolean }) {
  return (
    <>
      <div className="t1c-item-top">
        <b className="t1c-stat-s one-line"><Highlight text={r.name} terms={terms} /></b>
        <span className="tiny muted one-line"><MetaKindLine r={r} /></span>
        <span className="grow" />
        <span className="t1c-stat-v" title="Average placement">{r.avg.toFixed(2)}</span>
      </div>
      <div className="t1c-item-top t1c-sub">
        <span className="one-line">top 4 {r.top4}% · win {r.win}% · {r.kind === 'tier' ? `${r.games} units` : `in ${r.pick}% of comps`}</span>
        <span className="grow" />
        {r.few && <span className="t1c-tag" title={`Fewer than ${MIN_GAMES} comps: the numbers move too much to pass on unasked`}>few games</span>}
        {inEvidence ? <span className={`t1c-by ${added ? 'you' : ''}`} title={added ? 'You added it' : `Named by ${r.keywords.join(', ')}: passed on`}>{added ? 'added' : <><Icon.check /> in</>}</span> : null}
      </div>
    </>
  );
});

/** bar height for the largest share (px) and the place label under the bars */
const BAR_H = 62;
const BAR_FOOT = 17;

/** placements 1st–8th as bars; the dashed line is where an even share sits (one comp in eight) */
function Placements({ places }: { places: number[] }) {
  const n = places.reduce((a, b) => a + b, 0) || 1;
  const shares = places.map((p) => p / n);
  const top = Math.max(0.125, ...shares);
  return (
    <div className="t1c-places" role="img" aria-label={`Placements: ${shares.map((x, i) => `${ORD[i]} ${(100 * x).toFixed(1)}%`).join(', ')}`}>
      <span className="t1c-places-even" style={{ bottom: BAR_FOOT + (0.125 / top) * BAR_H }} title="One comp in eight: an even share of each place" />
      {shares.map((x, i) => (
        <div key={i} className={`t1c-place ${i < 4 ? 'top' : ''}`} title={`${ORD[i]}: ${(100 * x).toFixed(1)}% (${fmtN(places[i])} comps)`}>
          <span className="t1c-place-p">{(100 * x).toFixed(0)}%</span>
          <span className="t1c-place-bar" style={{ height: Math.max(2, (x / top) * BAR_H) }} />
          <span className="t1c-place-k">{ORD[i]}</span>
        </div>
      ))}
    </div>
  );
}

/** a row's numbers: the placements, the four numbers, what they rest on */
function MetaNumbers({ r, rep, title }: { r: MetaRow; rep: MetaReport; title?: string }) {
  const tierUnits = r.kind === 'tier' ? rep.rows.filter((u) => u.kind === 'unit' && u.cost === r.cost && !u.few).sort((a, b) => a.avg - b.avg) : [];
  const from = r.kind === 'trait' ? rep.traits.from : rep.from;
  return (
    <div className="t1c-d-sec">
      {title && <div className="t1c-d-label">{title}</div>}
      {r.places && <Placements places={r.places} />}
      <div className="t1c-meta-nums">
        <span><b>{r.avg.toFixed(2)}</b> average placement</span>
        <span><b>{r.top4}%</b> top 4</span>
        <span><b>{r.win}%</b> win rate</span>
        <span><b>{r.pick}%</b> {r.kind === 'tier' ? 'of comps, per unit' : 'of comps'}</span>
      </div>
      <p className="tiny muted t1c-d-foot">
        {r.kind === 'tier'
          ? `Mean of the ${r.games} ${r.cost}-cost units with ${MIN_GAMES}+ comps, worked out by code.`
          : `${fmtN(r.games)} of ${fmtN(r.of)} comps · ${metaScope(rep, from)}${r.kind === 'trait' && rep.traits.days < rep.days ? ` (the last ${rep.traits.days} days: MetaTFT keeps no older trait numbers)` : ''}.`}
        {r.ids && r.ids.length > 1 ? ` Its forms are counted together (${r.ids.join(', ')}).` : ''}
        {rep.updated ? ` MetaTFT updated these at ${new Date(rep.updated).toISOString().slice(11, 16)} UTC on ${shortDate(rep.updated.slice(0, 10))}.` : ''}
      </p>
      {tierUnits.length > 0 && (
        <div className="t1c-tier">
          {tierUnits.map((u) => (
            <span key={u.id} className={u.keywords.length ? 'kw' : ''} title={`${u.name}: average placement ${u.avg.toFixed(2)}, in ${u.pick}% of comps`}>
              {u.name} <b>{u.avg.toFixed(2)}</b>
            </span>
          ))}
        </div>
      )}
    </div>
  );
}

function MetaDetail({ r, terms, ctx }: { r: MetaRow; terms: string[]; ctx: Ctx }) {
  const rep = ctx.c.metatft!;
  const inEvidence = ctx.metaIn.has(r.id);
  const added = ctx.added.has(metaAddId(r.id));
  return (
    <div className="t1c-d">
      <div className="t1c-d-bar">
        <span className="t1c-d-kicker">MetaTFT · <MetaKindLine r={r} /></span>
        <span className="grow" />
        {r.kind !== 'tier' && <a className="btn xs" href={metaPage(r)} target="_blank" rel="noreferrer">Open ↗</a>}
        {inEvidence ? (
          <button type="button" className="btn xs" onClick={() => takeOutMetaRows([r.id])} title="Leave its numbers out of what the analysis agents read">Take out</button>
        ) : (
          <button type="button" className="btn xs primary" onClick={() => addMetaRows([r.id])} title="Pass its four numbers on to the analysis agents"><Icon.plus /> Add to evidence</button>
        )}
      </div>
      <div className="t1c-big">
        <span className="t1c-big-v">{r.avg.toFixed(2)}</span>
        <span className="t1c-big-m">
          <b><Highlight text={r.name} terms={terms} /></b>
          <span>average placement · {rep.rankLabel} · patch {rep.patch}</span>
        </span>
      </div>
      <MetaNumbers r={r} rep={rep} />
      <p className="tiny muted t1c-d-foot">
        {inEvidence
          ? added
            ? 'You added it: its numbers are passed on.'
            : `Named by ${r.keywords.map((k) => `“${k}”`).join(', ')}: its numbers are passed on.`
          : r.few
            ? `In fewer than ${MIN_GAMES} comps, so not passed on unless you add it.`
            : r.keywords.length && metaDefault(r)
              ? 'You took its numbers out (Removed lists them).'
              : 'No keyword names it: add it to pass its numbers on.'}
      </p>
    </div>
  );
}
