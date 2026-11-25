import { useEffect, useMemo, useState } from 'react';
import { baselineData } from '../../data';
import { paramValues } from '../../negotiation/params';
import { loadDemoTask1 } from '../../store/demo';
import { useProject } from '../../store/project';
import { Icon } from '../common';
import { duration, money, STRATEGIES, strategyName, tally } from './format';
import { checkLive, MAX_RUNS, openRun, setupNow, startBatch, stopBatch, useNegotiation, type Batch } from './negotiation';
import { RunBubbles } from './Results';
import { EarlierRuns } from './Saved';
import { StopRulesCard } from './StopRules';

/** The negotiation page before results: what is negotiated, the strategy, how many runs — and their progress. */
export function Setup() {
  const n = useNegotiation();
  useEffect(() => {
    if (!n.live.checked) void checkLive();
  }, [n.live.checked]);
  const running = n.batches.some((b) => b.source === 'live' && b.status === 'running');
  const latest = n.batches.find((b) => b.source === 'live');
  return (
    <div className="stack">
      <AtTheTable />
      <section className="card">
        <div className="neg-step-title"><span className="neg-step">2</span><h3>Negotiation strategy</h3></div>
        <div className="neg-strategies">
          {STRATEGIES.map((s) => (
            <button key={s.id} className={n.strategy === s.id ? 'on' : ''} onClick={() => n.set({ strategy: s.id })} disabled={running}>
              <span className="row"><b className="grow">{s.name}</b><span className="chip">{s.tag}</span></span>
              <span className="small muted">{s.text}</span>
            </button>
          ))}
        </div>
      </section>
      <section className="card">
        <div className="neg-step-title"><span className="neg-step">3</span><h3>Run</h3></div>
        <RunControls running={running} />
      </section>
      {latest && <Progress b={latest} />}
      <EarlierRuns />
    </div>
  );
}

/** What is negotiated: the issue from Task 1, the communities from Task 2, the numbers on the table from the game data. */
function AtTheTable() {
  const strategy = useNegotiation((s) => s.strategy);
  const p = useProject();
  // rebuilt whenever Tasks 1–2 change
  const now = useMemo(() => setupNow(strategy), [strategy, p.issues, p.selectedIssueId, p.communities, p.priorities, p.limits, p.format, p.briefApproved]);
  const s = now.setup;
  if (!s)
    return (
      <section className="card">
        <div className="neg-step-title"><span className="neg-step">1</span><h3>What is being negotiated</h3></div>
        <p className="small">Task 3 negotiates the issue you select in Task 1, with the communities, priorities and limits you set in Task 2.</p>
        <div className="row" style={{ marginTop: 10 }}>
          <button className="btn" onClick={() => p.go('t1')}><Icon.back /> Investigate an issue (Task 1)</button>
          <button className="btn ghost" onClick={() => loadDemoTask1()}>Or load the demo issue and its communities</button>
        </div>
      </section>
    );
  const total = s.communities.reduce((a, c) => a + c.weight, 0) || 1;
  const left = p.communities.filter((c) => !c.included || c.weight <= 0);
  const data = baselineData();
  return (
    <section className="card">
      <div className="neg-step-title"><span className="neg-step">1</span><h3>What is being negotiated</h3></div>
      <div className="row" style={{ alignItems: 'flex-start' }}>
        <div className="grow">
          <p className="bold">{s.issue.title}</p>
          <p className="tiny muted" style={{ marginTop: 2 }}>The issue you selected in Task 1.</p>
        </div>
        <span className={`chip ${now.approved ? 'good' : 'warn'}`} title={now.approved ? 'You approved the brief in Task 2.' : 'Task 3 uses your current Task 2 settings.'}>
          {now.approved ? 'Brief approved in Task 2' : 'Brief not approved yet'}
        </span>
      </div>
      <div className="row wrap" style={{ gap: 6, marginTop: 10 }}>
        <span className="tiny muted">At the table:</span>
        {s.communities.map((c) => (
          <span key={c.id} className="chip" title={`${c.description}\nConcerns: ${c.concerns.map((k) => k.text).join(' · ')}`}>
            {c.name} · {Math.round((100 * c.weight) / total)}%
          </span>
        ))}
        {left.map((c) => <span key={c.id} className="chip neg-off" title="Left out in Task 2">{c.name}</span>)}
        <button className="btn xs ghost" onClick={() => p.go('t2')}>
          {now.communitiesFrom === 'task2' ? 'From Configure perspectives' : 'Suggested for this issue'} — change them in Task 2 <Icon.arrow />
        </button>
      </div>
      <details className="neg-params">
        <summary className="small">
          <b>{s.params.length} numbers on the table</b> <span className="muted">— taken from the game data (patch 18.5) for the units and traits of this issue; the drafter may only change these, by a percentage. Up to {s.protocol.maxRounds} rounds (set under Run).</span>
        </summary>
        <table className="t" style={{ marginTop: 8 }}>
          <thead><tr><th>Number</th><th>Now</th><th>What it does · who it reaches</th></tr></thead>
          <tbody>
            {s.params.map((x) => (
              <tr key={x.id}>
                <td className="bold" style={{ whiteSpace: 'nowrap' }}>{x.label.replace(/\s*\([^()]*\)\s*$/, '')}</td>
                <td style={{ whiteSpace: 'nowrap' }}>{paramValues(data, x).join(' / ')}</td>
                <td className="tiny">{x.description?.split(' The trait:')[0].split(' The ability:')[0]} <span className="muted">{x.reach}</span></td>
              </tr>
            ))}
          </tbody>
        </table>
      </details>
    </section>
  );
}

function RunControls({ running }: { running: boolean }) {
  const n = useNegotiation();
  const p = useProject();
  const problems = useMemo(() => setupNow(n.strategy).problems, [n.strategy, p.issues, p.selectedIssueId, p.communities, p.priorities, p.limits, p.format]);
  const count = n.count;
  const many = count > 1;
  // the store keeps the round limit with the project; the engine allows 1–6 (template.ts)
  const rounds = Math.max(1, Math.min(6, Math.round(p.format.maxRounds) || 3));
  const time = !many ? 'about 1–2 minutes' : n.parallel ? 'about 2–3 minutes in all' : `about ${Math.round(count * 1.3)}–${count * 2} minutes in all`;
  return (
    <>
      <div className="row wrap neg-run">
        <span className="neg-agents" title={n.live.reason || undefined}>
          <span className={`neg-dot ${n.live.checked ? (n.live.available ? 'ok' : 'off') : ''}`} />
          {n.live.agents}
        </span>
        <label className="row small">
          Negotiations
          <input className="input num" type="number" min={1} max={MAX_RUNS} value={count} disabled={running}
            onChange={(e) => n.set({ count: Math.max(1, Math.min(MAX_RUNS, Math.round(Number(e.target.value)) || 1)) })} />
        </label>
        <label className="row small" title="The most rounds one negotiation may take (1–6). It can stop earlier: see the stopping rules below.">
          Max rounds
          <input className="input num" type="number" min={1} max={6} value={rounds} disabled={running}
            onChange={(e) => p.set({ format: { ...p.format, maxRounds: Math.max(1, Math.min(6, Math.round(Number(e.target.value)) || 1)) } })} />
        </label>
        <label className={`row small ${many ? '' : 'muted'}`}>
          <input type="checkbox" checked={n.parallel} disabled={running || !many} onChange={(e) => n.set({ parallel: e.target.checked })} />
          Run them at the same time
        </label>
        <div className="grow" />
        <button className="btn primary" onClick={() => void startBatch()} disabled={running || !n.live.available || problems.length > 0}>
          {running ? <><span className="spinner" /> Negotiating…</> : <><Icon.play /> {many ? `Run ${count} negotiations` : 'Run the negotiation'}</>}
        </button>
      </div>
      <p className="tiny muted" style={{ marginTop: 6 }}>
        {problems.length
          ? problems.join(' ')
          : n.live.available
            ? `About ${money(0.015 * count)} and ${time}, charged to ${n.live.mode === 'browser' ? 'your OpenRouter key' : 'the dev server’s key'}. ${n.live.mode === 'browser' ? 'Finished runs stay in this page until you leave it: “Records” on the results page downloads them, and “Open saved runs” opens them again later.' : 'Every finished run is saved on your computer (runs/ui), so you can open it again later.'}`
            : n.live.checked
              ? n.live.reason
              : 'Checking whether live agents are available…'}
      </p>
      <StopRulesCard rounds={rounds} disabled={running} />
    </>
  );
}

/** The latest live batch while it runs (and its outcome when it ends): run bubbles and one status line, no transcript. */
function Progress({ b }: { b: Batch }) {
  const [, tick] = useState(0);
  useEffect(() => {
    if (b.status !== 'running') return;
    const t = setInterval(() => tick((x) => x + 1), 1000);
    return () => clearInterval(t);
  }, [b.status]);
  const count = (s: string) => b.runs.filter((r) => r.status === s).length;
  const recs = b.runs.flatMap((r) => (r.record ? [r.record] : []));
  const cost = recs.reduce((a, r) => a + (r.usage.cost ?? 0), 0);
  const one = b.runs.length === 1 ? b.runs[0] : null;
  const live = b.status === 'running';
  const status = live
    ? one
      ? one.doing
      : [`${count('done')} finished`, `${count('running')} running`, count('queued') ? `${count('queued')} waiting` : '', count('failed') ? `${count('failed')} failed` : '', count('stopped') ? `${count('stopped')} stopped` : ''].filter(Boolean).join(' · ')
    : [recs.length ? tally(recs) : 'No finished run', cost ? money(cost) : '', b.finishedAt ? duration(b.startedAt, b.finishedAt) : ''].filter(Boolean).join(' · ');
  const title = live ? 'Negotiating' : b.status === 'stopped' ? 'Stopped' : b.status === 'error' ? 'Could not run' : 'Finished';
  return (
    <section className={`card neg-progress ${b.status}`}>
      <div className="row">
        {live && <span className="spinner" />}
        <div className="grow">
          <b>{title}</b> <span className="muted small">· {strategyName(b.strategy)} · {b.name}</span>
        </div>
        {live && <span className="tiny muted">{duration(b.startedAt, Date.now())}</span>}
        {live && <button className="btn sm danger" onClick={() => stopBatch(b.id)}>Stop</button>}
      </div>
      {b.error && <div className="banner bad" style={{ marginTop: 8 }}><Icon.warn /><div>{b.error}</div></div>}
      {b.runs.length > 1 && !b.error && (
        <div style={{ marginTop: 10 }}>
          <RunBubbles batch={b} current={null} onPick={(r) => openRun(b.id, r)} />
        </div>
      )}
      {!b.error && <p className="small" style={{ marginTop: 8 }}>{status}</p>}
      {!live && recs.length > 0 && (
        <div className="row" style={{ marginTop: 8 }}>
          <button className="btn primary" onClick={() => openRun(b.id, b.runs.find((r) => r.record)!.run)}>See the results <Icon.arrow /></button>
          {b.file && <span className="tiny muted">Saved on your computer: {b.file}</span>}
        </div>
      )}
    </section>
  );
}
