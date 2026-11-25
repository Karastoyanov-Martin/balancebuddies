/*
 * Pieces for reading first and editing on purpose (Task 2, Task 3): a highlighted fold-out, long text folded to a few
 * lines, a sentence whose evidence numbers are chips, a value edited through its pencil, and a centred sheet.
 */
import { useEffect, useState, type CSSProperties, type KeyboardEvent as ReactKeyboardEvent, type ReactNode } from 'react';
import { Icon } from './common';

/** A highlighted fold-out section. */
export function Fold({ title, count, children, quiet, open, onToggle, className, actions }: { title: ReactNode; count?: ReactNode; children: ReactNode; quiet?: boolean; open?: boolean; onToggle?: (open: boolean) => void; className?: string; actions?: ReactNode }) {
  return (
    <details className={`fold ${quiet ? 'quiet' : ''} ${className ?? ''}`} open={open} onToggle={onToggle ? (e) => onToggle((e.currentTarget as HTMLDetailsElement).open) : undefined}>
      <summary>
        <span className="grow">{title}</span>
        {count != null && <span className="fold-count">{count}</span>}
        {/* buttons in the header act without opening or closing the fold */}
        {actions && <span className="fold-actions" onClick={(e) => e.preventDefault()}>{actions}</span>}
      </summary>
      <div className="fold-body">{children}</div>
    </details>
  );
}

/** Long text folded to a few lines; click "Show more" to read it all. */
export function Clamp({ text, lines = 2, className, render }: { text: string; lines?: number; className?: string; render?: (text: string) => ReactNode }) {
  const [open, setOpen] = useState(false);
  const long = text.length > lines * 75;
  return (
    <span className={className}>
      <span className={long && !open ? 'clamp' : undefined} style={long && !open ? { WebkitLineClamp: lines } : undefined}>{render ? render(text) : text}</span>
      {long && (
        <button type="button" className="more" onClick={(e) => (e.stopPropagation(), setOpen(!open))}>
          {open ? 'Show less' : 'Show more'}
        </button>
      )}
    </span>
  );
}

/** A sentence whose evidence numbers (E1, E2…) are chips that open that evidence. */
export function RefText({ text, onRef }: { text: string; onRef: (index: number) => void }) {
  const parts = text.split(/\b(E\d+)\b/);
  return (
    <>
      {parts.map((p, i) =>
        i % 2 ? (
          <button type="button" key={i} className="chip blue click ref" onClick={(e) => (e.stopPropagation(), onRef(Number(p.slice(1)) - 1))} title="Show this evidence">
            {p}
          </button>
        ) : (
          p
        ),
      )}
    </>
  );
}

/** A value shown as text; the pencil turns it into a field (Enter or ✓ saves, Esc or ✕ cancels). */
export function EditableText({ value, onSave, multiline, placeholder, label, className, startEditing, clamp }: { value: string; onSave: (v: string) => void; multiline?: boolean; placeholder?: string; label: string; className?: string; startEditing?: boolean; clamp?: number }) {
  const [editing, setEditing] = useState(!!startEditing);
  const [draft, setDraft] = useState(value);
  useEffect(() => {
    if (!editing) setDraft(value);
  }, [value, editing]);
  const save = () => {
    onSave(draft.trim());
    setEditing(false);
  };
  const cancel = () => {
    setDraft(value);
    setEditing(false);
  };
  const keys = (e: ReactKeyboardEvent) => {
    // Esc cancels the edit, not the whole editor
    if (e.key === 'Escape') (e.stopPropagation(), cancel());
    if (e.key === 'Enter' && (!multiline || e.ctrlKey || e.metaKey)) (e.preventDefault(), save());
  };
  if (editing)
    return (
      <div className={`editable editing ${className ?? ''}`}>
        {multiline ? (
          <textarea className="textarea small" autoFocus rows={Math.min(6, Math.max(2, Math.ceil(draft.length / 70)))} value={draft} placeholder={placeholder} aria-label={label} onChange={(e) => setDraft(e.target.value)} onKeyDown={keys} />
        ) : (
          <input className="input small" autoFocus value={draft} placeholder={placeholder} aria-label={label} onChange={(e) => setDraft(e.target.value)} onKeyDown={keys} />
        )}
        <button type="button" className="btn xs primary" onClick={save} aria-label={`Save ${label}`} title={multiline ? 'Save (Ctrl+Enter)' : 'Save (Enter)'}><Icon.check /></button>
        <button type="button" className="btn xs ghost" onClick={cancel} aria-label="Cancel" title="Cancel (Esc)"><Icon.x /></button>
      </div>
    );
  return (
    <div className={`editable ${className ?? ''}`}>
      <div className="val">{value ? clamp ? <Clamp text={value} lines={clamp} /> : value : <span className="muted">{placeholder}</span>}</div>
      <button type="button" className="pencil" onClick={() => setEditing(true)} aria-label={`Edit ${label}`} title={`Edit ${label}`}><Icon.pencil /></button>
    </div>
  );
}


/** A centred sheet over a blurred page: an icon and title on top, the content, a sticky Done bar. Esc or the backdrop closes it. */
export function Sheet({ title, subtitle, icon, color = 'var(--brand)', onClose, children, footer, readOnly, wide }: { title: string; subtitle?: ReactNode; icon: ReactNode; color?: string; onClose: () => void; children: ReactNode; footer?: ReactNode; /** nothing to edit: no "changes are kept" line, and Close instead of Done */ readOnly?: boolean; /** room for tables */ wide?: boolean }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => e.key === 'Escape' && onClose();
    window.addEventListener('keydown', k);
    return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="modal-bg persona-bg" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className={`persona-modal sheet${wide ? ' wide' : ''}`} role="dialog" aria-label={title} style={{ '--pc': color } as CSSProperties}>
        <div className="hero">
          <div className="sheet-icon">{icon}</div>
          <div className="grow" style={{ minWidth: 0 }}>
            <h2>{title}</h2>
            {subtitle && <p className="small muted" style={{ marginTop: 2 }}>{subtitle}</p>}
          </div>
          <button type="button" className="btn ghost sm" onClick={onClose} aria-label="Close"><Icon.x /></button>
        </div>
        {children}
        <div className="sec row actions">
          {footer}
          <span className="grow tiny muted" style={{ textAlign: 'right' }}>{readOnly ? '' : 'Changes are kept as you make them.'}</span>
          <button type="button" className="btn primary" onClick={onClose}>{readOnly ? 'Close' : 'Done'}</button>
        </div>
      </div>
    </div>
  );
}
