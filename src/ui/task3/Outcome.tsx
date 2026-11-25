import { useState } from 'react';
import { baselineData } from '../../data';
import { SCENARIOS as BOARDS } from '../../mock/proposals';
import type { CandidateOutcome, NegotiationRecord } from '../../negotiation/types';
import { useProject } from '../../store/project';
import { Icon } from '../common';
import {
  agreedOptions,
  changeText,
  closestAgreed,
  closestAmongEquals,
  concerns,
  duration,
  money,
  orderedOutcomes,
  outcomeOf,
  rangeLine,
  roundsOf,
  STANCE,
  strategyName,
  weightPct,
} from './format';
import { AgentLegend, CommunityAgent, StanceIcons } from './agents';
import { testInSandbox, useNegotiation } from './negotiation';
import { RichText } from './text';

const HERO_ICON = { good: '✓', warn: '!', bad: '✕' };

/** How the run ended, in one look: the outcome, the agreed change, and the next step. */
export function Hero({ rec, showStrategy }: { rec: NegotiationRecord; showStrategy?: boolean }) {
  const o = outcomeOf(rec);
  // the agreed options in the order of the options row: the one closest to the designer's priorities first
  const agreed = orderedOutcomes(rec).filter((x) => agreedOptions(rec).includes(x));
  const range = rangeLine(rec);
  return (
    <section className={`card neg-hero ${o.tone}`}>
      <div className="neg-hero-icon">{HERO_ICON[o.tone]}</div>
      <div className="grow">
        <h2>{o.title}</h2>
        {agreed.length > 0 && <div className="neg-hero-change">{agreed.map((a) => changeText(rec.setup, a.changes)).join('   or   ')}</div>}
        {o.detail && <p className="small" style={{ marginTop: 4 }}>{o.detail}</p>}
        {range && <p className="small muted" style={{ marginTop: 2 }}>{range}</p>}
        <p className="tiny muted" style={{ marginTop: 6 }}>
          {[
            showStrategy ? strategyName(rec.scenarioId) : '',
            `${rec.views.stop.rounds} ${rec.views.stop.rounds === 1 ? 'round' : 'rounds'}`,
            duration(rec.startedAt, rec.finishedAt),
            rec.usage.cost != null ? money(rec.usage.cost) : '',
          ].filter(Boolean).join(' · ')}
        </p>
      </div>
      {agreed[0] && (
        <button className="btn primary" onClick={() => testInSandbox(rec, agreed[0])}>Test option {agreed[0].label} in the sandbox <Icon.arrow /></button>
      )}
    </section>
  );
}

/** The final options, best supported first; each opens with every community's reasons. */
export function OptionsRow({ rec, live }: { rec: NegotiationRecord; live?: boolean }) {
  const outs = orderedOutcomes(rec);
  return (
    <section>
      <div className="neg-sec"><h3>{live ? 'Options on the table so far' : 'Final options'}</h3><span className="tiny muted">Click an option to see every community’s reasons.</span></div>
      {outs.length === 0 ? <p className="small muted">{live ? 'The drafter has not written options yet.' : 'No option was left on the table.'}</p> : (
        <>
          <AgentLegend rec={rec} />
          <div className="neg-options">{outs.map((o) => <OptionCard key={o.label} rec={rec} o={o} live={live} />)}</div>
        </>
      )}
      {!live && <OwnChange rec={rec} />}
    </section>
  );
}

/** None of the options? The designer can always bring their own change to the sandbox. */
function OwnChange({ rec }: { rec: NegotiationRecord }) {
  const s = useProject();
  const [custom, setCustom] = useState('');
  const own = () => {
    s.set({
      working: baselineData(),
      placements: BOARDS[0].placements.map((x) => ({ ...x, hex: { ...x.hex } })),
      scenarioName: BOARDS[0].name,
      proposal: { id: 'own', title: custom.trim() || 'Designer’s own change', origin: 'designer', rationale: 'Written by the designer after the negotiation; edit numbers in the Balance editor.' },
    });
    s.remember('T3', `After the negotiation (${rec.scenarioId}) the designer wrote an own change: ${custom.trim() || 'untitled'}`);
    s.go('t4');
  };
  return (
    <div className="neg-own">
      <span className="neg-label own">+</span>
      <div className="neg-own-text"><b>Your own change</b><span className="small muted">None of these? Note what you would change and set the numbers in the sandbox.</span></div>
      <input className="input grow" placeholder="e.g. Riftbeast 7+ growth −6%" value={custom} onChange={(e) => setCustom(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && own()} />
      <button className="btn sm" onClick={own}>Open sandbox <Icon.arrow /></button>
    </div>
  );
}

function OptionCard({ rec, o, live }: { rec: NegotiationRecord; o: CandidateOutcome; live?: boolean }) {
  const set = useNegotiation((s) => s.set);
  const agreed = agreedOptions(rec).includes(o);
  const open = () => set({ overlay: { kind: 'option', label: o.label } });
  return (
    <div className={`neg-opt ${agreed ? 'agreed' : ''}`} role="button" tabIndex={0} onClick={open} onKeyDown={(e) => e.key === 'Enter' && open()}>
      <div className="row" style={{ alignItems: 'flex-start' }}>
        <span className="neg-label">{o.label}</span>
        <b className="grow neg-opt-change">{changeText(rec.setup, o.changes)}</b>
      </div>
      {(closestAgreed(rec) === o.label || closestAmongEquals(rec).has(o.label)) && (
        <span className="chip good" style={{ alignSelf: 'flex-start' }} title="Another option got the same answers from every community; this one comes closer to what the communities ideally want, weighted by your priorities, so it is listed first.">Closest to your priorities</span>
      )}
      <StanceIcons rec={rec} o={o} />
      {o.hard.length > 0 && <div className="tiny" style={{ color: 'var(--bad)' }}><Icon.warn /> Breaks your hard limit</div>}
      {!live && (
        <div className="row" style={{ justifyContent: 'flex-end', marginTop: 'auto' }}>
          <button className="btn xs" onClick={(e) => { e.stopPropagation(); testInSandbox(rec, o); }}>Test in sandbox <Icon.arrow /></button>
        </div>
      )}
    </div>
  );
}

/** The communities: where each stands on every final option; each opens with everything it said and did. */
export function CommunitiesRow({ rec }: { rec: NegotiationRecord }) {
  const set = useNegotiation((s) => s.set);
  const outs = orderedOutcomes(rec);
  const ks = [...concerns(rec).values()];
  const cs = [...rec.setup.communities].sort((a, b) => (rec.views.weights[b.id] ?? 0) - (rec.views.weights[a.id] ?? 0));
  return (
    <section>
      <div className="neg-sec"><h3>Communities</h3><span className="tiny muted">Click a community for its concerns, everything it did, its thought process and its answers.</span></div>
      <div className="neg-comms">
        {cs.map((c) => {
          const mine = ks.filter((k) => k.community === c.id);
          const open = mine.filter((k) => k.status === 'open' || k.status === 'unresolved').length;
          const go = () => set({ overlay: { kind: 'community', id: c.id, round: null } });
          return (
            <div key={c.id} className="neg-comm" role="button" tabIndex={0} onClick={go} onKeyDown={(e) => e.key === 'Enter' && go()}>
              <div className="neg-head"><CommunityAgent rec={rec} id={c.id} /><b className="grow">{c.name}</b><span className="tiny muted neg-w">{weightPct(rec, c.id)}</span></div>
              <div className="row wrap" style={{ gap: 4 }}>
                {outs.map((o) => {
                  const s = o.stances[c.id];
                  return (
                    <span key={o.label} className={`neg-pill ${s ? STANCE[s.stance].tone : ''}`} title={`Option ${o.label}: ${s ? STANCE[s.stance].word.toLowerCase() : 'no answer'}`}>
                      {o.label} {s ? STANCE[s.stance].icon : '–'}
                    </span>
                  );
                })}
              </div>
              <div className="tiny muted">
                {mine[0]?.title ?? 'No concerns'}
                {mine.length > 1 ? ` + ${mine.length - 1} more` : ''}
                {open ? ` · ${open} still open` : ''}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

/** The rapporteur's summary; each cited round opens in the gallery. */
export function Summary({ rec }: { rec: NegotiationRecord }) {
  const set = useNegotiation((s) => s.set);
  const rounds = roundsOf(rec);
  const roundOf = new Map(rec.events.map((e) => [e.id, e.round]));
  const goTo = (r: number) => {
    set({ slide: Math.max(0, rounds.indexOf(r)) });
    document.getElementById('neg-gallery')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
  };
  return (
    <details className="card neg-fold">
      <summary><b>Summary for the designer</b> <span className="tiny muted">written by the rapporteur agent; code checks that it cites the record</span></summary>
      {rec.views.summary.length === 0 ? <p className="small muted" style={{ marginTop: 8 }}>No summary.</p> : (
        <ul className="neg-summary">
          {rec.views.summary.map((x, i) => {
            const cited = [...new Set(x.cites.map((c) => roundOf.get(c)).filter((r): r is number => r != null))].sort((a, b) => a - b);
            return (
              <li key={i}>
                <RichText text={x.text} rec={rec} />
                {cited.map((r) => <button key={r} className="neg-cite" onClick={() => goTo(r)}>{r === 0 ? 'start' : `round ${r}`}</button>)}
              </li>
            );
          })}
        </ul>
      )}
    </details>
  );
}

