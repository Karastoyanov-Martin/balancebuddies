/*
 * A rule-based stand-in for the LLM, so the whole negotiation runs offline and in tests.
 * It is NOT a model of real players: it behaves like a perfectly consistent advocate that
 * reads its community's machine-checkable conditions (`acceptIf`) and a drafter that searches
 * for values satisfying the agenda in order. Real runs replace it with an LlmClient.
 */
import { changeOf, concernSatisfaction, conditionHolds, describeCondition, hasRange } from './params';
import { LABELS, MET_BY_EVERY } from './roles';
import { STANCE_RANK } from './rules';
import type {
  CritiqueContext,
  CritiqueOutput,
  DrafterContext,
  DrafterOutput,
  RapporteurContext,
  RapporteurOutput,
  Round0Context,
  Round0Output,
} from './roles';
import type { LlmClient, LlmRequest, LlmResponse } from './llm';
import type { ConcernSpec, DraftResponse, ParamChange, ParamCondition, StanceCondition, StanceLabel } from './types';

const approxTokens = (s: string) => Math.ceil(s.length / 4);

export class MockNegotiator implements LlmClient {
  readonly name = 'mock';
  readonly model = 'rule-based-mock';

  async complete(req: LlmRequest): Promise<LlmResponse> {
    const ctx = req.context;
    // the mock follows every rule, so a fact checker finds nothing in its answers
    if (ctx.role === 'checker') return { text: JSON.stringify({ findings: [] }), usage: { input: approxTokens(req.system) + approxTokens(req.user), output: 5, cost: null } };
    const full =
      ctx.role === 'round0' ? mockRound0(ctx) : ctx.role === 'critique' ? mockCritique(ctx) : ctx.role === 'drafter' ? mockDrafter(ctx) : mockRapporteur(ctx);
    // a correction request gets the consistent answer in correction form (the chair keeps only the named items)
    const out =
      req.schemaName === 'critique_corrections' && ctx.role === 'critique'
        ? { stances: (full as CritiqueOutput).stances, counterproposals: (full as CritiqueOutput).counterproposals, newConcern: null }
        : req.schemaName === 'drafter_corrections' && ctx.role === 'drafter'
          ? {
              responses: (full as DrafterOutput).candidates.flatMap((c) => c.responses.map((r) => ({ candidate: c.label, ...r }))),
              candidates: (full as DrafterOutput).candidates,
              drop: [],
              effects: (full as DrafterOutput).candidates.map((c) => ({ candidate: c.label, expectedEffect: c.expectedEffect, effectEvidence: c.effectEvidence })),
            }
          : full;
    const text = JSON.stringify(out);
    return { text, usage: { input: approxTokens(req.system) + approxTokens(req.user), output: approxTokens(text), cost: null } };
  }
}

// ───────────────────────── round 0 ─────────────────────────

export function mockRound0(ctx: Round0Context): Round0Output {
  const visible = new Set(ctx.evidence.map((e) => e.id));
  const idea = ctx.mockIdea
    ? {
        label: ctx.mockIdea.label,
        changes: ctx.mockIdea.changes,
        rationale: `Suggested by ${ctx.community.name}.`,
        serves: ctx.concerns.filter((c) => c.acceptIf?.length && c.acceptIf.every((k) => conditionHolds(ctx.mockIdea!.changes, k))).map((c) => c.id),
      }
    : null;
  // concerns in plain words: the schema asks for their limits; the mock states none (it has no position of its own)
  const limits = ctx.concerns.some((c) => !c.acceptIf?.length) ? { limits: [] } : {};
  return {
    concerns: ctx.concerns.map((c) => ({ concern: c.id, severity: c.severity, why: c.text, evidence: c.evidence.filter((e) => visible.has(e)), ...limits })),
    newConcerns: [],
    idea,
    summary: `${ctx.community.name}: ${ctx.concerns[0]?.text ?? 'no specific concern'}`,
  };
}

// ───────────────────────── drafter ─────────────────────────

type Interval = { lo: number; hi: number };

function intervalsOf(conds: ParamCondition[]): Map<string, Interval> {
  const m = new Map<string, Interval>();
  for (const c of conds) {
    const iv = m.get(c.param) ?? { lo: -Infinity, hi: Infinity };
    if (c.minPct != null) iv.lo = Math.max(iv.lo, c.minPct);
    if (c.maxPct != null) iv.hi = Math.min(iv.hi, c.maxPct);
    m.set(c.param, iv);
  }
  return m;
}

/**
 * Process agenda items in `order`; keep each one whose conditions fit with the ones already kept.
 * Parameters no kept concern constrains keep their value from `anchor` (the previous version).
 */
function plan(order: DrafterContext['agenda'], anchor: ParamChange[], locked: Set<string>, maxPct: number | null): { changes: ParamChange[]; skipped: string[] } {
  const kept = new Map<string, Interval>();
  const skipped: ParamCondition[] = [];
  const skippedIds: string[] = [];
  for (const it of order) {
    const conds = (it.acceptIf ?? []).filter((c) => !locked.has(c.param));
    if (!conds.length) continue;
    const trial = new Map([...kept].map(([k, v]) => [k, { ...v }]));
    let ok = true;
    for (const [p, iv] of intervalsOf(conds)) {
      const cur = trial.get(p) ?? { lo: -Infinity, hi: Infinity };
      const next = { lo: Math.max(cur.lo, iv.lo), hi: Math.min(cur.hi, iv.hi) };
      if (next.lo > next.hi + 1e-9) ok = false;
      trial.set(p, next);
    }
    if (ok) for (const [k, v] of trial) kept.set(k, v);
    else {
      skipped.push(...conds);
      skippedIds.push(it.id);
    }
  }
  const values = new Map(anchor.filter((c) => !locked.has(c.param)).map((c) => [c.param, c.changePct]));
  for (const [param, iv] of kept) {
    // move as far towards the skipped (conflicting) concerns as the kept ones allow, else stay near the anchor, else change as little as possible
    const pull = intervalsOf(skipped.filter((c) => c.param === param)).get(param);
    const target = pull ? (pull.hi < iv.lo ? pull.hi : pull.lo > iv.hi ? pull.lo : (Math.max(pull.lo, iv.lo) + Math.min(pull.hi, iv.hi)) / 2) : changeOf(anchor, param);
    values.set(param, Math.min(iv.hi, Math.max(iv.lo, Number.isFinite(target) ? target : 0)));
  }
  const changes: ParamChange[] = [];
  for (const [param, raw] of values) {
    const v = maxPct != null ? Math.max(-maxPct, Math.min(maxPct, raw)) : raw;
    if (Math.abs(v) >= 0.05) changes.push({ param, changePct: Math.round(v * 10) / 10 });
  }
  return { changes: changes.sort((a, b) => a.param.localeCompare(b.param)), skipped: skippedIds };
}

function responsesFor(ctx: DrafterContext, changes: ParamChange[]): DraftResponse[] {
  return ctx.agenda.map((a): DraftResponse => {
    if (!a.acceptIf?.length) return { concern: a.id, status: 'partly', why: 'No checkable condition; judged from the rationale.' };
    const s = concernSatisfaction(changes, a.acceptIf);
    if (s == null) return { concern: a.id, status: 'declined', why: 'Conflicts with a concern higher on the agenda.' };
    if (s < 1 - 1e-9 && hasRange(a.acceptIf)) return { concern: a.id, status: 'partly', why: `Inside what the community can live with, ${Math.round(s * 100)}% of the way to its target.` };
    return { concern: a.id, status: 'addressed', why: 'The condition holds for this version.' };
  });
}

const sameChanges = (a: ParamChange[], b: ParamChange[]) =>
  a.length === b.length && a.every((x) => b.some((y) => y.param === x.param && Math.abs(y.changePct - x.changePct) < 1e-9));

export function mockDrafter(ctx: DrafterContext): DrafterOutput {
  const locked = new Set(ctx.mockLockedParams ?? []);
  const maxPct = ctx.mockMaxPct ?? null;
  const prev = (label: string) => ctx.candidates.find((c) => c.label === label)?.changes;
  const top = ctx.agenda[0];
  // the chair's zone: start from its weighted best point when everyone can live with something
  const zoneBest = ctx.zone?.best?.length ? ctx.zone.best : null;
  const anchor = zoneBest ?? prev('A') ?? ctx.startingProposal?.changes ?? ctx.ideas.find((i) => top && i.serves.includes(top.id))?.changes ?? ctx.ideas[0]?.changes ?? [];
  const first = plan(ctx.agenda, anchor, locked, maxPct);
  // rule 3: when two concerns cannot both be met, a separate variant for the one the agenda order had to skip
  const conflict = first.skipped[0];
  const secondOrder = conflict
    ? [...ctx.agenda.filter((a) => a.id === conflict), ...ctx.agenda.filter((a) => a.id !== conflict)]
    : [...ctx.agenda.filter((a) => a.severity === 'red_line'), ...ctx.agenda.filter((a) => a.severity !== 'red_line')];
  const second = plan(secondOrder, prev('B') ?? anchor, locked, maxPct);
  const variants = [{ changes: first.changes, why: 'Meets the concerns in agenda order and moves as far towards the rest as they allow.' }];
  if (ctx.maxLive > 1 && second.changes.length && !sameChanges(first.changes, second.changes))
    variants.push({ changes: second.changes, why: conflict ? `Puts ${conflict} first, which the agenda order could not also meet.` : 'Protects every red line first, then follows the agenda.' });
  if (!variants[0].changes.length && ctx.ideas[0]) variants[0] = { changes: ctx.ideas[0].changes, why: 'No checkable concern constrains the change; starts from a community idea.' };
  // nothing checkable and no idea (concerns in plain words): a small cut to the first parameter on the table
  if (!variants[0].changes.length && ctx.params[0] && !locked.has(ctx.params[0].id))
    variants[0] = { changes: [{ param: ctx.params[0].id, changePct: -5 }], why: 'No checkable concern constrains the change; a small cut to the first parameter on the table.' };
  // the chair's best point inside what every community can live with, offered first when it is new
  if (zoneBest && !variants.some((v) => sameChanges(v.changes, zoneBest)) && !ctx.candidates.some((c) => sameChanges(c.changes, zoneBest)))
    variants.unshift({ changes: zoneBest, why: "The chair's best point inside what every community can live with." });
  const out = variants.map((v, i) => ({ label: LABELS[i], changes: v.changes, why: v.why }));
  // the protected option comes back exactly as it is
  const prot = ctx.protectedOption;
  if (prot) {
    const i = out.findIndex((o) => o.label === prot.label);
    if (i >= 0) {
      // rule 5: the protected option stays as it is; a variant of it goes under a new label
      const variant = out[i];
      out[i] = { ...variant, changes: prot.changes };
      const taken = new Set([...out.map((o) => o.label), ...ctx.candidates.map((c) => c.label)]);
      const free = [...LABELS].find((l) => !taken.has(l));
      if (free && !sameChanges(variant.changes, prot.changes) && !ctx.candidates.some((c) => sameChanges(c.changes, variant.changes)))
        out.push({ label: free, changes: variant.changes, why: `${variant.why} (a variant of the protected option)` });
    } else out.unshift({ label: prot.label, changes: prot.changes, why: 'Protected: the best-supported option so far.' });
    for (let j = out.length - 1; j >= 0; j--) if (out[j].label !== prot.label && out.some((o, k) => k < j && sameChanges(o.changes, out[j].changes))) out.splice(j, 1);
  }
  // rule 5: the only option a community accepts stays as it is; a revision of it goes under a new label
  const acceptedBy = new Map<string, string[]>();
  for (const c of ctx.candidates)
    for (const st of c.stances) if (st.stance === 'accept' || st.stance === 'endorse') acceptedBy.set(st.community, [...(acceptedBy.get(st.community) ?? []), c.label]);
  for (const label of new Set([...acceptedBy.values()].filter((ls) => ls.length === 1).map((ls) => ls[0]))) {
    const i = out.findIndex((o) => o.label === label);
    const before = prev(label);
    if (i < 0 || !before || sameChanges(out[i].changes, before)) continue;
    const variant = out[i];
    out[i] = { label, changes: before, why: ctx.candidates.find((c) => c.label === label)?.rationale ?? variant.why };
    const taken = new Set([...out.map((o) => o.label), ...ctx.candidates.map((c) => c.label)]);
    const free = [...LABELS].find((l) => !taken.has(l));
    if (free && !ctx.candidates.some((c) => sameChanges(c.changes, variant.changes)) && !out.some((o, k) => k !== i && sameChanges(o.changes, variant.changes)))
      out.push({ label: free, changes: variant.changes, why: variant.why });
  }
  // keep the other live candidates as they are
  for (const c of ctx.candidates) if (out.length < ctx.maxLive && !out.some((o) => o.label === c.label)) out.push({ label: c.label, changes: c.changes, why: c.rationale });
  const isNew = (changes: ParamChange[]) => !ctx.candidates.some((c) => sameChanges(c.changes, changes)) && !out.some((o) => sameChanges(o.changes, changes));
  const unchanged = out.every((o) => sameChanges(prev(o.label) ?? [], o.changes));
  if (ctx.mustRevise && unchanged) {
    // a package: a counterproposal nobody has put on the table yet, else the midpoint of the first two candidates
    const cp = ctx.counterproposals.find((c) => c.changes.length && isNew(c.changes));
    const mid = out.length > 1 ? midpoint(out[0].changes, out[1].changes) : [];
    const pkg = cp ? { changes: cp.changes, why: `Takes up ${cp.community}'s counterproposal.` } : mid.length && isNew(mid) ? { changes: mid, why: 'Splits the difference between A and B.' } : null;
    if (pkg) {
      const taken = new Set([...out.map((o) => o.label), ...ctx.candidates.map((c) => c.label)]);
      const free = [...LABELS].find((l) => !taken.has(l))!;
      const last = [...out].reverse().find((o) => o.label !== prot?.label);
      if (out.length < ctx.maxLive) out.push({ label: free, ...pkg });
      else if (last) Object.assign(last, pkg);
    }
  }
  const nowUnchanged = out.every((o) => sameChanges(prev(o.label) ?? [], o.changes));
  return {
    candidates: out.map((o) => {
      return {
        label: o.label,
        basedOn: prev(o.label) ? o.label : null,
        changes: o.changes,
        rationale: o.why,
        responses: responsesFor(ctx, o.changes),
        softLimitNote: null,
        expectedEffect: 'Changes the listed values by the stated percentages; the size of the in-game effect is not supported by evidence here.',
        effectEvidence: [],
      };
    }),
    unchangedBecause: nowUnchanged ? 'The remaining concerns conflict on the same parameter; no package meets more of them.' : null,
  };
}

function midpoint(a: ParamChange[], b: ParamChange[]): ParamChange[] {
  const params = [...new Set([...a, ...b].map((c) => c.param))].sort();
  return params
    .map((param) => ({ param, changePct: Math.round(((changeOf(a, param) + changeOf(b, param)) / 2) * 10) / 10 }))
    .filter((c) => Math.abs(c.changePct) >= 0.05);
}

/** The candidate moved just far enough to meet the failing conditions. */
function counterFor(changes: ParamChange[], conds: ParamCondition[]): ParamChange[] {
  const vals = new Map(changes.map((c) => [c.param, c.changePct]));
  for (const k of conds) {
    let v = vals.get(k.param) ?? 0;
    if (k.minPct != null && v < k.minPct) v = k.minPct;
    if (k.maxPct != null && v > k.maxPct) v = k.maxPct;
    vals.set(k.param, v);
  }
  return [...vals]
    .filter(([, v]) => Math.abs(v) >= 0.05)
    .map(([param, changePct]) => ({ param, changePct }))
    .sort((x, y) => x.param.localeCompare(y.param));
}

// ───────────────────────── critique ─────────────────────────

function toStanceCondition(c: ParamCondition, ctx: CritiqueContext): StanceCondition {
  const labels = ctx.params.map((p) => ({ id: p.id, label: p.label, paths: [] as (string | number)[][], kind: 'trait' as const, target: '' }));
  return { text: describeCondition(c, labels), param: c.param, minPct: c.minPct ?? null, maxPct: c.maxPct ?? null };
}

export function mockCritique(ctx: CritiqueContext): CritiqueOutput {
  const own = ctx.ownConcerns.filter((c) => c.status !== 'withdrawn');
  const checkable = own.filter((c) => c.acceptIf?.length);
  const stances = ctx.candidates.map((cand) => {
    const failing = (c: ConcernSpec) => (c.acceptIf ?? []).filter((k) => !conditionHolds(cand.changes, k));
    const red = checkable.filter((c) => c.severity === 'red_line' && failing(c).length);
    const major = checkable.filter((c) => c.severity === 'major' && failing(c).length);
    const minor = checkable.filter((c) => c.severity === 'minor' && failing(c).length);
    const near = (c: ConcernSpec) => failing(c).every((k) => {
      const v = changeOf(cand.changes, k.param);
      const gap = k.minPct != null && v < k.minPct ? k.minPct - v : k.maxPct != null && v > k.maxPct ? v - k.maxPct : 0;
      return gap <= 3;
    });
    let stance: StanceLabel;
    let why: string;
    let conds: ParamCondition[] = [];
    if (red.length) {
      stance = 'block';
      conds = red.flatMap(failing);
      why = `Breaks our red line ${red.map((c) => c.id).join(', ')}: ${red[0].text}`;
    } else if (major.length) {
      conds = major.flatMap(failing);
      stance = major.every(near) ? 'conditional' : 'oppose';
      why = `${stance === 'conditional' ? 'Close, but' : 'Does not meet'} ${major.map((c) => c.id).join(', ')}: ${major[0].text}`;
    } else if (minor.length) {
      conds = minor.flatMap(failing);
      stance = 'conditional';
      why = `Acceptable if ${minor.map((c) => c.id).join(', ')} is met: ${minor[0].text}`;
    } else {
      const served = checkable.filter((c) => cand.addresses.includes(c.id));
      stance = served.length ? 'endorse' : 'accept';
      why = served.length ? `Meets ${served.map((c) => c.id).join(', ')}.` : 'Meets all of our checkable concerns.';
    }
    const prev = cand.yourLastStance;
    const up = prev && STANCE_RANK[prev] != null && STANCE_RANK[stance] != null && STANCE_RANK[stance]! > STANCE_RANK[prev]!;
    const met = checkable.filter((c) => cand.addresses.includes(c.id) && !failing(c).length).map((c) => c.id);
    // a new version is judged fresh (no old stance shown): ADDRESSED when it meets a concern of ours, else NONE
    const reasonCode = (cand.revised || up) && met.length && (stance === 'accept' || stance === 'endorse') ? ('ADDRESSED' as const) : ('NONE' as const);
    const firstEvidence = own.flatMap((c) => c.evidence).find((e) => ctx.evidence.some((x) => x.id === e));
    const counter = stance === 'endorse' || stance === 'accept' ? null : counterFor(cand.changes, conds);
    return {
      counter: counter && !sameChanges(counter, cand.changes) ? { candidate: cand.label, changes: counter, why: `Meets ${[...red, ...major, ...minor].map((c) => c.id).join(', ')}.` } : null,
      candidate: cand.label,
      judged: cand.changes,
      checks: own.map((c) => ({
        concern: c.id,
        verdict: !c.acceptIf?.length
          ? ('unclear' as const)
          : failing(c).length
            ? ('not_met' as const)
            : (concernSatisfaction(cand.changes, c.acceptIf) ?? 1) < 1 - 1e-9
              ? ('partly' as const)
              : ('met' as const),
        note: c.acceptIf?.length ? `${failing(c).length ? 'outside' : 'within'} the limit` : 'no number attached',
      })),
      stance,
      reasonCode,
      citedConcerns: reasonCode === 'ADDRESSED' ? met : [...red, ...major, ...minor].map((c) => c.id),
      citedEvidence: firstEvidence ? [firstEvidence] : [],
      citedEvents: [],
      why,
      wouldChangeIf: conds.length ? conds.map((k) => toStanceCondition(k, ctx).text).join('; ') : null,
      conditions: conds.map((k) => toStanceCondition(k, ctx)),
    };
  });
  const counterproposals = stances.flatMap((st) => (st.counter ? [st.counter] : []));
  const concernUpdates = checkable.flatMap((c): CritiqueOutput['concernUpdates'] => {
    const metByAll = ctx.candidates.length > 0 && ctx.candidates.every((cand) => (c.acceptIf ?? []).every((k) => conditionHolds(cand.changes, k)));
    if (c.status === 'open' && metByAll) return [{ concern: c.id, status: 'accepted', why: 'Every live candidate meets it.' }];
    if (c.status === 'accepted' && !metByAll) return [{ concern: c.id, status: 'open', why: 'A revision no longer meets it.' }];
    return [];
  });
  return { stances: stances.map(({ counter: _counter, ...st }) => st), concernUpdates, newConcern: null, counterproposals, tradeOffer: null };
}

// ───────────────────────── rapporteur ─────────────────────────

export function mockRapporteur(ctx: RapporteurContext): RapporteurOutput {
  const sentences: RapporteurOutput['sentences'] = [];
  for (const o of ctx.outcomes.slice(0, 3)) {
    const acc = o.stances.filter((s) => ['endorse', 'accept'].includes(s.stance));
    const cond = o.stances.filter((s) => s.stance === 'conditional');
    const opp = o.stances.filter((s) => ['oppose', 'block'].includes(s.stance));
    const names = (xs: { community: string }[]) => xs.map((s) => s.community).join(', ');
    const parts = [`${o.label} v${o.version} (${o.changesText}) is accepted by ${names(acc) || 'no community'}`];
    if (cond.length) parts.push(`accepted with conditions by ${names(cond)}`);
    if (opp.length) parts.push(`opposed by ${opp.map((s) => `${s.community}${s.stance === 'block' ? ' (red line)' : ''}`).join(', ')}`);
    sentences.push({ text: `${parts.join('; ')}.`, cites: o.stances.map((s) => s.event) });
  }
  // an unconfirmed concern that every final candidate meets is not an open conflict
  const open = ctx.concerns.filter((c) => c.status === 'unresolved' && c.facts !== MET_BY_EVERY);
  if (open.length && sentences.length < 5)
    sentences.push({ text: `Unresolved: ${open.map((c) => `${c.id} (${c.community}, ${c.facts})`).join(', ')}.`, cites: open.map((c) => c.event) });
  return { sentences: sentences.slice(0, 5) };
}
