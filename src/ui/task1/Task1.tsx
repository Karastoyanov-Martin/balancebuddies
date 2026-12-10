import { useCallback, useMemo, useState } from 'react';
import { qualAgent, quantAgent, synthAgent, type IssueCandidate } from '../../agents/analysis';
import { diffIsEmpty, diffReports, reviseReport, type NoteIntent, type RemovedIssue, type ReportDiff } from '../../agents/revision';
import { parseCsv } from '../../agents/preprocess';
import type { FeedbackPost } from '../../mock/feedback';
import { useProject } from '../../store/project';
import { AGENT_COLORS, AgentConsole, Icon, Robot, SimulatedTag, type ConsoleLine } from '../common';
import { Analysis } from './Analysis';
import { Collect } from './Collect';
import { QuantDataCard, ThemesCard } from './ReportSide';

export function useEvidence() {
  const sources = useProject((s) => s.sources);
  return useMemo(() => {
    const tables = sources.filter((s) => s.type === 'stats' && s.text).map((s) => parseCsv(s.text!, s.name));
    const posts: FeedbackPost[] = sources.flatMap((s) => s.posts ?? []);
    return { tables, posts };
  }, [sources]);
}

export default function Task1() {
  const s = useProject();
  const stage = s.t1Stage;
  const canAnalyze = s.sources.length > 0;
  return (
    <div>
      <div className="page-head">
        <Robot size={46} color={AGENT_COLORS.synth} />
        <div className="grow">
          <h1>Core Task 1 · Investigate and frame the balance issue</h1>
          <p>Collect real evidence for a patch, let the Quantitative and Qualitative Agents analyse it in parallel, then review the Synthesizing Agent’s issue candidates and select the issue to investigate.</p>
        </div>
      </div>
      <div className="substeps">
        {(['collect', 'analyze', 'review'] as const).map((st, i) => (
          <button
            key={st}
            className={`substep ${stage === st ? 'on' : ''} ${(['collect', 'analyze', 'review'].indexOf(stage) > i || (st === 'review' && s.selectedIssueId)) ? 'done' : ''}`}
            disabled={(st === 'analyze' && !canAnalyze) || (st === 'review' && !s.issues.length)}
            onClick={() => s.set({ t1Stage: st })}
          >
            <span className="n">{i + 1}</span>
            {['Collect evidence', 'Agent analysis', 'Review report & select issue'][i]}
          </button>
        ))}
      </div>
      {stage === 'collect' && <Collect />}
      {stage === 'analyze' && <Analysis />}
      {stage === 'review' && <Review />}
    </div>
  );
}

// ───────────────────────── 3. Review ─────────────────────────
const cap = (x: string) => x.charAt(0).toUpperCase() + x.slice(1).replace(/_/g, ' ');
/** "the Sentinel issue" — a name the revision rules recognise */
const issueName = (i: IssueCandidate) => `the ${cap(i.affected[0] ?? i.id.replace(/^issue-/, ''))} issue`;

type Run = { note: string; notes: string[]; version: number; intents: NoteIntent[]; next: IssueCandidate[]; diff: ReportDiff; checks: string[] };

function Review() {
  const s = useProject();
  const { tables, posts } = useEvidence();
  const quant = useMemo(() => quantAgent(tables), [tables]);
  const qual = useMemo(() => qualAgent(posts), [posts]);
  // the Synthesizing Agent's issues are the base every revision note applies to (the prototype's templates before it ran)
  const agentIssues = s.investigation?.synth.issues;
  const base = useMemo(() => agentIssues ?? synthAgent(quant, qual, []), [agentIssues, quant, qual]);
  const report = useMemo(() => reviseReport(base, s.notes, qual), [base, s.notes, qual]);
  const lastDiff = useMemo(
    () => (s.notes.length ? diffReports(reviseReport(base, s.notes.slice(0, -1), qual).issues, report.issues) : null),
    [base, s.notes, qual, report],
  );
  const [run, setRun] = useState<Run | null>(null);
  const [open, setOpen] = useState<string | null>(s.issues[0]?.id ?? null);

  const revise = (text: string) => {
    const t = text.trim();
    if (!t || run) return;
    const notes = [...s.notes, t];
    const next = reviseReport(base, notes, qual);
    const intents = next.perNote[next.perNote.length - 1];
    const diff = diffReports(s.issues, next.issues);
    const checks = diff.evidence.flatMap((e) => e.lines);
    setRun({ note: t, notes, version: s.reportVersion + 1, intents, next: next.issues, diff, checks });
  };

  const finish = useCallback(() => {
    if (!run) return;
    const st = useProject.getState();
    st.set({ notes: run.notes, issues: run.next, reportVersion: run.version });
    const d = run.diff;
    st.remember('T1', `Designer asked for revision → report v${run.version}`, `${run.note}\n${summary(d)}`);
    setRun(null);
  }, [run]);

  const select = (i: IssueCandidate) => {
    // Task 2's Persona Creator suggests the communities for this issue when Task 2 opens
    s.set({ selectedIssueId: i.id, communities: [], setupRun: null, brief: null, briefApproved: false, t2Stage: 'perspectives' });
    s.remember('T1', `Issue selected: ${i.title}`, `Agreement: ${i.agreement} · confidence ${Math.round(i.confidence * 100)}%\nConditions: ${i.conditions}`);
    s.go('t2');
  };

  const moveOf = (id: string) => lastDiff?.moved.find((m) => m.issue.id === id);
  const isRestored = (id: string) => !!lastDiff?.restored.some((r) => r.id === id);
  const hasNewEvidence = (id: string) => !!lastDiff?.evidence.some((e) => e.issue.id === id);

  return (
    <div className="stack">
      <div className="row">
        <h2 className="grow">Balance report <span className="chip blue">v{s.reportVersion}</span></h2>
        <span className="small muted">{s.sources.length} sources · {posts.length} posts · {tables.length} tables</span>
      </div>
      {run && <RevisionRun run={run} onDone={finish} />}
      {!run && lastDiff && <WhatChanged version={s.reportVersion} diff={lastDiff} removed={report.removed} onRestore={(i) => revise(`Bring back ${issueName(i)}`)} />}
      <div className="grid2" style={{ gridTemplateColumns: '1.4fr 1fr', alignItems: 'start' }}>
        <div className={`col ${run ? 'updating' : ''}`}>
          {s.issues.map((i, idx) => {
            const mv = moveOf(i.id);
            return (
              <div key={i.id} className={`issue ${s.selectedIssueId === i.id ? 'sel' : ''}`} onClick={() => setOpen(open === i.id ? null : i.id)}>
                <div className="row">
                  <span className="chip">#{idx + 1}</span>
                  <h3 className="grow">{i.title}</h3>
                  {mv && mv.toRank < mv.fromRank && <span className="chip good" title={`Was #${mv.fromRank} in v${s.reportVersion - 1}`}>▲ from #{mv.fromRank}</span>}
                  {mv && mv.toRank > mv.fromRank && <span className="chip bad" title={`Was #${mv.fromRank} in v${s.reportVersion - 1}`}>▼ from #{mv.fromRank}</span>}
                  {isRestored(i.id) && <span className="chip purple">back in v{s.reportVersion}</span>}
                  {hasNewEvidence(i.id) && <span className="chip blue">new evidence</span>}
                </div>
                <div className="row wrap" style={{ marginTop: 8 }}>
                  <span className={`chip ${i.agreement === 'agree' ? 'good' : i.agreement === 'partial' ? 'warn' : 'bad'}`}>
                    {i.agreement === 'agree' ? 'Stats & feedback agree' : i.agreement === 'partial' ? 'Partial agreement' : 'Sources conflict'}
                  </span>
                  <span className="small muted">Confidence</span>
                  <div className="meter" style={{ width: 90 }}><i style={{ width: `${i.confidence * 100}%` }} /></div>
                  <span className="small">{Math.round(i.confidence * 100)}%</span>
                  {mv && Math.abs(mv.toConf - mv.fromConf) > 1e-9 && (
                    <span className={`small bold`} style={{ color: mv.toConf > mv.fromConf ? 'var(--good)' : 'var(--bad)' }}>
                      ({mv.toConf > mv.fromConf ? '+' : ''}{Math.round((mv.toConf - mv.fromConf) * 100)})
                    </span>
                  )}
                </div>
                <p className="small" style={{ marginTop: 8, color: 'var(--ink-2)' }}>{i.summary}</p>
                {i.revisedNote && <p className="tiny" style={{ marginTop: 6, color: 'var(--purple)' }}>{i.revisedNote}</p>}
                {open === i.id && (
                  <div style={{ marginTop: 10 }} onClick={(e) => e.stopPropagation()}>
                    <div className="small"><b>Conditions:</b> {i.conditions}</div>
                    <div className="small" style={{ marginTop: 4 }}><b>Agreement:</b> {i.agreementNote}</div>
                    <div className="grid2" style={{ marginTop: 10 }}>
                      <div>
                        <h4 style={{ marginBottom: 4 }}>Quantitative evidence</h4>
                        {i.quant.length ? i.quant.map((q, k) => <div key={k} className="quote">{q}</div>) : <div className="small muted">none</div>}
                      </div>
                      <div>
                        <h4 style={{ marginBottom: 4 }}>Qualitative evidence</h4>
                        {i.qual.length ? i.qual.map((q, k) => <div key={k} className={`quote ${lastDiff?.evidence.some((e) => e.lines.includes(q)) ? 'new' : ''}`}>{q}</div>) : <div className="small muted">none</div>}
                      </div>
                    </div>
                    <div className="row wrap" style={{ marginTop: 10 }}>
                      {i.affected.map((a) => <span key={a} className="chip purple">{a}</span>)}
                    </div>
                  </div>
                )}
                <div className="row" style={{ marginTop: 12 }} onClick={(e) => e.stopPropagation()}>
                  <button className="btn sm ghost" onClick={() => setOpen(open === i.id ? null : i.id)}>{open === i.id ? 'Hide evidence' : 'Show evidence'}</button>
                  <button className="btn sm ghost" disabled={!!run} onClick={() => revise(`Remove ${issueName(i)} for now`)} title="Asks the agents to take this candidate out of the report (you can bring it back)">Remove from report</button>
                  <div className="grow" />
                  <button className="btn sm primary" disabled={!!run} onClick={() => select(i)}>Investigate this issue <Icon.arrow /></button>
                </div>
              </div>
            );
          })}
          {!s.issues.length && <div className="card soft small muted">Every candidate has been removed. Bring one back below or write a note such as “bring back Sentinel”.</div>}
          {report.removed.length > 0 && (
            <div className="card flat" style={{ padding: 10 }}>
              <h4 style={{ marginBottom: 6 }}>Removed from the report ({report.removed.length})</h4>
              {report.removed.map((r) => (
                <div key={r.issue.id} className="row" style={{ marginBottom: 6 }}>
                  <span className="small grow" style={{ textDecoration: 'line-through', color: 'var(--ink-3)' }}>{r.issue.title}</span>
                  <span className="tiny muted" title={r.by}>{r.temporary ? 'for now' : 'removed'}</span>
                  <button className="btn xs" disabled={!!run} onClick={() => revise(`Bring back ${issueName(r.issue)}`)}>Bring back</button>
                </div>
              ))}
            </div>
          )}
        </div>
        <div className="col t1-review-side">
          <QuantDataCard tables={tables} issues={s.issues} />
          <ThemesCard posts={posts} issues={s.issues} />
        </div>
      </div>
    </div>
  );
}

function summary(d: ReportDiff): string {
  const parts = [
    d.removed.length && `${d.removed.length} removed`,
    d.restored.length && `${d.restored.length} brought back`,
    d.moved.length && `${d.moved.length} re-ranked`,
    d.evidence.length && `evidence added to ${d.evidence.length}`,
  ].filter(Boolean);
  return parts.length ? parts.join(' · ') : 'no changes';
}

/** The agents working on a revision: note → understanding → re-ranking → new version. */
function RevisionRun({ run, onDone }: { run: Run; onDone: () => void }) {
  const lines: ConsoleLine[] = [
    { text: `[designer] “${run.note}”`, kind: 'dim' },
    { text: '[synthesizing] reading the note against the current report …', kind: 'dim' },
    ...run.intents.flatMap((it): ConsoleLine[] => {
      if (it.kind === 'unclear') return [{ text: `  ? “${it.clause}” — ${it.explain}; no change`, kind: 'warn' }];
      if (it.kind === 'check')
        return [
          { text: `  → ${it.explain}` },
          { text: `[qualitative] filtering ${it.scope} posts and matching them to the issue …`, kind: 'dim' },
          ...run.checks.filter((c) => c.startsWith(`${it.scope} check`)).map((c) => ({ text: `    ${c}` })),
        ];
      return [{ text: `  → ${it.explain}` }];
    }),
    { text: `[synthesizing] re-ranking ${run.next.length} candidate${run.next.length === 1 ? '' : 's'} by confidence …`, kind: 'dim' },
    diffIsEmpty(run.diff)
      ? { text: `✓ report v${run.version}: no changes`, kind: 'warn' }
      : { text: `✓ report v${run.version}: ${summary(run.diff)}`, kind: 'ok' },
  ];
  return (
    <div className="card">
      <div className="agent card-head">
        <Robot color={AGENT_COLORS.synth} />
        <div className="grow">
          <div className="name">Revising the report → v{run.version}</div>
          <div className="small muted">The Synthesizing Agent interprets your note and asks the other agents for what it needs</div>
        </div>
        <SimulatedTag />
      </div>
      <AgentConsole lines={lines} runKey={`rev${run.version}`} speed={380} onDone={onDone} />
    </div>
  );
}

/** Before → after view of the latest revision. */
function WhatChanged({ version, diff, removed, onRestore }: { version: number; diff: ReportDiff; removed: RemovedIssue[]; onRestore: (i: IssueCandidate) => void }) {
  return (
    <div className="card soft">
      <div className="row" style={{ marginBottom: 6 }}>
        <h3 className="grow">What changed in v{version}</h3>
        <span className="small muted">compared with v{version - 1}</span>
      </div>
      {diffIsEmpty(diff) && <div className="small muted">No changes — the note did not match an issue or an action. Try naming a unit or trait, e.g. “ignore Sentinel for now”.</div>}
      <div className="col" style={{ gap: 6 }}>
        {diff.removed.map((i) => (
          <div key={i.id} className="row change-row">
            <span className="chip bad">removed{removed.find((r) => r.issue.id === i.id)?.temporary ? ' for now' : ''}</span>
            <span className="small grow" style={{ textDecoration: 'line-through' }}>{i.title}</span>
            <button className="btn xs" onClick={() => onRestore(i)}>Undo</button>
          </div>
        ))}
        {diff.restored.map((i) => (
          <div key={i.id} className="row change-row"><span className="chip purple">brought back</span><span className="small grow">{i.title}</span></div>
        ))}
        {diff.moved.map((m) => (
          <div key={m.issue.id} className="row change-row">
            <span className={`chip ${m.toConf >= m.fromConf ? 'good' : 'bad'}`}>{m.toRank === m.fromRank ? 'confidence' : m.toRank < m.fromRank ? 'moved up' : 'moved down'}</span>
            <span className="small grow">{m.issue.title}</span>
            <span className="small mono">#{m.fromRank} → #{m.toRank} · {Math.round(m.fromConf * 100)}% → {Math.round(m.toConf * 100)}%</span>
          </div>
        ))}
        {diff.evidence.map((e) => (
          <div key={e.issue.id} className="change-row">
            <div className="row"><span className="chip blue">new evidence</span><span className="small grow">{e.issue.title}</span></div>
            {e.lines.map((l, k) => <div key={k} className="quote new" style={{ marginTop: 4 }}>{l}</div>)}
          </div>
        ))}
      </div>
    </div>
  );
}
