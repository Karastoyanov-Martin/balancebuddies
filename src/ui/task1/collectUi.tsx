/*
 * Task 1 · step 1: small pieces the Collect evidence page shares — highlighted text, a popover, the chip input,
 * names and formats.
 */
import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react';
import { METRIC_LABEL, type CollectedStat } from '../../agents/collect/types';
import { AGENT_COLORS, Icon } from '../common';
import { CATALOG } from './collection';
import { hitRanges } from './find';

export const plural = (n: number, w: string, ws = `${w}s`) => `${n} ${n === 1 ? w : ws}`;
export const NAME_OF = new Map(CATALOG.map((e) => [e.id, e.name]));
export const PAIR_COLOR = { quant: AGENT_COLORS.quant, qual: AGENT_COLORS.qual } as const;
export const CRAWLER_COLOR = '#f08a3c';
export const REFEREE_COLOR = AGENT_COLORS.synth;
/** MetaTFT's numbers (read by code), the teal of its tag */
export const METATFT_COLOR = '#1f9d80';
export const TONE_CLS: Record<string, string> = { complaint: 'bad', praise: 'good', mixed: 'warn', neutral: '' };
export const shortDate = (d: string | null | undefined) => (d ? new Date(`${d}T00:00:00Z`).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' }) : '—');
export const secs = (a: string, b: string) => Math.max(0, Math.round((Date.parse(b) - Date.parse(a)) / 1000));
export const duration = (s: number) => (s >= 90 ? `${Math.floor(s / 60)} min ${s % 60} s` : `${s} s`);
/** reddit/r/CompetitiveTFT → r/CompetitiveTFT */
export const siteShort = (site: string) => site.replace(/^reddit\//, '');
export const metricName = (x: Pick<CollectedStat, 'metric' | 'metricLabel'>) => (x.metric === 'other' ? x.metricLabel || 'other' : METRIC_LABEL[x.metric]);
export const valueText = (x: Pick<CollectedStat, 'metric' | 'value'>) => `${x.value}${/rate/.test(x.metric) ? '%' : ''}`;
/** a post's text without its title in front (the archive's text starts with the title) */
export const bodyOf = (x: { kind: string; title: string; text: string }) => (x.kind === 'post' && x.title && x.text.startsWith(x.title) ? x.text.slice(x.title.length).trim() || '(no text)' : x.text);

export const SearchIcon = () => (
  <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round">
    <circle cx="11" cy="11" r="6.5" />
    <path d="M20 20l-4.2-4.2" />
  </svg>
);

/** text with every search word marked */
export function Highlight({ text, terms }: { text: string; terms: string[] }) {
  const ranges = terms.length ? hitRanges(text, terms) : [];
  if (!ranges.length) return <>{text}</>;
  const out: ReactNode[] = [];
  let at = 0;
  ranges.forEach(([a, b], k) => {
    if (a > at) out.push(text.slice(at, a));
    out.push(<mark key={k} className="t1c-hl">{text.slice(a, b)}</mark>);
    at = b;
  });
  if (at < text.length) out.push(text.slice(at));
  return <>{out}</>;
}

/** A small panel under (or above) its button; a click outside or Esc closes it. */
export function Popover({ button, children, align = 'left', up, width = 300, label }: { button: (open: boolean, toggle: () => void) => ReactNode; children: (close: () => void) => ReactNode; align?: 'left' | 'right'; up?: boolean; width?: number; label: string }) {
  const [open, setOpen] = useState(false);
  const ref = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!open) return;
    const down = (e: MouseEvent) => ref.current && !ref.current.contains(e.target as Node) && setOpen(false);
    const key = (e: globalThis.KeyboardEvent) => e.key === 'Escape' && setOpen(false);
    document.addEventListener('mousedown', down);
    document.addEventListener('keydown', key);
    return () => {
      document.removeEventListener('mousedown', down);
      document.removeEventListener('keydown', key);
    };
  }, [open]);
  return (
    <span className="t1c-pop" ref={ref}>
      {button(open, () => setOpen((o) => !o))}
      {open && (
        <div className={`t1c-pop-panel ${align} ${up ? 'up' : ''}`} style={{ width }} role="dialog" aria-label={label}>
          {children(() => setOpen(false))}
        </div>
      )}
    </span>
  );
}

/** Words as removable chips; Enter or a comma adds what was typed. */
export function ChipInput({ values, onChange, placeholder, prefix = '', listId, label, clean = (x: string) => x.trim() }: { values: string[]; onChange: (v: string[]) => void; placeholder: string; prefix?: string; listId?: string; label: string; clean?: (x: string) => string }) {
  const [draft, setDraft] = useState('');
  const add = (raw: string) => {
    const more = raw.split(',').map(clean).filter(Boolean);
    if (more.length) onChange([...new Set([...values, ...more])]);
    setDraft('');
  };
  const keys = (e: KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter' || e.key === ',') {
      e.preventDefault();
      add(draft);
    } else if (e.key === 'Backspace' && !draft && values.length) onChange(values.slice(0, -1));
  };
  return (
    <div className="t1c-chips" onClick={(e) => (e.currentTarget.querySelector('input') as HTMLInputElement | null)?.focus()}>
      {values.map((v) => (
        <span key={v} className="t1c-chip">
          {prefix}
          {v}
          <button type="button" aria-label={`Remove ${prefix}${v}`} onClick={() => onChange(values.filter((x) => x !== v))}>
            <Icon.x />
          </button>
        </span>
      ))}
      <input aria-label={label} value={draft} list={listId} placeholder={values.length ? 'Add…' : placeholder} onChange={(e) => setDraft(e.target.value)} onKeyDown={keys} onBlur={() => draft.trim() && add(draft)} />
    </div>
  );
}

/** a second-by-second re-render while something runs */
export function useTick(on: boolean) {
  const [, set] = useState(0);
  useEffect(() => {
    if (!on) return;
    const t = setInterval(() => set((x) => x + 1), 1000);
    return () => clearInterval(t);
  }, [on]);
}
