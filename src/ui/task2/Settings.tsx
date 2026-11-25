/*
 * Task 2 · Weights, priorities & limits. Weights are whole numbers the designer sets, each kept exactly as set (only
 * the bar shows the shares); a slider has its community's agent colour. Priorities and hard limits are two cards that
 * open in a centred sheet, read first and edited through pencils.
 */
import { useMemo, useState, type CSSProperties } from 'react';
import type { Priority } from '../../agents/brief';
import { parseLimits } from '../../sim/patch';
import type { GameData } from '../../sim/types';
import { uid, useProject } from '../../store/project';
import { Icon } from '../common';
import { EditableText, Sheet } from '../editing';
import { AgentIcon } from '../task3/agents';
import { personaLooks } from './Personas';
import { clampWeight, WEIGHT_BUDGET, weightCap } from './weights';

/** One slider and one number per community at the table; the value is the designer's, never rescaled. */
export function WeightsCard() {
  const s = useProject();
  const included = s.communities.filter((c) => c.included);
  const total = included.reduce((a, c) => a + c.weight, 0);
  const looks = useMemo(() => personaLooks(s.communities), [s.communities]);
  // checked while sliding or typing: a weight can only grow into what the others leave of the budget
  const setWeight = (id: string, v: number) => s.set({ communities: s.communities.map((x) => (x.id === id ? { ...x, weight: Math.min(clampWeight(v), Math.max(weightCap(s.communities, id), 0)) } : x)) });
  const over = total - WEIGHT_BUDGET;
  return (
    <div className="card">
      <div className="card-head">
        <Icon.users />
        <h3 className="grow">Community weights</h3>
        <span className={`chip ${over > 0 ? 'warn' : total === WEIGHT_BUDGET ? 'good' : ''}`} title="The weights of the communities at the table share 100 points">
          {total} / {WEIGHT_BUDGET}
          {over > 0 ? ` · ${over} over` : total < WEIGHT_BUDGET ? ` · ${WEIGHT_BUDGET - total} left` : ''}
        </span>
      </div>
      <p className="small muted" style={{ marginBottom: 12 }}>
        How much each community counts. The communities at the table share 100 points: each weight stays as you set it and can grow only into the points the others leave. A second voice for a community never adds weight.
      </p>
      <div className="col" style={{ gap: 10 }}>
        {included.map((c) => {
          const look = looks.get(c.id)!;
          const cap = weightCap(s.communities, c.id);
          return (
            <div key={c.id} className="weight-row" style={{ '--pc': look.color, '--cap': `${Math.min(100, cap)}%` } as CSSProperties}>
              <div className="row small" style={{ gap: 8 }}>
                <AgentIcon mark={look.mark} color={look.color} size={20} title={c.name} />
                <b className="grow">{c.name}</b>
                <span className="tiny muted">{c.representatives.length} voice{c.representatives.length === 1 ? '' : 's'}</span>
                <span className="tiny muted" title="What the other communities leave of the 100 points">{`max ${cap}`}</span>
                <input
                  className="input num weight-num"
                  type="number"
                  min={0}
                  max={Math.max(cap, c.weight)}
                  step={1}
                  value={c.weight}
                  aria-label={`${c.name} weight`}
                  onChange={(e) => setWeight(c.id, Number(e.target.value))}
                />
              </div>
              <div className="weight-track">
                <input type="range" className="slider weight-slider" min={0} max={100} step={1} value={c.weight} aria-label={`${c.name} weight slider`} onChange={(e) => setWeight(c.id, Number(e.target.value))} />
              </div>
            </div>
          );
        })}
      </div>
      {over > 0 && <p className="tiny" style={{ marginTop: 8, color: 'var(--warn)' }}>The weights add up to {total}: lower some by {over} to fit the 100 points (they can only go down until then).</p>}
      <div className="weight-bar" aria-label="Each community's share of the total weight">
        {included.map((c) => {
          const look = looks.get(c.id)!;
          const share = total ? c.weight / total : 0;
          return (
            <div key={c.id} className="seg" title={`${c.name}: ${c.weight} of ${total}`} style={{ flexGrow: c.weight, background: look.color }}>
              {share > 0.09 && <span>{look.mark}</span>}
            </div>
          );
        })}
        {total < WEIGHT_BUDGET && total > 0 && <div className="seg free" style={{ flexGrow: WEIGHT_BUDGET - total }} title={`${WEIGHT_BUDGET - total} points left`} />}
        {!total && <div className="seg empty">Every weight is 0</div>}
      </div>
    </div>
  );
}

// ───────────────────────── priorities ─────────────────────────

export function PrioritiesCard() {
  const priorities = useProject((s) => s.priorities);
  const [open, setOpen] = useState(false);
  const shown = priorities.filter((p) => p.text.trim());
  return (
    <>
      <button type="button" className="setting-card" onClick={() => setOpen(true)} aria-label="Open the design priorities">
        <div className="row">
          <span className="setting-icon prio"><Icon.up /></span>
          <h3 className="grow">Design priorities</h3>
          <span className="chip blue">{shown.length} ranked</span>
          <span className="open-hint">Open <Icon.arrow /></span>
        </div>
        <ol className="setting-list">
          {shown.slice(0, 3).map((p, i) => (
            <li key={p.id}>
              <span className="n">{i + 1}</span>
              <span className="t">{p.text}</span>
            </li>
          ))}
        </ol>
        {shown.length > 3 && <span className="tiny muted">+{shown.length - 3} more</span>}
        {!shown.length && <span className="small muted">No priorities yet — open to add one.</span>}
      </button>
      {open && <PrioritiesSheet onClose={() => setOpen(false)} />}
    </>
  );
}

function PrioritiesSheet({ onClose }: { onClose: () => void }) {
  const s = useProject();
  const [draft, setDraft] = useState('');
  const list = s.priorities;
  const put = (next: Priority[]) => s.set({ priorities: next });
  const move = (i: number, d: number) => {
    const j = i + d;
    if (j < 0 || j >= list.length) return;
    const arr = [...list];
    [arr[i], arr[j]] = [arr[j], arr[i]];
    put(arr);
  };
  const add = () => {
    if (!draft.trim()) return;
    put([...list, { id: uid(), text: draft.trim() }]);
    setDraft('');
  };
  return (
    <Sheet title="Design priorities" subtitle="Ranked: the first counts most. Every community’s agent and the drafter see them, in this order." icon={<Icon.up />} onClose={onClose}>
      <div className="sec col" style={{ gap: 8 }}>
        {list.map((p, i) => (
          <div key={p.id} className="setting-row">
            <span className="n">{i + 1}</span>
            <EditableText multiline value={p.text} onSave={(v) => (v ? put(list.map((x) => (x.id === p.id ? { ...x, text: v } : x))) : put(list.filter((x) => x.id !== p.id)))} label={`priority ${i + 1}`} className="grow" />
            <button type="button" className="btn xs ghost" disabled={i === 0} onClick={() => move(i, -1)} aria-label="Move up" title="Move up"><Icon.up /></button>
            <button type="button" className="btn xs ghost" disabled={i === list.length - 1} onClick={() => move(i, 1)} aria-label="Move down" title="Move down"><Icon.down /></button>
            <button type="button" className="btn xs ghost" onClick={() => put(list.filter((x) => x.id !== p.id))} aria-label={`Remove priority ${i + 1}`} title="Remove"><Icon.trash /></button>
          </div>
        ))}
        {!list.length && <p className="small muted">No priorities yet.</p>}
        <div className="row" style={{ marginTop: 4 }}>
          <input className="input small grow" placeholder="Add a priority, e.g. “Keep at least three viable compositions at every rank”" value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} aria-label="New priority" />
          <button type="button" className="btn sm" disabled={!draft.trim()} onClick={add}><Icon.plus /> Add</button>
        </div>
      </div>
    </Sheet>
  );
}

// ───────────────────────── hard limits ─────────────────────────

/** What code makes of one line (the same parser as Task 3's Developer check and the Task 4 sandbox), or null. */
export function limitMeaning(line: string, data: GameData): string | null {
  const l = parseLimits([line], data);
  const name = (id: string) => data.units[id]?.name ?? data.traits[id]?.name ?? id;
  const bits = [
    l.maxPctChange != null ? `every change within ±${l.maxPctChange}%` : null,
    l.lockedUnits.length ? `${l.lockedUnits.map(name).join(', ')} locked` : null,
    l.lockedTraits.length ? `${l.lockedTraits.map(name).join(', ')} locked` : null,
    l.noNewMechanics ? 'no new mechanics' : null,
  ].filter(Boolean);
  return bits.length ? bits.join(' · ') : null;
}

export function LimitsCard() {
  const limits = useProject((s) => s.limits);
  const data = useProject((s) => s.working);
  const [open, setOpen] = useState(false);
  const lines = limits.filter((l) => l.trim());
  const checked = lines.filter((l) => limitMeaning(l, data)).length;
  return (
    <>
      <button type="button" className="setting-card" onClick={() => setOpen(true)} aria-label="Open the hard limits">
        <div className="row">
          <span className="setting-icon limit"><Icon.warn /></span>
          <h3 className="grow">Hard limits</h3>
          <span className="chip">{lines.length} rule{lines.length === 1 ? '' : 's'}</span>
          {checked > 0 && <span className="chip good">{checked} checked by code</span>}
          <span className="open-hint">Open <Icon.arrow /></span>
        </div>
        <ul className="setting-list">
          {lines.slice(0, 3).map((l, i) => (
            <li key={i}>
              <span className="n dot" />
              <span className="t">{l}</span>
            </li>
          ))}
        </ul>
        {lines.length > 3 && <span className="tiny muted">+{lines.length - 3} more</span>}
        {!lines.length && <span className="small muted">No hard limits — open to add one.</span>}
      </button>
      {open && <LimitsSheet onClose={() => setOpen(false)} />}
    </>
  );
}

function LimitsSheet({ onClose }: { onClose: () => void }) {
  const s = useProject();
  const [draft, setDraft] = useState('');
  const lines = s.limits.filter((l) => l.trim());
  const put = (next: string[]) => s.set({ limits: next.map((l) => l.trim()).filter(Boolean) });
  const all = parseLimits(lines, s.working);
  const add = () => {
    if (!draft.trim()) return;
    put([...lines, draft]);
    setDraft('');
  };
  return (
    <Sheet
      title="Hard limits"
      subtitle="Rules every option must respect, in plain English, one per rule. Rules code can read are enforced in Tasks 3 and 4; every rule also reaches the agents as text."
      icon={<Icon.warn />}
      color="#a86b00"
      onClose={onClose}
    >
      <div className="sec col" style={{ gap: 8 }}>
        {lines.map((l, i) => {
          const m = limitMeaning(l, s.working);
          return (
            <div key={`${i}-${l}`} className="setting-row">
              <span className="n">{i + 1}</span>
              <div className="grow col" style={{ gap: 3, minWidth: 0 }}>
                <EditableText value={l} onSave={(v) => put(v ? lines.map((x, j) => (j === i ? v : x)) : lines.filter((_, j) => j !== i))} label={`limit ${i + 1}`} />
                {m ? <span className="tiny" style={{ color: 'var(--good)' }}><Icon.check /> Checked by code: {m}</span> : <span className="tiny muted">Agents read it as text; code cannot check it.</span>}
              </div>
              <button type="button" className="btn xs ghost" onClick={() => put(lines.filter((_, j) => j !== i))} aria-label={`Remove limit ${i + 1}`} title="Remove"><Icon.trash /></button>
            </div>
          );
        })}
        {!lines.length && <p className="small muted">No hard limits yet.</p>}
        <div className="row" style={{ marginTop: 4 }}>
          <input className="input small grow" placeholder="Add a rule, e.g. “Keep every numeric change within ±10%” or “Do not change Azir”" value={draft} onChange={(e) => setDraft(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && add()} aria-label="New limit" />
          <button type="button" className="btn sm" disabled={!draft.trim()} onClick={add}><Icon.plus /> Add</button>
        </div>
      </div>
      <div className="sec">
        <h4>Together, code enforces</h4>
        <div className="row wrap" style={{ gap: 6, marginTop: 4 }}>
          <span className="chip">{all.maxPctChange != null ? `every change within ±${all.maxPctChange}%` : 'no size limit'}</span>
          <span className="chip">{all.lockedUnits.length ? `locked units: ${all.lockedUnits.map((id) => s.working.units[id]?.name ?? id).join(', ')}` : 'no locked units'}</span>
          <span className="chip">{all.lockedTraits.length ? `locked traits: ${all.lockedTraits.map((id) => s.working.traits[id]?.name ?? id).join(', ')}` : 'no locked traits'}</span>
          {all.noNewMechanics && <span className="chip">no new mechanics</span>}
        </div>
      </div>
    </Sheet>
  );
}
