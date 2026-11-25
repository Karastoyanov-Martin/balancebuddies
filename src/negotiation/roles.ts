/*
 * The three LLM roles — advocate (round 0 and critiques), drafter, rapporteur — as
 * (context → prompt) and (context → JSON schema) pairs, plus the parsed output types.
 * Agents never see community weights. The drafter sees the agenda order, not the numbers.
 * Every claim an agent makes about a candidate or a concern is shown in a structured field so the
 * chair can check it (see factcheck.ts); field order puts the facts before the stance.
 */
import { arr, ids, nullable, num, obj, str, type JsonSchema } from './schema';
import type {
  ConcernKind,
  ConcernSpec,
  ConcernStatus,
  DraftResponse,
  EvidenceItem,
  NegotiationSetup,
  ParamChange,
  ParamCondition,
  ReasonCode,
  Severity,
  StanceCondition,
  StanceLabel,
  StopReason,
} from './types';
import { REASON_CODES, SEVERITIES, STANCES } from './types';

export const PROMPT_VERSION = 'bb-negotiation-prompts/0.7.5';

/** How the chair words a concern every final candidate meets (shared with the mock rapporteur). */
export const MET_BY_EVERY = 'met by every final candidate';

export interface ParamView {
  id: string;
  label: string;
  current: string;
  description?: string;
  reach?: string;
}

interface Common {
  issue: NegotiationSetup['issue'];
  params: ParamView[];
  priorities: { rank: number; text: string }[];
  /** null when the protocol hides limits from advocates */
  limits: { hard: string[]; soft: string[] } | null;
}

/** A concern as an agent sees it: its text plus its limit in plain words (from the concern's structure). */
export type ConcernBrief = ConcernSpec & { limitText: string };

// ───────────────────────── contexts and outputs ─────────────────────────

export interface Round0Context extends Common {
  role: 'round0';
  community: { id: string; name: string; description: string };
  representative: { id: string; name: string; focus: string };
  concerns: ConcernBrief[];
  evidence: EvidenceItem[];
  /** how to state the limit of a concern that has none (ProtocolConfig.limitStyle) */
  limitStyle?: 'range' | 'target' | 'red_line';
  /** offline mock only */
  mockIdea?: { label: string; changes: ParamChange[] };
}

export interface LimitOut {
  param: string;
  minPct: number | null;
  maxPct: number | null;
  /** optional: the value that fully satisfies the concern (minPct/maxPct are then what the community can live with) */
  targetPct?: number | null;
}

/** a limit a community states in round 0 for a concern in plain words: first the way it wants the number to move */
export type StatedLimitOut = LimitOut & { direction: 'cut' | 'increase' | 'keep' };

export interface NewConcernOut {
  text: string;
  severity: Severity;
  kind: Exclude<ConcernKind, 'limit'>;
  evidence: string[];
  /** what the concern is about: parameters and allowed change (empty if it is not about a number) */
  limits: LimitOut[];
}

/** A concern raised after round 0 must say what new thing triggered it. */
export interface LateConcernOut extends NewConcernOut {
  trigger: 'new_change' | 'new_evidence';
  /** the candidate label (new_change) or the evidence ID (new_evidence) */
  triggerRef: string;
}

export interface Round0Output {
  /** limits: only asked for when a concern has no limit yet — what it means on the listed parameters */
  concerns: { concern: string; severity: Severity; why: string; evidence: string[]; limits?: StatedLimitOut[] }[];
  /** at most two; later rounds accept new concerns only with a trigger */
  newConcerns: NewConcernOut[];
  idea: { label: string; changes: ParamChange[]; rationale: string; serves: string[] } | null;
  summary: string;
}

export interface CandidateBrief {
  label: string;
  version: number;
  changes: ParamChange[];
  changesText: string;
  /** a new version since this community's last stance on the label: judged fresh, without the old stance */
  revised: boolean;
  /** the previous version's changes, when revised */
  previousText: string | null;
  addresses: string[];
  leavesOpen: string[];
  rationale: string;
  responsesToYou: DraftResponse[];
  softFlags: string[];
  /** only for an unchanged candidate */
  yourLastStance: StanceLabel | null;
  yourLastWhy: string | null;
}

export interface AgreementEntry {
  round: number;
  label: string;
  version: number;
  stance: 'accept' | 'endorse';
  changesText: string;
  /** where that option stands now, e.g. "on the table unchanged" */
  now: string;
}

export interface CritiqueContext extends Common {
  role: 'critique';
  round: number;
  maxRounds: number;
  finalRound: boolean;
  community: { id: string; name: string; description: string };
  spokesperson: { id: string; name: string; focus: string };
  ownConcerns: (ConcernBrief & { status: ConcernStatus })[];
  minorityNote: string | null;
  candidates: CandidateBrief[];
  /** options this community accepted or endorsed earlier, by content */
  agreements: AgreementEntry[];
  /** false (default): the next three lists are empty and the prompt says nothing about other communities */
  showOthers: boolean;
  /** other communities' open concerns, anonymised (no community names) */
  otherConcerns: { id: string; text: string; severity: Severity; status: ConcernStatus }[];
  /** other communities' recorded concessions (event ids usable for RECIPROCAL) */
  otherConcessions: { event: string; text: string }[];
  suggestedEdits: { changesText: string; why: string }[];
  evidence: EvidenceItem[];
  newEvidenceIds: string[];
}

export interface ConcernCheckOut {
  concern: string;
  verdict: 'met' | 'partly' | 'not_met' | 'unclear';
  note: string;
}

export interface StanceOut {
  candidate: string;
  /** the candidate's changes as the advocate read them — checked against the candidate */
  judged: ParamChange[];
  /** one per own concern — checked against the concern's limit */
  checks: ConcernCheckOut[];
  stance: StanceLabel;
  reasonCode: ReasonCode;
  citedConcerns: string[];
  citedEvidence: string[];
  citedEvents: string[];
  why: string;
  wouldChangeIf: string | null;
  conditions: StanceCondition[];
}

export interface CritiqueOutput {
  stances: StanceOut[];
  concernUpdates: { concern: string; status: 'open' | 'accepted' | 'withdrawn'; why: string }[];
  newConcern: LateConcernOut | null;
  /** for candidates this community does not accept: the smallest change (full parameter set) it would accept */
  counterproposals: { candidate: string; changes: ParamChange[]; why: string }[];
  /** own lower-priority concerns it would give ground on (give) to secure higher-priority ones (get) */
  tradeOffer: { give: string[]; get: string[]; note: string } | null;
}

export interface DrafterContext extends Common {
  role: 'drafter';
  /** the critique round these candidates are for */
  round: number;
  limits: { hard: string[]; soft: string[] };
  /** concerns in agenda order (community weight × severity, computed by code) */
  agenda: {
    id: string;
    community: string;
    severity: Severity;
    text: string;
    status: ConcernStatus;
    /** the concern's limit in plain words */
    limitText: string;
    /** only for concerns without a limit: conditions the community stated */
    statedConditions: string[];
    /** the structure itself (used by the offline mock; the prompt shows limitText) */
    acceptIf?: ParamCondition[];
  }[];
  candidates: {
    label: string;
    version: number;
    changes: ParamChange[];
    changesText: string;
    rationale: string;
    stances: { community: string; stance: StanceLabel; why: string; wouldChangeIf: string | null; conditions: StanceCondition[] }[];
    softFlags: string[];
  }[];
  rejected: { label: string; changesText: string; violations: string[] }[];
  ideas: { changes: ParamChange[]; changesText: string; rationale: string; serves: string[] }[];
  startingProposal: { label: string; changes: ParamChange[]; changesText: string; rationale: string } | null;
  maxLive: number;
  deadlock: boolean;
  /** what the communities said they would accept, per candidate (names shown: the drafter is the mediator) */
  counterproposals: { community: string; candidate: string | null; changes: ParamChange[]; changesText: string; why: string }[];
  tradeOffers: { community: string; give: { id: string; text: string }[]; get: { id: string; text: string }[]; note: string }[];
  /** the compromise round: at least one candidate must change */
  mustRevise: boolean;
  /** the best-supported option so far: must come back unchanged */
  protectedOption: { label: string; version: number; changes: ParamChange[]; changesText: string; why: string } | null;
  /** what every community can live with, computed by the chair from the stated limits (null: no concern has a limit) */
  zone: { lines: string[]; best: ParamChange[] | null } | null;
  /** code-computed: how the last revisions changed each community's stance */
  revisionReport: string[];
  /** what the chair did with the last answer: options it kept as they were, revisions it put under a new label or left out */
  chairNotes: string[];
  /** all evidence (the drafter may cite it for expected effects) */
  evidence: EvidenceItem[];
  /** offline mock only — never rendered into the prompt */
  mockLockedParams?: string[];
  mockMaxPct?: number | null;
}

export interface DrafterCandidateOut {
  label: string;
  basedOn: string | null;
  changes: ParamChange[];
  rationale: string;
  /** one per agenda concern; the chair derives "addresses" / "leaves open" from these (one claim per concern) */
  responses: DraftResponse[];
  softLimitNote: string | null;
  /** what this candidate is expected to do in game, and the evidence for it (empty = unsupported) */
  expectedEffect: string;
  effectEvidence: string[];
}

export interface DrafterOutput {
  candidates: DrafterCandidateOut[];
  /** required when every candidate comes back unchanged: why no revision helps anyone */
  unchangedBecause: string | null;
}

export interface RapporteurContext {
  role: 'rapporteur';
  issue: NegotiationSetup['issue'];
  stop: { reason: StopReason; detail: string };
  outcomes: {
    label: string;
    version: number;
    changesText: string;
    stances: { community: string; stance: StanceLabel; why: string; event: string }[];
  }[];
  /** status = the owner's last word; facts = which final candidates meet the concern's limit, computed by code */
  concerns: { id: string; community: string; text: string; status: ConcernStatus; facts: string; event: string }[];
  communities: { id: string; name: string }[];
  eventIds: string[];
}

export interface RapporteurOutput {
  sentences: { text: string; cites: string[] }[];
}

export type RoleContext = Round0Context | CritiqueContext | DrafterContext | RapporteurContext;

// ───────────────────────── schemas ─────────────────────────

const changeSchema = (paramIds: string[]) =>
  obj({ param: ids(paramIds, 'allowed parameter id'), changePct: num('relative change in %, e.g. -4 = 4% lower') });

const limitSchema = (paramIds: string[]) =>
  obj({
    param: ids(paramIds),
    minPct: nullable(num('the change must be this or higher, e.g. -4 = a cut of up to 4% is acceptable')),
    maxPct: nullable(num('the change must be this or lower, e.g. -4 = needs a cut of at least 4%')),
    targetPct: nullable(num('optional: the value that fully satisfies the concern, when the limit is only what you can live with; else null')),
  });

const statedLimitSchema = (paramIds: string[]) =>
  obj({
    param: ids(paramIds),
    direction: str('which way your community wants this number to move', ['cut', 'increase', 'keep']),
    minPct: nullable(num('the change must be this or higher: for an increase, the smallest increase accepted (e.g. 2); for keep, the deepest cut it can live with (e.g. -5)')),
    maxPct: nullable(num('the change must be this or lower: for a cut, the smallest cut accepted (e.g. -3 = needs a cut of at least 3%); for keep, the largest increase it can live with')),
    targetPct: nullable(num('the change that fully meets the concern, beyond the edge you set; null if not asked for')),
  });

const newConcernFields = (evidenceIds: string[], paramIds: string[]) => ({
  text: str('the concern, one sentence'),
  severity: str(undefined, SEVERITIES),
  kind: str(undefined, ['empirical', 'value']),
  evidence: arr(ids(evidenceIds)),
  limits: arr(limitSchema(paramIds), 'the parameters it is about and the allowed change; empty if it is not about a number'),
});

export function round0Schema(ctx: Round0Context): JsonSchema {
  const own = ctx.concerns.map((c) => c.id);
  const ev = ctx.evidence.map((e) => e.id);
  const params = ctx.params.map((p) => p.id);
  // a concern in plain words gets its limit from its own community's agent (the seeded scenarios ask nothing new)
  const stateLimits = ctx.concerns.some((c) => !c.acceptIf?.length);
  const limits: Record<string, JsonSchema> = stateLimits ? { limits: arr(statedLimitSchema(params), 'for a concern with no number attached: what it means on the listed parameters; empty for every other concern') } : {};
  return obj({
    concerns: arr(obj({ concern: ids(own), severity: str(undefined, SEVERITIES), why: str(), evidence: arr(ids(ev)), ...limits })),
    newConcerns: arr(obj(newConcernFields(ev, params)), 'at most two'),
    idea: nullable(obj({ label: str('short name'), changes: arr(changeSchema(params)), rationale: str(), serves: arr(ids(own)) })),
    summary: str('two sentences at most'),
  });
}

function critiqueParts(ctx: CritiqueContext) {
  const own = ctx.ownConcerns.map((c) => c.id);
  const all = [...own, ...ctx.otherConcerns.map((c) => c.id)];
  const ev = ctx.evidence.map((e) => e.id);
  const params = ctx.params.map((p) => p.id);
  const labels = ctx.candidates.map((c) => c.label);
  const fields = {
    judged: arr(changeSchema(params), "the candidate's changes exactly as listed"),
    checks: arr(
      obj({ concern: ids(own), verdict: str(undefined, ['met', 'partly', 'not_met', 'unclear']), note: str('the value against the limit, one short clause') }),
      'one per concern of yours',
    ),
    stance: str(undefined, STANCES),
    reasonCode: str(undefined, REASON_CODES),
    citedConcerns: arr(ids(all)),
    citedEvidence: arr(ids(ev)),
    citedEvents: arr(str('round-event id such as e42 — not an evidence id')),
    why: str('one or two sentences'),
    wouldChangeIf: nullable(str()),
    conditions: arr(obj({ text: str(), param: nullable(ids(params)), minPct: nullable(num()), maxPct: nullable(num()) })),
  };
  return {
    own,
    labels,
    /** a stance as the engine keeps it (with its candidate) */
    stance: obj({ candidate: str(undefined, labels), ...fields }),
    /** a stance as the model writes it, in its candidate's slot */
    slot: obj(fields),
    newConcern: nullable(
      obj({
        ...newConcernFields(ev, params),
        trigger: str(undefined, ['new_change', 'new_evidence']),
        triggerRef: str('the candidate label (new_change) or the evidence ID (new_evidence)'),
      }),
    ),
    counterproposal: obj({
      candidate: str(undefined, labels),
      changes: arr(changeSchema(params), 'the full set of changes you would accept'),
      why: str('one sentence'),
    }),
  };
}

/** One required slot per candidate label: a schema-enforcing model cannot skip a candidate or give it two stances. */
const slots = (labels: string[], slot: JsonSchema, description?: string): JsonSchema => obj(Object.fromEntries(labels.map((l) => [l, slot])), description);

/** The critique as the engine checks it: a list of stances (what decodeStanceSlots makes of the model's slots). */
export function critiqueSchema(ctx: CritiqueContext): JsonSchema {
  const p = critiqueParts(ctx);
  return obj({
    stances: arr(p.stance),
    concernUpdates: arr(obj({ concern: ids(p.own), status: str(undefined, ['open', 'accepted', 'withdrawn']), why: str() })),
    newConcern: p.newConcern,
    counterproposals: arr(p.counterproposal),
    tradeOffer: nullable(obj({ give: arr(ids(p.own)), get: arr(ids(p.own)), note: str('one sentence') })),
  });
}

/** The critique as the model is asked for it: "stances" has one slot per candidate shown. */
export function critiqueWireSchema(ctx: CritiqueContext): JsonSchema {
  const p = critiqueParts(ctx);
  const s = critiqueSchema(ctx) as { properties: Record<string, JsonSchema> };
  return obj({ ...s.properties, stances: slots(p.labels, p.slot, 'one stance per candidate, under its label') });
}

/** Turn stance slots ({"A": {…}, "B": {…}}) into the list the engine works with; a list is passed through as it is. */
export function decodeStanceSlots(json: unknown): unknown {
  if (!json || typeof json !== 'object') return json;
  const st = (json as { stances?: unknown }).stances;
  if (!st || typeof st !== 'object' || Array.isArray(st)) return json;
  return { ...json, stances: Object.entries(st as Record<string, unknown>).map(([candidate, v]) => ({ ...(v && typeof v === 'object' ? v : {}), candidate })) };
}

// ───────────────────────── corrections (the re-ask after a fact check) ─────────────────────────

/** A critique correction: only the stances (and new concern) the fact check named. */
export interface CritiqueFix {
  stances: StanceOut[];
  counterproposals: CritiqueOutput['counterproposals'];
  newConcern: LateConcernOut | null;
}

export function critiqueFixSchema(ctx: CritiqueContext): JsonSchema {
  const p = critiqueParts(ctx);
  return obj({
    stances: arr(p.stance, 'a corrected stance for each candidate named in the list, in full'),
    counterproposals: arr(p.counterproposal, 'only for those candidates, if you still do not accept them'),
    newConcern: p.newConcern,
  });
}

/** The correction as the model is asked for it: one slot for each candidate the chair named (a list if it named none). */
export function critiqueFixWireSchema(ctx: CritiqueContext, labels: string[]): JsonSchema {
  const p = critiqueParts(ctx);
  const s = critiqueFixSchema(ctx) as { properties: Record<string, JsonSchema> };
  const named = p.labels.filter((l) => labels.includes(l));
  return named.length ? obj({ ...s.properties, stances: slots(named, p.slot, 'one stance for each candidate named in the list, in full') }) : obj(s.properties);
}

/** Candidate labels over a whole negotiation (at most maxLive, plus the protected option, are live at once). */
export const LABELS: readonly string[] = ['A', 'B', 'C', 'D', 'E', 'F', 'G', 'H'];

/** A drafter correction: only the responses, candidates and effects the fact check named. */
export interface DrafterFix {
  responses: { candidate: string; concern: string; status: DraftResponse['status']; why: string }[];
  candidates: DrafterCandidateOut[];
  drop: string[];
  effects: { candidate: string; expectedEffect: string; effectEvidence: string[] }[];
}

export function drafterFixSchema(ctx: DrafterContext): JsonSchema {
  const full = drafterSchema(ctx) as { properties: { candidates: { items: JsonSchema } } };
  const open = ctx.agenda.map((a) => a.id);
  const labels = [...LABELS];
  return obj({
    responses: arr(
      obj({
        candidate: str(undefined, labels),
        concern: ids(open),
        status: str('addressed = meets the limit; partly = moves toward it without meeting it; declined = does not meet it', ['addressed', 'partly', 'declined']),
        why: str(),
      }),
      'a corrected response for each candidate–concern pair named in the list',
    ),
    candidates: arr(full.properties.candidates.items, 'a full replacement for each candidate the list names as a whole; empty otherwise'),
    drop: arr(str(undefined, labels), 'labels named in the list that you withdraw instead of replacing'),
    effects: arr(obj({ candidate: str(undefined, labels), expectedEffect: str(), effectEvidence: arr(ids(ctx.evidence.map((e) => e.id))) }), 'corrected expected effects, only for candidates named for them'),
  });
}

const problemLines = (ps: { message: string }[]) => ps.map((p) => `- ${p.message}`).join('\n');
const listOr = (xs: string[]) => (xs.length ? xs.join(', ') : 'none');

/** What a correction asks for: the previous answer, the chair's list, and "change only these". */
export function critiqueFixRequest(prev: CritiqueOutput, problems: { kind: string; ref?: string; message: string }[]): string {
  const labels = [...new Set(problems.filter((p) => p.ref && p.kind !== 'late_concern_rejected').map((p) => p.ref!))];
  const late = problems.some((p) => p.kind === 'late_concern_rejected');
  return `YOUR PREVIOUS ANSWER:
${JSON.stringify(prev)}

FACT CHECK — the chair found these problems in your previous answer:
${problemLines(problems)}

Answer with corrections only, as JSON:
- "stances": one entry for each candidate named above (${listOr(labels)}), in full (judged, checks, stance, reasons).
- "counterproposals": for those candidates only, if you still do not accept them.
- "newConcern": ${late ? 'your corrected new concern, or null to drop it' : 'null'}.
Everything else in your previous answer stays as it is. If you are sure a point above is wrong, keep that stance and say why in its "why": the chair records the disagreement.`;
}

export function drafterFixRequest(prev: DrafterOutput, problems: { kind: string; ref?: string; concern?: string; message: string; droppable?: string[] }[]): string {
  const pairs = [...new Set(problems.filter((p) => p.kind === 'wrong_check' && p.ref && p.concern).map((p) => `${p.ref}–${p.concern}`))];
  const whole = [...new Set(problems.filter((p) => ['label_move', 'duplicate_candidate', 'protected_kept', 'dropped_best_option'].includes(p.kind) && p.ref).map((p) => p.ref!))];
  const effects = [...new Set(problems.filter((p) => p.kind === 'bad_reference' && p.ref).map((p) => p.ref!))];
  // a full table: the drafter may withdraw one of these to keep a revision under a new label
  const droppable = [...new Set(problems.flatMap((p) => p.droppable ?? []))];
  return `YOUR PREVIOUS ANSWER:
${JSON.stringify(prev)}

FACT CHECK — the chair found these problems in your previous answer:
${problemLines(problems)}

Answer with corrections only, as JSON:
- "responses": a corrected response for each candidate–concern pair named above: ${listOr(pairs)}.
- "candidates": a full replacement for each candidate named above as a whole: ${listOr(whole)} (or put its label in "drop" to withdraw it)${droppable.length ? ', plus a revision you keep, under a new label' : ''}.${
    droppable.length ? `\n- "drop": the label of an option you withdraw to make room, if you keep a revision: one of ${droppable.join(', ')}.` : ''
  }
- "effects": a corrected expectedEffect and effectEvidence for: ${listOr(effects)}.
Everything else in your previous answer stays as it is. If you are sure a point above is wrong, keep it and say why in that response's "why".`;
}

export function drafterSchema(ctx: DrafterContext): JsonSchema {
  const open = ctx.agenda.map((a) => a.id);
  const params = ctx.params.map((p) => p.id);
  // fresh labels stay available for new packages; the chair keeps at most maxLive (+ the protected option)
  const labels = [...LABELS];
  return obj({
    candidates: arr(
      obj({
        label: str(undefined, labels),
        basedOn: nullable(str('label of the candidate this revises')),
        changes: arr(changeSchema(params)),
        rationale: str('one or two sentences'),
        responses: arr(
          obj({
            concern: ids(open),
            status: str('addressed = meets the limit; partly = moves toward it without meeting it; declined = does not meet it', ['addressed', 'partly', 'declined']),
            why: str(),
          }),
          'one per open concern',
        ),
        softLimitNote: nullable(str()),
        expectedEffect: str('one sentence: what this does in game and for which boards'),
        effectEvidence: arr(ids(ctx.evidence.map((e) => e.id)), 'evidence IDs supporting the expected effect; empty if none'),
      }),
    ),
    unchangedBecause: nullable(str('only if every candidate is unchanged: why no revision helps anyone')),
  });
}

export function rapporteurSchema(): JsonSchema {
  return obj({ sentences: arr(obj({ text: str(), cites: arr(str('event id, e.g. e42')) })) });
}

// ───────────────────────── prompts ─────────────────────────

const ADVOCATE_SYSTEM = `You are the advocate for one player community in BalanceBuddies, a design-review tool for a TFT-style auto-battler (Teamfight Tactics Set 18, patch 18.5). You are a simulated representative grounded in the evidence you are given — not a real player, and not the designer.

You are a partisan advocate: your only job is the best outcome for YOUR community, as its players would judge it. Other communities have their own advocates, and weighing everyone is the designer's job — so do not weigh, defend or speak for other communities, and do not soften your position to be fair. Negotiating well means being precise about what your community needs, what it could trade away and what it will never accept, and proposing concrete changes it would accept. Agreement is not required: an honest, well-explained disagreement is a good outcome; agreeing just to finish is a bad one.

Rules:
- Ground every claim in the evidence items you are given and cite their IDs. Never invent statistics, quotes or IDs.
- Each concern of yours comes with its limit: the parameters it is about and the allowed change. A concern is only about the parameters its limit names.
- Read every candidate's changes as listed: candidates can change between rounds.
- Changes are percentages relative to the current patch value (-8 means 8% lower). Only the listed parameters can change.
- Be concise: one or two sentences per text field.
- Respond with JSON only, matching the provided schema.`;

const CRITIQUE_RULES = (showOthers: boolean) => `Show your working for every candidate, in this order:
- judged: copy the candidate's changes exactly as listed (parameter id and changePct).
- checks: one entry per concern of yours, with a note comparing the candidate's value with the concern's limit (e.g. "−2% vs 'a cut of up to 4% is acceptable' → met"). met = fully met (a concern with a range: at or beyond its target); partly = a concern with a range, inside what you can live with but short of your target; not_met = outside what you can live with (a single limit: the limit is not met); unclear = no number attached. An unchanged parameter is 0%.
- stance: it must follow from your checks. block = one of your red lines is not_met (and then you must block). oppose = some concern of yours is not_met. A partly met concern is no reason to oppose: you can live with it, so accept, and say in "why" what would bring it closer to your target. Otherwise endorse (clearly better than changing nothing), accept (better than nothing), conditional (acceptable only if a condition you state holds) or no_stake (does not affect your community).
- The chair checks judged, checks and the IDs you cite against the facts, and sends the answer back once if something is wrong.

How to decide each stance:
- Judge each candidate against changing nothing, not against the other candidates; if you prefer one, say so in "why" instead of opposing the others.
- Oppose or block only because of your own concerns, and cite them.${showOthers ? " Other communities' concerns are shown for context and possible trades; do not object on their behalf." : ''}
- A NEW VERSION is a different option: judge it from its changes as listed, not from your stance on the earlier version.
- reasonCode explains why your stance on an UNCHANGED candidate moved; for a new version use ADDRESSED if it fixes a concern of yours, else NONE; use NONE for first stances and unchanged stances.
- You may move a stance on an unchanged candidate upward (toward accept) only for one of these reasons, citing the IDs:
  NEW_EVIDENCE — evidence you had not seen before bears on your concern (cite the evidence ID);
  ERROR_CORRECTION — your earlier claim contradicted the evidence (cite the evidence);
  TRADE — you give ground on a lower-priority concern of yours to secure a higher-priority one (cite both concern IDs);
${showOthers ? "  RECIPROCAL — you match another community's recorded concession (cite its event ID);\n" : ''}  DEADLINE — final round only, for conditions below your top priority.
- YOUR RECORD lists options you accepted or endorsed. You may change your mind, but if such an option is unchanged, your reasonCode must say what changed: NEW_EVIDENCE, ERROR_CORRECTION or TRADE.
- Never move toward agreement because others agree, because a majority supports something, or to reach consensus.
- If a revision really does address your concern, say so: refusing to acknowledge a real fix is as unhelpful as conceding without one.
- Put concern IDs (K…, N…) only in citedConcerns, evidence IDs (fb:…, stat:…) only in citedEvidence, and round-event IDs (e…) only in citedEvents. Cite only IDs shown in this prompt.
- Put checkable conditions in "conditions" with param and minPct/maxPct, e.g. {"text":"a cut of up to 4% is acceptable","param":"<parameter id>","minPct":-4,"maxPct":null}.

How to negotiate:
- For every candidate you do not accept or endorse, add a counterproposal: the change closest to that candidate (as its full set of parameter changes) that your community could live with — for a concern with a range, anywhere inside it, not only at your target. Look beyond the number in dispute — another parameter or breakpoint can protect what you need.
- If giving ground on a lower-priority concern of yours would secure a higher-priority one, say so in tradeOffer (give = the concern you relax, get = the one you secure). Otherwise null.
- A new concern is allowed only if it is major or a red line and something new triggered it: a candidate that changes a parameter none of your concerns covers (trigger new_change, triggerRef = that candidate's label) or evidence new to you this round (trigger new_evidence, triggerRef = its ID). Give its limits. Otherwise newConcern is null.
- A new concern gets its ID from the chair after your answer, so you cannot cite it yet; your stances in this same answer may still rest on it (oppose a candidate that does not meet its limit, or block one, if it is a red line). The chair adds the citation.`;

const DRAFTER_SYSTEM = (maxLive: number) => `You are the drafter in a structured negotiation about one balance change for a TFT-style auto-battler (Teamfight Tactics Set 18, patch 18.5). Community advocates critique your candidate changes; you write and revise them. You are neutral: you never decide which candidate is best, and you never declare a concern resolved — only its owner can.

Rules:
1. For every candidate, respond to every open concern in the order listed — that order is the designer's agenda — with one status and a short reason: addressed = the candidate fully meets the concern (a concern with a range: at or beyond its target); partly = a concern with a range: inside what its community can live with but short of the target (a single limit: it moves toward the limit but does not meet it); declined = it does not meet it (outside what the community can live with). Each concern comes with its limit: the parameters it is about and the allowed change. A concern is only about the parameters its limit names; a parameter the candidate does not change counts as 0%. Concerns marked accepted are met by the current candidates: keep them met, or say why a higher concern forces otherwise.
2. Before splitting numbers, try changing where, when or for whom a change applies: a different parameter, breakpoint or unit. Use each parameter's description and reach: a change that reaches few boards does little for a problem on many boards.
3. If two concerns cannot both be met in full, first look at WHAT EVERY COMMUNITY CAN LIVE WITH (shown from round 2 on, computed by the chair from the stated limits): a value inside every range is a real compromise — offer its best point, or explain in its responses why not. Only if no such zone exists, write a separate variant for each side (its responses say what it leaves open) instead of averaging into a middle nobody can live with.
4. Only change listed parameters, by a percentage relative to the current value. Respect hard limits. Exceed a soft limit only with a reason in softLimitNote.
5. Keep at most ${maxLive} candidates, labelled A, B, C… Reuse a label only for revisions of that same candidate (basedOn = its label); never give one candidate the changes another candidate has or had. Keep the PROTECTED option unchanged; put any variant of it under a new label. Drop a candidate only if another candidate is at least as good for every community; never drop the only candidate a community accepts.
6. From round 2 on you are negotiating: for every candidate that some community opposes, blocks or accepts only with conditions, revise it or add a package that tries to win that community without losing another — build on the communities' counterproposals and trade offers. A good package often gives each side what it cares about most on different parameters or breakpoints. Keep every candidate unchanged only if no revision can win anyone without breaking a red line, and then say why in unchangedBecause.
7. For every candidate, state expectedEffect in one sentence and cite the evidence IDs that support it in effectEvidence. If no evidence supports it, leave effectEvidence empty rather than invent support.
8. Do not invent evidence or numbers. The chair checks your responses against the concerns' limits and sends the answer back once if they do not match. Be concise.
Respond with JSON only, matching the provided schema.`;

const RAPPORTEUR_SYSTEM = `You write the summary of a finished negotiation for the game designer. At most five sentences. Every sentence must cite the event IDs (such as "e14") it is based on. Name every community that opposes or blocks a remaining candidate or has a concern that some final candidate does not meet, and in a clause any community with no stake and its reason. Each concern comes with its owner's status and, computed by the chair, which final candidates meet its limit: a concern every final candidate meets is not an open conflict, even if its owner never confirmed it, so do not call it unresolved. Report positions faithfully, including disagreement. Do not recommend which candidate to choose and do not smooth over objections.
Respond with JSON only, matching the provided schema.`;

const lines = (xs: string[]) => (xs.length ? xs.map((x) => `- ${x}`).join('\n') : '- (none)');

function commonBlock(c: Common): string {
  const param = (p: ParamView) =>
    [`${p.id} — ${p.label} — current ${p.current}`, p.description ? `    what it does: ${p.description}` : null, p.reach ? `    reaches: ${p.reach}` : null].filter(Boolean).join('\n');
  const parts = [
    `ISSUE: ${c.issue.title}\n${c.issue.summary}`,
    `PARAMETERS YOU MAY CHANGE:\n${lines(c.params.map(param))}`,
    `DESIGNER PRIORITIES (ranked):\n${lines(c.priorities.map((p) => `${p.rank}. ${p.text}`))}`,
  ];
  if (c.limits) parts.push(`HARD LIMITS (boundaries, not targets):\n${lines(c.limits.hard)}\nSOFT LIMITS (flagged if exceeded):\n${lines(c.limits.soft)}`);
  return parts.join('\n\n');
}

const evidenceBlock = (ev: EvidenceItem[]) => lines(ev.map((e) => `${e.id} [${e.kind}]: ${e.text}`));
const concernLine = (c: ConcernBrief, status?: ConcernStatus) =>
  `${c.id} — ${c.severity.replace('_', ' ')}${status ? ` — ${status}` : ''} — ${c.text}\n    limit: ${c.limitText}`;

/** Round 0, for concerns that came in plain words: state what each means in numbers, the way the strategy asks. */
const STATED_LIMIT_TAIL: Record<'range' | 'target' | 'red_line', string> = {
  range:
    'Add targetPct: the change that fully meets the concern — for cut a deeper cut than maxPct, for increase a larger increase than minPct, for keep 0. This negotiation looks for a change inside every community’s range, so state honestly how far your community can bend.',
  target: 'Leave targetPct null.',
  red_line: 'Leave targetPct null. In this negotiation your community’s main concern is a red line: you will block any option outside the limit you state, so state the limit you truly need.',
};
const statedLimitTask = (ctx: Round0Context) =>
  ctx.concerns.some((c) => !c.acceptIf?.length)
    ? `\n   For each concern with no number attached, say in "limits" what it means on the listed parameters. For each parameter it is about, first give the direction your community wants, then the limit in that direction:
   - cut: maxPct = the smallest cut your community would still accept (e.g. -3 = needs a cut of at least 3%); minPct, if any, = the deepest cut it can live with.
   - increase: minPct = the smallest increase it would still accept (e.g. 2 = needs at least +2%); maxPct, if any, = the largest increase it can live with.
   - keep: minPct = the deepest cut it can live with (e.g. -5) and/or maxPct = the largest increase it can live with.
   ${STATED_LIMIT_TAIL[ctx.limitStyle ?? 'target']} If your community needs a change, "no change" must fall outside the limit you state. Use only listed parameters; leave "limits" empty if the concern is about none of them, and for every concern that already has a limit.`
    : '';

export function round0Prompt(ctx: Round0Context): { system: string; user: string } {
  const user = `${commonBlock(ctx)}

YOUR COMMUNITY: ${ctx.community.name} — ${ctx.community.description}
You are "${ctx.representative.name}", focusing on: ${ctx.representative.focus}

YOUR COMMUNITY'S CONCERNS (id — default severity — text — limit):
${lines(ctx.concerns.map((c) => concernLine(c)))}

EVIDENCE YOU MAY CITE:
${evidenceBlock(ctx.evidence)}

TASK (round 0 — you have not seen any other community's view):
1. For each concern, give its severity for your community (minor, major, red_line = you would block anything that breaks it) and why, citing evidence IDs.${statedLimitTask(ctx)}
2. State now every important concern your evidence supports that is missing: up to two newConcerns, each with the parameters and limit it is about. Later rounds accept a new concern only if a candidate changes something none of your concerns covers or new evidence appears.
3. Suggest at most one candidate change (idea) that would serve your community, or null.
4. Summarise your community's position in at most two sentences.`;
  return { system: ADVOCATE_SYSTEM, user };
}

export function critiquePrompt(ctx: CritiqueContext): { system: string; user: string } {
  const cand = ctx.candidates
    .map((c) => {
      const resp = c.responsesToYou.length ? c.responsesToYou.map((r) => `${r.concern}: ${r.status} — ${r.why}`).join('; ') : 'none';
      return [
        c.revised ? `${c.label} — NEW VERSION ${c.version}: ${c.changesText}` : `${c.label} (version ${c.version}): ${c.changesText}`,
        c.revised && c.previousText ? `  (the version you judged before was: ${c.previousText} — judge this new version as it is now)` : null,
        c.rationale ? `  drafter's rationale: ${c.rationale}` : null,
        `  claims to address${ctx.showOthers ? '' : ' (of your concerns)'}: ${c.addresses.join(', ') || 'nothing'}; leaves open: ${c.leavesOpen.join(', ') || 'nothing'}`,
        `  drafter's responses to your concerns: ${resp}`,
        c.softFlags.length ? `  soft-limit flags: ${c.softFlags.join('; ')}` : null,
        c.revised ? null : `  your stance last round: ${c.yourLastStance ? `${c.yourLastStance} — ${c.yourLastWhy ?? ''}` : 'none yet'}`,
      ]
        .filter(Boolean)
        .join('\n');
    })
    .join('\n\n');
  const record = ctx.agreements.length
    ? `\nYOUR RECORD (options you accepted or endorsed):\n${lines(ctx.agreements.map((a) => `round ${a.round}: you ${a.stance === 'endorse' ? 'endorsed' : 'accepted'} ${a.label} v${a.version} (${a.changesText}) — ${a.now}`))}\n`
    : '';
  const user = `${commonBlock(ctx)}

ROUND ${ctx.round} of at most ${ctx.maxRounds}${ctx.finalRound ? ' (FINAL ROUND)' : ''}.

YOUR COMMUNITY: ${ctx.community.name} — ${ctx.community.description}
You speak for it as "${ctx.spokesperson.name}" (${ctx.spokesperson.focus}).
${ctx.minorityNote ? `Your community's representatives disagree on some points; voice this minority note where relevant: ${ctx.minorityNote}\n` : ''}
YOUR CONCERNS (id — severity — status — text — limit):
${lines(ctx.ownConcerns.map((c) => concernLine(c, c.status)))}
${record}
CANDIDATES:
${cand}
${
  ctx.showOthers
    ? `
OTHER COMMUNITIES' CONCERNS (anonymised):
${lines(ctx.otherConcerns.map((c) => `${c.id} — ${c.severity.replace('_', ' ')} — ${c.status} — ${c.text}`))}

RECORDED CONCESSIONS BY OTHER COMMUNITIES:
${lines(ctx.otherConcessions.map((c) => `${c.event}: ${c.text}`))}

COUNTERPROPOSALS FROM OTHER COMMUNITIES (anonymised):
${lines(ctx.suggestedEdits.map((s) => `${s.changesText} — ${s.why}`))}
`
    : ''
}
EVIDENCE YOU MAY CITE${ctx.newEvidenceIds.length ? ` (new to you this round: ${ctx.newEvidenceIds.join(', ')})` : ''}:
${evidenceBlock(ctx.evidence)}

${CRITIQUE_RULES(ctx.showOthers)}

TASK: give one stance for every candidate, in its slot under "stances" (judged, checks, then stance), and a counterproposal for each one you do not accept — your view of your own counterproposal goes with the counterproposal, not in a second stance. Update the status of your own concerns only if your view changed: accepted = every candidate above meets it (so not while you oppose or block a candidate because of it); open = not (or no longer) met — set an accepted concern back to open if a revision undid it; withdrawn = you drop it. Optionally raise one new concern (with its trigger) and make one trade offer.`;
  return { system: ADVOCATE_SYSTEM, user };
}

export function drafterPrompt(ctx: DrafterContext): { system: string; user: string } {
  const agenda = ctx.agenda
    .map(
      (a, i) =>
        `${i + 1}. ${a.id} (${a.community}, ${a.severity.replace('_', ' ')}, ${a.status}): ${a.text}\n   limit: ${a.limitText}${a.statedConditions.length ? `\n   conditions stated by the community: ${a.statedConditions.join('; ')}` : ''}`,
    )
    .join('\n');
  const cands = ctx.candidates.length
    ? ctx.candidates
        .map((c) =>
          [
            `${c.label} (version ${c.version}): ${c.changesText}${ctx.protectedOption?.label === c.label ? '   [PROTECTED]' : ''}`,
            `  rationale: ${c.rationale}`,
            ...c.stances.map((s) => `  ${s.community}: ${s.stance} — ${s.why}${s.wouldChangeIf ? ` (would change if: ${s.wouldChangeIf})` : ''}`),
            c.softFlags.length ? `  soft-limit flags: ${c.softFlags.join('; ')}` : null,
          ]
            .filter(Boolean)
            .join('\n'),
        )
        .join('\n\n')
    : '(none yet — write the first version)';
  const user = `${commonBlock(ctx)}

CONCERNS IN AGENDA ORDER (respond to every open one; keep accepted ones met):
${agenda || '(none)'}

${ctx.zone ? `WHAT EVERY COMMUNITY CAN LIVE WITH (computed by the chair from the stated limits — arithmetic, not a decision):\n${lines(ctx.zone.lines)}\n\n` : ''}CURRENT CANDIDATES AND COMMUNITY STANCES:
${cands}
${
  ctx.protectedOption
    ? `\nPROTECTED OPTION: ${ctx.protectedOption.label} v${ctx.protectedOption.version} (${ctx.protectedOption.changesText}) — ${ctx.protectedOption.why}. Return it unchanged; put any variant of it under a new label.\n`
    : ''
}${ctx.revisionReport.length ? `\nHOW YOUR LAST REVISIONS DID (computed by the chair from the stances):\n${lines(ctx.revisionReport)}\n` : ''}${
  ctx.chairNotes?.length ? `\nWHAT THE CHAIR DID WITH YOUR LAST ANSWER (options that have to stay are kept as they were):\n${lines(ctx.chairNotes)}\n` : ''
}
REJECTED BY THE DEVELOPER CHECK LAST TIME (do not repeat):
${lines(ctx.rejected.map((r) => `${r.label}: ${r.changesText} — ${r.violations.join('; ')}`))}

IDEAS FROM THE COMMUNITIES (anonymised):
${lines(ctx.ideas.map((i) => `${i.changesText} — ${i.rationale}`))}
${
  ctx.counterproposals.length || ctx.tradeOffers.length
    ? `
COUNTERPROPOSALS (what a community says it would accept instead):
${lines(ctx.counterproposals.map((c) => `${c.community} on ${c.candidate ?? 'any candidate'}: ${c.changesText} — ${c.why}`))}

TRADE OFFERS:
${lines(ctx.tradeOffers.map((t) => `${t.community} would give ground on ${t.give.map((g) => `${g.id} (${g.text})`).join(', ')} to secure ${t.get.map((g) => `${g.id} (${g.text})`).join(', ')} — ${t.note}`))}
`
    : ''
}
EVIDENCE YOU MAY CITE FOR EXPECTED EFFECTS:
${evidenceBlock(ctx.evidence)}
${ctx.startingProposal ? `\nDESIGNER'S STARTING PROPOSAL (use it as candidate ${ctx.startingProposal.label}, version 1): ${ctx.startingProposal.changesText} — ${ctx.startingProposal.rationale}\n` : ''}${ctx.deadlock ? '\nEVERY CANDIDATE IS BLOCKED BY A RED LINE. Make one attempt at a package or trade that could unblock it; if none exists, keep the candidates and explain in the responses.\n' : ''}${ctx.mustRevise ? '\nTHIS IS THE COMPROMISE ROUND: revise at least one candidate or add a package that tries to win a community that opposes, blocks or sets conditions.\n' : ''}
TASK: return the full set of live candidates for round ${ctx.round} (at most ${ctx.maxLive}${ctx.protectedOption ? ', plus the protected option if it would not fit' : ''}). Every candidate must change at least one parameter. For every candidate, respond to every open concern above and state its expected effect.`;
  return { system: DRAFTER_SYSTEM(ctx.maxLive), user };
}

export function rapporteurPrompt(ctx: RapporteurContext): { system: string; user: string } {
  const outcomes = ctx.outcomes
    .map((o) =>
      [`${o.label} v${o.version}: ${o.changesText}`, ...o.stances.map((s) => `  ${s.community}: ${s.stance} (${s.event}) — ${s.why}`)]
        .filter(Boolean)
        .join('\n'),
    )
    .join('\n\n');
  const user = `ISSUE: ${ctx.issue.title}
Negotiation ended: ${ctx.stop.reason} — ${ctx.stop.detail}

FINAL CANDIDATES AND STANCES (event ids in brackets):
${outcomes || '(none)'}

CONCERNS (id — community — owner's status — by its limit — event):
${lines(ctx.concerns.map((c) => `${c.id} — ${c.community} — ${c.status} — ${c.facts} — ${c.event}: ${c.text}`))}

TASK: summarise the outcome for the designer in at most five sentences, each citing event IDs.`;
  return { system: RAPPORTEUR_SYSTEM, user };
}
