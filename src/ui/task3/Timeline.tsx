import type { EventOf, EventType, FlagKind, NegEvent, NegotiationRecord } from '../../negotiation/types';
import { Icon } from '../common';
import { CommunityAgent } from './agents';
import { byWeight, changeText, changesAt, communityName, concerns, concernTitle, limitWords, outcomeOf, roundName, roundsOf, SEVERITY, STANCE, stopWords, weightPct } from './format';
import { useNegotiation } from './negotiation';
import { RichText } from './text';

const only = <T extends EventType>(evs: NegEvent[], t: T) => evs.filter((e): e is EventOf<T> => e.type === t);

/** the offline agents start their summary with their own name, which the tile already shows */
const withoutName = (text: string, name: string) => (text.startsWith(`${name}: `) ? text.slice(name.length + 2) : text);

/** What the chair did, in plain words (the full detail is in the tooltip and under Checks and diagnostics). */
const CHAIR_WORDS: Partial<Record<FlagKind, string>> = {
  revision_moved: 'Kept an option that had to stay on the table, and listed the drafter’s revision of it as a new option.',
  revision_left_out: 'Left out a revision of an option that had to stay: the table had no room for it.',
  protected_kept: 'Put back an option the drafter had dropped although it had to stay.',
  dropped_best_option: 'Put back the only option one community could accept.',
  inconsistent_status: 'Reopened a concern whose community still objected because of it.',
  candidate_rejected: 'Turned down an option that broke the rules of the table.',
  fact_check: 'Sent an answer back once to correct a claim that did not match the record.',
  retry: 'Asked an agent again after an answer it could not use.',
  invalid_output: 'Could not use part of an answer.',
  llm_error: 'A model call failed.',
};

/** The negotiation round by round, one slide at a time (← → or the round tabs). */
/** `live`: the run is still going (what it is doing now); the last slide is the round in progress */
export function RoundGallery({ rec, live }: { rec: NegotiationRecord; live?: string }) {
  const slide = useNegotiation((s) => s.slide);
  const set = useNegotiation((s) => s.set);
  const rounds = roundsOf(rec);
  const i = Math.min(slide, rounds.length - 1);
  const r = rounds[i];
  const go = (j: number) => set({ slide: Math.max(0, Math.min(rounds.length - 1, j)) });
  return (
    <section
      id="neg-gallery"
      className="card neg-gallery"
      tabIndex={0}
      onKeyDown={(e) => {
        if (e.key === 'ArrowRight') go(i + 1);
        if (e.key === 'ArrowLeft') go(i - 1);
      }}
    >
      <div className="row wrap neg-gallery-head">
        <h3 className="grow">How the negotiation went</h3>
        <div className="neg-steps" role="tablist">
          {rounds.map((x, j) => (
            <button key={x} role="tab" aria-selected={j === i} className={j === i ? 'on' : ''} onClick={() => go(j)}>{roundName(x)}</button>
          ))}
        </div>
        <button className="btn sm" onClick={() => go(i - 1)} disabled={i === 0} aria-label="Previous round"><Icon.back /></button>
        <button className="btn sm" onClick={() => go(i + 1)} disabled={i === rounds.length - 1} aria-label="Next round"><Icon.arrow /></button>
      </div>
      {r === 0 ? <StartSlide rec={rec} /> : <RoundSlide rec={rec} round={r} last={!live && i === rounds.length - 1} />}
      {live && i === rounds.length - 1 && (
        <div className="banner info" style={{ marginTop: 12 }}><span className="spinner xs" /><div><b>In progress:</b> {live}</div></div>
      )}
    </section>
  );
}

function StartSlide({ rec }: { rec: NegotiationRecord }) {
  const set = useNegotiation((s) => s.set);
  const evs = rec.events.filter((e) => e.round === 0);
  const assessments = only(evs, 'assessment');
  const raised = only(evs, 'concern_raised');
  const agenda = only(evs, 'agenda')[0];
  const open = (id: string) => set({ overlay: { kind: 'community', id, round: 0 } });
  return (
    <>
      <p className="small muted">
        Before any option is on the table, each community looks at the issue on its own and says what matters to it
        {rec.events.some((e) => e.type === 'concern_limit') ? ' — and what its concerns mean in numbers' : ''}. Click a community for its full answer.
      </p>
      <p className="neg-sev-key tiny muted">
        How much a concern matters to them: <i className="red_line" />red line <i className="major" />important <i className="minor" />minor
      </p>
      <div className="neg-start">
        {byWeight(rec).map((c) => {
          const a = assessments.find((x) => x.data.community === c.id);
          const extra = raised.filter((x) => x.data.community === c.id);
          const items = [
            ...(a?.data.concerns ?? []).map((k) => ({ id: k.concern, severity: k.severity, isNew: false })),
            ...extra.map((x) => ({ id: x.data.concern.id, severity: x.data.concern.severity, isNew: true })),
          ];
          return (
            <div key={c.id} className="neg-tile neg-start-tile" role="button" tabIndex={0} onClick={() => open(c.id)} onKeyDown={(e) => e.key === 'Enter' && open(c.id)}>
              <div className="neg-head"><CommunityAgent rec={rec} id={c.id} /><b className="grow">{c.name}</b><span className="tiny muted neg-w">{weightPct(rec, c.id)}</span></div>
              <ul className="neg-concerns">
                {items.map((k) => {
                  const info = concerns(rec).get(k.id);
                  return (
                    <li key={k.id} className={k.severity} title={`${SEVERITY[k.severity].word}: ${info?.text ?? concernTitle(rec, k.id)}`}>
                      <span className="neg-ctext">{concernTitle(rec, k.id)}</span>
                      {k.isNew ? (
                        <span className="neg-cmeta new">new concern</span>
                      ) : info?.stated ? (
                        <span className="neg-cmeta" title={`Limit their agent stated: ${limitWords(rec.setup, info.limit)}`}>limit stated</span>
                      ) : null}
                    </li>
                  );
                })}
              </ul>
              {a && <p className="neg-tile-say"><RichText text={withoutName(a.data.summary, c.name)} rec={rec} /></p>}
            </div>
          );
        })}
      </div>
      {agenda && (
        <details className="neg-agenda">
          <summary>
            The order the drafter works through the concerns <span className="tiny muted">· {agenda.data.order.length} concerns · by community weight × importance</span>
          </summary>
          <ol>
            {agenda.data.order.map((x, i) => (
              <li key={x.concern}>
                <span className="neg-agenda-n">{i + 1}</span>
                <CommunityAgent rec={rec} id={x.community} />
                <span className="grow" title={communityName(rec.setup, x.community)}>{concernTitle(rec, x.concern)}</span>
                <span className={`chip ${SEVERITY[x.severity].tone}`}>{SEVERITY[x.severity].word}</span>
              </li>
            ))}
          </ol>
        </details>
      )}
    </>
  );
}

function RoundSlide({ rec, round, last }: { rec: NegotiationRecord; round: number; last: boolean }) {
  const set = useNegotiation((s) => s.set);
  const evs = rec.events.filter((e) => e.round === round);
  const written = only(evs, 'candidate');
  const stances = only(evs, 'stance');
  const labels = [...new Set(stances.map((s) => s.data.label).concat(written.map((c) => c.data.label)))].sort();
  const cell = (com: string, label: string) => stances.filter((s) => s.data.community === com && s.data.label === label).at(-1);
  const latest = (label: string) => [...rec.events].reverse().find((e): e is EventOf<'candidate'> => e.type === 'candidate' && e.data.label === label && e.round <= round);
  const counters = only(evs, 'suggested_edit');
  const trades = only(evs, 'trade_offer');
  const withdrawn = only(evs, 'withdrawn');
  const kept = only(evs, 'protected');
  const chair = only(evs, 'flag').filter((f) => CHAIR_WORDS[f.data.kind]);
  const chairNotes = [...new Set(chair.map((f) => f.data.kind))].map((k) => ({ k, n: chair.filter((f) => f.data.kind === k).length, detail: chair.filter((f) => f.data.kind === k).map((f) => f.data.short ?? f.data.detail).join('\n') }));
  const openCommunity = (id: string) => set({ overlay: { kind: 'community', id, round } });
  const tone = last ? outcomeOf(rec).tone : 'info';
  return (
    <>
      <div className="neg-slide">
        <div>
          <div className="row">
            <h4 className="grow">{round === 1 ? 'The drafter’s first options' : 'Options on the table'}</h4>
            <button className="btn xs ghost" onClick={() => set({ overlay: { kind: 'drafter', round } })}>The drafter’s thinking</button>
          </div>
          {labels.map((l) => {
            const c = latest(l);
            if (!c) return null;
            const fresh = written.find((w) => w.data.label === l);
            const tag = !fresh ? 'kept from before' : c.data.movedFrom ? `revision of option ${c.data.movedFrom.label}` : c.data.version > 1 ? 'revised' : round > 1 ? 'new' : '';
            return (
              <div key={l} className="neg-optline">
                <span className="neg-label sm">{l}</span>
                <div className="grow">
                  <b>{changeText(rec.setup, c.data.changes)}</b> {tag && <span className="chip">{tag}</span>}
                  <div className="tiny muted neg-clamp two"><RichText text={c.data.rationale} rec={rec} /></div>
                </div>
              </div>
            );
          })}
          {withdrawn.map((w) => (
            <p key={w.id} className="tiny muted">Option {w.data.label} was withdrawn: <RichText text={w.data.why} rec={rec} /></p>
          ))}
        </div>
        <div>
          <h4>How each community judged them</h4>
          {labels.length === 0 ? <p className="small muted">No judgements this round.</p> : (
            <table className="neg-grid">
              <thead>
                <tr><th />{labels.map((l) => <th key={l}>{l}</th>)}</tr>
              </thead>
              <tbody>
                {byWeight(rec).map((c) => (
                  <tr key={c.id}>
                    <td><span className="neg-head"><CommunityAgent rec={rec} id={c.id} size={18} /><button className="linklike" onClick={() => openCommunity(c.id)}>{c.name}</button></span></td>
                    {labels.map((l) => {
                      const s = cell(c.id, l);
                      const st = s ? STANCE[s.data.stance] : null;
                      return (
                        <td key={l}>
                          <button className={`neg-icon ${st?.tone ?? ''}`} title={`${c.name} on option ${l}: ${st ? st.word.toLowerCase() : 'no answer'}${s ? ` — ${s.data.why}` : ''}`} onClick={() => openCommunity(c.id)}>
                            {st?.icon ?? '–'}
                          </button>
                        </td>
                      );
                    })}
                  </tr>
                ))}
              </tbody>
            </table>
          )}
          <p className="tiny muted" style={{ marginTop: 6 }}>Click a community for its reasons, its thought process and its full answer this round.</p>
        </div>
      </div>
      {(counters.length > 0 || trades.length > 0) && (
        <div className="neg-moves">
          <h4>Moves toward a deal</h4>
          <ul>
            {counters.map((e) => (
              <li key={e.id}>
                <b>{communityName(rec.setup, e.data.community)}</b> would accept <b>{changeText(rec.setup, e.data.changes)}</b>
                {e.data.candidate ? <> instead of option {e.data.candidate} ({changeText(rec.setup, changesAt(rec, e.data.candidate, round))})</> : null}
                <div className="tiny muted"><RichText text={e.data.why} rec={rec} /></div>
              </li>
            ))}
            {trades.map((e) => (
              <li key={e.id}>
                <b>{communityName(rec.setup, e.data.community)}</b> offers to give ground on {e.data.give.map((k) => concernTitle(rec, k)).join(', ') || '–'} to secure {e.data.get.map((k) => concernTitle(rec, k)).join(', ') || '–'}
                {e.data.note && <div className="tiny muted"><RichText text={e.data.note} rec={rec} /></div>}
              </li>
            ))}
          </ul>
        </div>
      )}
      {(kept.length > 0 || chairNotes.length > 0) && (
        <div className="neg-chairnotes">
          <h4>What the chair did</h4>
          <ul>
            {kept.map((e) => <li key={e.id}>Kept option {e.data.label} on the table as the best-supported option so far.</li>)}
            {chairNotes.map((x) => (
              <li key={x.k} title={x.detail}>{CHAIR_WORDS[x.k]}{x.n > 1 ? ` (${x.n}×)` : ''}</li>
            ))}
          </ul>
        </div>
      )}
      {last && (
        <div className={`banner ${tone === 'warn' ? '' : tone}`} style={{ marginTop: 12 }}>
          <div><b>Why it stopped:</b> {stopWords(rec)}</div>
        </div>
      )}
    </>
  );
}
