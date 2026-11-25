import { useEffect, useMemo, useRef } from 'react';
import type { NegotiationRecord } from '../../negotiation/types';
import { Icon } from '../common';
import { outcomeOf, roundName, roundsOf, strategyName } from './format';
import { downloadBatch, liveRecord, openRun, stopBatch, useNegotiation, type Batch, type RunEntry } from './negotiation';
import { Checks } from './Checks';
import { CommunitiesRow, Hero, OptionsRow, Summary } from './Outcome';
import { CommunityOverlay, DrafterOverlay, OptionOverlay } from './Overlays';
import { RoundGallery } from './Timeline';

const runTone = (r: RunEntry) => (r.status === 'done' && r.record ? outcomeOf(r.record).tone : r.status);
const runTitle = (r: RunEntry) =>
  r.status === 'done' && r.record ? `Run ${r.run}: ${outcomeOf(r.record).title}` : r.status === 'failed' || r.status === 'stopped' ? `Run ${r.run}: ${r.error ?? r.status}` : `Run ${r.run}: ${r.doing}`;

/** One bubble per negotiation of a batch: colour = how it ended; click to open it. */
export function RunBubbles({ batch, current, onPick }: { batch: Batch; current: number | null; onPick: (run: number) => void }) {
  const tones = new Set(batch.runs.map(runTone));
  return (
    <div className="neg-bubbles-wrap">
      <div className="neg-bubbles" role="tablist" aria-label="Negotiations">
        {batch.runs.map((r) => (
          <button key={r.run} role="tab" aria-selected={r.run === current} className={`neg-bubble ${runTone(r)} ${r.run === current ? 'on' : ''}`} title={runTitle(r)} onClick={() => onPick(r.run)}>
            {r.run}
          </button>
        ))}
      </div>
      <div className="neg-legend">
        {tones.has('good') && <span><i className="good" />agreed</span>}
        {tones.has('warn') && <span><i className="warn" />no agreement</span>}
        {tones.has('bad') && <span><i className="bad" />deadlock</span>}
        {(tones.has('running') || tones.has('queued')) && <span><i className="running" />still negotiating</span>}
        {tones.has('failed') && <span><i className="failed" />failed</span>}
        {tones.has('stopped') && <span><i className="stopped" />stopped</span>}
      </div>
    </div>
  );
}

/** The results page: which negotiation (bubbles), then its outcome, options, communities and rounds. */
export function Results() {
  const n = useNegotiation();
  const batch = n.batches.find((b) => b.id === n.open?.batch);
  useEffect(() => {
    if (!batch) useNegotiation.getState().set({ view: 'setup' });
  }, [batch]);
  if (!batch || !n.open) return null;
  const run = batch.runs.find((r) => r.run === n.open!.run) ?? batch.runs[0];
  const rec = run?.record ?? null;
  return (
    <div className="stack">
      <div className="neg-results-head">
        <button className="btn ghost sm" onClick={() => n.set({ view: 'setup', overlay: null })}><Icon.back /> Negotiation setup</button>
        <span className="chip purple">{strategyName(batch.strategy)}</span>
        <div className="grow">
          <b>{batch.name}</b>
          <span className="small muted">{batch.agents ? ` · ${batch.agents}` : ''}</span>
          {batch.file && batch.runs.some((r) => r.record) && <div className="tiny muted">{batch.file}</div>}
        </div>
        {batch.status === 'running' && <span className="chip blue"><span className="spinner xs" /> still negotiating</span>}
        {batch.runs.some((r) => r.record) && <button className="btn sm" onClick={() => downloadBatch(batch)}><Icon.download /> Records</button>}
      </div>
      {batch.runs.length > 1 && <RunBubbles batch={batch} current={run.run} onPick={(r) => openRun(batch.id, r)} />}
      {rec ? (
        <RunResult key={`${batch.id}-${run.run}`} rec={rec} mixed={!batch.strategy} />
      ) : run.status === 'running' && run.events.length > 0 ? (
        <LiveRun key={`${batch.id}-${run.run}-live`} batch={batch} run={run} />
      ) : run.status === 'failed' || run.status === 'stopped' ? (
        <div className={`banner ${run.status === 'failed' ? 'bad' : ''}`}><Icon.warn /><div><b>Run {run.run} did not finish.</b> {run.error}</div></div>
      ) : (
        <div className="card row"><span className="spinner" /><div><b>Run {run.run} is still negotiating.</b> <span className="small muted">{run.doing}</span></div></div>
      )}
    </div>
  );
}

/** A negotiation still running: everything so far, round by round, built from what the dev server streams. */
function LiveRun({ batch, run }: { batch: Batch; run: RunEntry }) {
  const overlay = useNegotiation((s) => s.overlay);
  // rebuilt whenever new events or calls arrive (the arrays grow in place while the run goes on)
  const rec = useMemo(() => liveRecord(batch, run), [batch, run, run.events.length, run.calls.length]);
  const rounds = rec ? roundsOf(rec) : [0];
  // follow the newest round, unless the designer has gone back to an earlier one
  const seen = useRef(rounds.length);
  useEffect(() => {
    const st = useNegotiation.getState();
    if (rounds.length > seen.current && st.slide >= seen.current - 1) st.set({ slide: rounds.length - 1 });
    seen.current = rounds.length;
  }, [rounds.length]);
  if (!rec) return null;
  const now = rounds[rounds.length - 1];
  return (
    <>
      <section className="card neg-hero info">
        <div className="neg-hero-icon"><span className="spinner" /></div>
        <div className="grow">
          <h2>Negotiating · {now === 0 ? 'each community is looking at the issue' : `${roundName(now)} of at most ${rec.setup.protocol.maxRounds}`}</h2>
          <p className="small" style={{ marginTop: 4 }}>{run.doing}</p>
          <p className="tiny muted" style={{ marginTop: 6 }}>The page fills in as the agents answer. Options and answers so far can still change; the summary and checks come when it finishes.</p>
        </div>
        <button className="btn" onClick={() => stopBatch(batch.id)}>Stop {batch.runs.length > 1 ? 'the batch' : ''}</button>
      </section>
      <OptionsRow rec={rec} live />
      <CommunitiesRow rec={rec} />
      <RoundGallery rec={rec} live={run.doing} />
      {overlay?.kind === 'community' && <CommunityOverlay rec={rec} id={overlay.id} round={overlay.round} />}
      {overlay?.kind === 'option' && <OptionOverlay rec={rec} label={overlay.label} live />}
      {overlay?.kind === 'drafter' && <DrafterOverlay rec={rec} round={overlay.round} />}
    </>
  );
}

function RunResult({ rec, mixed }: { rec: NegotiationRecord; mixed: boolean }) {
  const overlay = useNegotiation((s) => s.overlay);
  return (
    <>
      <Hero rec={rec} showStrategy={mixed} />
      <OptionsRow rec={rec} />
      <CommunitiesRow rec={rec} />
      <RoundGallery rec={rec} />
      <Summary rec={rec} />
      <Checks rec={rec} />
      {overlay?.kind === 'community' && <CommunityOverlay rec={rec} id={overlay.id} round={overlay.round} />}
      {overlay?.kind === 'option' && <OptionOverlay rec={rec} label={overlay.label} />}
      {overlay?.kind === 'drafter' && <DrafterOverlay rec={rec} round={overlay.round} />}
    </>
  );
}
