/*
 * Task 1 · step 2, Agent analysis. The Synthesizing Agent's card is the step: while the agents work it shows the two
 * analysts feeding the synthesis; when they are done it lists the issue candidates. Clicking the card opens the two
 * reports it read — the Quantitative Agent's findings on the left, the Qualitative Agent's themes and disagreements
 * on the right — each item folding out to its numbers or posts. Clicking an issue marks what it rests on.
 */
import { useEffect, useMemo, useState, type CSSProperties, type MouseEvent, type ReactNode } from 'react';
import type { IssueCandidate } from '../../agents/analysis';
import type { Role } from '../../agents/investigate/common';
import type { Finding } from '../../agents/investigate/quant';
import type { Disagreement, Theme } from '../../agents/investigate/qual';
import type { InvestigationPools } from '../../agents/investigate/pools';
import { useProject, type InvestigationView } from '../../store/project';
import { AGENT_COLORS, Icon, Robot } from '../common';
import { Fold } from '../editing';
import { checkLive, runLive, runRuleBasedNow, startIfPending, stopInvestigation, useInvestigate, type AgentProgress } from './investigate';

const NAME: Record<Role, string> = { quant: 'Quantitative Agent', qual: 'Qualitative Agent', synth: 'Synthesizing Agent' };
const COLOR: Record<Role, string> = { quant: AGENT_COLORS.quant, qual: AGENT_COLORS.qual, synth: AGENT_COLORS.synth };
const plural = (n: number, w: string, ws = `${w}s`) => `${n} ${n === 1 ? w : ws}`;
const secs = (a: string, b: string) => Math.max(0, Math.round((new Date(b).getTime() - new Date(a).getTime()) / 1000));
const name = (pools: InvestigationPools, id: string) => pools.catalog.find((e) => e.id === id)?.name ?? id;

const AGREE: Record<IssueCandidate['agreement'], { cls: string; text: string; title: string }> = {
  agree: { cls: 'good', text: 'Agree', title: 'Statistics and feedback point the same way' },
  partial: { cls: 'warn', text: 'Partial', title: 'Only one source shows it, or they only partly agree' },
  conflict: { cls: 'bad', text: 'Conflict', title: 'Statistics and feedback point different ways' },
};
const SEVERITY: Record<Finding['severity'], string> = { high: 'bad', medium: 'warn', low: '' };
const TONE: Record<Theme['tone'], string> = { negative: 'bad', mixed: 'warn', positive: 'good' };
const WANTS: Record<Theme['wants'], string> = { change: 'ask for a change', keep: 'ask to keep it', mixed: 'are split', unclear: 'ask for nothing clear' };

/** which issues (1-based, in the order given) use each finding, theme and disagreement */
export function usedBy(issues: IssueCandidate[]): Map<string, number[]> {
  const m = new Map<string, number[]>();
  issues.forEach((i, k) => {
    for (const id of [...(i.basis?.findings ?? []), ...(i.basis?.themes ?? []), ...(i.basis?.disagreements ?? [])]) m.set(id, [...(m.get(id) ?? []), k + 1]);
  });
  return m;
}

export function Analysis() {
  const s = useProject();
  const st = useInvestigate();
  const inv = s.investigation;
  const [open, setOpen] = useState(false);
  const [focus, setFocus] = useState<string | null>(null);
  useEffect(() => {
    void startIfPending();
  }, [s.analysisRun, st.pending]);
  useEffect(() => {
    if (!st.live.checked) void checkLive();
  }, [st.live.checked]);
  useEffect(() => setFocus(null), [inv?.finishedAt]);

  const running = st.status === 'running' || (st.pending && st.status !== 'error');
  const issues = inv?.synth.issues ?? [];
  const uses = useMemo(() => usedBy(issues), [issues]);
  const focused = issues.find((i) => i.id === focus) ?? null;
  const toggle = (e: MouseEvent) => {
    // buttons, links, menus and fold-outs inside the card act on their own
    if ((e.target as HTMLElement).closest('button, a, select, input, summary, details')) return;
    if (inv && !running) setOpen((o) => !o);
  };

  return (
    <div className="t1-analysis">
      <section className={`card t1-synth ${inv && !running ? 'clickable' : ''} ${open ? 'open' : ''}`} onClick={toggle} style={{ '--ac': COLOR.synth } as CSSProperties}>
        <div className="t1-head">
          <Robot color={COLOR.synth} size={52} label="Synthesizing Agent" />
          <div className="grow">
            <div className="t1-name">Synthesizing Agent</div>
            <div className="small muted">Compares the statistics report with the feedback report, highlights where they agree and conflict, and proposes the balance-issue candidates.</div>
          </div>
          <ModelChips inv={running ? null : inv} />
        </div>

        {running ? (
          <Pipeline />
        ) : st.status === 'error' ? (
          <div className="col" style={{ gap: 10 }}>
            <div className="banner bad"><Icon.warn /> <span>{st.error}</span></div>
            <div className="row" style={{ gap: 8 }}>
              <button className="btn primary" onClick={() => void runLive()}><Icon.reset /> Try again</button>
              <button className="btn" onClick={() => runRuleBasedNow('The designer chose the rule-based agents after the live run failed.')}>Use the rule-based agents</button>
            </div>
          </div>
        ) : !inv ? (
          <Start />
        ) : (
          <>
            <div className="t1-lead">
              <b>{plural(issues.length, 'issue candidate')}</b> from {plural(inv.quant.findings.length, 'statistics finding')} and {plural(inv.qual.themes.length, 'feedback theme')}
              {inv.qual.disagreements.length ? <> ({plural(inv.qual.disagreements.length, 'disagreement')} between players)</> : null}
            </div>
            <div className="t1-issues">
              {issues.map((i, k) => {
                const b = i.basis ?? { findings: [], themes: [], disagreements: [] };
                return (
                  <button
                    key={i.id}
                    type="button"
                    className={`t1-issue ${focus === i.id ? 'on' : ''}`}
                    onClick={() => {
                      setFocus((f) => (f === i.id ? null : i.id));
                      setOpen(true);
                    }}
                    title="Show what this issue rests on in the two reports"
                  >
                    <span className="n">{k + 1}</span>
                    <span className="grow col" style={{ gap: 3, minWidth: 0 }}>
                      <span className="t">{i.title}</span>
                      <span className="tiny muted">
                        Rests on {[b.findings.length ? plural(b.findings.length, 'finding') : '', b.themes.length ? plural(b.themes.length, 'theme') : '', b.disagreements.length ? plural(b.disagreements.length, 'disagreement') : ''].filter(Boolean).join(' · ')}
                      </span>
                    </span>
                    <span className={`chip ${AGREE[i.agreement].cls}`} title={AGREE[i.agreement].title}>{AGREE[i.agreement].text}</span>
                    <span className="t1-conf" title="Confidence">
                      <span className="bar"><span style={{ width: `${Math.round(i.confidence * 100)}%` }} /></span>
                      {Math.round(i.confidence * 100)}%
                    </span>
                  </button>
                );
              })}
              {!issues.length && <p className="small muted">The synthesis found no issue candidate in these reports.</p>}
            </div>
            {inv.synth.note && <p className="t1-note"><Icon.info /> {inv.synth.note}</p>}
            {inv.synth.checks.length > 0 && <Checks checks={inv.synth.checks} />}
            <div className="t1-foot">
              <button type="button" className="t1-open" onClick={() => setOpen((o) => !o)} aria-expanded={open}>
                <span className="chev" /> {open ? 'Hide the two reports' : 'Open the two reports it read'}
              </button>
              <span className="grow" />
              <RunMeta inv={inv} />
              <Rerun />
              <button className="btn primary" disabled={!s.issues.length} onClick={() => s.set({ t1Stage: 'review' })}>Review the report <Icon.arrow /></button>
            </div>
          </>
        )}
      </section>

      {inv && !running && open && (
        <>
          <div className="t1-branch" aria-hidden="true"><span /></div>
          {focused && (
            <div className="t1-focus">
              <span className="dot" /> Marked: what <b>“{focused.title}”</b> rests on
              <button type="button" className="btn xs ghost" onClick={() => setFocus(null)}><Icon.x /> Show all</button>
            </div>
          )}
          <div className="t1-analysts">
            <QuantReport inv={inv} uses={uses} focused={focused} />
            <QualReport inv={inv} uses={uses} focused={focused} />
          </div>
        </>
      )}
    </div>
  );
}

function ModelChips({ inv }: { inv: InvestigationView | null }) {
  const live = useInvestigate((s) => s.live);
  if (!inv) return <span className="chip purple">{live.available ? live.agents : 'Rule-based agents'}</span>;
  if (inv.origin === 'rule-based') return <span className="chip orange" title={inv.why}>Rule-based agents</span>;
  return (
    <span className="col" style={{ alignItems: 'flex-end', gap: 4 }}>
      <span className="chip purple">GPT-6 Luna · synthesis {inv.synth.agent.reasoning ?? '—'}</span>
      <span className="tiny muted">analysts {inv.quant.agent.reasoning ?? inv.qual.agent.reasoning ?? '—'}</span>
    </span>
  );
}

function RunMeta({ inv }: { inv: InvestigationView }) {
  if (inv.origin === 'rule-based') return <span className="tiny muted" title={inv.why}>Rule-based · instant</span>;
  return (
    <span className="tiny muted" title={inv.file ? `Saved to ${inv.file}` : undefined}>
      {secs(inv.startedAt, inv.finishedAt)} s · {plural(inv.usage.calls, 'call')}
      {inv.usage.cost != null ? ` · $${inv.usage.cost.toFixed(4)}` : ''}
    </span>
  );
}

function Rerun() {
  const st = useInvestigate();
  const s = useProject();
  const again = () => {
    s.set({ analysisRun: s.analysisRun + 1 });
    if (st.live.available) void runLive();
    else runRuleBasedNow(st.live.reason);
  };
  return (
    <span className="row" style={{ gap: 6 }}>
      {st.live.available && (
        <select className="select xs" value={st.reasoning} onChange={(e) => st.set({ reasoning: e.target.value as typeof st.reasoning })} title="The Synthesizing Agent's reasoning (the analysts stay on medium)">
          {(['low', 'medium', 'high'] as const).map((r) => <option key={r} value={r}>synthesis {r}</option>)}
        </select>
      )}
      <button className="btn ghost" onClick={again} title="Run the three agents again on the same evidence"><Icon.reset /> Run again</button>
    </span>
  );
}

function Start() {
  const st = useInvestigate();
  const s = useProject();
  const go = () => {
    s.set({ analysisRun: s.analysisRun + 1 });
    if (st.live.available) void runLive();
    else runRuleBasedNow(st.live.reason);
  };
  return (
    <div className="t1-start">
      <p className="small">The agents have not read this evidence yet.</p>
      <button className="btn primary" onClick={go}><Icon.play /> {st.live.available ? 'Run the three agents' : 'Run the rule-based agents'}</button>
      {!st.live.available && st.live.checked && <p className="tiny muted">{st.live.reason}</p>}
    </div>
  );
}

// ───────────────────────── while the agents work ─────────────────────────

function useTick(on: boolean) {
  const [, set] = useState(0);
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => set((x) => x + 1), 1000);
    return () => clearInterval(t);
  }, [on]);
}

function Tile({ role, p }: { role: Role; p: AgentProgress }) {
  const busy = p.state === 'start' || p.state === 'thinking' || p.state === 'checking' || p.state === 'sent_back';
  const t = p.since ? Math.round((Date.now() - p.since) / 1000) : 0;
  return (
    <div className={`t1-tile ${p.state}`} style={{ '--ac': COLOR[role] } as CSSProperties}>
      <Robot color={COLOR[role]} size={30} label={NAME[role]} />
      <div className="grow" style={{ minWidth: 0 }}>
        <div className="row" style={{ gap: 6 }}>
          <b className="small">{NAME[role]}</b>
          {p.sentBack && <span className="chip warn" title="Code found problems in its first answer and sent it back once">sent back</span>}
        </div>
        <div className="tiny muted one-line">{p.text || (p.state === 'waiting' ? (role === 'synth' ? 'Waits for both reports' : 'Waiting…') : '')}</div>
      </div>
      {busy && <span className="tiny muted">{t} s</span>}
      {busy ? <span className="spinner" /> : p.state === 'done' ? <span className="t1-ok"><Icon.check /></span> : p.state === 'failed' ? <span className="chip bad">failed</span> : null}
    </div>
  );
}

function Pipeline() {
  const st = useInvestigate();
  useTick(st.status === 'running');
  const total = st.startedAt ? Math.round((Date.now() - st.startedAt) / 1000) : 0;
  return (
    <div className="t1-pipe">
      <div className="t1-pipe-row">
        <Tile role="quant" p={st.agents.quant} />
        <Tile role="qual" p={st.agents.qual} />
      </div>
      <div className="t1-pipe-join" aria-hidden="true"><span /></div>
      <Tile role="synth" p={st.agents.synth} />
      <div className="t1-pipe-foot">
        <span className="tiny muted grow">{st.code}</span>
        <span className="tiny muted">{total} s</span>
        <button className="btn xs" onClick={() => stopInvestigation()}><Icon.pause /> Stop</button>
      </div>
    </div>
  );
}

// ───────────────────────── the two reports ─────────────────────────

function Checks({ checks }: { checks: InvestigationView['quant']['checks'] }) {
  const label: Record<string, string> = { sent_back: 'Sent back', fixed: 'Fixed', left_out: 'Left out', open: 'Open', note: 'Note' };
  return (
    <Fold quiet title="What code checked" count={checks.length}>
      <ul className="t1-checks">
        {checks.map((c, i) => (
          <li key={i} className={c.kind}><span className="k">{label[c.kind]}</span>{c.text}</li>
        ))}
      </ul>
    </Fold>
  );
}

/** the issues that use an item, as "#1 #3" badges (or "not used") */
function Uses({ id, uses }: { id: string; uses: Map<string, number[]> }) {
  const n = uses.get(id);
  if (!n) return <span className="tiny muted">not used</span>;
  return (
    <span className="row" style={{ gap: 3 }} title={`Used by issue ${n.join(', ')}`}>
      {n.map((k) => <span key={k} className="t1-use">#{k}</span>)}
    </span>
  );
}

const isHit = (id: string, focused: IssueCandidate | null) => {
  const b = focused?.basis;
  return !!b && [...b.findings, ...b.themes, ...b.disagreements].includes(id);
};
const itemClass = (id: string, focused: IssueCandidate | null, used: boolean) => `t1-item ${used ? 'used' : 'unused'}${focused ? (isHit(id, focused) ? ' hit' : ' dim') : ''}`;

function ReportCard({ role, inv, sub, lead, children, note, checks }: { role: Role; inv: InvestigationView; sub: string; lead: ReactNode; children: ReactNode; note: string; checks: InvestigationView['quant']['checks'] }) {
  const part = inv[role];
  return (
    <section className={`card t1-analyst ${role}`} style={{ '--ac': COLOR[role] } as CSSProperties}>
      <div className="t1-head">
        <Robot color={COLOR[role]} size={40} label={NAME[role]} />
        <div className="grow">
          <div className="t1-name sm">{NAME[role]}</div>
          <div className="tiny muted">{sub}</div>
        </div>
        <span className="col" style={{ alignItems: 'flex-end', gap: 4 }}>
          <span className="chip" style={{ background: 'var(--surface-3)' }}>{inv.origin === 'rule-based' ? 'Rule-based' : `Luna · ${part.agent.reasoning ?? '—'}`}</span>
          {inv.origin === 'agent' && <span className="tiny muted">{secs(part.startedAt, part.finishedAt)} s{part.usage.cost != null ? ` · $${part.usage.cost.toFixed(4)}` : ''}</span>}
        </span>
      </div>
      {part.failed ? <div className="banner bad"><Icon.warn /> {part.failed}</div> : <div className="t1-sublead">{lead}</div>}
      {children}
      {note && <p className="t1-note"><Icon.info /> {note}</p>}
      {checks.length > 0 && <Checks checks={checks} />}
    </section>
  );
}

function QuantReport({ inv, uses, focused }: { inv: InvestigationView; uses: Map<string, number[]>; focused: IssueCandidate | null }) {
  const { pools } = inv;
  const rows = new Map(pools.stats.map((r) => [r.id, r]));
  const unused = new Map(inv.synth.unused.map((u) => [u.id, u.why]));
  const used = inv.quant.findings.filter((f) => uses.has(f.id)).length;
  return (
    <ReportCard
      role="quant"
      inv={inv}
      sub={`Gameplay statistics · ${plural(pools.tables.read.length, 'table')} · ${plural(pools.stats.length, 'row')}`}
      lead={<><b>{plural(inv.quant.findings.length, 'finding')}</b> · {used} used by the synthesis</>}
      note={inv.quant.note}
      checks={inv.quant.checks}
    >
      <div className="t1-items">
        {inv.quant.findings.map((f) => (
          <details key={`${f.id}-${focused?.id ?? ''}`} className={itemClass(f.id, focused, uses.has(f.id))} open={isHit(f.id, focused) || undefined}>
            <summary>
              <span className={`chip ${SEVERITY[f.severity]}`}>{f.severity}</span>
              <span className="grow t">{f.title}</span>
              <Uses id={f.id} uses={uses} />
            </summary>
            <div className="t1-body">
              <p>{f.summary}</p>
              {f.context && <p className="muted"><i>{f.context}</i></p>}
              <div className="t1-meta">
                <span>Where: <b>{f.rankBands.join(', ') || 'every rank'}</b></span>
                {f.entities.length > 0 && <span>About: {f.entities.map((e) => <span key={e} className="chip">{name(pools, e)}</span>)}</span>}
              </div>
              <div className="t1-ev-head tiny">The rows it rests on</div>
              <ul className="t1-rows">
                {f.evidence.map((id) => rows.get(id)).filter(Boolean).map((r) => (
                  <li key={r!.id}><span>{r!.text}</span><span className="tiny muted">{r!.source}</span></li>
                ))}
              </ul>
              {unused.has(f.id) && <p className="t1-why"><b>Not used:</b> {unused.get(f.id)}</p>}
            </div>
          </details>
        ))}
      </div>
    </ReportCard>
  );
}

function Quotes({ ids, pools }: { ids: string[]; pools: InvestigationPools }) {
  const posts = new Map(pools.posts.map((p) => [p.id, p]));
  return (
    <div className="t1-quotes">
      {ids.map((id) => posts.get(id)).filter(Boolean).map((p) => (
        <div key={p!.id} className="quote">
          “{p!.text}”
          <div className="tiny muted">— {p!.author} · {[p!.rank !== 'unknown' ? p!.rank : '', p!.mode !== 'unknown' ? p!.mode : ''].filter(Boolean).join(' · ') || 'rank and mode not stated'} · {p!.upvotes} upvotes · {p!.source}</div>
        </div>
      ))}
    </div>
  );
}

/** The Qualitative Agent's themes and the players' disagreements, each folding out to its posts (also Task 1's review overlay). */
export function ThemeList({ inv, uses, focused = null }: { inv: InvestigationView; uses: Map<string, number[]>; focused?: IssueCandidate | null }) {
  const { pools } = inv;
  const posts = new Map(pools.posts.map((p) => [p.id, p]));
  const unused = new Map(inv.synth.unused.map((u) => [u.id, u.why]));
  return (
    <>
      <div className="t1-items">
        {inv.qual.themes.map((t: Theme) => {
          const ps = t.evidence.map((id) => posts.get(id)).filter(Boolean);
          const up = ps.reduce((a, p) => a + p!.upvotes, 0);
          return (
            <details key={`${t.id}-${focused?.id ?? ''}`} className={itemClass(t.id, focused, uses.has(t.id))} open={isHit(t.id, focused) || undefined}>
              <summary>
                <span className={`chip ${TONE[t.tone]}`}>{t.tone}</span>
                <span className="grow t">{t.title}</span>
                <span className="tiny muted t1-count" title={`${up} upvotes`}>{plural(ps.length, 'post')}</span>
                <Uses id={t.id} uses={uses} />
              </summary>
              <div className="t1-body">
                <p>{t.concern}</p>
                {t.context && <p className="muted"><i>{t.context}</i></p>}
                <div className="t1-meta">
                  <span>Who: <b>{[t.rankBands.join(', ') || 'every rank', t.modes.join(', ') || 'every mode'].join(' · ')}</b></span>
                  <span>They <b>{WANTS[t.wants]}</b></span>
                  {t.entities.length > 0 && <span>About: {t.entities.map((e) => <span key={e} className="chip">{name(pools, e)}</span>)}</span>}
                </div>
                <div className="t1-ev-head tiny">The posts it rests on · {up} upvotes</div>
                <Quotes ids={t.evidence} pools={pools} />
                {unused.has(t.id) && <p className="t1-why"><b>Not used:</b> {unused.get(t.id)}</p>}
              </div>
            </details>
          );
        })}
      </div>
      {inv.qual.disagreements.length > 0 && (
        <>
          <div className="t1-sec">Where players disagree</div>
          <div className="t1-items">
            {inv.qual.disagreements.map((d: Disagreement) => (
              <details key={`${d.id}-${focused?.id ?? ''}`} className={itemClass(d.id, focused, uses.has(d.id))} open={isHit(d.id, focused) || undefined}>
                <summary>
                  <span className="chip purple">split</span>
                  <span className="grow t">{d.about}</span>
                  <Uses id={d.id} uses={uses} />
                </summary>
                <div className="t1-body">
                  <div className="t1-sides">
                    {[d.sideA, d.sideB].map((side, k) => (
                      <div key={k} className="t1-side">
                        <div className="small"><b>{side.who}</b></div>
                        <p className="small">{side.view}</p>
                        <Quotes ids={side.evidence} pools={pools} />
                      </div>
                    ))}
                  </div>
                </div>
              </details>
            ))}
          </div>
        </>
      )}
    </>
  );
}

function QualReport({ inv, uses, focused }: { inv: InvestigationView; uses: Map<string, number[]>; focused: IssueCandidate | null }) {
  const { pools } = inv;
  const used = inv.qual.themes.filter((t) => uses.has(t.id)).length;
  const f = pools.feedback;
  return (
    <ReportCard
      role="qual"
      inv={inv}
      sub={`Player feedback · ${plural(f.kept, 'post')} kept of ${f.total} (${f.short} too short, ${plural(f.duplicates, 'duplicate')})`}
      lead={<><b>{plural(inv.qual.themes.length, 'theme')}</b> · {used} used by the synthesis{inv.qual.disagreements.length ? <> · {plural(inv.qual.disagreements.length, 'disagreement')}</> : null}</>}
      note={inv.qual.note}
      checks={inv.qual.checks}
    >
      <ThemeList inv={inv} uses={uses} focused={focused} />
    </ReportCard>
  );
}
