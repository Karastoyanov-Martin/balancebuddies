/*
 * Core Task 3 — structured multi-agent negotiation.
 *
 * Design (see the "BalanceBuddies negotiation system: design research" doc):
 *  - Code owns the protocol: rounds, turn order, stopping rules, hard-limit checks,
 *    concession checks, aggregation and the record. LLMs only fill typed fields.
 *  - Round 0: every representative assesses the issue independently.
 *  - A drafter (LLM) keeps up to `maxLiveCandidates` candidate changes and revises them;
 *    each community's spokesperson (LLM) critiques every live candidate in parallel.
 *  - Community weights never reach an agent. They set the drafter's agenda order
 *    (weight × severity) and the override cost shown to the designer; there is no
 *    weighted vote that decides the outcome.
 *  - The append-only event log is the record; every view is derived from it.
 */

export type Severity = 'minor' | 'major' | 'red_line';
export type ConcernKind = 'empirical' | 'value' | 'limit';
export type StanceLabel = 'endorse' | 'accept' | 'conditional' | 'no_stake' | 'oppose' | 'block';
export type ReasonCode =
  | 'ADDRESSED'
  | 'NEW_EVIDENCE'
  | 'ERROR_CORRECTION'
  | 'TRADE'
  | 'RECIPROCAL'
  | 'DEADLINE'
  | 'DESIGNER_CHANGE'
  | 'NONE';
export type ConcernStatus = 'open' | 'addressed' | 'accepted' | 'withdrawn' | 'unresolved' | 'overruled';
export type DraftResponseStatus = 'addressed' | 'partly' | 'declined';
export type StopReason = 'consensus' | 'stable' | 'cap' | 'deadlock' | 'budget' | 'no_valid_candidate' | 'error';
/** a stopping rule of the engine (rules.ts decideStop); each is also the stop reason it gives */
export type StopRuleId = Exclude<StopReason, 'error'>;
/** the rules a designer may switch off; the others keep every run finite and within its budget */
export const OPTIONAL_STOP_RULES: StopRuleId[] = ['consensus', 'deadlock', 'stable'];

export const SEVERITIES: Severity[] = ['minor', 'major', 'red_line'];
export const STANCES: StanceLabel[] = ['endorse', 'accept', 'conditional', 'no_stake', 'oppose', 'block'];
export const REASON_CODES: ReasonCode[] = ['ADDRESSED', 'NEW_EVIDENCE', 'ERROR_CORRECTION', 'TRADE', 'RECIPROCAL', 'DEADLINE', 'DESIGNER_CHANGE', 'NONE'];

// ───────────────────────── setup (what the designer approves) ─────────────────────────

/** A machine-checkable condition on one parameter's relative change in %. An unchanged parameter counts as 0%. */
export interface ParamCondition {
  param: string;
  /** the change must be ≥ minPct, e.g. -5 = "cut by at most 5%" */
  minPct?: number;
  /** the change must be ≤ maxPct, e.g. -8 = "cut by at least 8%" */
  maxPct?: number;
  /**
   * A range instead of a single cut-off: minPct/maxPct are what the community can live with, targetPct is what fully
   * satisfies it (e.g. maxPct -6, targetPct -8 = "can live with a 6% cut, 8% or more is the goal"). In between the
   * concern is partly met; code measures how far (0 at the edge, 1 at the target).
   */
  targetPct?: number;
}

/** A game parameter the negotiation may change (the scope lock). */
export interface ParamSpec {
  id: string; // e.g. 'riftbeast.growth@7'
  label: string;
  /** plain-language meaning: what the number does and when it applies (shown to every agent) */
  description?: string;
  /** who or how much of the game it reaches, including what is not known (shown to every agent) */
  reach?: string;
  kind: 'unit' | 'trait';
  target: string; // unit or trait id in GameData
  /** paths inside the unit/trait object; the same relative change applies to every path */
  paths: (string | number)[][];
}

export interface ParamChange {
  param: string;
  changePct: number;
}

export interface EvidenceItem {
  id: string; // e.g. 'stat:rift-master', 'fb:f22'
  kind: 'stat' | 'feedback' | 'sim';
  text: string;
  source?: string;
}

export interface ConcernSpec {
  id: string; // e.g. 'K1'
  /** a few plain words for people (the prototype's pages); agents never see it — their prompts use the text */
  title?: string;
  text: string;
  severity: Severity;
  kind: ConcernKind;
  evidence: string[];
  /**
   * The concern's structure: which parameters it is about and the allowed change. Code checks every claim an agent
   * makes about the concern against it. Concerns raised during the negotiation state it too (it may be empty when a
   * concern is not about a number).
   */
  acceptIf?: ParamCondition[];
  /** set for concerns raised by an agent: 0 = round 0, n = critique round n */
  raisedRound?: number;
}

export interface RepresentativeSpec {
  id: string;
  name: string;
  focus: string;
  /** share within the community (default: equal split) */
  subWeight?: number;
}

export interface CommunitySpec {
  id: string;
  name: string;
  description: string;
  /** designer-assigned importance, any scale (normalised by code, never shown to agents) */
  weight: number;
  representatives: RepresentativeSpec[];
  concerns: ConcernSpec[];
  /** evidence ids this community's agents start with */
  evidence: string[];
  /** offline mock only: the idea this community suggests in round 0 */
  mockIdea?: { label: string; changes: ParamChange[] };
}

export interface ProtocolConfig {
  /** critique rounds after round 0 */
  maxRounds: number;
  /** the drafter keeps at most this many live candidates */
  maxLiveCandidates: number;
  temperature: number;
  maxTokensPerCall: number;
  /** stop when the run has used this many tokens (input + output) */
  tokenBudget: number;
  /** show hard and soft limits to advocates before they propose (usability question #13) */
  limitsUpFront: boolean;
  /** "viable" = within hard limits and opposed by at most this many communities */
  maxOpposingForViable: number;
  /** seeds the code's own random choices (presentation order); LLM sampling stays random */
  seed: number;
  /** stopping rules the designer switched off (Task 3); only OPTIONAL_STOP_RULES can be off. Unset = all on. */
  stopRulesOff?: StopRuleId[];
  /**
   * Show advocates the other communities' concerns, concessions and counterproposals (DPM3 question: should agents
   * know each other's goals?). Off by default: in the first live batches advocates adopted other communities' concerns.
   * The drafter, as mediator, always sees everything.
   */
  showOthers: boolean;
  /**
   * How the communities' agents state the limit of a concern that came without one (a concern in plain words, e.g.
   * from the prototype's Task 2), in round 0: 'range' = the change that fully meets it and the furthest their
   * community can live with; 'target' = the change their community needs; 'red_line' = that change, held as a red
   * line. Unset = 'target'. Concerns that come with a limit (the seeded scenarios) are not affected.
   */
  limitStyle?: 'range' | 'target' | 'red_line';
}

export const DEFAULT_PROTOCOL: ProtocolConfig = {
  maxRounds: 3,
  maxLiveCandidates: 3,
  temperature: 0.7,
  maxTokensPerCall: 3000,
  tokenBudget: 400_000,
  limitsUpFront: true,
  maxOpposingForViable: 1,
  seed: 1,
  showOthers: false,
};

export interface NegotiationSetup {
  schema: 'balancebuddies.negotiation-setup/draft-0.2';
  scenarioId: string;
  issue: { id: string; title: string; summary: string };
  params: ParamSpec[];
  /** plain-English limits, parsed with the same parser as the Task 4 sandbox */
  limits: { hard: string[]; soft: string[] };
  priorities: { id: string; rank: number; text: string }[];
  communities: CommunitySpec[];
  evidence: EvidenceItem[];
  /** optional designer proposal that becomes candidate A v1 */
  startingProposal?: { label: string; changes: ParamChange[]; rationale: string };
  protocol: ProtocolConfig;
}

// ───────────────────────── record (append-only events) ─────────────────────────

export interface DraftResponse {
  concern: string;
  status: DraftResponseStatus;
  why: string;
}

export interface StanceCondition {
  text: string;
  param: string | null;
  minPct: number | null;
  maxPct: number | null;
}

/**
 * A fact-check problem in structured form, so a person can read it in plain words (the flag's detail keeps the message
 * the agent was told). kind 'fact_check' with no ref = the compromise push (every option came back unchanged).
 */
export interface ProblemNote {
  kind: FlagKind;
  /** the option (or, for a stated limit, the parameter) it is about */
  ref?: string;
  concern?: string;
  /** what the agent said (a verdict, a status, the changes it judged, an earlier stance, a direction) */
  said?: string;
  /** what the record shows instead */
  truth?: string;
  /** the option's values on the parameters the concern is about */
  values?: string;
  /** the stance it took */
  stance?: StanceLabel;
}

export type FlagKind =
  | 'invalid_output'
  | 'retry'
  | 'llm_error'
  | 'unknown_id'
  | 'out_of_scope_param'
  | 'not_owner'
  | 'missing_response'
  | 'unjustified_concession'
  | 'unjustified_refusal'
  | 'retraction_without_evidence'
  | 'summary_uncited'
  | 'summary_coverage'
  | 'candidate_rejected'
  | 'inconsistent_status' // a concern kept "accepted" while its owner opposes a candidate because of it (reopened)
  | 'off_role_objection' // oppose/block that cites none of the community's own concerns
  | 'unfounded_objection' // oppose/block although every machine-checkable concern (or red line) of the community is met
  // fact-check step: 'fact_check' = an answer was sent back once with its problems; the others are what remained after it
  | 'fact_check'
  | 'misread_candidate' // judged other values than the candidate has
  | 'wrong_check' // says a concern is met / not met when its limit says otherwise
  | 'missing_check'
  | 'softened_red_line' // accepts or conditions a candidate that breaks one of its red lines
  | 'bad_reference' // cites an ID that does not exist, was never shown to it, or sits in the wrong field
  | 'unexplained_retraction' // turns against an unchanged option it accepted, without saying what changed
  | 'unexplained_concession' // moves toward agreement on an unchanged option without saying what changed
  | 'late_concern_rejected' // a new concern after round 0 without a valid trigger or below major
  // the shape of a critique — one stance per candidate: sent back once as a correction (flagged as a retry); what is still
  // wrong after it is an invalid_output, and only that candidate goes unanswered
  | 'missing_stance'
  | 'duplicate_stance'
  | 'label_move' // the drafter moved one candidate's content onto another label
  | 'duplicate_candidate'
  | 'protected_kept' // the drafter dropped the protected option; the chair put it back
  | 'dropped_best_option' // the drafter dropped the only candidate some community accepts; the chair put it back
  // an option that has to stay (the protected one, or the only one a community accepts) was revised: the chair kept it
  // as it was and put the revision under a new label — or left the revision out when the table had no room for it
  | 'revision_moved'
  | 'revision_left_out'
  // round 0: a limit stated for a concern in plain words points the other way from the direction the community says it wants
  | 'misstated_limit'
  | 'budget';

interface Ev<T extends string, D> {
  id: string; // 'e1', 'e2', …
  seq: number;
  round: number; // 0 = independent round
  actor: string; // agent id, community id, 'drafter', 'developer', 'chair', 'rapporteur'
  type: T;
  data: D;
}

export type NegEvent =
  | Ev<'assessment', { agent: string; community: string; concerns: { concern: string; severity: Severity; why: string; evidence: string[] }[]; summary: string }>
  | Ev<'concern_raised', { community: string; agent: string; concern: ConcernSpec }>
  /** round 0: a community's agent stated the limit of one of its concerns that had none (see ProtocolConfig.limitStyle) */
  | Ev<'concern_limit', { concern: string; community: string; agent: string; acceptIf: ParamCondition[] }>
  | Ev<'idea', { agent: string; community: string; label: string; changes: ParamChange[]; rationale: string; serves: string[] }>
  | Ev<'caucus', { community: string; severities: Record<string, Severity>; minorityNote: string | null }>
  | Ev<'agenda', { order: { concern: string; community: string; severity: Severity }[] }>
  | Ev<
      'candidate',
      {
        label: string;
        version: number;
        basedOn: string | null;
        changes: ParamChange[];
        addresses: string[];
        leavesOpen: string[];
        rationale: string;
        responses: DraftResponse[];
        softLimitNote: string | null;
        /** the drafter's expected effect and the evidence it cites for it (none = unsupported) */
        expectedEffect?: string;
        effectEvidence?: string[];
        /** the drafter wrote this as a revision of an option that has to stay; the chair kept that one and put this under a new label */
        movedFrom?: { label: string; version: number };
      }
    >
  | Ev<'limit_check', { label: string; version: number; hard: string[]; soft: string[]; passed: boolean }>
  | Ev<'stance', { community: string; agent: string; label: string; version: number; stance: StanceLabel; reasonCode: ReasonCode; citedConcerns: string[]; citedEvidence: string[]; citedEvents: string[]; why: string; wouldChangeIf: string | null; conditions: StanceCondition[] }>
  | Ev<'concern_status', { concern: string; status: ConcernStatus; by: string; why: string }>
  /** a community's counterproposal: the smallest change to `candidate` (full parameter set) it would accept */
  | Ev<'suggested_edit', { community: string; candidate: string | null; changes: ParamChange[]; why: string }>
  /** a community offers to give ground on lower-priority concerns of its own to secure higher-priority ones */
  | Ev<'trade_offer', { community: string; give: string[]; get: string[]; note: string }>
  /** the sandbox measured a final candidate before the summary */
  | Ev<'effect', { label: string; version: number } & EffectResult>
  /** the chair marks the best-supported option so far as protected (the drafter must keep it) */
  | Ev<'protected', { label: string; version: number; why: string }>
  | Ev<'withdrawn', { label: string; version: number; why: string }>
  | Ev<'flag', { kind: FlagKind; detail: string; ref?: string; /** one line for the terminal and collapsed views; detail keeps the full text */ short?: string; /** the fact-check problems behind it, for people */ problems?: ProblemNote[] }>
  | Ev<'round_end', { stanceChanges: number; newVersions: number; newConcerns: number }>
  | Ev<'stop', { reason: StopReason; detail: string; unchangedBecause?: string }>
  | Ev<'summary', { sentences: { text: string; cites: string[] }[] }>;

export type EventType = NegEvent['type'];
export type EventOf<T extends EventType> = Extract<NegEvent, { type: T }>;

export interface CallLog {
  role: string;
  agent: string | null;
  round: number;
  attempt: number;
  /** answer = first try · correction = fixes to flagged items only · redo = a whole new answer */
  kind?: 'answer' | 'correction' | 'redo';
  system: string;
  user: string;
  response: string | null;
  ok: boolean;
  error: string | null;
  usage: { input: number; output: number; cost: number | null; reasoning?: number };
  /** the model's reasoning text, when the provider returns it */
  reasoning?: string | null;
  ms: number;
}

// ───────────────────────── derived views ─────────────────────────

export interface CandidateVersion {
  version: number;
  event: string;
  changes: ParamChange[];
  expectedEffect?: string;
  effectEvidence?: string[];
  addresses: string[];
  leavesOpen: string[];
  rationale: string;
  responses: DraftResponse[];
  hard: string[];
  soft: string[];
}

export interface CandidateView {
  label: string;
  status: 'live' | 'withdrawn' | 'rejected';
  versions: CandidateVersion[];
}

export interface CommunityStance {
  stance: StanceLabel;
  score: number;
  why: string;
  wouldChangeIf: string | null;
  conditions: StanceCondition[];
  event: string;
}

export interface CandidateOutcome {
  label: string;
  version: number;
  changes: ParamChange[];
  hard: string[];
  soft: string[];
  stances: Record<string, CommunityStance | null>; // by community id; null = no stance recorded
  accepting: string[]; // endorse / accept
  conditional: string[];
  opposing: string[]; // oppose / block
  noStake: string[];
  /**
   * communities with no stake whose own concerns this option leaves unmet (by the concern's limit, or — for a concern
   * without a number — not confirmed by the community): they do not count towards an agreement
   */
  noStakeOpen?: string[];
  missing: string[];
  /** total normalised weight of the communities that oppose or block */
  overrideCost: number;
  conditionalWeight: number;
  /** Σ weight × score (−3..+3); an optional intensity view, not a verdict */
  weightedScore: number;
  worstOff: string | null;
  viable: boolean;
  /** sandbox measurement before the summary, when the run had a sandbox board */
  effect?: EffectResult | null;
  /** how well it fits every community's stated limits, 0–100 (weights × how far each concern gets); null = no limits */
  fit?: number | null;
  /** inside what every community can live with (no concern with a limit outside it); null = no limits */
  fitsAll?: boolean | null;
  /** outside the zone: the communities that cannot live with it, and the concerns it falls outside */
  outsideFor?: { community: string; concerns: string[] }[] | null;
}

export interface ConcernView {
  id: string;
  community: string;
  text: string;
  severity: Severity;
  kind: ConcernKind;
  status: ConcernStatus;
  history: { status: ConcernStatus; by: string; event: string; why: string }[];
  seeded: boolean;
  /** for concerns raised by an agent: the round it was raised in (0 = round 0) */
  raisedRound: number | null;
  /** the concern's limit (its structure), or null when it is not about a number */
  limit: ParamCondition[] | null;
  /**
   * The final candidates that meet the limit, computed by code — null when there is no limit. This is the fact; the
   * owner's own verdict is `status` (an owner may never confirm a concern every option meets: "unresolved").
   */
  metBy: string[] | null;
  /** for a concern with a range: how far each final candidate gets, 0–1 (null = outside what its owner can live with) */
  satisfaction?: Record<string, number | null> | null;
}

export interface MinorityReport {
  community: string;
  label: string;
  version: number;
  stance: StanceLabel;
  statement: string;
  wouldChangeIf: string | null;
  openConcerns: string[];
  event: string;
}

/** What the sandbox measured for one candidate (blue = the side the scenario is about). */
export interface EffectResult {
  board: string;
  fights: number;
  baselineWinRate: number;
  winRate: number;
  /** change in percentage points, with the 95% paired confidence half-width */
  deltaPts: number;
  ciPts: number;
  /** changed parameters the board never exercises: their effect is untested here */
  untested: string[];
}

/** Did the negotiation negotiate? Counted from the event log. */
export interface NegotiationProgress {
  /** new versions of existing candidates written after the round-1 critiques (including those the chair moved to a new label) */
  revisions: number;
  /** of those, revisions of an option that had to stay, which the chair put under a new label */
  moved?: number;
  /** new candidate labels added after the round-1 critiques */
  packages: number;
  /** stance moves toward agreement on a revised candidate (a revision won someone over) */
  improved: number;
  /** stance moves away from agreement on a revised candidate */
  worsened: number;
  counterproposals: number;
  tradeOffers: number;
  /** answers sent back once by the fact-check step, and problems that remained after it */
  factChecks: number;
  factProblemsLeft: number;
}

export interface RecordViews {
  candidates: CandidateView[];
  outcomes: CandidateOutcome[];
  concerns: ConcernView[];
  minorityReports: MinorityReport[];
  weights: Record<string, number>;
  stop: { reason: StopReason; detail: string; rounds: number; unchangedBecause?: string };
  flags: { kind: FlagKind; detail: string; ref?: string; short?: string; problems?: ProblemNote[]; event: string; round?: number; actor?: string }[];
  summary: { text: string; cites: string[] }[];
  progress: NegotiationProgress;
  /** what every community can live with, from the final concerns' limits (null: no concern has a limit) */
  zone?: ZoneResult | null;
}

/** The zone every community can live with and the weighted best point inside it (computed by code, see zone.ts). */
export interface ZoneResult {
  feasible: boolean;
  /** the best point inside the zone (only the parameters it changes), or null when there is no zone */
  best: ParamChange[] | null;
  /** its fit, 0–100 */
  score: number | null;
  /** how far each community's concerns get at the best point, 0–1 (by community id) */
  perCommunity: Record<string, number>;
  /** per parameter, the values every community can live with (the other parameters at the best point) */
  ranges: { param: string; min: number; max: number }[];
  /** concerns whose ranges on one parameter do not overlap (why there is no zone) */
  conflicts: { param: string; a: string; b: string }[];
}

export interface NegotiationRecord {
  schema: 'balancebuddies.negotiation-record/draft-0.2';
  runId: string;
  scenarioId: string;
  startedAt: string;
  finishedAt: string;
  config: {
    client: string;
    model: string;
    drafterModel?: string;
    /** how each client was set up (model, reasoning, providers, parameters left out), when the client says */
    setup?: { advocates: string; drafter: string };
    temperature: number;
    seed: number;
    promptVersion: string;
    protocol: ProtocolConfig;
  };
  setup: NegotiationSetup;
  events: NegEvent[];
  calls: CallLog[];
  usage: { calls: number; inputTokens: number; outputTokens: number; cost: number | null; /** part of outputTokens, when reported */ reasoningTokens?: number };
  views: RecordViews;
}
