/*
 * Task 1 · step 3, beside the balance report: two blocks that open as a card in the middle of the screen.
 * Quantitative data — the gameplay statistics (compositions by rank band, units over all ranks, any other table).
 * Thematic analysis — the Qualitative Agent's themes and the players' disagreements, each folding out to its posts
 * (code's keyword themes when the agents have not run).
 */
import { useMemo, useState, type CSSProperties } from 'react';
import { qualAgent, quantAgent, RANK_BANDS, type IssueCandidate, type QuantReport } from '../../agents/analysis';
import type { CsvTable } from '../../agents/preprocess';
import type { FeedbackPost } from '../../mock/feedback';
import { useProject } from '../../store/project';
import { AGENT_COLORS, Icon } from '../common';
import { Sheet } from '../editing';
import { ThemeList, usedBy } from './Analysis';

const plural = (n: number, w: string, ws = `${w}s`) => `${n} ${n === 1 ? w : ws}`;
const idOf = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, '');
/** average placement as a strength from 0 to 1 (4.9 weak … 3.5 strong) */
const strength = (p: number) => Math.max(0, Math.min(1, (4.9 - p) / 1.4));
/** lower placement = stronger = darker blue */
function shade(p: number): { background: string; color: string } {
  const steps = ['#eef4fd', '#cde2fb', '#9ec5f4', '#6da7ec', '#3987e5', '#256abf'];
  const bg = steps[Math.round(strength(p) * (steps.length - 1))];
  return { background: bg, color: ['#6da7ec', '#3987e5', '#256abf'].includes(bg) ? '#fff' : 'var(--ink)' };
}

type CompRow = NonNullable<QuantReport['compTable']>[number];
/** a composition over all rank bands, weighted by games */
function overall(r: CompRow): { place: number; games: number } {
  const bands = Object.values(r.byBand);
  const games = bands.reduce((a, b) => a + (b.games || 1), 0);
  return { place: bands.reduce((a, b) => a + b.place * (b.games || 1), 0) / games, games: bands.reduce((a, b) => a + (b.games || 0), 0) };
}

/** which issues (#1…) name a unit, by the unit's id */
function unitIssues(issues: IssueCandidate[]): Map<string, number[]> {
  const m = new Map<string, number[]>();
  issues.forEach((i, k) => i.affected.forEach((id) => m.set(id, [...(m.get(id) ?? []), k + 1])));
  return m;
}

const isComp = (t: CsvTable) => t.headers.includes('comp') && t.headers.includes('rank_band') && t.headers.includes('avg_place');
const isUnits = (t: CsvTable) => t.headers.includes('unit') && t.headers.includes('avg_place');

// ───────────────────────── Quantitative data ─────────────────────────

export function QuantDataCard({ tables, issues }: { tables: CsvTable[]; issues: IssueCandidate[] }) {
  const [open, setOpen] = useState(false);
  const quant = useMemo(() => quantAgent(tables), [tables]);
  const best = useMemo(() => (quant.compTable ?? []).map((r) => ({ comp: r.comp, ...overall(r) })).sort((a, b) => a.place - b.place), [quant]);
  const rows = tables.reduce((a, t) => a + t.rows.length, 0);
  return (
    <>
      <button type="button" className="setting-card t1-data" style={{ '--ac': AGENT_COLORS.quant } as CSSProperties} onClick={() => setOpen(true)} aria-label="Open the quantitative data">
        <div className="row">
          <span className="setting-icon data"><Icon.bars /></span>
          <h3 className="grow">Quantitative data</h3>
          <span className="chip blue">{plural(tables.length, 'table')} · {plural(rows, 'row')}</span>
          <span className="open-hint">Open <Icon.arrow /></span>
        </div>
        {best.length ? (
          <>
            <span className="tiny muted">Best average placement over all ranks (4.5 is neutral, lower is stronger)</span>
            <div className="t1-mini">
              {best.slice(0, 4).map((o) => (
                <div key={o.comp} className="t1-mini-row">
                  <span className="grow one-line small">{o.comp}</span>
                  <span className="t1-minibar"><span style={{ width: `${Math.round(strength(o.place) * 100)}%` }} /></span>
                  <b className="small num">{o.place.toFixed(2)}</b>
                </div>
              ))}
            </div>
          </>
        ) : (
          <span className="small muted">{tables.length ? 'No composition-by-rank table: open to see the rows.' : 'No statistics collected.'}</span>
        )}
        {tables.length > 0 && <span className="tiny muted one-line">{tables.map((t) => t.name).join(' · ')}</span>}
      </button>
      {open && <QuantDataSheet tables={tables} quant={quant} issues={issues} onClose={() => setOpen(false)} />}
    </>
  );
}

function QuantDataSheet({ tables, quant, issues, onClose }: { tables: CsvTable[]; quant: QuantReport; issues: IssueCandidate[]; onClose: () => void }) {
  const sources = useProject((s) => s.sources);
  const note = (name: string) => sources.find((x) => x.name === name)?.note;
  const rows = tables.reduce((a, t) => a + t.rows.length, 0);
  const other = tables.filter((t) => !isComp(t) && !isUnits(t));
  return (
    <Sheet
      title="Quantitative data"
      subtitle={`The gameplay statistics the Quantitative Agent read: ${plural(tables.length, 'table')}, ${plural(rows, 'row')}.`}
      icon={<Icon.bars />}
      color={AGENT_COLORS.quant}
      onClose={onClose}
      readOnly
      wide
    >
      {tables.filter(isComp).map((t) => (
        <div key={t.name} className="sec">
          <div className="row t1-sheet-head">
            <h4 className="grow">Compositions by rank band</h4>
            <span className="tiny muted">{t.name}{note(t.name) ? ` — ${note(t.name)}` : ''}</span>
          </div>
          <CompTable quant={quant} />
        </div>
      ))}
      {tables.filter(isUnits).map((t) => (
        <div key={t.name} className="sec">
          <div className="row t1-sheet-head">
            <h4 className="grow">Units over all ranks</h4>
            <span className="tiny muted">{t.name}{note(t.name) ? ` — ${note(t.name)}` : ''}</span>
          </div>
          <UnitTable table={t} issues={issues} />
        </div>
      ))}
      {other.map((t) => (
        <div key={t.name} className="sec">
          <div className="row t1-sheet-head">
            <h4 className="grow">{t.name}</h4>
            <span className="tiny muted">{note(t.name) ?? ''}</span>
          </div>
          <div className="t1-table-wrap">
            <table className="t">
              <thead>
                <tr>{t.headers.map((h) => <th key={h}>{h}</th>)}</tr>
              </thead>
              <tbody>
                {t.rows.slice(0, 100).map((r, i) => (
                  <tr key={i}>{t.headers.map((h) => <td key={h}>{r[h]}</td>)}</tr>
                ))}
              </tbody>
            </table>
          </div>
          {t.rows.length > 100 && <p className="tiny muted">First 100 of {t.rows.length} rows.</p>}
        </div>
      ))}
      {!tables.length && <div className="sec small muted">No statistics collected: add a CSV in step 1.</div>}
    </Sheet>
  );
}

/** Average placement by composition × rank band, and over all bands — a sequential (single-hue) heat table. */
export function CompTable({ quant }: { quant: QuantReport }) {
  if (!quant.compTable) return <p className="small muted">Upload a comp-by-rank table to see placement by rank band.</p>;
  return (
    <div className="t1-table-wrap">
      <table className="t">
        <thead>
          <tr>
            <th>Composition</th>
            {RANK_BANDS.map((b) => <th key={b} className="num">{b}</th>)}
            <th className="num" title="All rank bands, weighted by games">All ranks</th>
          </tr>
        </thead>
        <tbody>
          {quant.compTable.map((r) => {
            const o = overall(r);
            return (
              <tr key={r.comp}>
                <td>{r.comp}</td>
                {RANK_BANDS.map((b) => {
                  const v = r.byBand[b];
                  if (!v) return <td key={b} />;
                  return (
                    <td key={b} className="num" title={`${r.comp} · ${b}: avg place ${v.place}, top 4 ${v.top4}%, pick ${v.pick}%, ${v.games.toLocaleString('en-US')} games`} style={shade(v.place)}>
                      {v.place.toFixed(2)}
                    </td>
                  );
                })}
                <td className="num t1-all" title={`${o.games.toLocaleString('en-US')} games`}>{o.place.toFixed(2)}</td>
              </tr>
            );
          })}
        </tbody>
      </table>
      <p className="tiny muted" style={{ marginTop: 6 }}>Average placement (lower is stronger; 4.5 is neutral). Darker = stronger. Hover a cell for top 4, pick rate and games.</p>
    </div>
  );
}

type UnitKey = 'unit' | 'cost' | 'avg_place' | 'top4_rate' | 'pick_rate';
const UNIT_COLS: { key: UnitKey; label: string; num?: boolean }[] = [
  { key: 'unit', label: 'Unit' },
  { key: 'cost', label: 'Cost', num: true },
  { key: 'avg_place', label: 'Avg place', num: true },
  { key: 'top4_rate', label: 'Top 4 %', num: true },
  { key: 'pick_rate', label: 'Pick %', num: true },
];

function UnitTable({ table, issues }: { table: CsvTable; issues: IssueCandidate[] }) {
  const [sort, setSort] = useState<{ key: UnitKey; dir: 1 | -1 }>({ key: 'pick_rate', dir: -1 });
  const [find, setFind] = useState('');
  const marks = useMemo(() => unitIssues(issues), [issues]);
  const cols = UNIT_COLS.filter((c) => table.headers.includes(c.key));
  const rows = useMemo(() => {
    const f = find.trim().toLowerCase();
    const num = (x: string | undefined) => parseFloat((x ?? '').replace('%', ''));
    return table.rows
      .filter((r) => !f || (r.unit ?? '').toLowerCase().includes(f))
      .sort((a, b) => {
        const col = UNIT_COLS.find((c) => c.key === sort.key)!;
        const d = col.num ? num(a[sort.key]) - num(b[sort.key]) : (a[sort.key] ?? '').localeCompare(b[sort.key] ?? '');
        return d * sort.dir;
      });
  }, [table, sort, find]);
  const by = (key: UnitKey) => setSort((s) => (s.key === key ? { key, dir: (s.dir * -1) as 1 | -1 } : { key, dir: key === 'unit' || key === 'avg_place' ? 1 : -1 }));
  return (
    <>
      <div className="row" style={{ gap: 8, marginBottom: 8 }}>
        <input className="input" style={{ maxWidth: 220 }} placeholder="Find a unit" value={find} onChange={(e) => setFind(e.target.value)} aria-label="Find a unit" />
        <span className="tiny muted grow">Click a column to sort. Units an issue candidate is about are marked with its number.</span>
      </div>
      <div className="t1-table-wrap">
        <table className="t">
          <thead>
            <tr>
              {cols.map((c) => (
                <th key={c.key} className={`${c.num ? 'num ' : ''}sortable`} onClick={() => by(c.key)} aria-sort={sort.key === c.key ? (sort.dir === 1 ? 'ascending' : 'descending') : 'none'}>
                  {c.label}
                  {sort.key === c.key ? (sort.dir === 1 ? ' ▲' : ' ▼') : ''}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => {
              const m = marks.get(idOf(r.unit ?? ''));
              return (
                <tr key={r.unit} className={m ? 't1-marked' : ''}>
                  {cols.map((c) =>
                    c.key === 'unit' ? (
                      <td key={c.key}>
                        {r.unit}
                        {m?.map((k) => <span key={k} className="t1-use" style={{ marginLeft: 6 }}>#{k}</span>)}
                      </td>
                    ) : c.key === 'avg_place' ? (
                      <td key={c.key} className="num" style={shade(parseFloat(r.avg_place))}>{r.avg_place}</td>
                    ) : (
                      <td key={c.key} className="num">{r[c.key]}</td>
                    ),
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {!rows.length && <p className="small muted">No unit matches “{find}”.</p>}
    </>
  );
}

// ───────────────────────── Thematic analysis ─────────────────────────

const TONE: Record<string, string> = { negative: 'bad', mixed: 'warn', positive: 'good' };

export function ThemesCard({ posts, issues }: { posts: FeedbackPost[]; issues: IssueCandidate[] }) {
  const inv = useProject((s) => s.investigation);
  const [open, setOpen] = useState(false);
  const code = useMemo(() => (inv ? null : qualAgent(posts)), [inv, posts]);
  const uses = useMemo(() => usedBy(issues), [issues]);
  const themes = inv
    ? inv.qual.themes.map((t) => ({ id: t.id, title: t.title, tone: t.tone, n: t.evidence.length }))
    : (code?.clusters ?? []).filter((c) => c.themeId !== 'other').map((c) => ({ id: c.themeId, title: c.label, tone: c.tone, n: c.posts.length }));
  const kept = inv ? inv.pools.feedback.kept : code?.pre.kept.length ?? 0;
  const splits = inv?.qual.disagreements.length ?? 0;
  return (
    <>
      <button type="button" className="setting-card t1-data" style={{ '--ac': AGENT_COLORS.qual } as CSSProperties} onClick={() => setOpen(true)} aria-label="Open the thematic analysis">
        <div className="row">
          <span className="setting-icon themes"><Icon.chat /></span>
          <h3 className="grow">Thematic analysis</h3>
          <span className="chip teal">{plural(themes.length, 'theme')} · {plural(kept, 'post')}</span>
          <span className="open-hint">Open <Icon.arrow /></span>
        </div>
        {themes.length ? (
          <div className="t1-mini">
            {themes.slice(0, 5).map((t) => (
              <div key={t.id} className="t1-mini-row">
                <span className={`t1-tone ${TONE[t.tone]}`} title={t.tone} />
                <span className="grow one-line small">{t.title}</span>
                <span className="tiny muted">{plural(t.n, 'post')}</span>
                {uses.get(t.id)?.map((k) => <span key={k} className="t1-use">#{k}</span>)}
              </div>
            ))}
          </div>
        ) : (
          <span className="small muted">{posts.length ? 'Run the agents to read the feedback.' : 'No feedback collected.'}</span>
        )}
        {(themes.length > 5 || splits > 0) && (
          <span className="tiny muted">
            {themes.length > 5 ? `+${themes.length - 5} more` : ''}
            {themes.length > 5 && splits ? ' · ' : ''}
            {splits ? `${plural(splits, 'disagreement')} between players` : ''}
          </span>
        )}
      </button>
      {open && <ThemesSheet posts={posts} issues={issues} onClose={() => setOpen(false)} />}
    </>
  );
}

function ThemesSheet({ posts, issues, onClose }: { posts: FeedbackPost[]; issues: IssueCandidate[]; onClose: () => void }) {
  const inv = useProject((s) => s.investigation);
  const uses = useMemo(() => usedBy(issues), [issues]);
  const code = useMemo(() => (inv ? null : qualAgent(posts)), [inv, posts]);
  const f = inv?.pools.feedback;
  const by = inv ? (inv.origin === 'agent' ? `the Qualitative Agent (GPT-6 Luna, ${inv.qual.agent.reasoning ?? 'medium'})` : 'the rule-based Qualitative Agent') : "code's keyword clustering";
  return (
    <Sheet
      title="Thematic analysis"
      subtitle={f ? `What players raise, as read by ${by}: ${plural(f.kept, 'post')} kept of ${f.total} (${f.short} too short, ${plural(f.duplicates, 'near-duplicate')}).` : `What players raise, grouped by ${by}.`}
      icon={<Icon.chat />}
      color={AGENT_COLORS.qual}
      onClose={onClose}
      readOnly
      wide
    >
      <div className="sec">
        {inv ? (
          <>
            <p className="tiny muted" style={{ marginBottom: 8 }}>Open a theme for what players say, who says it and the posts. “#1” marks the issue candidates that rest on it.</p>
            <ThemeList inv={inv} uses={uses} />
            {inv.qual.note && <p className="t1-note"><Icon.info /> {inv.qual.note}</p>}
          </>
        ) : (
          <div className="t1-items">
            {(code?.clusters ?? []).map((c) => (
              <details key={c.themeId} className="t1-item">
                <summary>
                  <span className={`chip ${TONE[c.tone]}`}>{c.tone}</span>
                  <span className="grow t">{c.label}</span>
                  <span className="tiny muted">{plural(c.posts.length, 'post')}</span>
                </summary>
                <div className="t1-body t1-quotes">
                  {c.posts.map((p) => (
                    <div key={p.id} className="quote">
                      “{p.text}”<div className="tiny muted">— {p.author} · {p.rank} · {p.mode} · {p.upvotes} upvotes</div>
                    </div>
                  ))}
                </div>
              </details>
            ))}
            {!code?.clusters.length && <p className="small muted">No feedback collected.</p>}
          </div>
        )}
        <p className="tiny muted" style={{ marginTop: 10 }}>Posts are simulated for the prototype unless you uploaded your own.</p>
      </div>
    </Sheet>
  );
}
