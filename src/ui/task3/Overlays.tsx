import { useEffect, useMemo, useState, type ReactNode } from 'react';
import type { CallLog, NegotiationRecord, StanceLabel } from '../../negotiation/types';
import { STANCE_RANK } from '../../negotiation/rules';
import { Icon, JsonView } from '../common';
import {
  callWord,
  changeText,
  changesAt,
  CONCERN_STATUS,
  concerns,
  concernTitle,
  groupOf,
  limitWords,
  roundName,
  roundsOf,
  SEVERITY,
  STANCE,
  supportLine,
  weightPct,
  type StanceGroup,
} from './format';
import { testInSandbox, useNegotiation } from './negotiation';
import { CommunityAgent, StanceIcons } from './agents';
import { RichText, Thoughts } from './text';

/** A panel over the right side of the page: Esc, the × or a click outside closes it. */
function Drawer({ title, sub, children }: { title: ReactNode; sub?: ReactNode; children: ReactNode }) {
  const close = () => useNegotiation.getState().set({ overlay: null });
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && useNegotiation.getState().set({ overlay: null });
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, []);
  return (
    <>
      <div className="drawer-bg" onClick={close} />
      <aside className="drawer neg-drawer" role="dialog" aria-label={typeof title === 'string' ? title : 'Details'}>
        <div className="head">
          <div className="grow">
            <h3>{title}</h3>
            {sub && <div className="small muted" style={{ marginTop: 2 }}>{sub}</div>}
          </div>
          <button className="btn ghost sm" onClick={close} aria-label="Close"><Icon.x /></button>
        </div>
        <div className="body">{children}</div>
      </aside>
    </>
  );
}

function StanceBadge({ s }: { s: StanceLabel }) {
  const st = STANCE[s];
  return <span className={`neg-pill ${st.tone}`}>{st.icon} {st.word}</span>;
}

interface Entry {
  round: number;
  seq: number;
  /** the filters it shows under (a concession is both agreed and compromised) */
  groups: StanceGroup[];
  stance?: StanceLabel;
  title: string;
  body: string;
  note?: string | null;
}

/** Everything one community said and did in the negotiation, in order. */
function entriesFor(rec: NegotiationRecord, id: string): Entry[] {
  const reps = new Set(rec.setup.communities.find((c) => c.id === id)?.representatives.map((r) => r.id) ?? []);
  const out: Entry[] = [];
  const lastStance = new Map<string, Entry>();
  for (const e of rec.events) {
    const base = { round: e.round, seq: e.seq };
    switch (e.type) {
      case 'assessment':
        if (e.data.community === id)
          out.push({ ...base, groups: [], title: 'First take on the issue', body: e.data.summary, note: e.data.concerns.map((k) => `${concernTitle(rec, k.concern)}: ${SEVERITY[k.severity].word.toLowerCase()}`).join(' · ') });
        break;
      case 'concern_raised':
        if (e.data.community === id) out.push({ ...base, groups: [], title: 'Raised a new concern', body: e.data.concern.text });
        break;
      case 'idea':
        if (e.data.community === id) out.push({ ...base, groups: [], title: `Suggested ${changeText(rec.setup, e.data.changes)}`, body: e.data.rationale });
        break;
      case 'stance':
        // a corrected answer replaces the first one for the same option and round
        if (e.data.community === id)
          lastStance.set(`${e.round}|${e.data.label}`, {
            ...base,
            groups: [groupOf(e.data.stance)],
            stance: e.data.stance,
            title: `Option ${e.data.label} · ${changeText(rec.setup, changesAt(rec, e.data.label, e.round))}`,
            body: e.data.why,
            note: e.data.wouldChangeIf ? `Would change if: ${e.data.wouldChangeIf}` : null,
          });
        break;
      case 'suggested_edit':
        if (e.data.community === id)
          out.push({ ...base, groups: ['compromised'], title: e.data.candidate ? `Counterproposal on option ${e.data.candidate}` : 'Counterproposal', body: `Would accept ${changeText(rec.setup, e.data.changes)}.`, note: e.data.why });
        break;
      case 'trade_offer':
        if (e.data.community === id)
          out.push({
            ...base,
            groups: ['compromised'],
            title: 'Trade offer',
            body: `Would give ground on ${e.data.give.map((k) => concernTitle(rec, k)).join(', ') || '–'} to secure ${e.data.get.map((k) => concernTitle(rec, k)).join(', ') || '–'}.`,
            note: e.data.note,
          });
        break;
      case 'concern_status':
        // giving up a concern is a compromise too
        if (reps.has(e.data.by) || e.data.by === id)
          out.push({ ...base, groups: e.data.status === 'withdrawn' ? ['compromised'] : [], title: `${concernTitle(rec, e.data.concern)}: ${CONCERN_STATUS[e.data.status].word.toLowerCase()}`, body: e.data.why });
        break;
    }
  }
  // a stance that moved toward agreement on the same option since the round before is a concession: it counts as a
  // compromise as well (e.g. opposed in round 1, accepted the revision in round 2)
  const stancesInOrder = [...lastStance.values()].sort((a, b) => a.round - b.round || a.seq - b.seq);
  const before = new Map<string, StanceLabel>();
  for (const e of stancesInOrder) {
    const label = e.title.match(/^Option ([A-H])/)?.[1] ?? '';
    const prev = before.get(label);
    const a = prev ? STANCE_RANK[prev] : null;
    const b = e.stance ? STANCE_RANK[e.stance] : null;
    if (prev && a != null && b != null && b > a) {
      if (!e.groups.includes('compromised')) e.groups.push('compromised');
      e.note = [`Moved from ${STANCE[prev].word.toLowerCase()} to ${STANCE[e.stance!].word.toLowerCase()}.`, e.note].filter(Boolean).join(' ');
    }
    if (e.stance) before.set(label, e.stance);
  }
  return [...out, ...stancesInOrder].sort((a, b) => a.round - b.round || a.seq - b.seq);
}

const GROUPS: { id: StanceGroup | 'all'; word: string; none: string }[] = [
  { id: 'all', word: 'Everything', none: 'Nothing matches.' },
  { id: 'agreed', word: 'Agreed', none: 'They accepted no option here.' },
  { id: 'compromised', word: 'Compromised', none: 'No compromise here: no acceptance with conditions, counterproposal, trade offer, move toward agreement or withdrawn concern.' },
  { id: 'opposed', word: 'Opposed', none: 'They opposed no option here.' },
  { id: 'no_stake', word: 'No stake', none: 'They said “no stake” on no option here.' },
];

/** One community: its concerns, what it did (filter by round, by stance, or search), its thought process and answers. */
export function CommunityOverlay({ rec, id, round }: { rec: NegotiationRecord; id: string; round: number | null }) {
  const set = useNegotiation((s) => s.set);
  const [group, setGroup] = useState<StanceGroup | 'all'>('all');
  const [q, setQ] = useState('');
  const c = rec.setup.communities.find((x) => x.id === id);
  const all = useMemo(() => entriesFor(rec, id), [rec, id]);
  if (!c) return null;
  const rounds = roundsOf(rec);
  const mine = [...concerns(rec).values()].filter((k) => k.community === id);
  const needle = q.trim().toLowerCase();
  const matches = (e: Entry) => (round === null || e.round === round) && (!needle || `${e.title} ${e.body} ${e.note ?? ''}`.toLowerCase().includes(needle));
  const inGroup = (e: Entry, g: StanceGroup | 'all') => g === 'all' || e.groups.includes(g);
  const shown = all.filter((e) => matches(e) && inGroup(e, group));
  const count = (g: StanceGroup | 'all') => all.filter((e) => matches(e) && inGroup(e, g)).length;
  const reps = new Set(c.representatives.map((r) => r.id));
  const calls = rec.calls.filter((k) => k.agent && reps.has(k.agent) && (round === null || k.round === round));
  return (
    <Drawer title={<span className="row" style={{ gap: 8 }}><CommunityAgent rec={rec} id={id} size={24} />{c.name}</span>} sub={<>{weightPct(rec, id)} of your weight (Task 2) · {c.description}</>}>
      <section>
        <h4>Their concerns</h4>
        <div className="col" style={{ gap: 6, marginTop: 6 }}>
          {mine.map((k) => (
            <div key={k.id} className="neg-entry">
              <div className="neg-head">
                <span className={`chip ${SEVERITY[k.severity].tone}`}>{SEVERITY[k.severity].word}</span>
                <b className="grow">{k.title}</b>
                {k.status && <span className={`chip ${CONCERN_STATUS[k.status].tone}`}>{CONCERN_STATUS[k.status].word} at the end</span>}
              </div>
              <div className="small">{k.text}</div>
              <div className="tiny muted">
                {k.stated ? 'Limit their agent stated at the start: ' : 'Limit: '}
                {limitWords(rec.setup, k.limit)}
              </div>
            </div>
          ))}
        </div>
      </section>
      <section>
        <div className="row wrap" style={{ gap: 6 }}>
          <h4 className="grow">What they did</h4>
          <div className="neg-steps small">
            <button className={round === null ? 'on' : ''} onClick={() => set({ overlay: { kind: 'community', id, round: null } })}>All rounds</button>
            {rounds.map((r) => (
              <button key={r} className={round === r ? 'on' : ''} onClick={() => set({ overlay: { kind: 'community', id, round: r } })}>{roundName(r)}</button>
            ))}
          </div>
        </div>
        <div className="row wrap" style={{ gap: 6, marginTop: 8 }}>
          {GROUPS.filter((g) => g.id !== 'no_stake' || count('no_stake') > 0 || group === 'no_stake').map((g) => (
            <button key={g.id} className={`chip click ${group === g.id ? 'on' : ''} ${count(g.id) ? '' : 'empty'}`} onClick={() => setGroup(g.id)}>
              {g.word} <span className="neg-count">{count(g.id)}</span>
            </button>
          ))}
          <input className="input grow" style={{ minWidth: 160 }} placeholder="Search their reasons…" value={q} onChange={(e) => setQ(e.target.value)} />
        </div>
        <div className="col" style={{ gap: 6, marginTop: 8 }}>
          {shown.length === 0 && <p className="small muted">{needle ? 'Nothing matches.' : GROUPS.find((g) => g.id === group)?.none}</p>}
          {shown.map((e, i) => (
            <div key={`${e.seq}-${i}`}>
              {(i === 0 || shown[i - 1].round !== e.round) && <div className="neg-round-h">{roundName(e.round)}</div>}
              <div className="neg-entry">
                <div className="row wrap">
                  <b className="grow">{e.title}</b>
                  {e.stance && <StanceBadge s={e.stance} />}
                </div>
                <div className="small"><RichText text={e.body} rec={rec} /></div>
                {e.note && <div className="tiny muted"><RichText text={e.note} rec={rec} /></div>}
              </div>
            </div>
          ))}
        </div>
      </section>
      <section>
        <h4>Thought process and answers{round !== null ? ` · ${roundName(round)}` : ''}</h4>
        <p className="tiny muted">What the agent was asked, the reasoning summary the model returned (when it returned one) and its answer as sent.</p>
        <Calls rec={rec} calls={calls} />
      </section>
    </Drawer>
  );
}

/** One final option: who accepts it and why, where it sits against the limits, and why the drafter wrote it. */
export function OptionOverlay({ rec, label, live }: { rec: NegotiationRecord; label: string; live?: boolean }) {
  const set = useNegotiation((s) => s.set);
  const o = rec.views.outcomes.find((x) => x.label === label);
  if (!o) return null;
  const cand = rec.views.candidates.find((c) => c.label === label);
  const v = cand?.versions.at(-1);
  const moved = [...rec.events].reverse().find((e) => e.type === 'candidate' && e.data.label === label && e.data.movedFrom);
  const cs = [...rec.setup.communities].sort((a, b) => (rec.views.weights[b.id] ?? 0) - (rec.views.weights[a.id] ?? 0));
  const outsideFor = (o.outsideFor ?? []).map((x) => rec.setup.communities.find((c) => c.id === x.community)?.name ?? x.community);
  return (
    <Drawer title={<><span className="neg-label sm" style={{ display: 'inline-grid', marginRight: 8 }}>{label}</span>{changeText(rec.setup, o.changes)}</>} sub={supportLine(rec, o)}>
      <section>
        <h4 style={{ marginBottom: 6 }}>What each community says</h4>
        <StanceIcons rec={rec} o={o} />
        <div className="col" style={{ gap: 6, marginTop: 8 }}>
          {cs.map((c) => {
            const s = o.stances[c.id];
            return (
              <div key={c.id} className="neg-entry">
                <div className="neg-head">
                  <CommunityAgent rec={rec} id={c.id} />
                  <button className="linklike grow" onClick={() => set({ overlay: { kind: 'community', id: c.id, round: null } })}>{c.name}</button>
                  <span className="tiny muted neg-w">{weightPct(rec, c.id)}</span>
                  {s ? <StanceBadge s={s.stance} /> : <span className="neg-pill">no answer</span>}
                </div>
                {s && <div className="small"><RichText text={s.why} rec={rec} /></div>}
                {s?.wouldChangeIf && <div className="tiny muted">Would change if: <RichText text={s.wouldChangeIf} rec={rec} /></div>}
              </div>
            );
          })}
        </div>
      </section>
      <section>
        <h4>Against the limits</h4>
        <ul className="neg-checks">
          <li className={o.hard.length ? 'bad' : 'good'}>{o.hard.length ? `Breaks your hard limit: ${o.hard.join('; ')}` : 'Stays within your hard limits.'}</li>
          {o.soft.length > 0 && <li className="warn">Outside your soft limit: {o.soft.join('; ')}</li>}
          {o.fitsAll === true && (
            <li className="good">
              Inside what every community said it can live with
              {o.fit != null ? `, and ${Math.round(o.fit)}% of the way to what they ideally want, weighted by your priorities. Among options everyone accepts, the closest comes first.` : '.'}
            </li>
          )}
          {outsideFor.length > 0 && <li className="warn">Outside what {outsideFor.join(', ')} can live with.</li>}
        </ul>
      </section>
      {v && (
        <section>
          <h4>Why the drafter proposed it</h4>
          {moved && moved.type === 'candidate' && moved.data.movedFrom && (
            <p className="tiny muted">The drafter wrote this as a revision of option {moved.data.movedFrom.label}; the chair kept {moved.data.movedFrom.label} on the table and listed the revision as option {label}.</p>
          )}
          <p className="small"><RichText text={v.rationale} rec={rec} /></p>
          {v.expectedEffect && <p className="small muted" style={{ marginTop: 4 }}>Expected effect: <RichText text={v.expectedEffect} rec={rec} /></p>}
          {cand && cand.versions.length > 1 && <p className="tiny muted" style={{ marginTop: 4 }}>Revised {cand.versions.length - 1}× during the negotiation.</p>}
        </section>
      )}
      {!live && (
        <div className="row" style={{ justifyContent: 'flex-end' }}>
          <button className="btn primary" onClick={() => testInSandbox(rec, o)}>Test option {label} in the sandbox <Icon.arrow /></button>
        </div>
      )}
    </Drawer>
  );
}

/** The drafter in one round: its reasoning summary and its answer. */
export function DrafterOverlay({ rec, round }: { rec: NegotiationRecord; round: number }) {
  const calls = rec.calls.filter((c) => c.role === 'drafter' && c.round === round);
  return (
    <Drawer title={`The drafter · ${roundName(round)}`} sub="The mediator agent: it sees every community’s concerns and writes the options.">
      <Calls rec={rec} calls={calls} open />
    </Drawer>
  );
}

function parse(text: string | null): unknown {
  if (!text) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function Calls({ rec, calls, open }: { rec: NegotiationRecord; calls: CallLog[]; open?: boolean }) {
  if (!calls.length) return <p className="small muted">No model calls recorded here.</p>;
  return (
    <div className="col" style={{ gap: 6, marginTop: 6 }}>
      {calls.map((c, i) => {
        const json = parse(c.response);
        return (
          <details key={i} className="neg-call" open={open && i === 0}>
            <summary>
              <b>{roundName(c.round)}</b> · {callWord(c)}{' '}
              {c.reasoning ? <span className="chip purple">thought process</span> : null} {!c.ok && <span className="chip bad">failed</span>}
            </summary>
            {c.reasoning ? (
              <>
                <h5>Thought process (the model’s reasoning summary)</h5>
                <Thoughts text={c.reasoning} />
              </>
            ) : (
              <p className="tiny muted" style={{ marginTop: 6 }}>The model returned no reasoning summary for this answer.</p>
            )}
            <h5>Answer as sent</h5>
            {json ? <JsonView value={json} /> : <pre className="neg-pre">{c.response ?? c.error ?? '(no answer)'}</pre>}
            <details style={{ marginTop: 6 }}>
              <summary className="tiny">What the agent was given</summary>
              <pre className="neg-pre">{`${c.system}\n\n${c.user}`}</pre>
            </details>
            <p className="tiny muted" style={{ marginTop: 4 }}>
              {(c.usage.input + c.usage.output).toLocaleString()} tokens{c.usage.cost != null ? ` · $${c.usage.cost.toFixed(4)}` : ''} · {(c.ms / 1000).toFixed(1)} s{rec.config.model ? ` · ${rec.config.model}` : ''}
            </p>
          </details>
        );
      })}
    </div>
  );
}
