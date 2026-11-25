import type { ReactNode } from 'react';
import type { NegotiationRecord } from '../../negotiation/types';
import { concerns, paramName } from './format';

const EV = String.raw`(?:fb|stat):[\w.-]*\w`;
/** "(fb:f05, fb:f14)" or "[fb:f22]": the brackets around a list of evidence IDs */
const EV_GROUP = new RegExp(String.raw`[[(]\s*(${EV}(?:\s*[,;]\s*${EV})*)\s*[\])]`, 'g');
const TOKEN = String.raw`\b([A-H]) v(\d+)\b|\b([KN]\d{1,2})\b|(${EV})`;

/**
 * Agent text for people: concern IDs become their names (hover for the full concern), evidence IDs become small
 * numbered sources (hover for the evidence; neighbours share one mark, "[1–3]"), "B v2" becomes "option B (revised)"
 * and parameter names lose their bracketed explanation.
 */
export function RichText({ text, rec }: { text: string; rec: NegotiationRecord }) {
  const ks = concerns(rec);
  const ev = new Map(rec.setup.evidence.map((e) => [e.id, e.text]));
  let t = text.replace(EV_GROUP, ' $1');
  for (const p of rec.setup.params) t = t.split(p.label).join(paramName(rec.setup, p.id));
  const out: ReactNode[] = [];
  const nums = new Map<string, number>();
  let sources: string[] = [];
  const flushSources = () => {
    if (!sources.length) return;
    const ns = sources.map((id) => {
      if (!nums.has(id)) nums.set(id, nums.size + 1);
      return nums.get(id)!;
    });
    const label = ns.length > 2 && ns.every((n, i) => i === 0 || n === ns[i - 1] + 1) ? `${ns[0]}–${ns[ns.length - 1]}` : ns.join(',');
    const title = sources.map((id, i) => `[${ns[i]}] ${ev.get(id) ?? id}`).join('\n');
    out.push(<sup key={`s${out.length}`} className="neg-src" title={title}>[{label}]</sup>);
    sources = [];
  };
  const re = new RegExp(TOKEN, 'g');
  let last = 0;
  for (let m = re.exec(t); m; m = re.exec(t)) {
    const between = t.slice(last, m.index);
    const [all, optLabel, optVersion, concernId, evidenceId] = m;
    if (evidenceId) {
      // the next source of the same group: only a comma or spaces in between
      if (sources.length && /^\s*[,;]?\s*$/.test(between)) sources.push(evidenceId);
      else {
        flushSources();
        if (between.trimEnd()) out.push(between.trimEnd());
        sources = [evidenceId];
      }
    } else {
      flushSources();
      if (between) out.push(between);
      if (optLabel) out.push(`option ${optLabel}${Number(optVersion) > 1 ? ' (revised)' : ''}`);
      else {
        const k = ks.get(concernId);
        out.push(k ? <span key={`k${m.index}`} className="neg-ref" title={k.text}>{k.title}</span> : all);
      }
    }
    last = m.index + all.length;
  }
  flushSources();
  out.push(t.slice(last));
  return <>{out}</>;
}

/** Model reasoning as written: "**Heading**" lines in bold, the rest as paragraphs. */
export function Thoughts({ text }: { text: string }) {
  return (
    <div className="neg-think">
      {text.split(/\n{2,}/).map((para, i) => {
        const h = /^\*\*(.+)\*\*$/.exec(para.trim());
        return h ? <b key={i}>{h[1]}</b> : <p key={i}>{para.replace(/\*\*/g, '')}</p>;
      })}
    </div>
  );
}
