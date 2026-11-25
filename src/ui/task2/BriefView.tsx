/*
 * Task 2 · Confirm the brief: a last look at everything the negotiation will use, in four small blocks — the
 * communities at the table (one line each), how the weight is shared (a donut), the design priorities and the hard
 * limits — and the negotiation-brief.json folded away with Copy and Download.
 */
import { useMemo, type CSSProperties } from 'react';
import { buildBrief } from '../../agents/brief';
import { useProject } from '../../store/project';
import { Icon, JsonView, download } from '../common';
import { Fold } from '../editing';
import { AgentIcon } from '../task3/agents';
import { atTable, concernLabel, Dir, personaLooks, scopeText } from './Personas';
import { limitMeaning } from './Settings';

/** How the weight is shared: one ring segment per community at the table, in its agent's colour. */
function WeightDonut({ parts }: { parts: { id: string; name: string; weight: number; color: string }[] }) {
  const total = parts.reduce((a, p) => a + p.weight, 0);
  const r = 54;
  const C = 2 * Math.PI * r;
  const gap = parts.length > 1 ? 3 : 0;
  let at = 0;
  return (
    <svg viewBox="0 0 140 140" width="150" height="150" role="img" aria-label="How the weight is shared">
      <circle cx="70" cy="70" r={r} fill="none" stroke="var(--surface-3)" strokeWidth="20" />
      {total > 0 &&
        parts.map((p) => {
          const len = (p.weight / total) * C;
          const seg = (
            <circle key={p.id} cx="70" cy="70" r={r} fill="none" stroke={p.color} strokeWidth="20" strokeDasharray={`${Math.max(len - gap, 0)} ${C}`} strokeDashoffset={-at} transform="rotate(-90 70 70)">
              <title>{`${p.name}: ${p.weight} of ${total}`}</title>
            </circle>
          );
          at += len;
          return seg;
        })}
      <text x="70" y="68" textAnchor="middle" className="donut-n">{total}</text>
      <text x="70" y="86" textAnchor="middle" className="donut-l">points</text>
    </svg>
  );
}

export function Brief() {
  const s = useProject();
  const issue = s.issues.find((i) => i.id === s.selectedIssueId)!;
  const brief = useMemo(
    () => buildBrief({ issue, communities: s.communities, priorities: s.priorities.filter((p) => p.text.trim()), limits: s.limits, format: s.format, data: s.working, now: s.brief?.createdAt }),
    [issue, s.communities, s.priorities, s.limits, s.format, s.working, s.brief?.createdAt],
  );
  const json = JSON.stringify(brief, null, 2);
  const looks = useMemo(() => personaLooks(s.communities), [s.communities]);
  const table = s.communities.filter(atTable);
  const priorities = s.priorities.filter((p) => p.text.trim());
  const limits = s.limits.filter((l) => l.trim());
  const approve = () => {
    const b = { ...brief, createdAt: new Date().toISOString() };
    s.set({ brief: b, briefApproved: true });
    s.remember('T2', 'Negotiation brief approved', `${b.agents.length} perspective agents · ${b.designer.priorities.length} priorities · ${b.designer.hardLimits.text.length} hard limits`);
    s.go('t3');
  };
  return (
    <div className="stack">
      <div className="brief-grid">
        <section className="card brief-block">
          <div className="card-head">
            <Icon.users />
            <h3 className="grow">Communities at the table</h3>
            <span className="chip">{table.length}</span>
          </div>
          <div className="col" style={{ gap: 6 }}>
            {table.map((c) => {
              const look = looks.get(c.id)!;
              const i = c.concerns.findIndex((t) => t.trim());
              const more = c.concerns.filter((t) => t.trim()).length - 1;
              return (
                <div key={c.id} className="brief-comm" style={{ '--pc': look.color } as CSSProperties}>
                  <AgentIcon mark={look.mark} color={look.color} size={26} title={c.name} />
                  <div className="grow" style={{ minWidth: 0 }}>
                    <div className="row" style={{ gap: 6 }}>
                      <b className="small">{c.name}</b>
                      <span className="tiny muted one-line">{scopeText(c)}</span>
                      {c.representatives.length > 1 && <span className="chip">{c.representatives.length} voices</span>}
                    </div>
                    <div className="one-line small" title={c.concerns.filter((t) => t.trim()).join('\n')}>
                      <Dir d={c.concernNotes?.[i]?.direction} />
                      {concernLabel(c, i)}
                    </div>
                  </div>
                  {more > 0 && <span className="tiny muted" title={c.concerns.map((t, j) => (t.trim() && j !== i ? concernLabel(c, j) : '')).filter(Boolean).join('\n')}>+{more}</span>}
                </div>
              );
            })}
            {table.length < 2 && <p className="small" style={{ color: 'var(--warn)' }}>A negotiation needs at least two communities at the table.</p>}
          </div>
        </section>

        <section className="card brief-block brief-weights">
          <div className="card-head">
            <Icon.bars />
            <h3 className="grow">Weights</h3>
          </div>
          <div className="row grow" style={{ gap: 16, alignItems: 'center' }}>
            <WeightDonut parts={table.map((c) => ({ id: c.id, name: c.name, weight: c.weight, color: looks.get(c.id)!.color }))} />
            <div className="col grow" style={{ gap: 6 }}>
              {table.map((c) => (
                <div key={c.id} className="row small" style={{ gap: 7 }}>
                  <AgentIcon mark={looks.get(c.id)!.mark} color={looks.get(c.id)!.color} size={18} title={c.name} />
                  <span className="grow one-line">{c.name}</span>
                  <b>{c.weight}</b>
                </div>
              ))}
            </div>
          </div>
        </section>

        <section className="card brief-block">
          <div className="card-head">
            <span className="setting-icon prio"><Icon.up /></span>
            <h3 className="grow">Design priorities</h3>
            <span className="chip blue">{priorities.length} ranked</span>
          </div>
          <ol className="setting-list wrap">
            {priorities.map((p, i) => (
              <li key={p.id}>
                <span className="n">{i + 1}</span>
                <span className="t">{p.text}</span>
              </li>
            ))}
          </ol>
          {!priorities.length && <p className="small muted">No priorities.</p>}
        </section>

        <section className="card brief-block">
          <div className="card-head">
            <span className="setting-icon limit"><Icon.warn /></span>
            <h3 className="grow">Hard limits</h3>
            <span className="chip">{limits.length} rule{limits.length === 1 ? '' : 's'}</span>
          </div>
          <ul className="setting-list wrap">
            {limits.map((l, i) => {
              const m = limitMeaning(l, s.working);
              return (
                <li key={i} title={m ? `Checked by code: ${m}` : 'Agents read it as text; code cannot check it.'}>
                  {m ? <span className="limit-ok"><Icon.check /></span> : <span className="n dot" />}
                  <span className="t">{l}</span>
                </li>
              );
            })}
          </ul>
          {!limits.length && <p className="small muted">No hard limits.</p>}
        </section>
      </div>

      <Fold
        quiet
        title={<span className="mono">negotiation-brief.json</span>}
        actions={
          <>
            <button type="button" className="btn xs" onClick={() => navigator.clipboard?.writeText(json)}><Icon.copy /> Copy</button>
            <button type="button" className="btn xs" onClick={() => download('negotiation-brief.json', json)}><Icon.download /> Download</button>
          </>
        }
      >
        <JsonView value={brief} />
      </Fold>

      {s.briefApproved && <div className="banner good"><Icon.check /> Approved and saved to shared memory. You can still edit and re-approve during later iterations.</div>}
      <div className="row" style={{ justifyContent: 'space-between' }}>
        <button className="btn" onClick={() => s.set({ t2Stage: 'priorities' })}><Icon.back /> Back</button>
        <button className="btn primary" disabled={table.length < 2} onClick={approve}><Icon.check /> Approve brief</button>
      </div>
    </div>
  );
}
