/*
 * Task 1 · step 1, Collect evidence. One page, top to bottom:
 *   settings   patch, dates and keywords in view; where to look and the agents' models in two sheets. After a run
 *              they fold into one line (Settings opens them again).
 *   progress   one strip: the crawler, MetaTFT, the two Quantitative and two Qualitative Collectors, what each pair
 *              confirmed so far; Details opens what was searched, read and checked.
 *   evidence   what goes to the analysis agents, uploads and samples, and Send to agents (CollectTray.tsx).
 *   results    the evidence as it comes (src/ui/task1/CollectResults.tsx): a list and the selected item beside it.
 */
import { useEffect, useState, type CSSProperties } from 'react';
import { chosenMetaRows, META_METRICS, META_RANKS, MIN_GAMES } from '../../agents/collect/metatft';
import { PATCH_CALENDAR, windowLabel, windowOf, type CollectWindow } from '../../agents/collect/patch';
import { costHint, COLLECT_REASONING, MODES, SUGGESTED_MODELS } from '../../agents/collect/settings';
import { COLLECTOR_NAME, SHORT, type AgentSetting, type CollectorId, type CollectSettings, type MetaRanks, type Pair } from '../../agents/collect/types';
import type { ReasoningEffort } from '../../negotiation/llm';
import { useProject, type CollectionView } from '../../store/project';
import { AGENT_COLORS, Icon, Robot } from '../common';
import { Sheet } from '../editing';
import { CATALOG, checkCollectLive, checkDates, choosePatch, downloadRecord, hasRecord, loadModels, runCollect, setSettings, stopCollect, useCollect, type Progress, type Who } from './collection';
import { ChipInput, CRAWLER_COLOR, duration, METATFT_COLOR, PAIR_COLOR, plural, Popover, REFEREE_COLOR, secs, shortDate, useTick } from './collectUi';
import { Results } from './CollectResults';
import { EvidenceTray } from './CollectTray';

export function Collect() {
  const c = useProject((p) => p.collection);
  const st = useCollect();
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (!st.live.checked) void checkCollectLive();
  }, [st.live.checked]);
  const showSetup = editing || !c;
  return (
    <div className="t1c">
      {showSetup ? <SetupCard onHide={c ? () => setEditing(false) : undefined} onCollect={() => setEditing(false)} /> : <SetupLine c={c} onEdit={() => setEditing(true)} />}
      {c && <RunStrip c={c} />}
      {!c && st.status === 'error' && <div className="banner bad"><Icon.warn /> <span>{st.error}</span></div>}
      <EvidenceTray />
      {c ? <Results c={c} /> : <EmptyResults />}
    </div>
  );
}

// ───────────────────────── settings ─────────────────────────

function windowOrError(start: string, end: string, skip: number): { w: CollectWindow | null; error: string | null } {
  try {
    return { w: windowOf(start, end, skip), error: null };
  } catch (e) {
    return { w: null, error: (e as Error).message };
  }
}

/** why the run cannot start with these settings ('' = it can) */
function whyNot(cs: CollectSettings): string {
  if (cs.mode === 'crawler' && !cs.subreddits.length) return 'Add a subreddit for the crawler (Look in → Change).';
  if (cs.mode === 'agents' && !cs.searches) return 'Agents only needs at least one web search per agent (Look in → Change).';
  if (cs.mode === 'crawler+agents' && !cs.subreddits.length && !cs.searches) return 'Add a subreddit or allow web searches: the agents would have nothing to read.';
  if (!cs.keywords.length) return 'Add at least one keyword.';
  return '';
}

const modelName = (m: string) => m.split('/').pop() ?? m;

function whereLine(cs: CollectSettings): string {
  const subs = cs.subreddits.map((x) => `r/${x}`).join(', ');
  const web = cs.mode === 'crawler' || !cs.searches ? '' : cs.sitesOnly && cs.sites.length ? `web: ${cs.sites.slice(0, 3).join(', ')}${cs.sites.length > 3 ? ` +${cs.sites.length - 3}` : ''} only` : 'the whole web';
  const meta = cs.metatft ? `MetaTFT (${META_RANKS[cs.metaRanks].label})` : '';
  if (cs.mode === 'agents') return cs.searches ? [`${subs ? `${subs} through the agents’ searches` : 'no subreddit'}`, web, meta].filter(Boolean).join(' · ') + ' (no crawler)' : ['nothing yet: allow searches', meta].filter(Boolean).join(' · ');
  return [subs || 'no subreddit', meta, web].filter(Boolean).join(' · ');
}

function agentsLine(cs: CollectSettings): string {
  const mode = MODES.find((m) => m.id === cs.mode)?.label ?? cs.mode;
  if (cs.mode === 'crawler') return `${mode} · no model, no cost`;
  const a = [...new Set([cs.agents.quantA.model, cs.agents.qualA.model])].map(modelName);
  const b = [...new Set([cs.agents.quantB.model, cs.agents.qualB.model])].map(modelName);
  return `${mode} · A ${a.join(' / ')} · B ${b.join(' / ')} · Referee ${cs.refereeOn ? modelName(cs.referee.model) : 'off'} · ${plural(cs.searches, 'web search', 'web searches')} each`;
}

function SetupCard({ onHide, onCollect }: { onHide?: () => void; onCollect: () => void }) {
  const cs = useProject((p) => p.collectSettings);
  const st = useCollect();
  const [patch, setPatch] = useState(cs.patch);
  const [sheet, setSheet] = useState<null | 'where' | 'agents'>(null);
  useEffect(() => setPatch(cs.patch), [cs.patch]);
  useEffect(() => {
    void loadModels();
  }, []);
  const { w, error } = windowOrError(cs.start, cs.end, cs.skipDays);
  const running = st.status === 'running';
  const why = whyNot(cs);
  const canRun = !running && !!w && !why && (cs.mode === 'crawler' || !!st.live.agents);
  const commit = () => {
    if (patch.trim() && patch.trim() !== cs.patch) void choosePatch(patch.trim());
  };
  const howDates = cs.datesHow === 'reddit' ? 'checked on Reddit' : cs.datesHow === 'calendar' ? 'from the patch calendar' : cs.datesHow === 'estimate' ? 'estimated — check them' : 'set by you';
  const hint = why ? (
    <span className="warn-text">{why}</span>
  ) : !st.live.checked ? (
    'Checking where the agents can run…'
  ) : cs.mode === 'crawler' ? (
    <>Free, no key · {st.live.server ? 'runs on the dev server (saved under runs/collect)' : 'runs in this browser'}</>
  ) : st.live.agents ? (
    <>{costHint(cs)} · {st.live.agents === 'server' ? 'the dev server’s key' : 'your key, in this browser'}</>
  ) : (
    <span className="bad-text">{st.live.reason}</span>
  );
  return (
    <section className="card t1c-setup">
      <div className="t1c-setup-head">
        <span className="t1c-ico"><Icon.globe /></span>
        <h3 className="grow">Collect evidence from Reddit and the web</h3>
        <span className="chip good" title="Real Reddit posts and comments from the Arctic Shift archive, MetaTFT’s counts of real ranked games, and real pages found by web search">Real data</span>
        {onHide && (
          <button type="button" className="btn xs ghost" onClick={onHide}>
            <Icon.up /> Hide
          </button>
        )}
      </div>

      <div className="t1c-setup-grid">
        <span className="t1c-k">Patch</span>
        <div className="t1c-v t1c-patchrow">
          <input className="input t1c-patch-in" list="bb-patches" value={patch} onChange={(e) => setPatch(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && commit()} aria-label="Patch" />
          <datalist id="bb-patches">{PATCH_CALENDAR.map((p) => <option key={p.patch} value={p.patch}>{`live ${p.live}`}</option>)}</datalist>
          <DatesPopover cs={cs} w={w} error={error} />
          <span className="tiny muted">dates {howDates}</span>
        </div>

        <span className="t1c-k">Keywords</span>
        <div className="t1c-v">
          <ChipInput label="Add a keyword" values={cs.keywords} onChange={(keywords) => setSettings({ keywords })} placeholder="A unit, trait, comp… then Enter" listId="bb-keywords" />
          <datalist id="bb-keywords">{CATALOG.map((e) => <option key={e.id} value={e.name}>{e.kind}</option>)}</datalist>
        </div>

        <span className="t1c-k">Look in</span>
        <div className="t1c-v t1c-sum">
          <span className="grow one-line" title={whereLine(cs)}>{whereLine(cs)}</span>
          <button type="button" className="btn xs" onClick={() => setSheet('where')}><Icon.pencil /> Change</button>
        </div>

        <span className="t1c-k">Agents</span>
        <div className="t1c-v t1c-sum">
          <span className="grow one-line" title={agentsLine(cs)}>{agentsLine(cs)}</span>
          <button type="button" className="btn xs" onClick={() => setSheet('agents')}><Icon.pencil /> Change</button>
        </div>
      </div>

      <div className="t1c-setup-foot">
        <span className="tiny muted grow">{hint}</span>
        {running ? (
          <button type="button" className="btn" onClick={() => stopCollect()}><Icon.pause /> Stop</button>
        ) : (
          <button
            type="button"
            className="btn primary"
            disabled={!canRun}
            onClick={() => {
              onCollect();
              void runCollect();
            }}
          >
            <Icon.play /> {cs.mode === 'crawler' ? 'Crawl Reddit' : 'Collect evidence'}
          </button>
        )}
      </div>
      {sheet === 'where' && <WhereSheet onClose={() => setSheet(null)} />}
      {sheet === 'agents' && <AgentsSheet onClose={() => setSheet(null)} />}
    </section>
  );
}

function DatesPopover({ cs, w, error }: { cs: CollectSettings; w: CollectWindow | null; error: string | null }) {
  const st = useCollect();
  return (
    <Popover
      label="Patch dates"
      width={330}
      button={(open, toggle) => (
        <button type="button" className={`t1c-window ${error ? 'bad' : ''} ${open ? 'open' : ''}`} onClick={toggle} title="The days the collection reads: change them, or check them on Reddit">
          <Icon.flag />
          {w ? (
            <span>
              <b>{windowLabel(w)}</b> · {plural(w.days, 'day')}
              {w.ongoing ? ', still live' : ''}
            </span>
          ) : (
            <span>{error}</span>
          )}
          {st.dates.checking ? <span className="spinner xs" /> : <Icon.down />}
        </button>
      )}
    >
      {() => (
        <div className="t1c-dates">
          <label className="field">
            Went live
            <input className="input" type="date" value={cs.start} onChange={(e) => setSettings({ start: e.target.value, datesHow: 'designer' })} />
          </label>
          <label className="field">
            Next patch
            <input className="input" type="date" value={cs.end} onChange={(e) => setSettings({ end: e.target.value, datesHow: 'designer' })} />
          </label>
          <label className="field t1c-skip">
            Skip the first
            <span className="row" style={{ gap: 6 }}>
              <input className="input num" type="number" min={0} max={14} value={cs.skipDays} onChange={(e) => setSettings({ skipDays: Number(e.target.value) })} />
              <span className="small muted">days</span>
            </span>
          </label>
          <p className="tiny muted">Players need a few days with a patch before their opinions and the statistics mean much, so the first days are skipped.</p>
          <div className="row" style={{ gap: 8 }}>
            <button type="button" className="btn xs" onClick={() => void checkDates()} disabled={st.dates.checking} title="Find the days Riot's patch notes were posted on r/CompetitiveTFT (a patch goes live the next day)">
              {st.dates.checking ? <span className="spinner xs" /> : <Icon.reset />} Check on Reddit
            </button>
            {st.dates.result?.note && cs.datesHow === 'reddit' && <span className="tiny muted">{st.dates.result.note}</span>}
          </div>
          {st.dates.error && <p className="tiny muted">{st.dates.error}</p>}
        </div>
      )}
    </Popover>
  );
}

function WhereSheet({ onClose }: { onClose: () => void }) {
  const cs = useProject((p) => p.collectSettings);
  return (
    <Sheet title="Where to look" subtitle="The crawler reads Reddit; each agent can also search the web" icon={<Icon.globe />} color={CRAWLER_COLOR} onClose={onClose}>
      <div className="sec t1c-sheet">
        <div className="t1c-sheet-row">
          <div className="t1c-sheet-k">Reddit</div>
          <div>
            <ChipInput label="Add a subreddit" values={cs.subreddits} onChange={(subreddits) => setSettings({ subreddits })} placeholder="CompetitiveTFT" prefix="r/" clean={(x) => x.trim().replace(/^\/?r\//i, '')} />
            <p className="tiny muted">The crawler reads them through the Reddit archive (Arctic Shift): every post of the patch window, the ones naming a keyword, then their comment threads. Free, no key.</p>
          </div>
        </div>
        <div className="t1c-sheet-row">
          <div className="t1c-sheet-k">MetaTFT</div>
          <div>
            <div className="row" style={{ gap: 10, flexWrap: 'wrap' }}>
              <label className="row small" style={{ gap: 8, cursor: 'pointer' }}>
                <span className="switch">
                  <input type="checkbox" checked={cs.metatft} onChange={(e) => setSettings({ metatft: e.target.checked })} />
                  <span />
                </span>
                Read MetaTFT’s statistics for the patch
              </label>
              <select className="select" style={{ width: 'auto' }} value={cs.metaRanks} disabled={!cs.metatft} onChange={(e) => setSettings({ metaRanks: e.target.value as MetaRanks })} aria-label="Ranks MetaTFT counts">
                {(Object.keys(META_RANKS) as MetaRanks[]).map((k) => <option key={k} value={k}>{META_RANKS[k].short} ranked games</option>)}
              </select>
            </div>
            <p className="tiny muted">Code reads MetaTFT’s own data (with MetaTFT’s permission): where every unit and trait finished in the patch’s ranked games, from the first counted day — average placement, top 4, win rate and share of comps, exact numbers, free, no key. The units and traits your keywords name are passed on; any other can be added from the MetaTFT tab. MetaTFT keeps the current and the previous patch only, and trait numbers for about a week.</p>
          </div>
        </div>
        <div className="t1c-sheet-row">
          <div className="t1c-sheet-k">Web searches</div>
          <div>
            <div className="row" style={{ gap: 8 }}>
              <select className="select" style={{ width: 'auto' }} value={cs.searches} onChange={(e) => setSettings({ searches: Number(e.target.value) })} aria-label="Web searches per agent">
                {[0, 1, 2, 3, 4, 5].map((n) => <option key={n} value={n}>{n === 0 ? 'none' : plural(n, 'search', 'searches')}</option>)}
              </select>
              <span className="small muted">per agent</span>
            </div>
            <p className="tiny muted">Each agent plans its own queries. A Reddit query is matched by code against every post of the patch’s days in the subreddits above (the web search engine returns no Reddit pages), and the comments of the best matches are read — free. Other queries go to the web through OpenRouter and Exa (≈ $0.007 a search), which returns each page’s text so code can check every quote.</p>
          </div>
        </div>
        <div className="t1c-sheet-row">
          <div className="t1c-sheet-k">Websites</div>
          <div>
            <label className="row small" style={{ gap: 8, marginBottom: 6, cursor: 'pointer' }}>
              <span className="switch">
                <input type="checkbox" checked={cs.sitesOnly} onChange={(e) => setSettings({ sitesOnly: e.target.checked })} />
                <span />
              </span>
              Only search these websites
            </label>
            <div className={cs.sitesOnly ? '' : 't1c-dim'}>
              <ChipInput label="Add a website" values={cs.sites} onChange={(sites) => setSettings({ sites })} placeholder="metatft.com" clean={(x) => x.trim().toLowerCase().replace(/^https?:\/\//, '').replace(/^www\./, '').replace(/\/.*$/, '')} />
            </div>
            <p className="tiny muted">{cs.sitesOnly ? 'The agents’ web searches stay on these websites.' : 'Off: the agents search the whole web, Reddit first for player feedback.'}</p>
          </div>
        </div>
      </div>
    </Sheet>
  );
}

function ModelPicker({ id, label, a, onChange, color }: { id: string; label: string; a: AgentSetting; onChange: (p: Partial<AgentSetting>) => void; color: string }) {
  const st = useCollect();
  const known = !st.models || st.models.some((m) => m.id === a.model);
  const m = st.models?.find((x) => x.id === a.model);
  return (
    <div className="t1c-agent" style={{ '--ac': color } as CSSProperties}>
      <Robot size={24} color={color} label={label} />
      <span className="small bold">{label}</span>
      <span className="col" style={{ gap: 1, minWidth: 0 }}>
        <input className={`input t1c-model ${known ? '' : 'warn'}`} list="bb-models" value={a.model} onChange={(e) => onChange({ model: e.target.value.trim() })} aria-label={`${label} model`} />
        <span className="tiny muted one-line">{!known ? 'Not in OpenRouter’s list of models with structured answers' : m && m.input != null ? `$${m.input} / $${m.output} per million tokens` : ''}</span>
      </span>
      <select className="select" value={a.reasoning} onChange={(e) => onChange({ reasoning: e.target.value as ReasoningEffort })} aria-label={`${label} reasoning`} title="Reasoning effort" data-id={id}>
        {COLLECT_REASONING.map((r) => <option key={r} value={r}>reasoning {r}</option>)}
      </select>
    </div>
  );
}

function AgentsSheet({ onClose }: { onClose: () => void }) {
  const cs = useProject((p) => p.collectSettings);
  const st = useCollect();
  const setAgent = (id: CollectorId, p: Partial<AgentSetting>) => setSettings({ agents: { ...cs.agents, [id]: { ...cs.agents[id], ...p } } });
  return (
    <Sheet title="Agents & models" subtitle="Two collectors per pair work alone; code keeps only what both find" icon={<Icon.users />} color={AGENT_COLORS.synth} onClose={onClose} wide>
      <div className="sec t1c-sheet">
        <div className="t1c-sheet-row">
          <div className="t1c-sheet-k">How</div>
          <div>
            <div className="seg">
              {MODES.map((m) => (
                <button key={m.id} type="button" className={cs.mode === m.id ? 'on' : ''} onClick={() => setSettings({ mode: m.id })}>
                  {m.label}
                </button>
              ))}
            </div>
            <p className="tiny muted">{MODES.find((m) => m.id === cs.mode)?.text}</p>
          </div>
        </div>
        {cs.mode !== 'crawler' && (
          <>
            <div className="t1c-sheet-row">
              <div className="t1c-sheet-k">Collectors</div>
              <div className="col" style={{ gap: 6 }}>
                {(['quantA', 'quantB', 'qualA', 'qualB'] as CollectorId[]).map((id) => (
                  <ModelPicker key={id} id={id} label={COLLECTOR_NAME[id]} a={cs.agents[id]} onChange={(p) => setAgent(id, p)} color={PAIR_COLOR[id.startsWith('quant') ? 'quant' : 'qual']} />
                ))}
                <p className="tiny muted">Two different model families make their mistakes less alike, so what both report is more likely to be real.</p>
              </div>
            </div>
            <div className="t1c-sheet-row">
              <div className="t1c-sheet-k">Referee</div>
              <div className="col" style={{ gap: 6 }}>
                <label className="row small" style={{ gap: 8, cursor: 'pointer' }}>
                  <span className="switch">
                    <input type="checkbox" checked={cs.refereeOn} onChange={(e) => setSettings({ refereeOn: e.target.checked })} />
                    <span />
                  </span>
                  A third agent decides when the two collectors name the same statistic differently
                </label>
                {cs.refereeOn && <ModelPicker id="referee" label="Referee" a={cs.referee} onChange={(p) => setSettings({ referee: { ...cs.referee, ...p } })} color={REFEREE_COLOR} />}
                <p className="tiny muted">Code matches what it can first (the same row of the same page counts as one statistic, whatever each collector called it). The Referee sees only the pairs left over, in one call at the end, and can only join values that already agree.</p>
              </div>
            </div>
          </>
        )}
        <datalist id="bb-models">
          {SUGGESTED_MODELS.map((m) => <option key={`s-${m.id}`} value={m.id}>{`★ ${m.label} · ${m.note}`}</option>)}
          {(st.models ?? []).filter((m) => !SUGGESTED_MODELS.some((x) => x.id === m.id)).map((m) => <option key={m.id} value={m.id}>{`${m.name}${m.input != null ? ` · $${m.input} / $${m.output}` : ''}`}</option>)}
        </datalist>
        {st.modelsError && <p className="tiny muted">{st.modelsError}</p>}
      </div>
    </Sheet>
  );
}

/** the settings in one line, after a collection */
function SetupLine({ c, onEdit }: { c: CollectionView; onEdit: () => void }) {
  const cs = useProject((p) => p.collectSettings);
  const st = useCollect();
  const running = st.status === 'running';
  const s = running ? cs : c.settings;
  const { w } = windowOrError(cs.start, cs.end, cs.skipDays);
  const changed = !running && JSON.stringify({ ...cs, datesHow: 0 }) !== JSON.stringify({ ...c.settings, datesHow: 0 });
  const canRun = !running && !!w && !whyNot(cs) && (cs.mode === 'crawler' || !!st.live.agents);
  return (
    <section className="card t1c-line">
      <span className="t1c-ico"><Icon.globe /></span>
      <b className="t1c-line-patch">Patch {s.patch}</b>
      <span className="muted small">{windowLabel(c.window)}</span>
      <span className="t1c-line-kws">
        {s.keywords.slice(0, 4).map((k) => <span key={k} className="chip">{k}</span>)}
        {s.keywords.length > 4 && <span className="tiny muted">+{s.keywords.length - 4}</span>}
      </span>
      <span className="small muted one-line grow" title={`${whereLine(s)} · ${agentsLine(s)}`}>{whereLine(s)} · {MODES.find((m) => m.id === s.mode)?.label}</span>
      {changed && <span className="chip warn" title="The settings were changed since this collection: Collect again uses the new ones">changed</span>}
      <button type="button" className="btn sm ghost" onClick={onEdit}><Icon.pencil /> Settings</button>
      {running ? (
        <button type="button" className="btn sm" onClick={() => stopCollect()}><Icon.pause /> Stop</button>
      ) : (
        <button type="button" className="btn sm primary" disabled={!canRun} onClick={() => void runCollect()} title={whyNot(cs) || (!st.live.agents && cs.mode !== 'crawler' ? st.live.reason : 'Start a new collection with these settings (this one is replaced)')}>
          <Icon.reset /> Collect again
        </button>
      )}
    </section>
  );
}

// ───────────────────────── progress ─────────────────────────

const BUSY = new Set(['start', 'working', 'searching', 'thinking', 'checking', 'sent_back', 'waiting']);

function Pill({ label, color, busy, done, failed, text, title }: { label: string; color: string; busy: boolean; done: boolean; failed?: boolean; text: string; title?: string }) {
  return (
    <span className={`t1c-pill ${busy ? 'busy' : ''} ${failed ? 'failed' : done ? 'done' : ''}`} style={{ '--ac': color } as CSSProperties} title={title}>
      {busy ? <span className="spinner xs" /> : failed ? <Icon.warn /> : done ? <Icon.check /> : <span className="t1c-pill-dot" />}
      <b>{label}</b>
      <span>{text}</span>
    </span>
  );
}

function RunStrip({ c }: { c: CollectionView }) {
  const st = useCollect();
  const running = st.status === 'running' && c.state === 'running';
  const [details, setDetails] = useState(false);
  useTick(running);
  const pr = st.progress;
  const cs = c.settings;
  const crawlerOn = cs.mode !== 'agents';
  const agentsOn = cs.mode !== 'crawler';
  const elapsed = running && st.startedAt ? Math.round((Date.now() - st.startedAt) / 1000) : secs(c.startedAt, c.finishedAt);
  const agentPill = (id: CollectorId) => {
    const p = pr[id];
    const a = c.agents[id];
    const busy = running && BUSY.has(p.state);
    const finds = a?.finds ?? p.finds ?? 0;
    const failed = !!a?.failed || p.state === 'failed';
    const text = failed ? 'failed' : running && p.state === 'idle' ? '…' : String(finds);
    const title = `${COLLECTOR_NAME[id]} · ${a?.agent.model ?? p.model ?? cs.agents[id].model}\n${plural(finds, 'find')} that passed code’s checks\n${a?.failed ?? (p.text || (a ? `Read ${a.read.crawler + a.read.web} items in ${plural(a.chunks, 'part')}` : 'Waiting'))}`;
    return <Pill key={id} label={SHORT[id]} color={PAIR_COLOR[id.startsWith('quant') ? 'quant' : 'qual']} busy={busy} done={!running || p.state === 'done'} failed={failed} text={text} title={title} />;
  };
  const latest = (Object.entries(pr) as [Who, Progress][]).filter(([, p]) => p.at && p.text).sort((a, b) => (b[1].at ?? 0) - (a[1].at ?? 0))[0];
  const whoName = (w: Who) => (w === 'crawler' ? 'Crawler' : w === 'metatft' ? 'MetaTFT' : w === 'referee' ? 'Referee' : w === 'code' ? 'Code' : w === 'quant' || w === 'qual' ? 'Cross-check' : COLLECTOR_NAME[w as CollectorId]);
  const meta = c.metatft;
  const metaShown = !!meta || (running && cs.metatft);
  const metaPassed = meta ? chosenMetaRows(meta, new Set()).length * META_METRICS.length : 0;
  const metaText = meta ? (meta.failed ? 'no data' : String(metaPassed)) : '…';
  const metaTitle = meta
    ? meta.failed ?? `${plural(metaPassed, 'statistic')} passed on: the units and traits your keywords name\n${meta.rows.filter((r) => r.kind === 'unit').length} units${meta.traits.used ? `, ${meta.rows.filter((r) => r.kind === 'trait').length} trait levels` : ' (no trait levels: MetaTFT no longer has them)'} · ${meta.comps.toLocaleString('en-US')} ranked ${meta.rankLabel} comps`
    : pr.metatft.text || 'Reads MetaTFT’s numbers for the patch';
  const refereeShown = agentsOn && (c.referee || (running && pr.referee.state !== 'idle'));
  const crawlCount = Math.max(c.crawl?.items ?? 0, c.crawlItems.length);
  const crawlFailed = !!c.crawl?.failures.length && !crawlCount;
  return (
    <section className={`card t1c-strip ${running ? 'running' : ''}`}>
      <div className="t1c-strip-row">
        {(crawlerOn || metaShown) && (
          <div className="t1c-seg">
            {crawlerOn && <Pill label="Crawler" color={CRAWLER_COLOR} busy={running && BUSY.has(pr.crawler.state)} done={!running || pr.crawler.state === 'done'} failed={crawlFailed} text={String(crawlCount)} title={`${plural(crawlCount, 'post and comment', 'posts and comments')} found\n${pr.crawler.text || (c.crawl ? c.crawl.subreddits.map((x) => `r/${x.name}: ${x.posts} posts, ${x.matched} name a keyword`).join(' · ') : '')}`} />}
            {metaShown && <Pill label="MetaTFT" color={METATFT_COLOR} busy={running && !meta && BUSY.has(pr.metatft.state)} done={!!meta && !meta.failed} failed={!!meta?.failed} text={metaText} title={metaTitle} />}
          </div>
        )}
        {agentsOn &&
          (['quant', 'qual'] as Pair[]).map((pair) => {
            const r = c.pairs[pair];
            const n = r?.confirmed ?? 0;
            return (
              <div key={pair} className="t1c-seg">
                <span className="t1c-seg-k" style={{ color: PAIR_COLOR[pair] }}>{pair === 'quant' ? 'Statistics' : 'Feedback'}</span>
                {agentPill(`${pair}A` as CollectorId)}
                {agentPill(`${pair}B` as CollectorId)}
                <span className="t1c-arrow"><Icon.arrow /></span>
                <span className={`t1c-out ${n ? 'ok' : ''}`} title={r ? `${r.oneAgent} found by one collector only${r.conflicts ? ` · ${plural(r.conflicts, 'value')} differ` : ''}${r.leftOut ? ` · ${r.leftOut} left out by code` : ''}` : 'Both collectors’ finds are compared after every part they read'}>
                  <b>{n}</b> both found
                </span>
                {pair === 'quant' && refereeShown && (
                  <Pill label="Referee" color={REFEREE_COLOR} busy={running && BUSY.has(pr.referee.state)} done={!!c.referee || pr.referee.state === 'done'} failed={!!c.referee?.failed} text={c.referee ? (c.referee.candidates ? String(c.referee.matched) : 'not needed') : pr.referee.state === 'idle' ? 'at the end' : '…'} title={c.referee ? (c.referee.candidates ? `${c.referee.matched} of ${plural(c.referee.candidates, 'pair')} code could not match judged the same${c.referee.note ? `\n${c.referee.note}` : ''}` : c.referee.note) : pr.referee.text || 'Runs at the end, on the statistics code could not match'} />
                )}
              </div>
            );
          })}
        <span className="t1c-strip-meta">
          <span className="tiny muted">
            {duration(elapsed)}
            {!running && c.usage.cost ? ` · $${c.usage.cost.toFixed(3)}` : ''}
            {!running && c.origin === 'test' ? ' · test collectors' : ''}
          </span>
          {!running && (c.crawl || c.metatft || Object.keys(c.agents).length > 0) && (
            <button type="button" className="btn xs" onClick={() => setDetails(true)}>Details</button>
          )}
        </span>
      </div>
      {running && latest && (
        <div className="t1c-strip-now tiny one-line">
          <b>{whoName(latest[0])}</b> {latest[1].text}
        </div>
      )}
      {!running && c.state === 'stopped' && <div className="t1c-strip-note warn">Stopped before the end: the results show what was found until then.</div>}
      {!running && (c.state === 'failed' || st.status === 'error') && <div className="t1c-strip-note bad"><Icon.warn /> {st.error ?? 'The collection failed before the end'}{c.state === 'failed' ? ' · the results show what was found until then.' : ''}</div>}
      {details && <DetailsSheet c={c} onClose={() => setDetails(false)} />}
    </section>
  );
}

function DetailsSheet({ c, onClose }: { c: CollectionView; onClose: () => void }) {
  const label: Record<string, string> = { sent_back: 'Sent back', fixed: 'Fixed', left_out: 'Left out', open: 'Failed', note: 'Note' };
  const ids = (Object.keys(c.agents) as CollectorId[]).filter((id) => c.agents[id]);
  return (
    <Sheet title="What ran" subtitle={`Patch ${c.settings.patch} · ${windowLabel(c.window)} · ${duration(secs(c.startedAt, c.finishedAt))}${c.usage.calls ? ` · ${plural(c.usage.calls, 'model call')}` : ''}${c.usage.cost ? ` · $${c.usage.cost.toFixed(4)}` : ''} · ${plural(c.usage.archiveRequests, 'archive request')}`} icon={<Icon.memory />} color={AGENT_COLORS.synth} onClose={onClose} readOnly wide>
      <div className="sec t1c-details">
        {c.crawl && (
          <div>
            <div className="t1-sec" style={{ marginTop: 0 }}>Reddit crawler</div>
            <ul className="t1-checks" style={{ padding: 0 }}>
              {c.crawl.subreddits.map((x) => (
                <li key={x.name}>
                  <span className="k">r/{x.name}</span>
                  {x.failed ? x.failed : `${x.posts} posts in the window (${plural(x.pages, 'page')}), ${x.matched} name a keyword · ${plural(x.threads, 'comment thread')} read, ${plural(x.comments, 'comment')} kept`}
                </li>
              ))}
              <li className="note"><span className="k">Read</span>The agents read the first {Math.min(200, c.crawl.items)} of the crawler’s {plural(c.crawl.items, 'item')} (the most relevant posts first, then their comments).</li>
              {c.crawl.cut > 0 && <li className="note"><span className="k">Limit</span>{plural(c.crawl.cut, 'more item')} beyond the crawler’s limit were left out.</li>}
              {c.crawl.midPatch.map((m) => <li key={m.date + m.title} className="note"><span className="k">Mid-patch</span>{shortDate(m.date)}: {m.title}</li>)}
              {c.crawl.failures.map((f) => <li key={f} className="open"><span className="k">Problem</span>{f}</li>)}
            </ul>
          </div>
        )}
        {c.metatft && <MetaDetails c={c} />}
        {ids.map((id) => {
          const a = c.agents[id]!;
          return (
            <div key={id}>
              <div className="t1-sec">{COLLECTOR_NAME[id]} · {a.agent.model}{a.agent.reasoning ? ` · reasoning ${a.agent.reasoning}` : ''}</div>
              <p className="small muted" style={{ margin: '0 0 6px' }}>
                Read {plural(a.read.crawler, 'crawler item')}{a.read.web ? ` and ${plural(a.read.web, 'item')} its searches found` : ''} in {plural(a.chunks, 'part')} · {a.finds} passed code’s checks{a.failed ? ` · ${a.failed}` : ''}
              </p>
              {a.searches.length > 0 && (
                <ul className="t1c-searches">
                  {a.searches.map((q, k) => (
                    <li key={k}>
                      {q.via === 'archive' && <span className="chip orange" style={{ marginRight: 6 }} title="Matched by code against the patch’s posts in the Reddit archive">Reddit</span>}
                      <span className="t1c-q">“{q.query}”</span>
                      {q.error ? (
                        <span className="chip bad">{q.error}{q.retried ? ' — tried twice' : ''}</span>
                      ) : q.via === 'archive' ? (
                        <span className="tiny muted">
                          {' · '}
                          {q.hits.length ? `${plural(q.hits.length, 'post')}${q.comments ? ` and ${plural(q.comments, 'comment')}` : ''}` : 'no post of the patch’s days matches'}
                          {q.retried ? ' (second try: the archive was busy)' : ''}
                          {q.missed?.length ? ` · ${q.missed.map((x) => `r/${x}`).join(', ')} did not answer` : ''}
                        </span>
                      ) : (
                        <span className="tiny muted"> · {q.hits.length ? `${q.hits.filter((h) => h.kept).length} of ${plural(q.hits.length, 'result')} readable for the agent` : 'no results'}</span>
                      )}
                      {q.hits.length > 0 && (
                        <div className="t1c-hits">
                          {q.hits.map((h) => (
                            <a key={h.url} href={h.url} target="_blank" rel="noreferrer" className={`t1c-hit ${h.kept ? 'kept' : ''}`} title={h.why ?? `${h.title} — readable for the agent`}>
                              {h.site}
                              {!h.kept && h.why ? <span className="tiny"> — {h.why}</span> : null}
                            </a>
                          ))}
                        </div>
                      )}
                    </li>
                  ))}
                </ul>
              )}
              {a.note && <p className="t1-note" style={{ marginTop: 4, whiteSpace: 'pre-line' }}><Icon.info /> {a.note}</p>}
              {a.checks.length > 0 && (
                <ul className="t1-checks" style={{ padding: '6px 0 0' }}>
                  {a.checks.slice(0, 14).map((x, i) => <li key={i} className={x.kind}><span className="k">{label[x.kind]}</span>{x.text}</li>)}
                  {a.checks.length > 14 && <li className="note"><span className="k">…</span>{a.checks.length - 14} more</li>}
                </ul>
              )}
            </div>
          );
        })}
        {c.referee && (
          <div>
            <div className="t1-sec">Referee · {c.referee.agent.model}</div>
            <p className="small muted" style={{ margin: 0 }}>{c.referee.failed ? c.referee.failed : c.referee.candidates ? `${c.referee.matched} of ${plural(c.referee.candidates, 'pair')} code could not match judged to be the same statistic.` : c.referee.note}</p>
            {c.referee.candidates > 0 && c.referee.note && <p className="t1-note" style={{ marginTop: 4 }}><Icon.info /> {c.referee.note}</p>}
          </div>
        )}
        <div className="row" style={{ gap: 8, marginTop: 14 }}>
          {c.file ? <span className="tiny muted">The full record (prompts, answers, search results) is saved in <code>{c.file}</code>.</span> : hasRecord() ? <button type="button" className="btn xs" onClick={() => downloadRecord()}><Icon.download /> Download the full record</button> : null}
        </div>
      </div>
    </Sheet>
  );
}

function EmptyResults() {
  return (
    <section className="card t1c-empty">
      <div className="t1c-flow">
        <div className="t1c-flow-step">
          <Robot size={30} color={CRAWLER_COLOR} label="Reddit crawler" />
          <div>
            <b>Reddit crawler and MetaTFT</b>
            <span>every post of the patch’s days that names a keyword, its comments, and MetaTFT’s numbers for every unit and trait</span>
          </div>
        </div>
        <span className="t1c-flow-arrow"><Icon.arrow /></span>
        <div className="t1c-flow-step">
          <span className="t1c-flow-pair">
            <Robot size={26} color={PAIR_COLOR.quant} label="Quantitative Collectors" />
            <Robot size={26} color={PAIR_COLOR.qual} label="Qualitative Collectors" />
          </span>
          <div>
            <b>Two collectors per pair</b>
            <span>read what it finds 40 items at a time and search the web, each on its own</span>
          </div>
        </div>
        <span className="t1c-flow-arrow"><Icon.arrow /></span>
        <div className="t1c-flow-step">
          <span className="t1-ok"><Icon.check /></span>
          <div>
            <b>Only what both find</b>
            <span>appears here as they find it; remove what you do not want, or add what only one found</span>
          </div>
        </div>
      </div>
    </section>
  );
}

/** what code read from MetaTFT, in Details */
function MetaDetails({ c }: { c: CollectionView }) {
  const m = c.metatft!;
  const units = m.rows.filter((r) => r.kind === 'unit').length;
  const traits = m.rows.filter((r) => r.kind === 'trait').length;
  const passed = chosenMetaRows(m, new Set());
  return (
    <div>
      <div className="t1-sec">MetaTFT · {m.rankLabel} ranked games</div>
      <ul className="t1-checks" style={{ padding: 0 }}>
        {m.failed ? (
          <li className="open"><span className="k">Not read</span>{m.failed}</li>
        ) : (
          <>
            <li>
              <span className="k">Units</span>
              {units} units from {m.comps.toLocaleString('en-US')} comps of patch {m.versions.length > 1 ? m.versions.map((v) => `${v.version} (${v.comps.toLocaleString('en-US')})`).join(' + ') : m.patch}, from {shortDate(m.from)} (MetaTFT counts {plural(m.days, 'day')} back from today)
            </li>
            <li className={m.traits.used ? '' : 'note'}>
              <span className="k">Traits</span>
              {m.traits.used ? `${traits} trait levels from ${m.traits.comps.toLocaleString('en-US')} comps${m.traits.days < m.days ? `, the last ${plural(m.traits.days, 'day')} only (MetaTFT keeps no older trait numbers)` : ''}` : m.traits.why}
            </li>
            <li>
              <span className="k">Passed on</span>
              {passed.length ? `${passed.map((r) => r.name).join(', ')}: ${plural(passed.length * META_METRICS.length, 'statistic')} (average placement, top 4, win rate, share of comps each)` : 'nothing: no keyword names a unit or trait with games enough'}
            </li>
            {m.notes.map((n) => <li key={n} className="note"><span className="k">Note</span>{n}</li>)}
          </>
        )}
        <li className="note"><span className="k">Read</span>{plural(m.requests, 'request')} to MetaTFT’s data service (api-hc.metatft.com){m.updated ? ` · numbers updated by MetaTFT at ${m.updated.slice(11, 16)} UTC on ${shortDate(m.updated.slice(0, 10))}` : ''} · rows under {MIN_GAMES} comps are not passed on unasked</li>
      </ul>
    </div>
  );
}
