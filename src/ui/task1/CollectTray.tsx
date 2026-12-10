/*
 * Task 1 · step 1: what goes to the analysis agents, in a bar that stays at the bottom of the page — the collected
 * feedback and statistics, uploaded files and the samples — with Send to agents. Files lists every source (and takes
 * any out); Upload and Samples add more. Files can also be dropped on the bar.
 */
import { useMemo, useRef, useState } from 'react';
import { feedbackFromFile, parseCsv, preprocessFeedback } from '../../agents/preprocess';
import { SAMPLE_FEEDBACK } from '../../mock/feedback';
import { COMP_BY_RANK_CSV, UNIT_STATS_CSV } from '../../mock/stats';
import { uid, useProject, type Source } from '../../store/project';
import { Icon } from '../common';
import { Sheet } from '../editing';
import { clearEvidence, useCollect } from './collection';
import { plural, Popover } from './collectUi';
import { requestInvestigation } from './investigate';

const COLLECTED = new Set(['collect-feedback', 'collect-stats']);

async function readFiles(files: FileList | File[]): Promise<Source[]> {
  const added: Source[] = [];
  for (const f of Array.from(files)) {
    const ext = f.name.split('.').pop()?.toLowerCase() ?? '';
    const base = { id: uid(), name: f.name, kind: 'upload' as const, size: f.size, addedAt: new Date().toISOString() };
    if (ext === 'csv') added.push({ ...base, type: 'stats', text: await f.text() });
    else if (['txt', 'md', 'json'].includes(ext)) added.push({ ...base, type: 'feedback', posts: feedbackFromFile(f.name, await f.text()) });
    else added.push({ ...base, type: 'other', note: 'Format not readable in the prototype (stored as reference only)' });
  }
  return added;
}

function addSampleStats(): void {
  const s = useProject.getState();
  const now = new Date().toISOString();
  s.set({
    sources: [
      ...s.sources.filter((x) => !x.name.startsWith('unit_stats_18.5') && !x.name.startsWith('comp_by_rank_18.5')),
      { id: uid(), name: 'unit_stats_18.5.csv', kind: 'sample', type: 'stats', size: UNIT_STATS_CSV.length, addedAt: now, text: UNIT_STATS_CSV, note: 'Real public snapshot (metabot.gg, patch 18.5)' },
      { id: uid(), name: 'comp_by_rank_18.5.csv', kind: 'sample', type: 'stats', size: COMP_BY_RANK_CSV.length, addedAt: now, text: COMP_BY_RANK_CSV, note: 'Simulated internal telemetry export' },
    ],
  });
}

function addSampleFeedback(): void {
  const s = useProject.getState();
  const now = new Date().toISOString();
  s.set({ sources: [...s.sources.filter((x) => x.name !== 'sample-feedback.json'), { id: uid(), name: 'sample-feedback.json', kind: 'sample', type: 'feedback', size: JSON.stringify(SAMPLE_FEEDBACK).length, addedAt: now, posts: SAMPLE_FEEDBACK, note: 'Written for the prototype — not real quotes' }] });
}

export function EvidenceTray() {
  const sources = useProject((p) => p.sources);
  const set = useProject((p) => p.set);
  const running = useCollect((x) => x.status === 'running');
  const [files, setFiles] = useState(false);
  const [over, setOver] = useState(false);
  const input = useRef<HTMLInputElement>(null);
  const add = async (fl: FileList | File[]) => {
    const more = await readFiles(fl);
    set({ sources: [...useProject.getState().sources, ...more] });
  };
  const fb = sources.find((x) => x.id === 'collect-feedback')?.posts?.length ?? 0;
  const statsText = sources.find((x) => x.id === 'collect-stats')?.text;
  const stats = useMemo(() => (statsText ? parseCsv(statsText).rows.length : 0), [statsText]);
  const others = sources.filter((x) => !COLLECTED.has(x.id));
  const parts = [fb ? plural(fb, 'feedback item') : '', stats ? plural(stats, 'statistic') : '', others.length ? plural(others.length, 'file') : ''].filter(Boolean);
  return (
    <div
      className={`t1c-tray ${over ? 'over' : ''}`}
      onDragOver={(e) => (e.preventDefault(), setOver(true))}
      onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node) && setOver(false)}
      onDrop={(e) => (e.preventDefault(), setOver(false), void add(e.dataTransfer.files))}
    >
      <span className="t1c-tray-ico"><Icon.brain /></span>
      <div className="grow t1c-tray-text">
        <div className="small bold">Evidence for the analysis agents</div>
        <div className="tiny muted one-line">{over ? 'Drop the files to add them' : parts.length ? `${parts.join(' · ')}${running ? ' · filling as the collection runs' : ''}` : running ? 'Fills as the collectors confirm items' : 'Nothing yet: collect, upload files or add the samples'}</div>
      </div>
      <button type="button" className="btn sm ghost" onClick={() => setFiles(true)} disabled={!sources.length}>
        <Icon.memory /> Files{sources.length ? ` · ${sources.length}` : ''}
      </button>
      <button type="button" className="btn sm ghost" onClick={() => input.current?.click()} title=".csv → statistics · .txt / .md / .json → player feedback">
        <Icon.upload /> Upload
      </button>
      <Popover
        label="Samples"
        up
        align="right"
        width={290}
        button={(open, toggle) => (
          <button type="button" className={`btn sm ghost ${open ? 'open' : ''}`} onClick={toggle}>
            <Icon.plus /> Samples
          </button>
        )}
      >
        {(close) => (
          <div className="col" style={{ gap: 6 }}>
            <button type="button" className="btn sm" onClick={() => (addSampleStats(), close())}>
              <Icon.bars /> Sample statistics (2 CSV files)
            </button>
            <button type="button" className="btn sm" onClick={() => (addSampleFeedback(), close())}>
              <Icon.chat /> Sample feedback (24 written posts)
            </button>
            <p className="tiny muted" style={{ margin: 0 }}>The statistics are a real public snapshot and a simulated telemetry export; the feedback is written for the prototype.</p>
          </div>
        )}
      </Popover>
      <button type="button" className="btn primary" disabled={!sources.length || running} onClick={() => requestInvestigation()} title={running ? 'Wait for the collection to finish (or stop it)' : 'The Quantitative and Qualitative Agents analyse this evidence'}>
        <Icon.brain /> Send to agents
      </button>
      <input
        ref={input}
        type="file"
        multiple
        hidden
        accept=".csv,.txt,.md,.json,.pdf,.docx,.xlsx"
        onChange={(e) => {
          const files = Array.from(e.target.files ?? []);
          e.target.value = '';
          if (files.length) void add(files);
        }}
      />
      {files && <FilesSheet onClose={() => setFiles(false)} onUpload={() => input.current?.click()} />}
    </div>
  );
}

function FilesSheet({ onClose, onUpload }: { onClose: () => void; onUpload: () => void }) {
  const sources = useProject((p) => p.sources);
  const set = useProject((p) => p.set);
  const posts = useMemo(() => sources.flatMap((x) => x.posts ?? []), [sources]);
  const pre = useMemo(() => preprocessFeedback(posts), [posts]);
  const kindLabel = (src: Source) => (src.kind === 'crawl' ? 'Collected' : src.kind === 'sample' ? 'Sample' : 'Uploaded');
  const remove = (src: Source) => (src.id === 'collect-feedback' ? clearEvidence('feedback') : src.id === 'collect-stats' ? clearEvidence('stats') : set({ sources: sources.filter((x) => x.id !== src.id) }));
  return (
    <Sheet title="Evidence for the analysis agents" subtitle={`${plural(sources.length, 'source')} · ${plural(posts.length, 'feedback post')}`} icon={<Icon.brain />} onClose={onClose}>
      <div className="sec">
        {sources.map((src) => (
          <div className="file-row" key={src.id}>
            <div className="file-icon" style={{ background: src.type === 'stats' ? 'var(--brand-soft)' : src.type === 'feedback' ? 'var(--teal-soft)' : 'var(--surface-3)', color: src.type === 'stats' ? 'var(--brand)' : 'var(--teal)' }}>
              {src.type === 'stats' ? 'CSV' : src.type === 'feedback' ? 'TXT' : 'DOC'}
            </div>
            <div className="grow" style={{ minWidth: 0 }}>
              <div className="bold small one-line">{src.name}</div>
              <div className="tiny muted">
                {kindLabel(src)} · {src.type === 'stats' ? `${parseCsv(src.text ?? '').rows.length} rows` : src.type === 'feedback' ? `${src.posts?.length ?? 0} posts` : `${Math.round(src.size / 1024)} KB`}
                {src.note ? ` · ${src.note}` : ''}
              </div>
            </div>
            <button type="button" className="btn xs ghost" onClick={() => remove(src)} aria-label={`Remove ${src.name}`} title={COLLECTED.has(src.id) ? 'Take every collected item of this kind out (you can restore them in Removed)' : 'Remove this file'}>
              <Icon.trash />
            </button>
          </div>
        ))}
        {posts.length > 0 && (
          <div className="banner info" style={{ marginTop: 12 }}>
            <Icon.info />
            <div>
              <b>Conventional preprocessing (before any agent):</b> {pre.total} posts → {pre.filtered.length} filtered as too short or off-topic, {pre.duplicates.length} near-duplicates removed, <b>{pre.kept.length} kept</b> for the Qualitative Agent.
            </div>
          </div>
        )}
        <div className="row" style={{ marginTop: 12, gap: 8 }}>
          <button type="button" className="btn sm" onClick={onUpload}><Icon.upload /> Upload files</button>
          <span className="tiny muted">CSV the Quantitative Agent understands: <code>comp, rank_band, games, avg_place, top4_rate, pick_rate</code> or <code>unit, cost, avg_place, top4_rate, pick_rate</code>; any other table is read row by row.</span>
        </div>
      </div>
    </Sheet>
  );
}
