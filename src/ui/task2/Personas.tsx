/*
 * Task 2 · Review & refine perspectives: the Persona Creator's summary (a few labels, the full analysis folded away)
 * and one portrait card per community. A card opens a centred editor where every field is read first and edited only
 * through its pencil; long fields fold out. A community's colour and two-letter mark are the ones its agent has in
 * Task 3 (marksFor, AGENT_COLORS), so a persona looks the same in both tasks.
 */
import { useEffect, useMemo, useState, type CSSProperties, type ReactNode } from 'react';
import type { Community, CommunityEvidenceNote } from '../../agents/analysis';
import type { SetupCheck } from '../../agents/setup/assistant';
import { uid, useProject, type SetupRunMeta } from '../../store/project';
import { AGENT_COLORS as UI_COLORS, Icon, Robot, SimulatedTag } from '../common';
import { Clamp, EditableText, Fold, RefText } from '../editing';
import { AgentIcon } from '../task3/agents';
import { AGENT_COLORS, marksFor } from '../task3/format';
import { checkAssistant, runAssistant, runRuleBased, startForIssue, stopAssistant, useAssistant } from './assistant';

const BENCH = '#8f96a8';
const STAKE_N: Record<string, number> = { low: 1, medium: 2, high: 3 };

/**
 * A concern in a few words, for the brief overview: the Persona Creator's label, else the concern's first clause
 * (communities from before the labels, or a concern the designer typed).
 */
export function shortConcern(text: string): string {
  const t = text.replace(/\s*\([^)]*\)/g, '').split(/;|:|\s—\s|\.\s/)[0].replace(/[.,\s]+$/, '').trim();
  const words = t.split(/\s+/);
  return words.length > 10 ? `${words.slice(0, 9).join(' ')}…` : t;
}
export const concernLabel = (c: Community, i: number) => c.concernLabels?.[i]?.trim() || shortConcern(c.concerns[i] ?? '');

/** at the negotiation table, the way Task 3 counts it: included, with weight and a concern */
export const atTable = (c: Community) => c.included && c.weight > 0 && c.concerns.some((t) => t.trim());

/** each community's colour and mark: the colour its agent gets in Task 3 (by order at the table), grey on the bench */
export function personaLooks(communities: Community[]): Map<string, { color: string; mark: string }> {
  const table = communities.filter(atTable);
  const marks = marksFor(table);
  for (const [id, m] of marksFor(communities)) if (!marks.has(id)) marks.set(id, m);
  return new Map(communities.map((c) => [c.id, { color: table.includes(c) ? AGENT_COLORS[table.indexOf(c) % AGENT_COLORS.length] : BENCH, mark: marks.get(c.id) ?? '?' }]));
}

export const scopeText = (c: Community) =>
  c.scope ? `${c.scope.rankBands.length ? c.scope.rankBands.join(' · ') : 'All ranks'} — ${c.scope.modes.length ? c.scope.modes.join(' · ') : 'all modes'}` : c.origin === 'designer' ? 'Added by you' : 'Where they play: not set';
const plural = (n: number, one: string, many = `${one}s`) => `${n} ${n === 1 ? one : many}`;
const pcVar = (color: string) => ({ '--pc': color }) as CSSProperties;
const portraitBg = (color: string) => `radial-gradient(120% 90% at 50% 110%, ${color}40 0%, ${color}14 55%, transparent 80%), linear-gradient(160deg, ${color}1f, ${color}08)`;

// ───────────────────────── small pieces ─────────────────────────

export const Dir = ({ d }: { d?: string }) => (d ? <span className={`dir ${d}`} title="What this community wants done to the numbers">{d}</span> : null);

function Pips({ stake, title }: { stake?: string; title?: string }) {
  if (!stake) return null;
  return (
    <span className="pips" title={title ?? `Stake in this issue: ${stake}`} aria-label={`stake ${stake}`}>
      {[1, 2, 3].map((i) => <i key={i} className={i <= STAKE_N[stake] ? 'on' : ''} />)}
    </span>
  );
}

// ───────────────────────── the Persona Creator's summary ─────────────────────────

const CHECK_CHIP: Record<SetupCheck['kind'], { cls: string; label: string }> = {
  sent_back: { cls: 'warn', label: 'Sent back' },
  fixed: { cls: 'good', label: 'Second answer' },
  left_out: { cls: 'bad', label: 'Left out' },
  open: { cls: 'warn', label: 'Still open — edit it' },
  note: { cls: '', label: 'Note' },
};

function Label({ icon, value, text, tone, title }: { icon: ReactNode; value: ReactNode; text: ReactNode; tone?: 'blue' | 'purple' | 'teal' | 'good' | 'warn' | 'muted'; title?: string }) {
  return (
    <span className={`pc-label ${tone ?? 'blue'}`} title={title}>
      <span className="ic">{icon}</span>
      <span>
        <b>{value}</b> <span className="t">{text}</span>
      </span>
    </span>
  );
}

function Labels({ run, communities }: { run: SetupRunMeta; communities: Community[] }) {
  const sent = run.checks.filter((c) => c.kind === 'sent_back').length;
  const look = run.checks.filter((c) => c.kind === 'open' || c.kind === 'left_out').length;
  const mine = communities.filter((c) => c.origin !== 'designer');
  return (
    <div className="pc-labels">
      <Label icon={<Icon.users />} tone="purple" value={mine.length} text={`communities · ${communities.filter(atTable).length} at the table`} />
      <Label icon={<Icon.chat />} tone="teal" value={run.posts} text={`posts about ${run.names.slice(0, 2).join(' / ')}${run.names.length > 2 ? '…' : ''}`} title={`Posts that name ${run.names.join(', ')}`} />
      <Label icon={<Icon.bars />} tone="blue" value={run.stats} text="statistics rows" />
      <Label icon={<Icon.filter />} tone="muted" value={run.left.postsOffIssue + run.left.rowsOffIssue} text="off-issue items left out" title={`${run.left.postsOffIssue} posts and ${run.left.rowsOffIssue} rows name none of the issue's units or traits`} />
      {sent ? <Label icon={<Icon.reset />} tone="warn" value={sent} text="sent back once, then fixed" /> : <Label icon={<Icon.check />} tone="good" value={0} text="problems — passed the checks" />}
      {look > 0 && <Label icon={<Icon.warn />} tone="warn" value={look} text="to look at" />}
    </div>
  );
}

function CreatorPanel() {
  const s = useProject();
  const a = useAssistant();
  const run = s.setupRun && s.setupRun.issueId === s.selectedIssueId ? s.setupRun : null;
  useEffect(() => {
    if (!useAssistant.getState().live.checked) void checkAssistant();
  }, []);
  if (a.status === 'running')
    return (
      <div className="card pc-panel">
        <div className="card-head">
          <Robot size={36} color={UI_COLORS.setup} />
          <div className="grow">
            <h3>The Persona Creator is reading the evidence for this issue…</h3>
            <p className="tiny muted">{a.live.agents}{a.live.agents.includes('Luna') ? `, reasoning ${a.reasoning}` : ''} · one call, checked by code, sent back once if something does not hold</p>
          </div>
          <span className="spinner" />
          <button className="btn sm" onClick={stopAssistant}>Stop</button>
        </div>
        <div className="console" style={{ minHeight: 60 }}>
          {a.steps.map((t, i) => <div key={i} className={`ln ${i === a.steps.length - 1 ? '' : 'dim'}`}>{t}</div>)}
          <span className="cursor" />
        </div>
      </div>
    );
  const model = run ? (run.origin === 'agent' ? `${run.model.replace(/^openai\//, '')}${run.reasoning ? ` · reasoning ${run.reasoning}` : ''}` : 'rule-based') : null;
  return (
    <div className="card pc-panel">
      <div className="row" style={{ alignItems: 'flex-start' }}>
        <Robot size={40} color={UI_COLORS.setup} />
        <div className="grow">
          <div className="row wrap" style={{ gap: 8 }}>
            <h3>Persona Creator</h3>
            {model && <span className={`chip ${run!.origin === 'agent' ? 'purple' : 'orange'}`}>{model}</span>}
          </div>
          <p className="small muted" style={{ marginTop: 2 }}>
            {run
              ? 'Built one persona per player community this issue affects, from the posts and statistics that name its units and traits. Open a card to read or edit it.'
              : 'Builds one persona per player community this issue affects: who they are, where they play, what they need from a change, and the evidence for it.'}
          </p>
        </div>
        <div className="col" style={{ gap: 6, alignItems: 'stretch', minWidth: 180 }}>
          <button className="btn sm primary" disabled={!a.live.available} title={a.live.available ? 'Replaces the personas below' : a.live.reason} onClick={() => void runAssistant()}>
            <Icon.brain /> {run ? 'Ask again' : 'Ask the Persona Creator'}
          </button>
          {a.live.available && a.live.agents.includes('Luna') && (
            <label className="row tiny" style={{ gap: 6, justifyContent: 'center' }}>
              Reasoning
              <select className="select" style={{ padding: '2px 6px', fontSize: 12 }} value={a.reasoning} onChange={(e) => a.set({ reasoning: e.target.value as typeof a.reasoning })}>
                {(['low', 'medium', 'high', 'xhigh'] as const).map((r) => <option key={r} value={r}>{r}</option>)}
              </select>
            </label>
          )}
          <button className="btn xs ghost" onClick={() => runRuleBased('Asked for rule-based suggestions.')} title="Replaces the personas below">Rule-based instead</button>
        </div>
      </div>
      {run && <Labels run={run} communities={s.communities} />}
      {run && (
        <Fold title="Full analysis" count={plural(run.checks.length, 'check')}>
          {run.note && (
            <div className="pc-note">
              <Icon.info /> <span>{run.note}</span>
            </div>
          )}
          <div className="small">
            <b>What it could cite.</b> {plural(run.posts, 'post')} and {plural(run.stats, 'statistics row')} that name {run.names.join(', ')}. Code left out {plural(run.left.postsOffIssue, 'post')} and {plural(run.left.rowsOffIssue, 'row')} that name none of them
            {run.left.postsShortOrDuplicate ? `, and ${plural(run.left.postsShortOrDuplicate, 'post')} too short or near-duplicates` : ''}
            {run.left.tablesUnread.length ? `; nothing about the issue in ${run.left.tablesUnread.join(', ')}` : ''}. So no persona argues from another issue’s evidence.
          </div>
          {run.checks.length > 0 && (
            <div className="col" style={{ gap: 5 }}>
              <b className="small">What code checked</b>
              {run.checks.map((c, i) => (
                <div key={i} className="row small" style={{ alignItems: 'flex-start' }}>
                  <span className={`chip ${CHECK_CHIP[c.kind].cls}`}>{CHECK_CHIP[c.kind].label}</span>
                  <span className="grow">{c.text}</span>
                </div>
              ))}
            </div>
          )}
          <div className="row wrap" style={{ gap: 6 }}>
            {run.origin === 'rule-based' && <SimulatedTag>Rule-based suggestions</SimulatedTag>}
            {run.cost != null && <span className="chip">${run.cost.toFixed(4)}</span>}
            {run.calls > 0 && <span className="chip">{plural(run.calls, 'call')}</span>}
            {run.seconds != null && <span className="chip">{run.seconds} s</span>}
            {run.file && <span className="chip" title="Saved by the dev server with the prompts, answers and checks">{run.file}</span>}
          </div>
          {run.why && <div className="tiny muted">{run.why}</div>}
        </Fold>
      )}
      {!a.live.available && a.live.checked && !run && <p className="tiny muted">{a.live.reason}</p>}
      {a.error && (
        <div className="banner bad">
          <Icon.warn /> <div className="grow">{a.error}</div>
        </div>
      )}
    </div>
  );
}

// ───────────────────────── portrait cards ─────────────────────────

export function PersonaCard({ c, color, mark, onOpen }: { c: Community; color: string; mark: string; onOpen: () => void }) {
  const benched = !atTable(c);
  const first = c.concerns.findIndex((t) => t.trim());
  const n0 = first >= 0 ? c.concernNotes?.[first] : null;
  const concerns = c.concerns.filter((t) => t.trim()).length;
  const inferred = n0 && !n0.evidence.length;
  return (
    <button type="button" className={benched ? 'persona benched' : 'persona'} style={pcVar(color)} onClick={onOpen} aria-label={`Open ${c.name}`}>
      <div className="portrait" style={{ background: portraitBg(color) }}>
        <span className={`status ${benched ? 'off' : ''}`}>{benched ? 'Benched' : 'At the table'}</span>
        <Pips stake={c.stake} title={c.stakeWhy ? `Stake: ${c.stake} — ${c.stakeWhy}` : undefined} />
        <AgentIcon mark={mark} color={color} size={60} title={c.name} />
      </div>
      <div className="body">
        <div className="name">{c.name || 'Unnamed community'}</div>
        <div className="scope">{scopeText(c)}</div>
        {first >= 0 ? (
          <div className="concern">
            <div className="txt">
              <Dir d={n0?.direction} />
              {c.concerns[first]}
            </div>
          </div>
        ) : (
          <div className="concern muted">No concern yet</div>
        )}
        <div className="foot">
          <span>{plural(concerns, 'concern')}</span>
          <span className={c.evidence.length ? '' : 'warn'}>{plural(c.evidence.length, 'evidence', 'evidence')}</span>
          <span>{plural(c.representatives.length, 'voice')}</span>
          {inferred && <span className="warn" title="Its main concern rests on no evidence item">inferred</span>}
        </div>
      </div>
      <span className="open-hint">Open <Icon.arrow /></span>
    </button>
  );
}

// ───────────────────────── the editor (centred overlay) ─────────────────────────

const unstated = (n: CommunityEvidenceNote) => `${[n.rank === 'unknown' ? 'rank' : null, n.mode === 'unknown' ? 'mode' : null].filter(Boolean).join(' and ') || 'rank or mode'} not stated`;
const fitLabel = (n: CommunityEvidenceNote) => [n.rank === 'all' ? 'all ranks' : n.rank === 'unknown' ? null : n.rank, n.mode === 'unknown' ? null : n.mode].filter(Boolean).join(' · ');

export function PersonaEditor({ c, color, mark, upd, onRemove, onClose }: { c: Community; color: string; mark: string; upd: (fn: (c: Community) => Community) => void; onRemove: () => void; onClose: () => void }) {
  const [evOpen, setEvOpen] = useState(false);
  const [flash, setFlash] = useState<number | null>(null);
  const [newConcern, setNewConcern] = useState<number | null>(null);
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  const notes = c.concernNotes ?? [];
  const ev = c.evidenceNotes ?? [];
  const posts = ev.filter((n) => n?.kind === 'feedback').length;
  const stats = ev.filter((n) => n?.kind === 'stat').length;
  const benched = !atTable(c);

  const editConcern = (i: number, v: string) => upd((x) => ({ ...x, concerns: x.concerns.map((y, j) => (j === i ? v : y)) }));
  const editLabel = (i: number, v: string) => upd((x) => ({ ...x, concernLabels: x.concerns.map((_, j) => (j === i ? v.trim() : (x.concernLabels?.[j] ?? ''))) }));
  const removeConcern = (i: number) =>
    upd((x) => ({
      ...x,
      concerns: x.concerns.filter((_, j) => j !== i),
      ...(x.concernNotes ? { concernNotes: x.concernNotes.filter((_, j) => j !== i) } : {}),
      ...(x.concernLabels ? { concernLabels: x.concernLabels.filter((_, j) => j !== i) } : {}),
    }));
  const addConcern = () => {
    setNewConcern(c.concerns.length);
    upd((x) => ({ ...x, concerns: [...x.concerns, ''], ...(x.concernNotes ? { concernNotes: [...x.concernNotes, null] } : {}), ...(x.concernLabels ? { concernLabels: [...x.concernLabels, ''] } : {}) }));
  };
  // removing an evidence line keeps every concern pointing at the right lines
  const removeEvidence = (j: number) =>
    upd((x) => ({
      ...x,
      evidence: x.evidence.filter((_, k) => k !== j),
      ...(x.evidenceNotes ? { evidenceNotes: x.evidenceNotes.filter((_, k) => k !== j) } : {}),
      ...(x.concernNotes ? { concernNotes: x.concernNotes.map((n) => (n ? { ...n, evidence: n.evidence.filter((k) => k !== j).map((k) => (k > j ? k - 1 : k)) } : n)) } : {}),
    }));
  const showEvidence = (j: number) => {
    setEvOpen(true);
    setFlash(j);
    setTimeout(() => document.getElementById(`ev-${c.id}-${j}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' }), 60);
    setTimeout(() => setFlash(null), 1600);
  };
  const setRep = (id: string, patch: Partial<Community['representatives'][number]>) => upd((x) => ({ ...x, representatives: x.representatives.map((y) => (y.id === id ? { ...y, ...patch } : y)) }));

  return (
    <div className="modal-bg persona-bg" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="persona-modal" role="dialog" aria-label={c.name} style={pcVar(color)}>
        <div className="hero" style={{ background: portraitBg(color) }}>
          <div className="hero-portrait">
            <AgentIcon mark={mark} color={color} size={78} title={c.name} />
          </div>
          <div className="grow" style={{ minWidth: 0 }}>
            <EditableText value={c.name} onSave={(v) => v && upd((x) => ({ ...x, name: v }))} label="name" className="hero-name" />
            <div className="row wrap" style={{ gap: 6, marginTop: 6 }}>
              {c.scope ? (
                <>
                  <span className="chip" title="Rank bands this community plays in">{c.scope.rankBands.length ? c.scope.rankBands.join(' · ') : 'All rank bands'}</span>
                  <span className="chip" title="Modes this community plays">{c.scope.modes.length ? c.scope.modes.join(' · ') : 'All modes'}</span>
                </>
              ) : (
                <span className="chip">{scopeText(c)}</span>
              )}
              {c.stake && (
                <span className="chip" title={c.stakeWhy}>
                  stake {c.stake} <Pips stake={c.stake} />
                </span>
              )}
              {c.origin === 'rule-based' && <span className="chip orange">rule-based</span>}
              {c.origin === 'agent' && <span className="chip purple">Persona Creator</span>}
            </div>
          </div>
          <div className="col" style={{ gap: 8, alignItems: 'flex-end' }}>
            <button type="button" className="btn ghost sm" onClick={onClose} aria-label="Close"><Icon.x /></button>
            <label className="row small bold" style={{ gap: 7 }} title="Benched communities stay here but get no agent in the negotiation">
              <span className="switch">
                <input type="checkbox" checked={c.included} onChange={(e) => upd((x) => ({ ...x, included: e.target.checked }))} />
                <span />
              </span>
              {c.included ? 'At the table' : 'Benched'}
            </label>
          </div>
        </div>

        <div className="sec">
          <h4>Who they are</h4>
          <EditableText multiline value={c.description} onSave={(v) => upd((x) => ({ ...x, description: v }))} label="who they are" placeholder="Who they are and how this issue shows up in their games" />
          {(c.includeWhy || c.stakeWhy) && (
            <Fold quiet title={c.included ? 'Why at the table' : 'Why benched'}>
              {c.includeWhy && <div className="small"><RefText text={c.includeWhy} onRef={showEvidence} /></div>}
              {c.stakeWhy && <div className="small muted">Stake: <RefText text={c.stakeWhy} onRef={showEvidence} /></div>}
            </Fold>
          )}
          {benched && c.included && <p className="tiny" style={{ color: 'var(--warn)' }}>Not at the table yet: it needs a weight above 0 and at least one concern.</p>}
        </div>

        <div className="sec">
          <div className="row" style={{ marginBottom: 8 }}>
            <h4 className="grow">Concerns <span className="tiny muted" style={{ textTransform: 'none', letterSpacing: 0, fontWeight: 500 }}>most important first</span></h4>
            <button type="button" className="btn xs" onClick={addConcern}><Icon.plus /> Add concern</button>
          </div>
          <div className="col" style={{ gap: 8 }}>
            {c.concerns.map((k, i) => {
              const n = notes[i];
              return (
                <div key={i} className="pc-concern">
                  <span className="n">{i + 1}</span>
                  <div className="col" style={{ gap: 5, minWidth: 0 }}>
                    <EditableText value={c.concernLabels?.[i] ?? ''} onSave={(v) => editLabel(i, v)} label={`short label of concern ${i + 1}`} placeholder={k.trim() ? shortConcern(k) : 'Short label for the brief'} className="pc-headline" />
                    <div className="row" style={{ alignItems: 'flex-start', gap: 8 }}>
                      <Dir d={n?.direction} />
                      <EditableText multiline value={k} onSave={(v) => editConcern(i, v)} label={`concern ${i + 1}`} placeholder="What this community needs from a change to this issue" className="grow" startEditing={newConcern === i} />
                      <button type="button" className="btn xs ghost" disabled={c.concerns.length <= 1} onClick={() => removeConcern(i)} aria-label={`Remove concern ${i + 1}`} title={c.concerns.length <= 1 ? 'A community needs at least one concern' : 'Remove concern'}><Icon.trash /></button>
                    </div>
                    {n && (
                      <div className="row wrap tiny muted" style={{ gap: 5 }}>
                        {n.evidence.length ? (
                          <>
                            Rests on
                            {n.evidence.map((j) => (
                              <button type="button" key={j} className="chip blue click" onClick={() => showEvidence(j)} title="Show this evidence">E{j + 1}</button>
                            ))}
                          </>
                        ) : (
                          <span className="chip warn">{n.support === 'inferred' ? 'inferred — no evidence' : 'no evidence left'}</span>
                        )}
                        {n.basis && <Clamp className="grow" text={n.basis} lines={1} render={(t) => <RefText text={t} onRef={showEvidence} />} />}
                      </div>
                    )}
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        <div className="sec">
          <Fold
            title={<>Supporting evidence{ev.length ? <span className="tiny" style={{ fontWeight: 500, marginLeft: 6 }}>{plural(posts, 'post')} · {plural(stats, 'statistics row')}</span> : null}</>}
            count={c.evidence.length}
            open={evOpen}
            onToggle={setEvOpen}
          >
            {!c.evidence.length && <div className="small muted">No post or statistics row about this issue speaks for this community.</div>}
            {c.evidence.map((e, j) => {
              const n = ev[j];
              return (
                <div key={j} id={`ev-${c.id}-${j}`} className={`pc-ev ${flash === j ? 'flash' : ''}`}>
                  <div className="row wrap" style={{ gap: 5 }}>
                    <span className="chip blue">E{j + 1}</span>
                    {n && <span className={`chip ${n.kind === 'stat' ? 'purple' : 'teal'}`}>{n.kind === 'stat' ? 'Statistics' : 'Post'}</span>}
                    {n && fitLabel(n) && <span className="chip">{fitLabel(n)}</span>}
                    {n?.fit === 'unknown' && <span className="tiny muted" title="Code could not check this against the community's rank bands or modes">{unstated(n)}</span>}
                    <span className="grow" />
                    <button type="button" className="btn xs ghost" onClick={() => removeEvidence(j)} aria-label={`Remove evidence ${j + 1}`} title="Remove this evidence"><Icon.trash /></button>
                  </div>
                  <Clamp className="small" text={e} lines={2} />
                  {n?.why && <div className="tiny muted">Why: <RefText text={n.why} onRef={showEvidence} /></div>}
                </div>
              );
            })}
          </Fold>
        </div>

        <div className="sec">
          <div className="row" style={{ marginBottom: 8 }}>
            <h4 className="grow">Voices at the table</h4>
            <button
              type="button"
              className="btn xs"
              title="A second agent for the same community, with a different need. It shares the community's weight, so it adds no influence."
              onClick={() => upd((x) => ({ ...x, representatives: [...x.representatives, { id: `${x.id}-${uid()}`, name: `${x.name.split(' ')[0]} rep ${x.representatives.length + 1}`, need: 'A different need within this community' }] }))}
            >
              <Icon.plus /> Add another voice
            </button>
          </div>
          <div className="col" style={{ gap: 8 }}>
            {c.representatives.map((r) => (
              <div key={r.id} className="pc-voice">
                <AgentIcon mark={mark} color={color} size={26} title={r.name} />
                <div className="grow col" style={{ gap: 2, minWidth: 0 }}>
                  <EditableText value={r.name} onSave={(v) => v && setRep(r.id, { name: v })} label="voice name" className="bold" />
                  <EditableText value={r.need} onSave={(v) => setRep(r.id, { need: v })} label="its focus" placeholder="What this voice focuses on" className="small" />
                </div>
                <button type="button" className="btn xs ghost" disabled={c.representatives.length <= 1} onClick={() => upd((x) => ({ ...x, representatives: x.representatives.filter((y) => y.id !== r.id) }))} aria-label={`Remove ${r.name}`}><Icon.trash /></button>
              </div>
            ))}
          </div>
          <div className="row small" style={{ marginTop: 10, gap: 8 }}>
            <span className="muted">How they argue:</span>
            <EditableText value={c.temperament} onSave={(v) => upd((x) => ({ ...x, temperament: v }))} label="how they argue" placeholder="e.g. analytical, cites statistics" className="grow" />
          </div>
        </div>

        <div className="sec row actions">
          <button type="button" className="btn sm ghost danger" onClick={onRemove}><Icon.trash /> Remove this community</button>
          <span className="grow tiny muted" style={{ textAlign: 'right' }}>Changes are kept as you make them.</span>
          <button type="button" className="btn primary" onClick={onClose}>Done</button>
        </div>
      </div>
    </div>
  );
}

// ───────────────────────── the stage ─────────────────────────

export function Perspectives() {
  const s = useProject();
  const a = useAssistant();
  const issue = s.issues.find((i) => i.id === s.selectedIssueId)!;
  const run = s.setupRun && s.setupRun.issueId === issue.id ? s.setupRun : null;
  // Task 2 opens with no communities for this issue: ask the Persona Creator (live on the dev server, else rule-based)
  useEffect(() => {
    if (!useProject.getState().communities.length && !run && useAssistant.getState().status === 'idle') void startForIssue();
  }, [issue.id]);
  const [openId, setOpenId] = useState<string | null>(null);
  const [lastRemoved, setLastRemoved] = useState<{ c: Community; at: number } | null>(null);
  const looks = useMemo(() => personaLooks(s.communities), [s.communities]);
  const upd = (id: string, fn: (c: Community) => Community) => s.set({ communities: s.communities.map((c) => (c.id === id ? fn(c) : c)) });
  const removeCommunity = (c: Community) => {
    const at = s.communities.findIndex((x) => x.id === c.id);
    s.set({ communities: s.communities.filter((x) => x.id !== c.id) });
    setLastRemoved({ c, at });
    setOpenId(null);
    s.remember('T2', `Community removed: ${c.name}`, c.description);
  };
  const undoRemove = () => {
    if (!lastRemoved) return;
    const arr = [...s.communities];
    arr.splice(Math.min(lastRemoved.at, arr.length), 0, lastRemoved.c);
    s.set({ communities: arr });
    setLastRemoved(null);
  };
  const addCommunity = () => {
    const id = `custom-${uid()}`;
    s.set({
      communities: [
        ...s.communities,
        { id, name: 'New community', description: '', concerns: [''], evidence: [], representatives: [{ id: `${id}-1`, name: 'Representative', need: '' }], weight: 10, included: true, temperament: '', origin: 'designer' },
      ],
    });
    setOpenId(id);
  };
  const open = s.communities.find((c) => c.id === openId) ?? null;
  const atTableN = s.communities.filter(atTable).length;
  return (
    <div className="stack">
      <CreatorPanel />
      {lastRemoved && (
        <div className="banner">
          <Icon.info />
          <div className="grow small">Removed <b>{lastRemoved.c.name}</b>.</div>
          <button className="btn xs" onClick={undoRemove}>Undo</button>
          <button className="btn xs ghost" onClick={() => setLastRemoved(null)} aria-label="Dismiss">✕</button>
        </div>
      )}
      {a.status !== 'running' && (
        <div className="persona-grid">
          {s.communities.map((c) => (
            <PersonaCard key={c.id} c={c} {...looks.get(c.id)!} onOpen={() => setOpenId(c.id)} />
          ))}
          <button type="button" className="persona add" onClick={addCommunity}>
            <span className="row bold" style={{ gap: 6 }}><Icon.plus /> Add a community</span>
          </button>
        </div>
      )}
      <div className="row" style={{ justifyContent: 'flex-end' }}>
        {atTableN < 2 && a.status !== 'running' && <span className="small muted grow" style={{ alignSelf: 'center' }}>A negotiation needs at least two communities at the table.</span>}
        <button className="btn primary" disabled={!s.communities.some((c) => c.included) || a.status === 'running'} onClick={() => { s.set({ t2Stage: 'priorities' }); s.remember('T2', 'Perspectives refined', s.communities.filter((c) => c.included).map((c) => `• ${c.name} (${c.representatives.length} rep)`).join('\n')); }}>
          Next: weights, priorities & limits <Icon.arrow />
        </button>
      </div>
      {open && <PersonaEditor c={open} {...looks.get(open.id)!} upd={(fn) => upd(open.id, fn)} onRemove={() => removeCommunity(open)} onClose={() => setOpenId(null)} />}
    </div>
  );
}
