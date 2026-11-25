/*
 * Task 3 · the stopping rules: a card under Run that opens a sheet. They are the engine's own rules (rules.ts
 * decideStop), all on by default; Agreement, Deadlock and Nothing moves can be removed and added back (kept with the
 * project as format.stopRulesOff and handed to the engine), the round limit, No valid option and the safety cap
 * always hold so that every negotiation ends and stays within its budget.
 */
import { useState } from 'react';
import { STOP_RULES, TURN_ORDER_IN_WORDS } from '../../negotiation/rules';
import { OPTIONAL_STOP_RULES, type StopRuleId } from '../../negotiation/types';
import { useProject } from '../../store/project';
import { Icon } from '../common';
import { Sheet } from '../editing';

export function StopRulesCard({ rounds, disabled }: { rounds: number; disabled?: boolean }) {
  const off = useProject((s) => s.format.stopRulesOff ?? []);
  const [open, setOpen] = useState(false);
  const on = STOP_RULES.filter((r) => r.locked || !off.includes(r.id));
  return (
    <>
      <button type="button" className="setting-card stop-card" onClick={() => setOpen(true)} disabled={disabled} aria-label="Open the stopping rules">
        <div className="row">
          <span className="setting-icon stop"><Icon.flag /></span>
          <div className="grow">
            <h3>Stopping rules</h3>
            <p className="tiny muted">A negotiation stops at the first rule that holds.</p>
          </div>
          <span className="chip">{on.length} of {STOP_RULES.length} on</span>
          <span className="open-hint">Open <Icon.arrow /></span>
        </div>
        <div className="row wrap" style={{ gap: 6 }}>
          {on.map((r) => (
            <span key={r.id} className="chip" title={`${r.name} — ${r.text(rounds)}`}>
              {r.name}
              {r.id === 'cap' ? ` · ${rounds}` : ''}
            </span>
          ))}
        </div>
      </button>
      {open && <StopRulesSheet rounds={rounds} onClose={() => setOpen(false)} />}
    </>
  );
}

function StopRulesSheet({ rounds, onClose }: { rounds: number; onClose: () => void }) {
  const p = useProject();
  const off = p.format.stopRulesOff ?? [];
  const put = (next: StopRuleId[]) => p.set({ format: { ...p.format, stopRulesOff: next.filter((r) => OPTIONAL_STOP_RULES.includes(r)) } });
  const on = STOP_RULES.filter((r) => r.locked || !off.includes(r.id));
  const removed = STOP_RULES.filter((r) => !r.locked && off.includes(r.id));
  return (
    <Sheet title="Stopping rules" subtitle="The engine checks these after every round and stops at the first one that holds; the results say which one it was." icon={<Icon.flag />} color="#6a4fd1" onClose={onClose}>
      <div className="sec col" style={{ gap: 8 }}>
        {on.map((r, i) => (
          <div key={r.id} className="setting-row">
            <span className="n">{i + 1}</span>
            <div className="grow col" style={{ gap: 3, minWidth: 0 }}>
              <div className="small">
                <b>{r.name}</b> — {r.text(rounds)}
              </div>
              {r.locked ? (
                <span className="tiny muted">
                  <Icon.lock /> {r.locked}
                </span>
              ) : (
                r.whenOff && <span className="tiny muted">{r.whenOff}</span>
              )}
            </div>
            {r.locked ? (
              <span className="chip" title={r.locked}>always on</span>
            ) : (
              <button type="button" className="btn xs ghost" onClick={() => put([...off, r.id])} aria-label={`Remove ${r.name}`} title="Remove this rule">
                <Icon.trash />
              </button>
            )}
          </div>
        ))}
      </div>
      <div className="sec col" style={{ gap: 8 }}>
        <h4>Add a rule</h4>
        {removed.length ? (
          removed.map((r) => (
            <div key={r.id} className="setting-row off">
              <div className="grow col" style={{ gap: 3, minWidth: 0 }}>
                <div className="small">
                  <b>{r.name}</b> — {r.text(rounds)}
                </div>
                {r.whenOff && <span className="tiny muted">Off now: {r.whenOff.replace(/^Without it t/, 'T')}</span>}
              </div>
              <button type="button" className="btn xs" onClick={() => put(off.filter((x) => x !== r.id))} aria-label={`Add ${r.name}`}>
                <Icon.plus /> Add
              </button>
            </div>
          ))
        ) : (
          <p className="small muted">Every rule is on. A rule you remove waits here, to be added back.</p>
        )}
        <p className="tiny muted">{TURN_ORDER_IN_WORDS}</p>
      </div>
    </Sheet>
  );
}
