import type { IssueCandidate } from '../../agents/analysis';
import { loadDemoTask1 } from '../../store/demo';
import { useProject } from '../../store/project';
import { AGENT_COLORS, Icon, Robot } from '../common';
import { Fold } from '../editing';
import { Brief } from './BriefView';
import { Perspectives } from './Personas';
import { LimitsCard, PrioritiesCard, WeightsCard } from './Settings';

export default function Task2() {
  const s = useProject();
  const issue = s.issues.find((i) => i.id === s.selectedIssueId);
  if (!issue) {
    return (
      <div className="card" style={{ maxWidth: 640 }}>
        <h2>No issue selected yet</h2>
        <p className="muted" style={{ marginTop: 6 }}>Core Task 2 starts from the issue you select in Task 1.</p>
        <div className="row" style={{ marginTop: 14 }}>
          <button className="btn primary" onClick={() => s.go('t1')}>Go to Task 1</button>
          <button className="btn" onClick={loadDemoTask1}>Use the demo issue</button>
        </div>
      </div>
    );
  }
  const stage = s.t2Stage;
  return (
    <div>
      <div className="page-head">
        <Robot size={46} color={AGENT_COLORS.setup} />
        <div className="grow">
          <h1>Core Task 2 · Configure perspectives and design priorities</h1>
          <p>The Persona Creator suggests which player communities this issue affects, what each needs from a change to it, and the evidence for that. You decide who is represented, how much each community matters, and the limits any proposal must respect. The result is a negotiation brief for the perspective agents.</p>
        </div>
      </div>
      <IssueCard issue={issue} onChange={() => { s.set({ t1Stage: 'review' }); s.go('t1'); }} />
      <div className="substeps">
        {(['perspectives', 'priorities', 'brief'] as const).map((st, i) => (
          <button key={st} className={`substep ${stage === st ? 'on' : ''} ${['perspectives', 'priorities', 'brief'].indexOf(stage) > i || (st === 'brief' && s.briefApproved) ? 'done' : ''}`} onClick={() => s.set({ t2Stage: st })}>
            <span className="n">{i + 1}</span>
            {['Review & refine perspectives', 'Weights, priorities & limits', 'Confirm the brief'][i]}
          </button>
        ))}
      </div>
      {stage === 'perspectives' && <Perspectives />}
      {stage === 'priorities' && <Priorities />}
      {stage === 'brief' && <Brief />}
    </div>
  );
}

/** The selected issue, with everything Task 1's agents found about it folded away. */
function IssueCard({ issue, onChange }: { issue: IssueCandidate; onChange: () => void }) {
  const data = useProject((st) => st.working);
  const name = (id: string) => data.units[id]?.name ?? data.traits[id]?.name ?? id;
  const agree = { agree: ['good', 'Statistics and feedback agree'], partial: ['warn', 'Partial agreement'], conflict: ['bad', 'Sources conflict'] }[issue.agreement] ?? ['', issue.agreement];
  return (
    <div className="card soft" style={{ marginBottom: 14 }}>
      <div className="row">
        <span className="chip blue">Selected issue</span>
        <b className="grow">{issue.title}</b>
        <button className="btn xs ghost" onClick={onChange}>Change</button>
      </div>
      <div className="row wrap" style={{ gap: 6, marginTop: 8 }}>
        <span className={`chip ${agree[0]}`}>{agree[1]}</span>
        <span className="chip">confidence {Math.round(issue.confidence * 100)}%</span>
        {issue.affected.map((id) => <span key={id} className="chip purple">{name(id)}</span>)}
      </div>
      <Fold quiet title="What Task 1 found about this issue" count={`${issue.quant.length + issue.qual.length} findings`} className="issue-fold">
        <p className="small">{issue.summary}</p>
        {issue.conditions && <div className="small"><b>Where it shows:</b> {issue.conditions}</div>}
        {issue.agreementNote && <div className="small"><b>Statistics vs feedback:</b> {issue.agreementNote}</div>}
        <div className="grid2" style={{ alignItems: 'start' }}>
          <div>
            <h4 style={{ marginBottom: 4 }}>Quantitative</h4>
            {issue.quant.length ? issue.quant.map((q, k) => <div key={k} className="quote">{q}</div>) : <div className="small muted">none</div>}
          </div>
          <div>
            <h4 style={{ marginBottom: 4 }}>Qualitative</h4>
            {issue.qual.length ? issue.qual.map((q, k) => <div key={k} className="quote">{q}</div>) : <div className="small muted">none</div>}
          </div>
        </div>
      </Fold>
    </div>
  );
}

function Priorities() {
  const s = useProject();
  return (
    <div className="stack">
      <div className="grid2" style={{ alignItems: 'start' }}>
        <WeightsCard />
        <div className="col" style={{ gap: 14 }}>
          <PrioritiesCard />
          <LimitsCard />
        </div>
      </div>
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <button className="btn" onClick={() => s.set({ t2Stage: 'perspectives' })}><Icon.back /> Back</button>
        <button className="btn primary" onClick={() => s.set({ t2Stage: 'brief' })}>Generate the brief <Icon.arrow /></button>
      </div>
    </div>
  );
}
