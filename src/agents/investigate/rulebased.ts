/*
 * The rule-based Task 1 agents: the low-fidelity prototype's rules, answering in the same shapes as the live agents
 * and going through the same checks. Used offline (static build, no key), by the demo shortcut, and as the test
 * agents (BB_TEST_AGENTS). Quantitative: compositions that place ≤ 4.1 over all bands (and how that shifts from
 * Iron–Gold to Master+), the weakest two, units picked in ≥ 20% of games, units ≥ 0.35 better than their cost tier.
 * Qualitative: code's keyword themes, tone from keywords, the known splits as disagreements. Synthesis: the
 * prototype's three issue templates (synthAgent), each tied to the findings and themes that name its units.
 */
import { qualAgent, quantAgent, synthAgent } from '../analysis';
import type { LlmResponse } from '../../negotiation/llm';
import { parseCsv } from '../preprocess';
import { THEMES } from '../../mock/feedback';
import type { AgentRequest } from './common';
import { BANDS, MODES, related, type InvestigationPools, type Mode, type PostItem, type RankBand, type StatItem } from './pools';
import type { QuantAnswer, QuantAnswerFinding } from './quant';
import type { QualAnswer, QualAnswerDisagreement, QualAnswerTheme, Tone } from './qual';
import type { CommunityKind, Confidence, SynthAnswer, SynthContext } from './synth';

const usage: LlmResponse['usage'] = { input: 0, output: 0, cost: null };
const f2 = (x: number) => x.toFixed(2);
const f1 = (x: number) => x.toFixed(1);

export function ruleQuant(pools: InvestigationPools): QuantAnswer {
  const findings: QuantAnswerFinding[] = [];
  const comps = pools.stats.filter((s) => s.kind === 'comp_all');
  const bandRows = (comp: string) => pools.stats.filter((s) => s.kind === 'comp' && s.comp === comp);
  for (const c of [...comps].sort((a, b) => a.place! - b.place!)) {
    if (c.place! > 4.1) continue;
    const rows = bandRows(c.comp!);
    const low = rows.find((r) => r.rank === 'Iron–Gold');
    const high = rows.find((r) => r.rank === 'Master+');
    const gradient = low && high ? high.place! - low.place! : 0;
    const strongerHigh = gradient < -0.15;
    const weakerHigh = gradient > 0.15;
    findings.push({
      title: `${c.comp} over-performs${strongerHigh ? ', more so at high rank' : weakerHigh ? ' mainly at lower ranks' : ''}`,
      kind: strongerHigh || weakerHigh ? 'rank_split' : 'over',
      summary: `Average placement ${f2(c.place!)} over all rank bands (4.5 is neutral)${low && high ? `, from ${f2(low.place!)} at Iron–Gold to ${f2(high.place!)} at Master+` : ''}.`,
      context: '',
      rankBands: strongerHigh ? ['Diamond', 'Master+'] : weakerHigh ? ['Iron–Gold', 'Plat–Emerald'] : [],
      entities: c.mentions,
      severity: c.place! < 3.9 || strongerHigh ? 'high' : 'medium',
      evidence: [...rows.map((r) => r.id), c.id],
    });
  }
  const weakest = [...comps].sort((a, b) => a.place! - b.place!).slice(-2);
  if (weakest.length === 2 && comps.length > 3)
    findings.push({
      title: `Lowest performing: ${weakest[0].comp} and ${weakest[1].comp}`,
      kind: 'under',
      summary: `Average placement ${f2(weakest[0].place!)} and ${f2(weakest[1].place!)} over all rank bands — candidates for compensation if a dominant composition is weakened.`,
      context: '',
      rankBands: [],
      entities: [...new Set(weakest.flatMap((w) => w.mentions))],
      severity: 'low',
      evidence: weakest.map((w) => w.id),
    });
  const units = pools.stats.filter((s) => s.kind === 'unit' && s.pick != null && s.mentions.length);
  for (const u of units.filter((x) => x.pick! >= 20).sort((a, b) => b.pick! - a.pick!)) {
    const popular = u.place! >= 4.1;
    findings.push({
      title: `${u.unit} is the most contested ${u.cost}-cost (${f1(u.pick!)}% pick)`,
      kind: popular ? 'popular_not_strong' : 'over',
      summary: `Picked in ${f1(u.pick!)}% of games with an average placement of ${f1(u.place!)}: ${popular ? 'popular, but close to neutral — popularity may reflect flexibility, not power' : 'popular and strong'}.`,
      context: '',
      rankBands: [],
      entities: u.mentions,
      severity: u.place! < 4.0 ? 'high' : 'medium',
      evidence: [u.id],
    });
  }
  const tiers = new Map(pools.stats.filter((s) => s.kind === 'tier').map((t) => [t.cost!, t]));
  const outliers = units.filter((u) => tiers.has(u.cost!) && u.place! <= tiers.get(u.cost!)!.place! - 0.35);
  if (outliers.length) {
    const cited = outliers.slice(0, 4);
    const tierRows = [...new Set(cited.map((u) => tiers.get(u.cost!)!))];
    findings.push({
      title: `Units beating their cost tier: ${cited.map((u) => u.unit).join(', ')}`,
      kind: 'cost_outlier',
      summary: `${cited.map((u) => `${u.unit} places ${f1(u.place!)} against a ${u.cost}-cost mean of ${f2(tiers.get(u.cost!)!.place!)}`).join('; ')}.`,
      context: '',
      rankBands: [],
      entities: cited.flatMap((u) => u.mentions),
      severity: 'medium',
      evidence: [...cited.map((u) => u.id), ...tierRows.map((t) => t.id)],
    });
  }
  return {
    findings: findings.slice(0, 8),
    note: 'The statistics have no mode split (Ranked, Normal, Double Up) and no fight length; the unit table covers all ranks together.',
  };
}

const NEG = ['nerf', 'problem', 'too ', 'oppressive', 'quit', 'pointless', 'stomp', 'confusing', 'forced', 'unkillable', 'less fun', 'snowball'];
const POS = ['fun', 'nice', 'rewarding', 'fine', 'like', 'enjoy', 'solid'];
const toneOf = (ps: PostItem[]): Tone => {
  let neg = 0;
  let pos = 0;
  for (const p of ps) {
    const t = p.text.toLowerCase();
    if (NEG.some((k) => t.includes(k))) neg++;
    if (POS.some((k) => t.includes(k))) pos++;
  }
  return neg > pos ? 'negative' : pos > neg ? 'positive' : 'mixed';
};
/** who raises it: the stated rank bands (every band = no limit; posts that do not say fit any) */
const bandsOf = (ps: PostItem[]): RankBand[] => {
  const b = BANDS.filter((x) => ps.some((p) => p.rank === x));
  return b.length === BANDS.length ? [] : b;
};
const modesOf = (ps: PostItem[]): Mode[] => {
  const m = MODES.filter((x) => ps.some((p) => p.mode === x));
  return m.length === MODES.length ? [] : m;
};
const whoOf = (ps: PostItem[]) => {
  const b = BANDS.filter((x) => ps.some((p) => p.rank === x));
  return b.length ? `${b.join(' and ')} players` : 'players';
};

/** the splits the prototype knew, as two sides of posts */
function splitOf(themeId: string, ps: PostItem[]): [PostItem[], PostItem[]] | null {
  const t = (p: PostItem) => p.text.toLowerCase();
  let a: PostItem[] = [];
  let b: PostItem[] = [];
  if (themeId === 'riftbeast_dominance') {
    b = ps.filter((p) => /beginner|guide|casual|early/.test(t(p)));
    a = ps.filter((p) => /grow/.test(t(p)) && !b.includes(p));
  } else if (themeId === 'azir') {
    a = ps.filter((p) => p.rank === 'Iron–Gold' || p.rank === 'Plat–Emerald');
    b = ps.filter((p) => p.rank === 'Diamond' || p.rank === 'Master+');
  } else if (themeId === 'sentinel_contest') {
    b = ps.filter((p) => /fine|not overpowered|flexible/.test(t(p)));
    a = ps.filter((p) => /too|universal|overpowered/.test(t(p)) && !b.includes(p));
  }
  return a.length && b.length ? [a, b] : null;
}

export function ruleQual(pools: InvestigationPools): QualAnswer {
  const themes: QualAnswerTheme[] = [];
  const disagreements: QualAnswerDisagreement[] = [];
  const byId = new Map(pools.posts.map((p) => [p.id, p]));
  for (const th of pools.themes) {
    if (th.id === 'other') continue;
    const ps = th.posts.map((id) => byId.get(id)!).sort((a, b) => b.upvotes - a.upvotes);
    const def = THEMES.find((x) => x.id === th.id);
    const allowed = related(ps.flatMap((p) => p.mentions), pools.catalog);
    // the theme's own units and traits (and what its posts name of them); a general theme: what its posts name
    const own = def?.relates.length ? related(def.relates, pools.catalog) : null;
    const entities = [...new Set([...(def?.relates ?? []), ...ps.flatMap((p) => p.mentions).filter((e) => !own || own.has(e))])].filter((e) => allowed.has(e));
    const tone = toneOf(ps);
    const up = ps.reduce((a, p) => a + p.upvotes, 0);
    themes.push({
      title: th.label,
      concern: `Raised in ${ps.length} post${ps.length === 1 ? '' : 's'} with ${up} upvotes, mostly by ${whoOf(ps.slice(0, 3))}.`,
      context: '',
      tone,
      wants: tone === 'negative' ? 'change' : tone === 'positive' ? 'keep' : 'mixed',
      rankBands: bandsOf(ps),
      modes: modesOf(ps),
      entities,
      evidence: ps.slice(0, 8).map((p) => p.id),
    });
    const split = splitOf(th.id, ps);
    if (split)
      disagreements.push({
        about: `Whether "${th.label.replace(/^Positive: /, '')}" calls for a change.`,
        entities,
        sideA: { who: whoOf(split[0]), view: 'They want it changed.', evidence: split[0].map((p) => p.id) },
        sideB: { who: whoOf(split[1]), view: 'They want it kept, or changed differently.', evidence: split[1].map((p) => p.id) },
      });
  }
  return {
    themes: themes.slice(0, 8),
    disagreements,
    note: `${pools.posts.length} posts after filtering; posts without a rank band or mode cannot be placed.`,
  };
}

const CONF = (x: number): Confidence => (x >= 0.75 ? 'high' : x >= 0.5 ? 'medium' : 'low');
const KIND: Record<string, CommunityKind> = { competitive: 'competitive', casual: 'casual', friends: 'friends', beginners: 'beginners' };

export function ruleSynth(ctx: SynthContext): SynthAnswer {
  const input = ctx.input ?? { tables: [], posts: [] };
  const tables = input.tables.map((t) => ('text' in t && typeof t.text === 'string' ? parseCsv(t.text, t.name) : (t as ReturnType<typeof parseCsv>)));
  const templates = synthAgent(quantAgent(tables), qualAgent(input.posts));
  const used = new Set<string>();
  const issues: SynthAnswer['issues'] = [];
  for (const i of templates) {
    const known = new Set(ctx.pools.catalog.map((e) => e.id));
    const affected = i.affected.filter((e) => known.has(e));
    const touches = (ents: string[]) => ents.some((e) => affected.includes(e));
    const findings = ctx.findings.filter((f) => touches(f.entities) && f.kind !== 'under' && f.kind !== 'cost_outlier').map((f) => f.id);
    const themes = ctx.themes.filter((t) => touches(t.entities) && t.tone !== 'positive').map((t) => t.id);
    const disagreements = ctx.disagreements.filter((d) => touches(d.entities)).map((d) => d.id);
    if (!findings.length && !themes.length) continue;
    findings.forEach((x) => used.add(x));
    themes.forEach((x) => used.add(x));
    const fromId = i.id.replace(/^issue-/, '');
    const main = affected.includes(fromId) ? fromId : affected[0];
    issues.push({
      title: i.title,
      summary: i.summary,
      conditions: i.conditions,
      main,
      affected,
      findings,
      themes,
      disagreements,
      agreement: i.agreement === 'agree' && (!findings.length || !themes.length) ? 'partial' : i.agreement,
      agreementNote: i.agreementNote,
      confidence: CONF(i.confidence),
      communities: i.suggestedCommunities.map((c) => KIND[c] ?? (c.endsWith('_fans') ? 'comp_players' : 'other')),
    });
  }
  const unused = [
    ...ctx.findings.filter((f) => !used.has(f.id)).map((f) => ({ id: f.id, why: f.kind === 'under' ? 'Weak compositions: candidates for compensation, not an issue of their own.' : 'Not tied to one of the issue templates of the rule-based synthesis.' })),
    ...ctx.themes.filter((t) => !used.has(t.id)).map((t) => ({ id: t.id, why: t.tone === 'positive' ? 'Positive feedback: players ask to keep it.' : 'Not tied to one of the issue templates of the rule-based synthesis.' })),
  ];
  return { issues, unused, note: 'The rule-based synthesis knows three issue templates (Riftbeast, Sentinel, Azir); the live Synthesizing Agent reads the reports themselves.' };
}

/** The rule-based agents as a client: each answers from what code passes it (request.context). */
export class RuleBasedInvestigationClient {
  readonly name = 'rule-based';
  readonly model = 'rule-based-task1';
  answer(req: AgentRequest): LlmResponse {
    const ctx = req.context as { pools: InvestigationPools };
    const a = req.role === 'quant' ? ruleQuant(ctx.pools) : req.role === 'qual' ? ruleQual(ctx.pools) : ruleSynth(req.context as SynthContext);
    return { text: JSON.stringify(a), usage };
  }
  async complete(req: AgentRequest): Promise<LlmResponse> {
    return this.answer(req);
  }
}

export type { StatItem };
