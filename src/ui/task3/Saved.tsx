import { useRef, useState } from 'react';
import { Icon } from '../common';
import { money, strategyName, tally } from './format';
import { openFiles, openRun, useNegotiation } from './negotiation';

/** Earlier negotiations of this session, and saved runs opened from disk — each opens in the results view. */
export function EarlierRuns() {
  const batches = useNegotiation((s) => s.batches);
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const done = batches.filter((b) => b.status !== 'running');
  return (
    <section className="card">
      <div className="row">
        <h3 className="grow">Earlier negotiations</h3>
        <button className="btn sm" onClick={() => input.current?.click()}><Icon.upload /> Open saved runs</button>
        <input ref={input} type="file" accept=".jsonl,.json" multiple hidden onChange={(e) => e.target.files && void openFiles(e.target.files)} />
      </div>
      <div
        className={`dropzone neg-drop ${over ? 'over' : ''}`}
        onClick={() => input.current?.click()}
        onDragOver={(e) => { e.preventDefault(); setOver(true); }}
        onDragLeave={() => setOver(false)}
        onDrop={(e) => { e.preventDefault(); setOver(false); void openFiles(e.dataTransfer.files); }}
      >
        Drop saved runs here (.jsonl): <b>runs/ui</b> keeps the ones started on this page, <b>runs/</b> the command line’s batches.
      </div>
      {done.length > 0 && (
        <table className="t" style={{ marginTop: 10 }}>
          <thead>
            <tr><th>Negotiation</th><th>Strategy</th><th>Outcome</th><th className="num">Cost</th><th /></tr>
          </thead>
          <tbody>
            {done.map((b) => {
              const recs = b.runs.flatMap((r) => (r.record ? [r.record] : []));
              const cost = recs.reduce((a, r) => a + (r.usage.cost ?? 0), 0);
              return (
                <tr key={b.id}>
                  <td>
                    {b.name}
                    {b.file && recs.length > 0 && <div className="tiny muted">{b.file}</div>}
                    {b.error && <div className="tiny" style={{ color: 'var(--bad)' }}>{b.error}</div>}
                  </td>
                  <td>{strategyName(b.strategy)}</td>
                  <td>{recs.length ? tally(recs) : '–'}</td>
                  <td className="num">{cost ? money(cost) : '–'}</td>
                  <td className="right">{recs.length > 0 && <button className="btn xs" onClick={() => openRun(b.id, b.runs.find((r) => r.record)!.run)}>Open</button>}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      )}
    </section>
  );
}
