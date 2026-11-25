import type { CandidateOutcome, NegotiationRecord, StanceLabel } from '../../negotiation/types';
import { agentColor, agentMarks, byWeight, noStakeOpenOf, STANCE, weightOf, weightPct } from './format';

/** the tile behind an agent for its answer: green accepts, amber with conditions, grey no stake, red against */
type TileTone = 'good' | 'warn' | 'neutral' | 'bad' | 'block' | 'missing';
const toneOf = (s: StanceLabel | null): TileTone =>
  s == null ? 'missing' : s === 'block' ? 'block' : s === 'oppose' ? 'bad' : s === 'conditional' ? 'warn' : s === 'no_stake' ? 'neutral' : 'good';

/** A community's agent: a small robot head in the community's own colour, with its mark. */
export function AgentIcon({ mark, color, title, size = 22 }: { mark: string; color: string; title?: string; size?: number }) {
  return (
    <svg className="neg-agent" width={size} height={size} viewBox="0 0 24 24" role="img" aria-label={title} style={{ color }}>
      {title && <title>{title}</title>}
      <line x1="12" y1="1.8" x2="12" y2="4.5" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
      <circle cx="12" cy="1.9" r="1.4" fill="currentColor" />
      <rect x="0.6" y="10" width="2.4" height="5.5" rx="1.1" fill="currentColor" />
      <rect x="21" y="10" width="2.4" height="5.5" rx="1.1" fill="currentColor" />
      <rect x="2.6" y="4.4" width="18.8" height="17.6" rx="5.2" fill="currentColor" />
      <text x="12" y="16.6" textAnchor="middle" className="mark" fontSize={mark.length > 1 ? 8.4 : 10.5}>{mark}</text>
    </svg>
  );
}

/** A community's agent in its own colour (next to its name). */
export function CommunityAgent({ rec, id, size = 18 }: { rec: NegotiationRecord; id: string; size?: number }) {
  const name = rec.setup.communities.find((c) => c.id === id)?.name ?? id;
  return <AgentIcon mark={agentMarks(rec.setup).get(id) ?? '?'} color={agentColor(rec.setup, id)} size={size} title={name} />;
}

/**
 * Where the communities stand on an option, as one strip: a tile per community, heaviest first and as wide as its
 * weight (Task 2), coloured by its answer, with its agent on it. The weights are shown, not added up.
 */
export function StanceIcons({ rec, o, size = 18 }: { rec: NegotiationRecord; o: CandidateOutcome; size?: number }) {
  const open = new Set(noStakeOpenOf(rec, o));
  return (
    <div className="neg-strip" role="list" aria-label="Each community's answer, as wide as its weight">
      {byWeight(rec).map((c) => {
        const s = o.stances[c.id];
        const tone = toneOf(s?.stance ?? null);
        const word = s ? STANCE[s.stance].word.toLowerCase() : 'no answer yet';
        const title = `${c.name} (${weightPct(rec, c.id)} of your weight): ${word}${open.has(c.id) ? ' — but its own concern is still open' : ''}`;
        return (
          <span key={c.id} role="listitem" className={`neg-wtile ${tone}${open.has(c.id) ? ' open' : ''}`} style={{ flexGrow: Math.max(weightOf(rec, c.id), 0.0001) }} title={title}>
            <AgentIcon mark={agentMarks(rec.setup).get(c.id) ?? '?'} color={agentColor(rec.setup, c.id)} size={size} title={title} />
          </span>
        );
      })}
    </div>
  );
}

/** The key: each community's agent and weight (heaviest first), and what the tile colours mean. */
export function AgentLegend({ rec }: { rec: NegotiationRecord }) {
  return (
    <div className="neg-legend-agents">
      {byWeight(rec).map((c) => (
        <span key={c.id} className="row" style={{ gap: 5 }}>
          <CommunityAgent rec={rec} id={c.id} />
          <span className="tiny">{c.name}</span>
          <span className="tiny muted">{weightPct(rec, c.id)}</span>
        </span>
      ))}
      <span className="neg-legend-key tiny muted">
        <i className="good" />accepts <i className="warn" />with conditions <i className="neutral" />no stake <i className="bad" />opposes <i className="block" />blocks (red line)
        <span className="neg-legend-note">tile width = your weight</span>
      </span>
    </div>
  );
}
