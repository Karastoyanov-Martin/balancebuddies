/*
 * The chair: a deterministic state machine that runs one negotiation.
 *
 *   round 0  every representative assesses independently (parallel)
 *            → code merges representatives per community (caucus) → agenda (weight × severity)
 *   round 1  drafter writes candidates → Developer check (code) → every spokesperson critiques
 *   round 2  the compromise round: the drafter must revise or add a package
 *   round n  drafter revises → Developer check → critiques … until a stopping rule fires
 *   close    open concerns become "unresolved" → sandbox measures the final candidates
 *            → rapporteur summary (citations checked by code)
 *
 * Every answer is validated against its JSON schema, then fact-checked (factcheck.ts): an answer
 * with factual problems is sent back once, naming each problem; what is still wrong after that is
 * flagged. Nothing an agent says can change a weight, skip a limit, close another community's
 * concern, drop the best-supported option or end the negotiation.
 */
import { baselineData } from '../data';
import { makeRng } from '../sim/rng';
import type { GameData } from '../sim/types';
import { applyCritiqueFix, applyDrafterFix, critiqueTargets, keepOptions, keepProblems, type MustStay } from './corrections';
import type { EffectHook } from './effects';
import { checkCritique, checkDraft, checkLateConcern, checkStance, checkStanceSlots, checkStatedLimits, isPending, metByLimit, noteOf, restsOnPending, SLIP_KINDS, stanceFacts, statedLimitProblem, type ConcernFact, type CritiqueFacts, type DraftFacts, type Problem } from './factcheck';
import { checkCandidate, compileLimits } from './limits';
import { findZone, fitOf, zoneLines, type ZoneConcern } from './zone';
import type { LlmClient } from './llm';
import { allConditionsHold, concernSatisfaction, hasRange, targetView, describeChanges, describeLimit, limitsToConditions, normaliseChanges, paramValues, STANCE_SCORE, validateParamSpecs } from './params';
import {
  critiqueFixRequest,
  critiqueFixSchema,
  critiqueFixWireSchema,
  critiquePrompt,
  critiqueSchema,
  critiqueWireSchema,
  decodeStanceSlots,
  drafterFixRequest,
  drafterFixSchema,
  drafterPrompt,
  drafterSchema,
  LABELS,
  MET_BY_EVERY,
  PROMPT_VERSION,
  rapporteurPrompt,
  rapporteurSchema,
  round0Prompt,
  round0Schema,
  type AgreementEntry,
  type CandidateBrief,
  type CritiqueContext,
  type CritiqueFix,
  type CritiqueOutput,
  type DrafterCandidateOut,
  type DrafterContext,
  type DrafterFix,
  type DrafterOutput,
  type NewConcernOut,
  type ParamView,
  type RapporteurContext,
  type RapporteurOutput,
  type RoleContext,
  type Round0Context,
  type Round0Output,
} from './roles';
import { buildAgenda, checkConcession, decideStop, mergeAssessments, normaliseWeights, outcomeFor, stanceDelta, type RepAssessment } from './rules';
import { parseJsonLoose, validateJson, type JsonSchema } from './schema';
import type {
  CallLog,
  CandidateOutcome,
  CommunityStance,
  ConcernSpec,
  ConcernStatus,
  DraftResponse,
  EventOf,
  EventType,
  EvidenceItem,
  FlagKind,
  NegEvent,
  NegotiationRecord,
  NegotiationSetup,
  ParamChange,
  ProblemNote,
  Severity,
  StanceCondition,
  StanceLabel,
  StopReason,
} from './types';
import { deriveViews } from './views';

export interface RunOptions {
  client: LlmClient;
  /** a separate (usually stronger) model for the drafter; default: `client` */
  drafterClient?: LlmClient;
  /** measures each final candidate before the summary (e.g. sandboxEffects); none = no measurement */
  effects?: EffectHook;
  /** game data the parameters refer to (default: baseline patch 18.5) */
  data?: GameData;
  runId?: string;
  now?: () => Date;
  /** called for every event as it is recorded (live progress) */
  onEvent?: (e: NegEvent) => void;
  /** called for every model call as it is logged (live progress: the agents' answers and thought process) */
  onCall?: (c: CallLog) => void;
  /** parallel advocate calls (default 6) */
  concurrency?: number;
}

interface ConcernState {
  spec: ConcernSpec;
  community: string;
  severity: Severity;
  status: ConcernStatus;
  event: string | null;
}

interface VersionState {
  version: number;
  round: number;
  event: string;
  changes: ParamChange[];
  addresses: string[];
  leavesOpen: string[];
  rationale: string;
  responses: DraftResponse[];
  hard: string[];
  soft: string[];
}

interface CandState {
  label: string;
  versions: VersionState[];
  status: 'live' | 'withdrawn' | 'rejected';
}

interface StanceState {
  stance: StanceLabel;
  version: number;
  round: number;
  event: string;
  citedConcerns: string[];
  why: string;
  wouldChangeIf: string | null;
  conditions: StanceCondition[];
}

/** what a semantic check returns: errors make the answer invalid; problems send it back once (fact check) */
interface Verdict {
  errors: string[];
  problems?: Problem[];
  /** the problems call for a whole new answer (the compromise nudge), not corrections to named items */
  redo?: boolean;
}

/**
 * How a role's answer is corrected after a fact check: the agent sees its previous answer and the list and returns
 * fixes for the named items only; `apply` merges them into the first answer, so nothing unnamed can change.
 */
interface Fixer<T> {
  /** what the correction is checked against */
  schema: JsonSchema;
  /** what the model is asked for, if it differs (e.g. one slot per candidate named) */
  wireSchema?: (problems: Problem[]) => JsonSchema;
  /** turns the model's form into the checked one */
  decode?: (json: unknown) => unknown;
  schemaName: string;
  request: (prev: T, problems: Problem[]) => string;
  apply: (prev: T, fix: unknown, problems: Problem[]) => T;
}

/** a correction is not a new idea: sample it cold (dropped by the client where a model has no temperature) */
const CORRECTION_TEMPERATURE = 0.2;

const describeClient = (c: LlmClient): string => (c as LlmClient & { describe?: () => string }).describe?.() ?? c.model;

async function mapLimit<T, R>(items: T[], limit: number, fn: (t: T, i: number) => Promise<R>): Promise<R[]> {
  const out = new Array<R>(items.length);
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i], i);
    }
  };
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, worker));
  return out;
}

const sameChanges = (a: ParamChange[], b: ParamChange[]) =>
  a.length === b.length && a.every((x) => b.some((y) => y.param === x.param && Math.abs(y.changePct - x.changePct) < 1e-9));

function shuffled<T>(xs: T[], rng: () => number): T[] {
  const a = [...xs];
  for (let i = a.length - 1; i > 0; i--) {
    const j = Math.floor(rng() * (i + 1));
    [a[i], a[j]] = [a[j], a[i]];
  }
  return a;
}


export async function runNegotiation(setup: NegotiationSetup, opts: RunOptions): Promise<NegotiationRecord> {
  const data = opts.data ?? baselineData();
  const now = opts.now ?? (() => new Date());
  const startedAt = now().toISOString();
  const proto = setup.protocol;
  const client = opts.client;
  const drafterClient = opts.drafterClient ?? client;
  const concurrency = opts.concurrency ?? 6;
  const rng = makeRng(proto.seed);
  const invalidParams = validateParamSpecs(data, setup.params);
  if (invalidParams.length) throw new Error(`Invalid parameter list: ${invalidParams.join('; ')}`);

  // ───────────── record ─────────────
  const events: NegEvent[] = [];
  const calls: CallLog[] = [];
  const usage: NegotiationRecord['usage'] = { calls: 0, inputTokens: 0, outputTokens: 0, cost: null };
  const add = <T extends EventType>(type: T, round: number, actor: string, d: EventOf<T>['data']): EventOf<T> => {
    const seq = events.length + 1;
    const ev = { id: `e${seq}`, seq, round, actor, type, data: d } as EventOf<T>;
    events.push(ev);
    opts.onEvent?.(ev);
    return ev;
  };
  const flag = (round: number, actor: string, kind: FlagKind, detail: string, ref?: string, short?: string, problems?: ProblemNote[]) =>
    add('flag', round, actor, { kind, detail, ...(ref ? { ref } : {}), ...(short && short !== detail ? { short } : {}), ...(problems?.length ? { problems } : {}) });

  // ───────────── fixed inputs ─────────────
  const weights = normaliseWeights(setup.communities);
  const limits = compileLimits(setup.limits, data);
  const comById = new Map(setup.communities.map((c) => [c.id, c]));
  const evidenceById = new Map(setup.evidence.map((e) => [e.id, e]));
  const allEvidence = new Set(evidenceById.keys());
  const paramIds = new Set(setup.params.map((p) => p.id));
  const paramViews: ParamView[] = setup.params.map((p) => ({ id: p.id, label: p.label, current: paramValues(data, p).join(' / '), description: p.description, reach: p.reach }));
  const priorities = [...setup.priorities].sort((a, b) => a.rank - b.rank).map((p) => ({ rank: p.rank, text: p.text }));
  const advocateLimits = proto.limitsUpFront ? setup.limits : null;
  const lockedParams = setup.params.filter((p) => (p.kind === 'unit' ? limits.hard.lockedUnits : limits.hard.lockedTraits).includes(p.target)).map((p) => p.id);
  const describe = (ch: ParamChange[]) => describeChanges(ch, setup.params);
  const limitText = (k: ConcernSpec) => describeLimit(k.acceptIf, setup.params);
  // the zone every community can live with, searched where the limits allow (a hint for the drafter, never a decision)
  const allowedValues = new Map<string, number[]>();
  const allowed = (param: string) => {
    let v = allowedValues.get(param);
    if (!v) {
      v = Array.from({ length: 41 }, (_, i) => -10 + i * 0.5).filter((x) => {
        const r = checkCandidate(data, setup.params, x ? [{ param, changePct: x }] : [], limits);
        return !r.hard.length && !r.soft.length;
      });
      allowedValues.set(param, v.length ? v : [0]);
    }
    return allowedValues.get(param)!;
  };
  const zoneConcerns = (): ZoneConcern[] =>
    [...concerns.values()].filter((k) => k.status !== 'withdrawn' && k.spec.acceptIf?.length).map((k) => ({ id: k.spec.id, community: k.community, severity: k.severity, acceptIf: k.spec.acceptIf! }));
  const zoneHint = (): DrafterContext['zone'] => {
    const zc = zoneConcerns();
    const z = findZone(zc, weights, { allowed });
    if (!z) return null;
    const lines = zoneLines(z, {
      name: (c) => comById.get(c)?.name ?? c,
      concern: (id) => zc.find((k) => k.id === id),
      label: (p) => setup.params.find((x) => x.id === p)?.label ?? p,
      describe,
    });
    return { lines, best: z.best };
  };

  // ───────────── mutable state ─────────────
  const concerns = new Map<string, ConcernState>();
  for (const c of setup.communities) for (const k of c.concerns) concerns.set(k.id, { spec: k, community: c.id, severity: k.severity, status: 'open', event: null });
  const factOf = (k: ConcernState): ConcernFact => ({ ...k.spec, severity: k.severity });
  const seen = new Map<string, Set<string>>(setup.communities.map((c) => [c.id, new Set(c.evidence)]));
  const publicEvidence = new Set<string>(); // evidence cited in the open — visible to everyone from the next round (see showOthers)
  const candidates = new Map<string, CandState>();
  const stances = new Map<string, StanceState>(); // `${community}|${label}` → latest
  const versionStances = new Map<string, Map<string, StanceLabel>>(); // `${label}|${version}` → community → latest stance on that version
  const agreements = new Map<string, { round: number; label: string; version: number; stance: 'accept' | 'endorse' }[]>(); // per community
  const concessions = new Map<string, string>(); // stance event id → community (valid concessions)
  const ideas: DrafterContext['ideas'] = [];
  type Counter = { community: string; candidate: string | null; changes: ParamChange[]; why: string };
  type Trade = { community: string; give: string[]; get: string[]; note: string };
  let counter: Counter[] = []; // from the latest critiques, for the next draft
  let trades: Trade[] = [];
  let shownCounter: Counter[] = []; // what the last draft was given (shown to other advocates only with showOthers)
  let rejectedLast: DrafterContext['rejected'] = [];
  let protectedOpt: { label: string; version: number; why: string } | null = null;
  let revisionReport: string[] = [];
  let chairNotes: string[] = []; // what the chair did with the last draft (kept options, moved revisions), for the next one
  const movedFrom = new Map<string, { label: string; version: number }>(); // label → the option its first version revised
  const minorityNotes = new Map<string, string | null>();
  let newConcernCount = 0;
  let providerErrors = 0; // consecutive 4xx answers from the provider
  const tokens = () => usage.inputTokens + usage.outputTokens;

  const liveVersion = (c: CandState) => [...c.versions].reverse().find((v) => v.hard.length === 0);
  const live = () => [...candidates.values()].filter((c) => c.status === 'live' && liveVersion(c));

  async function callRole<T>(
    role: RoleContext['role'],
    agent: string | null,
    round: number,
    ctx: RoleContext,
    prompt: { system: string; user: string },
    schema: JsonSchema,
    schemaName: string,
    semantic: (out: T, attempt: number) => Verdict,
    fixer?: Fixer<T>,
    /** the form the model is asked for, when it differs from the checked one (stance slots) */
    wire?: { schema: JsonSchema; decode: (json: unknown) => unknown },
    /** 'redo': this call already asks for a whole new answer (the compromise push after a correction) */
    startKind: 'answer' | 'redo' = 'answer',
  ): Promise<T | null> {
    const who = `${role}${agent && agent !== role ? ` (${agent})` : ''}`;
    const llm = role === 'drafter' ? drafterClient : client;
    let user = prompt.user;
    let kind: 'answer' | 'correction' | 'redo' = startKind;
    // the answer a correction applies to, and what the fact check found in it
    let first: T | null = null;
    let firstProblems: Problem[] = [];
    // the first answer, kept while the compromise nudge asks for a whole new one (it stands if the new one is unusable)
    let redoFallback: T | null = null;
    for (let attempt = 1; attempt <= 2; attempt++) {
      const correcting = kind === 'correction' && !!fixer && first !== null;
      // what the answer is checked against, and what the model is asked for
      const useSchema = correcting ? fixer!.schema : schema;
      const sendSchema = correcting ? (fixer!.wireSchema?.(firstProblems) ?? useSchema) : (wire?.schema ?? schema);
      const decode = correcting ? fixer!.decode : wire?.decode;
      const t0 = Date.now();
      let text: string | null = null;
      let u: CallLog['usage'] = { input: 0, output: 0, cost: null };
      let reasoning: string | null = null;
      let error: string | null = null;
      let problems: Problem[] = [];
      let redo = false;
      let parsed: T | null = null;
      try {
        const res = await llm.complete({
          role,
          agent,
          system: prompt.system,
          user,
          schemaName: correcting ? fixer!.schemaName : schemaName,
          schema: sendSchema,
          temperature: correcting ? Math.min(proto.temperature, CORRECTION_TEMPERATURE) : proto.temperature,
          maxTokens: proto.maxTokensPerCall,
          context: ctx,
        });
        text = res.text;
        u = res.usage;
        reasoning = res.reasoning ?? null;
        if (res.truncated)
          error =
            (res.usage.reasoning ?? 0) > res.usage.output * 0.8
              ? 'the answer was cut off: thinking used up the token budget; reason briefly and answer directly'
              : 'the answer was cut off at the token limit; keep every text field to one short sentence';
        else {
          const raw = parseJsonLoose(res.text);
          const json = decode ? decode(raw) : raw;
          const errs = validateJson(json, useSchema, '$', { relaxIds: true }); // unknown IDs are fact-checked below, not fatal
          if (errs.length) error = errs.slice(0, 8).join('; ');
          else if (correcting) {
            // only the named items change; then the merged answer must still be a valid answer
            const merged = fixer!.apply(first!, json, firstProblems);
            const v = semantic(merged, attempt);
            if (v.errors.length) error = `the correction left the answer invalid: ${v.errors.slice(0, 8).join('; ')}`;
            else parsed = merged;
          } else {
            const v = semantic(json as T, attempt);
            if (v.errors.length) error = v.errors.slice(0, 8).join('; ');
            else if (attempt === 1 && v.problems?.length) {
              problems = v.problems;
              redo = !!v.redo;
              first = json as T;
            } else parsed = json as T;
          }
        }
      } catch (e) {
        error = (e as Error).message;
      }
      calls.push({
        role,
        agent,
        round,
        attempt,
        kind,
        system: prompt.system,
        user,
        response: text,
        ok: parsed !== null,
        error: error ?? (problems.length ? `fact check: ${problems.map((p) => p.message).join(' | ')}` : null),
        usage: u,
        ...(reasoning ? { reasoning } : {}),
        ms: Date.now() - t0,
      });
      opts.onCall?.(calls[calls.length - 1]);
      usage.calls++;
      usage.inputTokens += u.input;
      usage.outputTokens += u.output;
      if (u.reasoning) usage.reasoningTokens = (usage.reasoningTokens ?? 0) + u.reasoning;
      if (u.cost != null) usage.cost = (usage.cost ?? 0) + u.cost;
      if (parsed) {
        providerErrors = 0;
        return parsed;
      }
      if (problems.length) {
        providerErrors = 0;
        const asCorrection = !!fixer && !redo;
        // the record keeps every message in full; the terminal gets one short line per problem
        const note = (kind: 'retry' | 'fact_check', ps: Problem[]) => {
          if (!ps.length) return;
          const head = `${who}: ${ps.length} problem(s) sent back for ${asCorrection ? 'correction' : 'a new answer'} — `;
          const shortList = ps.slice(0, 3).map((p) => p.short ?? p.message).join(' | ') + (ps.length > 3 ? ` | +${ps.length - 3} more` : '');
          flag(round, agent ?? role, kind, head + ps.map((p) => p.message).join(' | '), undefined, head + shortList, ps.map(noteOf));
        };
        // a slip in the answer's shape counts as a retry, so the fact-check numbers stay about facts
        note('retry', problems.filter((p) => SLIP_KINDS.has(p.kind)));
        note('fact_check', problems.filter((p) => !SLIP_KINDS.has(p.kind)));
        if (asCorrection) {
          kind = 'correction';
          firstProblems = problems;
          user = `${prompt.user}\n\n${fixer!.request(first!, problems)}`;
        } else {
          kind = 'redo';
          redoFallback = first;
          first = null;
          user = `${prompt.user}\n\nFACT CHECK — the chair found these problems in your answer. Fix them and answer again with the complete JSON:\n${problems
            .slice(0, 12)
            .map((p) => `- ${p.message}`)
            .join('\n')}`;
        }
        continue;
      }
      if (correcting) {
        // an unusable correction does not cost the first answer: it stands, and what is wrong in it is flagged
        flag(round, agent ?? role, 'invalid_output', `${who}: the correction could not be used (${error}); the first answer stands`);
        return first;
      }
      if (kind === 'redo' && redoFallback) {
        // the nudge asked for something new and got nothing usable: the first answer was valid, so it stands
        flag(round, agent ?? role, 'retry', `${who}: the new answer the compromise round asked for could not be used (${error}); the first answer stands`);
        return redoFallback;
      }
      const http = error?.match(/^HTTP (\d{3})/)?.[1];
      if (http && /^40[123]$/.test(http)) throw new Error(`The LLM provider refused the request (${error!.slice(0, 200)}). Check the API key and credits.`);
      if (http && http.startsWith('4')) {
        // the request itself is wrong for this provider/model: retrying the same body will not help
        flag(round, agent ?? role, 'llm_error', `${who}: ${error}`);
        if (++providerErrors >= 3)
          throw new Error(
            /no endpoints found/i.test(error!)
              ? `OpenRouter found no provider for ${llm.model} that accepts every parameter sent (${error!.slice(0, 200)}). Try --structured json_object, another --provider, or a different --reasoning setting.`
              : `The provider rejected ${providerErrors} requests in a row (${error!.slice(0, 200)}). If this model does not support strict JSON schemas, try --structured json_object.`,
          );
        return null;
      }
      flag(round, agent ?? role, attempt === 1 ? 'retry' : 'invalid_output', `${who}: ${error}`);
      // feed validation problems back; a transport error (timeout, 5xx after retries) is just re-sent
      if (text !== null) user = `${prompt.user}\n\nYOUR PREVIOUS ANSWER WAS INVALID: ${error}\nReturn corrected JSON only.`;
    }
    return null;
  }

  function registerConcern(round: number, community: string, agent: string, nc: NewConcernOut): string {
    const acceptIf = limitsToConditions(nc.limits, paramIds);
    const spec: ConcernSpec = {
      id: `N${++newConcernCount}`,
      text: nc.text,
      severity: nc.severity,
      kind: nc.kind,
      evidence: nc.evidence.filter((e) => evidenceById.has(e)),
      ...(acceptIf.length ? { acceptIf } : {}),
      raisedRound: round,
    };
    const ev = add('concern_raised', round, agent, { community, agent, concern: spec });
    concerns.set(spec.id, { spec, community, severity: spec.severity, status: 'open', event: ev.id });
    return spec.id;
  }

  const isOpen = (s: ConcernStatus) => s === 'open' || s === 'addressed';
  // accepted concerns stay on the agenda so the drafter keeps them met (their owner re-opens them if a revision undoes that)
  const agenda = () =>
    buildAgenda(
      [...concerns.values()].filter((k) => isOpen(k.status) || k.status === 'accepted').map((k) => ({ concern: k.spec, community: k.community, severity: k.severity })),
      weights,
    );
  const statedConditions = (community: string) => [
    ...new Set(
      live().flatMap((c) => {
        const s = stances.get(`${community}|${c.label}`);
        return s ? s.conditions.map((x) => x.text) : [];
      }),
    ),
  ];

  // ───────────── round 0: independent assessments ─────────────
  const reps = setup.communities.flatMap((c) => c.representatives.map((r) => ({ c, r })));
  const r0 = await mapLimit(reps, concurrency, async ({ c, r }) => {
    const own = new Set(c.concerns.map((k) => k.id));
    const vis = new Set(c.evidence);
    const ctx: Round0Context = {
      role: 'round0',
      issue: setup.issue,
      params: paramViews,
      priorities,
      limits: advocateLimits,
      community: { id: c.id, name: c.name, description: c.description },
      representative: { id: r.id, name: r.name, focus: r.focus },
      concerns: c.concerns.map((k) => ({ ...k, limitText: limitText(k) })),
      evidence: c.evidence.map((id) => evidenceById.get(id)).filter((e): e is EvidenceItem => !!e),
      limitStyle: proto.limitStyle,
      mockIdea: c.mockIdea,
    };
    // a limit stated for a concern in plain words must point the way the community wants: sent back once if not
    const out = await callRole<Round0Output>('round0', r.id, 0, ctx, round0Prompt(ctx), round0Schema(ctx), 'round0_assessment', (o) => ({
      errors: [],
      problems: checkStatedLimits(o.concerns.filter((k) => !c.concerns.find((x) => x.id === k.concern)?.acceptIf?.length)),
    }));
    return { c, r, out, own, vis };
  });
  const assessments = new Map<string, RepAssessment[]>();
  for (const { c, r, out: raw, own, vis } of r0) {
    if (!raw) {
      flag(0, r.id, 'llm_error', `no round-0 assessment from ${r.name}; the brief's severities are used`);
      continue;
    }
    // drop what the representative may not cite or change, and record that it tried
    const bad = [
      ...raw.concerns.filter((k) => !own.has(k.concern)).map((k) => k.concern),
      ...raw.concerns.flatMap((k) => k.evidence).filter((e) => !vis.has(e)),
      ...(raw.idea?.serves ?? []).filter((id) => !own.has(id)),
      ...raw.newConcerns.flatMap((n) => n.evidence).filter((e) => !vis.has(e)),
    ];
    if (bad.length) flag(0, r.id, 'bad_reference', `${r.name} cited IDs it does not have: ${[...new Set(bad)].join(', ')}`);
    const outside = [
      ...(raw.idea?.changes ?? []).map((ch) => ch.param),
      ...raw.newConcerns.flatMap((n) => n.limits.map((l) => l.param)),
      ...raw.concerns.flatMap((k) => (k.limits ?? []).map((l) => l.param)),
    ].filter((p) => !paramIds.has(p));
    if (outside.length) flag(0, r.id, 'out_of_scope_param', `${r.name} named ${[...new Set(outside)].join(', ')}, which is not on the parameter list`);
    const out: Round0Output = {
      ...raw,
      concerns: raw.concerns.filter((k) => own.has(k.concern)).map((k) => ({ ...k, evidence: k.evidence.filter((e) => vis.has(e)) })),
      newConcerns: raw.newConcerns.slice(0, 2).map((n) => ({ ...n, evidence: n.evidence.filter((e) => vis.has(e)) })),
      idea: raw.idea ? { ...raw.idea, changes: raw.idea.changes.filter((ch) => paramIds.has(ch.param)), serves: raw.idea.serves.filter((id) => own.has(id)) } : null,
    };
    add('assessment', 0, r.id, {
      agent: r.id,
      community: c.id,
      concerns: out.concerns.map((k) => ({ concern: k.concern, severity: k.severity, why: k.why, evidence: k.evidence })),
      summary: out.summary,
    });
    // a concern that came in plain words takes the limit its community's agent states (the first one that holds)
    for (const k of out.concerns) {
      const st = concerns.get(k.concern);
      if (!st || st.spec.acceptIf?.length || !k.limits?.length) continue;
      // what still points the wrong way after the fact check is left out: the concern keeps no number there
      const wrong = k.limits.filter((l) => statedLimitProblem(l));
      if (wrong.length) flag(0, r.id, 'invalid_output', `${r.name}: ${k.concern}'s limit still points against the direction it states (${wrong.map((l) => `${l.param} ${l.direction}`).join(', ')}); that part is left out`);
      const acceptIf = limitsToConditions(k.limits.filter((l) => !statedLimitProblem(l)), paramIds);
      if (!acceptIf.length) continue;
      st.spec = { ...st.spec, acceptIf };
      add('concern_limit', 0, r.id, { concern: k.concern, community: c.id, agent: r.id, acceptIf });
    }
    assessments.set(c.id, [...(assessments.get(c.id) ?? []), { agent: r.id, concerns: out.concerns }]);
    for (const nc of out.newConcerns) registerConcern(0, c.id, r.id, nc);
    if (out.idea) {
      const changes = normaliseChanges(out.idea.changes);
      add('idea', 0, r.id, { agent: r.id, community: c.id, label: out.idea.label, changes, rationale: out.idea.rationale, serves: out.idea.serves });
      if (changes.length) ideas.push({ changes, changesText: describe(changes), rationale: out.idea.rationale, serves: out.idea.serves });
    }
  }

  // ───────────── caucus + agenda (code) ─────────────
  for (const c of setup.communities) {
    const pos = mergeAssessments(c, assessments.get(c.id) ?? []);
    for (const [id, sev] of Object.entries(pos.severities)) {
      const k = concerns.get(id);
      if (k && k.community === c.id) k.severity = sev;
    }
    minorityNotes.set(c.id, pos.minorityNote);
    add('caucus', 0, 'chair', { community: c.id, severities: pos.severities, minorityNote: pos.minorityNote });
  }
  add('agenda', 0, 'chair', { order: agenda().map((a) => ({ concern: a.concern.id, community: a.community, severity: a.severity })) });

  /** communities that accept `cand` and accept none of the other live candidates (judged on their current versions) */
  function onlyAcceptedBy(cand: CandState): string[] {
    const accepts = (com: string, c: CandState) => {
      const st = stances.get(`${com}|${c.label}`);
      const v = liveVersion(c);
      if (!st || !v || st.version !== v.version) return null; // not judged yet
      return st.stance === 'accept' || st.stance === 'endorse';
    };
    const others = live().filter((c) => c.label !== cand.label);
    return setup.communities.map((com) => com.id).filter((id) => accepts(id, cand) === true && others.every((o) => accepts(id, o) === false));
  }

  // options that are the only one some community accepts (by its stance on their current version): they stay (rule 5)
  const soleAccepted = (protectedLabel: string | null): MustStay[] => {
    const byLabel = new Map<string, string[]>();
    for (const com of setup.communities) {
      const ok = live().filter((c) => {
        const s = stances.get(`${com.id}|${c.label}`);
        return !!s && s.version === liveVersion(c)!.version && (s.stance === 'accept' || s.stance === 'endorse');
      });
      if (ok.length === 1) byLabel.set(ok[0].label, [...(byLabel.get(ok[0].label) ?? []), com.name]);
    }
    return [...byLabel]
      .filter(([label]) => label !== protectedLabel)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([label, communities]) => {
        const v = liveVersion(candidates.get(label)!)!;
        return { label, version: v.version, changes: v.changes, why: `the only option ${communities.join(' and ')} ${communities.length > 1 ? 'accept' : 'accepts'}`, protected: false };
      });
  };
  const currentOutcomes = (): CandidateOutcome[] =>
    live().map((c) => {
      const v = liveVersion(c)!;
      const st: Record<string, CommunityStance | null> = {};
      for (const com of setup.communities) {
        const s = stances.get(`${com.id}|${c.label}`);
        st[com.id] = s && s.version === v.version ? { stance: s.stance, score: STANCE_SCORE[s.stance], why: s.why, wouldChangeIf: s.wouldChangeIf, conditions: s.conditions, event: s.event } : null;
      }
      const o = outcomeFor({ label: c.label, version: v.version, changes: v.changes, hard: v.hard, soft: v.soft, stances: st, weights, maxOpposing: proto.maxOpposingForViable });
      // no stake counts towards an agreement only when the option leaves none of that community's concerns unmet
      o.noStakeOpen = o.noStake.filter((cid) =>
        [...concerns.values()].some((k) => k.community === cid && k.status !== 'withdrawn' && !(k.spec.acceptIf?.length ? allConditionsHold(v.changes, k.spec.acceptIf) : k.status === 'accepted')),
      );
      // how well it fits the stated limits (only inside the zone): when several options are agreed, the best fit is named
      const zc = zoneConcerns();
      if (zc.length) {
        const f = fitOf(o.changes, zc, weights);
        o.fit = f.acceptable && f.score != null ? f.score : null;
        o.fitsAll = f.acceptable;
      }
      return o;
    });

  /** the option with the fewest objections (by weight) among those every community has judged */
  function bestSupported(): { label: string; version: number; why: string } | null {
    const judged = currentOutcomes().filter((o) => !o.missing.length && !o.hard.length);
    if (!judged.length) return null;
    const accepting = (o: CandidateOutcome) => o.accepting.reduce((s, c) => s + (weights[c] ?? 0), 0);
    judged.sort((a, b) => a.overrideCost - b.overrideCost || a.conditionalWeight - b.conditionalWeight || accepting(b) - accepting(a) || a.label.localeCompare(b.label));
    const o = judged[0];
    const pct = (x: number) => `${Math.round(x * 100)}%`;
    return { label: o.label, version: o.version, why: `fewest objections so far (override cost ${pct(o.overrideCost)}, accepted by ${o.accepting.length} of ${setup.communities.length} communities)` };
  }

  /** code-computed feedback for the drafter: how each candidate written in `round` changed the communities' stances */
  function reportRevisions(round: number): string[] {
    const name = (id: string) => comById.get(id)!.name;
    const out: string[] = [];
    const compare = (cur: Map<string, StanceLabel>, prev: Map<string, StanceLabel>) => {
      const better: string[] = [];
      const worse: string[] = [];
      for (const [id, s] of cur) {
        const p = prev.get(id);
        if (!p) continue;
        const d = stanceDelta(p, s);
        if (d === 'up') better.push(`${name(id)} (${p} → ${s})`);
        else if (d === 'down') worse.push(`${name(id)} (${p} → ${s})`);
      }
      return `better for ${better.join(', ') || 'no community'}; worse for ${worse.join(', ') || 'no community'}`;
    };
    for (const c of live()) {
      const v = liveVersion(c)!;
      if (v.round !== round) continue;
      const cur = versionStances.get(`${c.label}|${v.version}`) ?? new Map();
      const prevV = [...c.versions].reverse().find((x) => x.version < v.version && x.hard.length === 0);
      // a revision the chair put under a new label is measured against the option it revised
      const from = movedFrom.get(c.label);
      if (!prevV && from && v.version === 1) {
        out.push(`${c.label} v1 (your revision of ${from.label} v${from.version}, which the chair kept as it was): ${compare(cur, versionStances.get(`${from.label}|${from.version}`) ?? new Map())}`);
        continue;
      }
      if (!prevV) {
        const by = (pred: (s: StanceLabel) => boolean) => [...cur].filter(([, s]) => pred(s)).map(([id]) => name(id));
        const acc = by((s) => s === 'accept' || s === 'endorse');
        const opp = by((s) => s === 'oppose' || s === 'block');
        out.push(`${c.label} v${v.version} (new): accepted by ${acc.join(', ') || 'no community'}; opposed by ${opp.join(', ') || 'no community'}`);
        continue;
      }
      out.push(`${c.label} v${v.version} (vs v${prevV.version}): ${compare(cur, versionStances.get(`${c.label}|${prevV.version}`) ?? new Map())}`);
    }
    return out;
  }

  // ───────────── drafter ─────────────
  /**
   * Returns the number of new candidate versions (and the drafter's reason when it changed nothing), or null when
   * the drafter gave no valid answer. `mustRevise`: the compromise round — an all-unchanged answer is sent back once.
   */
  async function draft(round: number, deadlock: boolean, mustRevise = false): Promise<{ newVersions: number; unchangedBecause: string | null } | null> {
    // the reason the first answer gave for changing nothing, in case the compromise nudge's answer gives none
    let firstUnchangedBecause: string | null = null;
    const ag = agenda();
    const agendaIds = new Set(ag.map((a) => a.concern.id));
    const openIds = new Set(ag.filter((a) => isOpen(concerns.get(a.concern.id)!.status)).map((a) => a.concern.id));
    const prot = protectedOpt && candidates.get(protectedOpt.label)?.status === 'live' ? protectedOpt : null;
    const protVersion = prot ? liveVersion(candidates.get(prot.label)!)! : null;
    // options that have to stay on the table as they are: the protected one, then the only option some community accepts.
    // The chair keeps them itself; a revision of one goes under a new label (keepOptions)
    const cap = proto.maxLiveCandidates + (prot ? 1 : 0);
    const must: MustStay[] = [
      ...(prot && protVersion ? [{ label: prot.label, version: protVersion.version, changes: protVersion.changes, why: 'the protected option (the best-supported so far)', protected: true }] : []),
      ...soleAccepted(prot?.label ?? null),
    ];
    const keepOpts = {
      cap,
      used: [...candidates.keys()],
      labels: LABELS,
      latest: new Map(live().map((c) => [c.label, liveVersion(c)!.changes])),
      restore: (m: MustStay): DrafterCandidateOut => {
        const v = liveVersion(candidates.get(m.label)!)!;
        return { label: m.label, basedOn: m.label, changes: v.changes, rationale: v.rationale, responses: v.responses, softLimitNote: null, expectedEffect: '', effectEvidence: [] };
      },
    };
    const ctx: DrafterContext = {
      role: 'drafter',
      round,
      issue: setup.issue,
      params: paramViews,
      priorities,
      limits: setup.limits,
      agenda: ag.map((a) => {
        const k = concerns.get(a.concern.id)!;
        return {
          id: a.concern.id,
          community: comById.get(a.community)!.name,
          severity: a.severity,
          text: a.concern.text,
          status: k.status,
          // a range shows only its target: how far a community can bend is for its advocate to say
          limitText: hasRange(a.concern.acceptIf)
            ? `${describeLimit(targetView(a.concern.acceptIf), setup.params)} This is what fully satisfies it; how far its community can bend is for its advocate to say.`
            : limitText(a.concern),
          // a concern's limit is authoritative; communities' own restatements only for concerns without one
          statedConditions: a.concern.acceptIf?.length ? [] : statedConditions(a.community),
          acceptIf: targetView(a.concern.acceptIf),
        };
      }),
      candidates: live().map((c) => {
        const v = liveVersion(c)!;
        return {
          label: c.label,
          version: v.version,
          changes: v.changes,
          changesText: describe(v.changes),
          rationale: v.rationale,
          softFlags: v.soft,
          stances: setup.communities.flatMap((com) => {
            const s = stances.get(`${com.id}|${c.label}`);
            return s && s.version === v.version ? [{ community: com.name, stance: s.stance, why: s.why, wouldChangeIf: s.wouldChangeIf, conditions: s.conditions }] : [];
          }),
        };
      }),
      rejected: rejectedLast,
      ideas: round === 1 ? ideas : [],
      counterproposals: counter.map((x) => ({ community: comById.get(x.community)!.name, candidate: x.candidate, changes: x.changes, changesText: describe(x.changes), why: x.why })),
      tradeOffers: trades.map((t) => ({
        community: comById.get(t.community)!.name,
        give: t.give.map((id) => ({ id, text: concerns.get(id)?.spec.text ?? id })),
        get: t.get.map((id) => ({ id, text: concerns.get(id)?.spec.text ?? id })),
        note: t.note,
      })),
      mustRevise,
      protectedOption: prot && protVersion ? { label: prot.label, version: protVersion.version, changes: protVersion.changes, changesText: describe(protVersion.changes), why: prot.why } : null,
      revisionReport,
      chairNotes,
      evidence: setup.evidence,
      startingProposal: round === 1 && setup.startingProposal ? { ...setup.startingProposal, changesText: describe(setup.startingProposal.changes) } : null,
      maxLive: proto.maxLiveCandidates,
      deadlock,
      // from round 2 on: the communities state their positions first; the chair's arithmetic comes after their critiques
      zone: round >= 2 ? zoneHint() : null,
      mockLockedParams: lockedParams,
      mockMaxPct: limits.hard.maxPctChange,
    };
    const facts: DraftFacts = {
      params: setup.params,
      maxLive: proto.maxLiveCandidates,
      // the drafter's statuses are checked against what it was shown: a range's target, not what its community can live with
      concerns: new Map(
        ag.map((a) => {
          const k = factOf(concerns.get(a.concern.id)!);
          return [a.concern.id, hasRange(k.acceptIf) ? { ...k, acceptIf: targetView(k.acceptIf) } : k];
        }),
      ),
      history: new Map([...candidates.values()].map((c) => [c.label, c.versions.map((v) => v.changes)])),
      cap,
      evidence: allEvidence,
    };
    const unchanged = (o: DrafterOutput) =>
      o.candidates.every((c) => {
        const cur = candidates.get(c.label);
        return !!cur && sameChanges(cur.versions[cur.versions.length - 1].changes, normaliseChanges(c.changes));
      });
    // whether an answer, once the chair has kept what has to stay and merged duplicates, would change any option
    const changesSomething = (o: DrafterOutput) => {
      const seenChanges: ParamChange[][] = [];
      return keepOptions(o.candidates, must, keepOpts).candidates.some((oc) => {
        const ch = normaliseChanges(oc.changes);
        if (seenChanges.some((k) => sameChanges(k, ch))) return false;
        seenChanges.push(ch);
        const ex = candidates.get(oc.label);
        const prev = ex?.versions[ex.versions.length - 1];
        return !(prev && sameChanges(prev.changes, ch));
      });
    };
    const PUSH =
      'this is the compromise round and every candidate came back unchanged: revise at least one candidate, or add a package, that tries to win a community that opposes, blocks or sets conditions — use their counterproposals and trade offers, another parameter or breakpoint, or a split';
    let pushed = false;
    const semantic = (o: DrafterOutput, attempt: number) => {
      const errors: string[] = [];
      if (!o.candidates.length) errors.push('return at least one candidate');
      const labels = o.candidates.map((c) => c.label);
      if (new Set(labels).size !== labels.length) errors.push('candidate labels must be unique');
      for (const c of o.candidates) {
        for (const ch of c.changes) if (!paramIds.has(ch.param)) errors.push(`parameter ${ch.param} is not allowed`);
        if (!normaliseChanges(c.changes).length) errors.push(`candidate ${c.label} changes nothing (changing nothing is the baseline every stance is measured against)`);
      }
      if (errors.length || attempt > 1) return { errors };
      const problems = checkDraft(o, facts);
      // the chair keeps the options that have to stay; only when the table is full does the drafter decide what makes room
      problems.push(...keepProblems(keepOptions(o.candidates, must, keepOpts), must, cap, setup.params));
      // the compromise nudge asks for new content, so it gets a whole new answer; facts alone get corrections
      const nudge = mustRevise && !pushed && o.candidates.length > 0 && unchanged(o);
      if (nudge) {
        pushed = true;
        firstUnchangedBecause = o.unchangedBecause?.trim() || null;
        problems.unshift({ kind: 'fact_check', message: PUSH, short: 'compromise round: every candidate came back unchanged' });
      }
      return { errors, problems, redo: nudge };
    };
    const fixer: Fixer<DrafterOutput> = {
      schema: drafterFixSchema(ctx),
      schemaName: 'drafter_corrections',
      request: (prev, ps) => drafterFixRequest(prev, ps),
      apply: (prev, fix, ps) => applyDrafterFix(prev, fix as DrafterFix, ps),
    };
    const prompt = drafterPrompt(ctx);
    let out = await callRole<DrafterOutput>('drafter', 'drafter', round, ctx, prompt, drafterSchema(ctx), 'drafter_candidates', semantic, fixer);
    // the compromise round, when the first answer had other problems: a correction that leaves every option as it was
    // has not tried anything either, so it gets the same push once (batch 12, deadlock seed 25)
    if (out && mustRevise && !pushed && !changesSomething(out)) {
      pushed = true;
      firstUnchangedBecause = out.unchangedBecause?.trim() || null;
      flag(round, 'drafter', 'fact_check', `drafter: 1 problem(s) sent back for a new answer — ${PUSH}`, undefined, 'drafter: sent back for a new answer — compromise round: the corrected answer changed no option', [{ kind: 'fact_check' }]);
      const user = `${prompt.user}\n\nFACT CHECK — the chair found these problems in your answer. Fix them and answer again with the complete JSON:\n- ${PUSH}`;
      const again = await callRole<DrafterOutput>('drafter', 'drafter', round, ctx, { system: prompt.system, user }, drafterSchema(ctx), 'drafter_candidates', semantic, fixer, undefined, 'redo');
      if (again && changesSomething(again)) out = again;
      else flag(round, 'drafter', 'retry', 'drafter: the new answer the compromise round asked for changed no option either; the corrected answer stands');
    }
    shownCounter = counter;
    counter = [];
    trades = [];
    if (!out) return null;

    // the options that have to stay are kept as they were; a revision of one goes under a new label when there is room
    const plan = keepOptions(out.candidates, must, keepOpts);
    const list = plan.candidates;
    // what is still wrong after the one re-ask is recorded, under the label the content ended up with (an option the
    // chair kept as it was is not the drafter's answer this round)
    const left = checkDraft({ ...out, candidates: list }, facts);
    for (const p of left.filter((x) => x.kind !== 'duplicate_candidate' && !plan.restored.has(x.ref ?? ''))) flag(round, 'drafter', p.kind, p.message, undefined, p.short, [noteOf(p)]);
    chairNotes = [];
    for (const m of plan.moved) {
      if (m.existing) {
        flag(round, 'chair', 'revision_moved', `the drafter revised ${m.from} v${m.version}, ${m.why}, into the changes ${m.to} has; the chair kept ${m.from} as it was, and ${m.to} stays as it is`);
        chairNotes.push(`You revised ${m.from} v${m.version}, ${m.why}, into the changes ${m.to} has: the chair kept ${m.from} as it was, and ${m.to} stays as it is.`);
        continue;
      }
      flag(round, 'chair', 'revision_moved', `the drafter revised ${m.from} v${m.version}, ${m.why}; the chair kept ${m.from} as it was and put the revision under ${m.to}`);
      chairNotes.push(`You revised ${m.from} v${m.version}, ${m.why}: the chair kept ${m.from} as it was and put your revision under ${m.to}.`);
    }
    for (const l of plan.leftOut) {
      flag(round, 'chair', 'revision_left_out', `the drafter revised ${l.label} v${l.version}, ${l.why}; the chair kept ${l.label} as it was and left the revision (${describe(l.changes)}) out: the table had no room for it`);
      chairNotes.push(`You revised ${l.label} v${l.version}, ${l.why}: the chair kept ${l.label} as it was, and the table had no room for your revision (${describe(l.changes)}).`);
    }
    for (const p of plan.putBack) {
      flag(round, 'chair', p.protected ? 'protected_kept' : 'dropped_best_option', `the drafter dropped ${p.label} v${p.version}, ${p.why}; the chair put it back`);
      chairNotes.push(`You dropped ${p.label} v${p.version}, ${p.why}: the chair put it back.`);
    }
    const moves = new Map(plan.moved.filter((m) => !m.existing).map((m) => [m.to, m]));

    let newVersions = 0;
    const returned = new Set<string>();
    const rejectedNow: DrafterContext['rejected'] = [];
    const kept: { label: string; changes: ParamChange[] }[] = [];
    const duplicateOf = new Map<string, string>();
    for (const oc of list) {
      const changes = normaliseChanges(oc.changes);
      const twin = kept.find((k) => sameChanges(k.changes, changes));
      if (twin) {
        duplicateOf.set(oc.label, twin.label); // identical candidates would only split the critiques
        flag(round, 'drafter', 'duplicate_candidate', `${oc.label} has the same changes as ${twin.label}; it was merged into ${twin.label}`);
        continue;
      }
      kept.push({ label: oc.label, changes });
      returned.add(oc.label);
      const missing = [...openIds].filter((id) => !oc.responses.some((r) => r.concern === id));
      if (missing.length && !plan.restored.has(oc.label)) flag(round, 'drafter', 'missing_response', `${oc.label}: no response to ${missing.join(', ')}`);
      const existing = candidates.get(oc.label);
      const prev = existing?.versions[existing.versions.length - 1];
      if (prev && sameChanges(prev.changes, changes)) {
        // unchanged: keeps its version and the stances on it — unless that version was rejected, then say so again
        if (prev.hard.length) {
          rejectedNow.push({ label: oc.label, changesText: describe(changes), violations: prev.hard });
          flag(round, 'developer', 'candidate_rejected', `${oc.label} v${prev.version} repeated: ${prev.hard.join('; ')}`, prev.event);
        }
        continue;
      }
      const version = (prev?.version ?? 0) + 1;
      const responses = oc.responses.filter((r) => agendaIds.has(r.concern));
      // one claim per concern: the lists advocates see are derived from the drafter's own responses
      const addresses = responses.filter((r) => r.status === 'addressed').map((r) => r.concern);
      const leavesOpen = responses.filter((r) => r.status !== 'addressed').map((r) => r.concern);
      const effectEvidence = oc.effectEvidence.filter((id) => allEvidence.has(id));
      const ev = add('candidate', round, 'drafter', {
        label: oc.label,
        version,
        basedOn: oc.basedOn,
        changes,
        addresses,
        leavesOpen,
        rationale: oc.rationale,
        responses,
        softLimitNote: oc.softLimitNote,
        expectedEffect: oc.expectedEffect,
        effectEvidence,
        ...(moves.has(oc.label) ? { movedFrom: { label: moves.get(oc.label)!.from, version: moves.get(oc.label)!.version } } : {}),
      });
      if (moves.has(oc.label)) movedFrom.set(oc.label, { label: moves.get(oc.label)!.from, version: moves.get(oc.label)!.version });
      const check = checkCandidate(data, setup.params, changes, limits);
      add('limit_check', round, 'developer', { label: oc.label, version, hard: check.hard, soft: check.soft, passed: check.passed });
      const cs: CandState = existing ?? { label: oc.label, versions: [], status: 'live' };
      if (!existing) candidates.set(oc.label, cs);
      cs.versions.push({ version, round, event: ev.id, changes, addresses, leavesOpen, rationale: oc.rationale, responses, hard: check.hard, soft: check.soft });
      if (check.passed) {
        cs.status = 'live';
        newVersions++;
      } else {
        rejectedNow.push({ label: oc.label, changesText: describe(changes), violations: check.hard });
        flag(round, 'developer', 'candidate_rejected', `${oc.label} v${version}: ${check.hard.join('; ')}`, ev.id);
        cs.status = liveVersion(cs) ? 'live' : 'rejected';
      }
    }
    rejectedLast = rejectedNow;
    for (const c of candidates.values())
      if (c.status === 'live' && !returned.has(c.label)) {
        const lostFor = onlyAcceptedBy(c); // computed while c is still live
        c.status = 'withdrawn';
        const twin = duplicateOf.get(c.label);
        const w = add('withdrawn', round, 'drafter', { label: c.label, version: c.versions[c.versions.length - 1].version, why: twin ? `same changes as ${twin}` : 'not kept by the drafter' });
        if (lostFor.length && !twin) flag(round, 'drafter', 'dropped_best_option', `${c.label} was the only candidate ${lostFor.map((id) => comById.get(id)!.name).join(', ')} accepted`, w.id);
      }
    return { newVersions, unchangedBecause: out.unchangedBecause?.trim() || firstUnchangedBecause };
  }

  // ───────────── critiques (parallel, one spokesperson per community) ─────────────
  async function critique(round: number, finalRound: boolean): Promise<{ stanceChanges: number; newConcerns: number }> {
    const liveC = live();
    const labels = new Set(liveC.map((c) => c.label));
    const orders = setup.communities.map(() => shuffled(liveC, rng)); // seeded, drawn before any await
    const publicNow = new Set(publicEvidence);
    const knownEvents = new Set(events.map((e) => e.id));
    const current = new Map(liveC.map((c) => [c.label, { version: liveVersion(c)!.version, changes: liveVersion(c)!.changes }]));
    const concessionText = (eventId: string) => {
      const e = events.find((x) => x.id === eventId);
      return e && e.type === 'stance' ? `a community moved to ${e.data.stance} on ${e.data.label} v${e.data.version} (${e.data.reasonCode})` : 'a concession';
    };
    const results = await mapLimit(setup.communities, concurrency, async (com, idx) => {
      const spokes = com.representatives[0];
      const ownStates = [...concerns.values()].filter((k) => k.community === com.id && k.status !== 'withdrawn');
      const ownIds = new Set(ownStates.map((k) => k.spec.id));
      const seenBefore = new Set(seen.get(com.id));
      const visible = new Set([...seenBefore, ...publicNow]);
      const newEvidenceIds = [...visible].filter((id) => !seenBefore.has(id));
      const briefs: CandidateBrief[] = orders[idx].map((c) => {
        const v = liveVersion(c)!;
        const last = stances.get(`${com.id}|${c.label}`);
        const lastV = last ? c.versions.find((x) => x.version === last.version) : undefined;
        const revised = !!last && last.version !== v.version;
        return {
          label: c.label,
          version: v.version,
          changes: v.changes,
          changesText: describe(v.changes),
          revised,
          previousText: revised && lastV ? `v${lastV.version}: ${describe(lastV.changes)}` : null,
          // the drafter's rationale and claims weigh every community: advocates see only what concerns their own
          addresses: proto.showOthers ? v.addresses : v.addresses.filter((id) => ownIds.has(id)),
          leavesOpen: proto.showOthers ? v.leavesOpen : v.leavesOpen.filter((id) => ownIds.has(id)),
          rationale: proto.showOthers ? v.rationale : '',
          responsesToYou: v.responses.filter((r) => ownIds.has(r.concern)),
          softFlags: v.soft,
          // a new version is judged fresh: no old stance next to it (that is what made agents copy old judgements)
          yourLastStance: revised ? null : (last?.stance ?? null),
          yourLastWhy: revised ? null : (last?.why ?? null),
        };
      });
      const record: AgreementEntry[] = [];
      for (const a of agreements.get(com.id) ?? []) {
        if (record.some((r) => r.label === a.label && r.version === a.version)) continue;
        const c = candidates.get(a.label);
        const lv = c && c.status === 'live' ? liveVersion(c) : undefined;
        const ver = c?.versions.find((x) => x.version === a.version);
        record.push({
          round: a.round,
          label: a.label,
          version: a.version,
          stance: a.stance,
          changesText: ver ? describe(ver.changes) : '?',
          now: !lv ? 'no longer on the table' : lv.version === a.version ? 'still on the table, unchanged' : `revised since: now ${a.label} v${lv.version} (${describe(lv.changes)})`,
        });
      }
      const ctx: CritiqueContext = {
        role: 'critique',
        round,
        maxRounds: proto.maxRounds,
        finalRound,
        issue: setup.issue,
        params: paramViews,
        priorities,
        limits: advocateLimits,
        community: { id: com.id, name: com.name, description: com.description },
        spokesperson: { id: spokes.id, name: spokes.name, focus: spokes.focus },
        ownConcerns: ownStates.map((k) => ({ ...k.spec, severity: k.severity, status: k.status, limitText: limitText(k.spec) })),
        minorityNote: minorityNotes.get(com.id) ?? null,
        candidates: briefs,
        agreements: record,
        showOthers: proto.showOthers,
        otherConcerns: proto.showOthers
          ? [...concerns.values()]
              .filter((k) => k.community !== com.id && (k.status === 'open' || k.status === 'addressed'))
              .map((k) => ({ id: k.spec.id, text: k.spec.text, severity: k.severity, status: k.status }))
          : [],
        otherConcessions: proto.showOthers ? [...concessions.entries()].filter(([, c]) => c !== com.id).map(([e]) => ({ event: e, text: concessionText(e) })) : [],
        suggestedEdits: proto.showOthers ? shownCounter.filter((x) => x.community !== com.id).map((x) => ({ changesText: describe(x.changes), why: x.why })) : [],
        evidence: [...visible].map((id) => evidenceById.get(id)).filter((e): e is EvidenceItem => !!e),
        newEvidenceIds,
      };
      const facts: CritiqueFacts = {
        params: setup.params,
        candidates: current,
        own: ownStates.map(factOf),
        allConcernIds: new Set(concerns.keys()),
        showOthers: proto.showOthers,
        visibleEvidence: visible,
        allEvidence,
        knownEvents,
        newEvidence: new Set(newEvidenceIds),
        last: new Map(liveC.flatMap((c) => {
          const s = stances.get(`${com.id}|${c.label}`);
          return s ? [[c.label, { stance: s.stance, version: s.version, round: s.round }] as const] : [];
        })),
      };
      const out = await callRole<CritiqueOutput>(
        'critique',
        spokes.id,
        round,
        ctx,
        critiquePrompt(ctx),
        critiqueSchema(ctx),
        'critique_stances',
        (o, attempt) => {
          const errors = o.stances.filter((s) => !labels.has(s.candidate)).map((s) => `unknown candidate ${s.candidate}`);
          if (errors.length || attempt > 1) return { errors };
          // a missing or doubled stance goes back like a wrong fact: the agent sees its answer and redoes only that candidate
          return { errors, problems: [...checkStanceSlots(o, labels), ...checkCritique(o, facts)] };
        },
        {
          schema: critiqueFixSchema(ctx),
          wireSchema: (ps) => critiqueFixWireSchema(ctx, [...critiqueTargets(ps).labels]),
          decode: decodeStanceSlots,
          schemaName: 'critique_corrections',
          request: (prev, ps) => critiqueFixRequest(prev, ps),
          apply: (prev, fix, ps) => applyCritiqueFix(prev, fix as CritiqueFix, ps),
        },
        // the model fills one slot per candidate, so it cannot skip one or answer one twice
        { schema: critiqueWireSchema(ctx), decode: decodeStanceSlots },
      );
      return { com, spokes, out, visible, seenBefore, ownStates, ownIds, facts };
    });

    let stanceChanges = 0;
    let newConcerns = 0;
    const roundConcessions: [string, string][] = [];
    for (const { com, spokes, out: answer, visible, seenBefore, ownStates, ownIds, facts } of results) {
      seen.set(com.id, visible);
      if (!answer) {
        flag(round, com.id, 'llm_error', `no critique from ${com.name} in round ${round}`);
        continue;
      }
      // a stance still missing or doubled after the correction: the rest of the critique stands, only that candidate goes unanswered
      const slipsLeft = checkStanceSlots(answer, labels);
      const unanswered = new Set(slipsLeft.map((p) => p.ref!));
      if (unanswered.size)
        flag(
          round,
          com.id,
          'invalid_output',
          `critique (${spokes.id}): ${slipsLeft.map((p) => p.short ?? p.message).join('; ')} after the correction — ${[...unanswered].join(', ')} counts as unanswered by ${com.name} this round; the rest of the critique stands`,
        );
      const out = unanswered.size ? { ...answer, stances: answer.stances.filter((s) => !unanswered.has(s.candidate)) } : answer;
      const ownSeverity = Object.fromEntries(ownStates.map((k) => [k.spec.id, k.severity])) as Record<string, Severity>;
      const others = new Set([...concessions.entries()].filter(([, c]) => c !== com.id).map(([e]) => e));
      // a late concern is added before the stances are recorded: stances in the same answer may rest on it
      let newId: string | null = null;
      if (out.newConcern) {
        const bad = checkLateConcern(out.newConcern, facts);
        if (bad.length) flag(round, com.id, 'late_concern_rejected', `${com.name}: "${out.newConcern.text}" not added — ${bad.map((b) => b.message).join('; ')}`);
        else {
          newId = registerConcern(round, com.id, spokes.id, out.newConcern);
          newConcerns++;
        }
      }
      const sFacts = stanceFacts(out, facts);
      const pending = sFacts.own.find(isPending) ?? null;
      const left: Problem[] = out.stances.flatMap((s) => checkStance(s, sFacts));
      const stanceEvent = new Map<string, string>();
      for (const s of out.stances) {
        const c = candidates.get(s.candidate)!;
        const v = liveVersion(c)!;
        const key = `${com.id}|${c.label}`;
        const prev = stances.get(key);
        // keep only references that exist and that this agent was shown
        const citedConcerns = s.citedConcerns.filter((id) => concerns.has(id) && (proto.showOthers || ownIds.has(id) || concerns.get(id)!.community === com.id));
        // an objection resting on the concern raised in this answer cites it (the agent could not: it had no ID yet)
        if (newId && pending && (s.stance === 'oppose' || s.stance === 'block') && restsOnPending(pending, c.label, v.changes) && !citedConcerns.includes(newId)) citedConcerns.push(newId);
        const citedEvidence = s.citedEvidence.filter((id) => visible.has(id));
        const citedEvents = s.citedEvents.filter((id) => facts.knownEvents.has(id));
        // a condition on a parameter that is not on the list keeps its text but loses the machine check
        const conditions = s.conditions.map((k) => (k.param && !paramIds.has(k.param) ? { ...k, param: null, minPct: null, maxPct: null } : k));
        const ev = add('stance', round, spokes.id, {
          community: com.id,
          agent: spokes.id,
          label: c.label,
          version: v.version,
          stance: s.stance,
          reasonCode: s.reasonCode,
          citedConcerns,
          citedEvidence,
          citedEvents,
          why: s.why,
          wouldChangeIf: s.wouldChangeIf,
          conditions,
        });
        stanceEvent.set(c.label, ev.id);
        // cited facts become visible to everyone next round; other communities' player quotes only with showOthers
        for (const e of citedEvidence) if (proto.showOthers || evidenceById.get(e)?.kind !== 'feedback') publicEvidence.add(e);
        const versionChanged = !!prev && prev.version !== v.version;
        const delta = stanceDelta(prev?.stance, s.stance);
        if (!prev || prev.stance !== s.stance) stanceChanges++;
        // a new version is judged fresh; on an unchanged candidate a move needs a reason
        if (delta === 'up' && !versionChanged) {
          const problem = checkConcession(
            { reasonCode: s.reasonCode, citedConcerns, citedEvidence, citedEvents },
            { finalRound, ownConcerns: ownSeverity, versionChanged, previouslySeen: seenBefore, otherConcessions: others, designerChanged: false },
          );
          // no reason at all is the fact check's job (asked once, then flagged as unexplained_concession)
          if (problem && s.reasonCode !== 'NONE' && s.reasonCode !== 'ADDRESSED')
            flag(round, com.id, 'unjustified_concession', `${com.name} on ${c.label} v${v.version}: ${prev!.stance} → ${s.stance}: ${problem}`, ev.id);
          else roundConcessions.push([ev.id, com.id]);
        } else if (delta === 'down' && !versionChanged && prev!.stance !== 'accept' && prev!.stance !== 'endorse' && s.reasonCode !== 'NEW_EVIDENCE' && s.reasonCode !== 'ERROR_CORRECTION')
          flag(round, com.id, 'retraction_without_evidence', `${com.name} on ${c.label}: ${prev!.stance} → ${s.stance} with an unchanged candidate and no new evidence`, ev.id);
        stances.set(key, { stance: s.stance, version: v.version, round, event: ev.id, citedConcerns, why: s.why, wouldChangeIf: s.wouldChangeIf, conditions });
        const vk = `${c.label}|${v.version}`;
        if (!versionStances.has(vk)) versionStances.set(vk, new Map());
        versionStances.get(vk)!.set(com.id, s.stance);
        if (s.stance === 'accept' || s.stance === 'endorse') {
          const list = agreements.get(com.id) ?? [];
          if (!list.some((a) => a.label === c.label && a.version === v.version)) list.push({ round, label: c.label, version: v.version, stance: s.stance });
          agreements.set(com.id, list);
        }
      }
      // what the fact check still finds after the one re-ask
      for (const p of left) flag(round, com.id, p.kind, `${com.name} — ${p.message}`, p.ref ? stanceEvent.get(p.ref) : undefined, `${com.name} — ${p.short ?? p.message}`, [noteOf(p)]);
      for (const u of out.concernUpdates) {
        const k = concerns.get(u.concern);
        if (!k || k.community !== com.id) {
          flag(round, com.id, 'not_owner', `${com.name} tried to set ${u.concern} to ${u.status}`);
          continue;
        }
        if (u.status !== k.status) {
          k.status = u.status;
          add('concern_status', round, spokes.id, { concern: u.concern, status: u.status, by: com.id, why: u.why });
        }
      }
      // "accepted" means every live candidate meets it: it cannot stand while the owner opposes a candidate because of it
      for (const k of concerns.values()) {
        if (k.community !== com.id || k.status !== 'accepted') continue;
        const against = live().find((c) => {
          const st = stances.get(`${com.id}|${c.label}`);
          const lv = liveVersion(c)!;
          // with a limit, the limit decides; without one, the owner's own citation does
          const met = metByLimit(k.spec, lv.changes);
          const fails = met === null ? !!st?.citedConcerns.includes(k.spec.id) : !met;
          return st && st.version === lv.version && (st.stance === 'oppose' || st.stance === 'block') && fails;
        });
        if (!against) continue;
        k.status = 'open';
        const v = liveVersion(against)!;
        add('concern_status', round, 'chair', { concern: k.spec.id, status: 'open', by: 'chair', why: `${com.name} still opposes ${against.label} v${v.version} because of it` });
        flag(round, com.id, 'inconsistent_status', `${k.spec.id} reopened: ${com.name} marked it accepted but opposes ${against.label} v${v.version}, which does not meet it`);
      }
      for (const cp of out.counterproposals) {
        if (!labels.has(cp.candidate)) {
          flag(round, com.id, 'unknown_id', `${com.name} sent a counterproposal for unknown candidate ${cp.candidate}`);
          continue;
        }
        const outside = cp.changes.filter((ch) => !paramIds.has(ch.param));
        if (outside.length) flag(round, com.id, 'out_of_scope_param', `${com.name} proposed changing ${outside.map((ch) => ch.param).join(', ')}, which is not on the list`);
        const changes = normaliseChanges(cp.changes.filter((ch) => paramIds.has(ch.param)));
        const cur = liveVersion(candidates.get(cp.candidate)!)!;
        if (!changes.length || sameChanges(changes, cur.changes)) continue; // nothing new to offer
        add('suggested_edit', round, spokes.id, { community: com.id, candidate: cp.candidate, changes, why: cp.why });
        counter.push({ community: com.id, candidate: cp.candidate, changes, why: cp.why });
      }
      if (out.tradeOffer) {
        const give = out.tradeOffer.give.filter((id) => ownIds.has(id));
        const get = out.tradeOffer.get.filter((id) => ownIds.has(id) && !give.includes(id));
        if (give.length && get.length) {
          add('trade_offer', round, spokes.id, { community: com.id, give, get, note: out.tradeOffer.note });
          trades.push({ community: com.id, give, get, note: out.tradeOffer.note });
        } else flag(round, com.id, 'unknown_id', `${com.name} sent a trade offer without two different concerns of its own`);
      }
    }
    for (const [e, c] of roundConcessions) concessions.set(e, c);
    return { stanceChanges, newConcerns };
  }

  // ───────────── main loop ─────────────
  let round = 1;
  let stop: { reason: StopReason; detail: string } | null = null;
  let newVersions = (await draft(round, false))?.newVersions ?? 0;
  if (!live().length) newVersions = (await draft(round, false))?.newVersions ?? 0; // one more try with the Developer's rejections
  if (!live().length) stop = { reason: 'no_valid_candidate', detail: 'the drafter produced no candidate that passes the hard limits' };
  let deadlockAttempted = false;
  while (!stop) {
    const finalRound = round >= proto.maxRounds;
    const { stanceChanges, newConcerns } = await critique(round, finalRound);
    add('round_end', round, 'chair', { stanceChanges, newVersions, newConcerns });
    // the best-supported option so far is protected from being revised away; the drafter learns how its revisions did
    const best = bestSupported();
    if (best && (!protectedOpt || protectedOpt.label !== best.label || protectedOpt.version !== best.version)) {
      protectedOpt = best;
      add('protected', round, 'chair', best);
    }
    revisionReport = round >= 2 ? reportRevisions(round) : [];
    const d = decideStop({ round, maxRounds: proto.maxRounds, outcomes: currentOutcomes(), stanceChanges, newVersions, newConcerns, tokensUsed: tokens(), tokenBudget: proto.tokenBudget, deadlockAttempted, off: proto.stopRulesOff });
    if (d.stop) {
      stop = { reason: d.reason, detail: d.detail };
      break;
    }
    if (d.deadlock) deadlockAttempted = true;
    round++;
    // round 2 is the compromise round: the drafter has to try (it is sent back once if it changes nothing)
    const drafted = await draft(round, d.deadlock, round === 2);
    newVersions = drafted?.newVersions ?? 0;
    if (!live().length) stop = { reason: 'no_valid_candidate', detail: 'no live candidate passes the hard limits' };
    else if (drafted === null) stop = { reason: 'error', detail: 'the drafter gave no valid revision; the last stances stand' };
    // nothing new to judge: another critique round would only re-sample the same judgements — unless the designer
    // switched "Nothing moves" off (Task 3): then the communities judge the unchanged options again, up to the round limit
    else if (newVersions === 0 && (d.deadlock || !proto.stopRulesOff?.includes('stable'))) {
      const why = drafted.unchangedBecause ? `: ${drafted.unchangedBecause}` : '';
      const because = drafted.unchangedBecause ? { unchangedBecause: drafted.unchangedBecause } : {};
      stop = d.deadlock
        ? { reason: 'deadlock', detail: `the package attempt changed no candidate; every live candidate is still blocked by a red line${why}`, ...because }
        : { reason: 'stable', detail: `the drafter found nothing more to revise after round ${round - 1}${why}`, ...because };
    }
  }
  add('stop', round, 'chair', stop);

  // ───────────── close ─────────────
  const outcomes = currentOutcomes();
  // the facts behind each concern: which final candidates meet its limit. The owner's own verdict stays in the
  // record as it is ("unresolved" if never confirmed), so a viewer can show both.
  const metBy = (k: ConcernState): string[] | null => (k.spec.acceptIf?.length ? outcomes.filter((o) => allConditionsHold(o.changes, k.spec.acceptIf)).map((o) => o.label) : null);
  const metByEvery = (k: ConcernState) => !!outcomes.length && metBy(k)?.length === outcomes.length;
  const factText = (k: ConcernState): string => {
    const m = metBy(k);
    if (m === null) return 'no limit to check';
    if (!outcomes.length) return 'no final candidate';
    // a range: how far each final candidate gets (a range met partly is still something its owner can live with)
    if (hasRange(k.spec.acceptIf))
      return outcomes
        .map((o) => {
          const s = concernSatisfaction(o.changes, k.spec.acceptIf);
          return `${o.label} ${s == null ? 'outside what its owner can live with' : s >= 1 - 1e-9 ? 'fully met' : `partly met (${Math.round(s * 100)}% of the way to its target)`}`;
        })
        .join('; ');
    return metByEvery(k) ? MET_BY_EVERY : m.length ? `met by ${m.join(', ')} only` : 'met by no final candidate';
  };
  for (const k of concerns.values())
    if (k.status === 'open' || k.status === 'addressed') {
      k.status = 'unresolved';
      add('concern_status', round, 'chair', { concern: k.spec.id, status: 'unresolved', by: 'chair', why: `still open when the negotiation closed (its owner did not confirm it); by its limit: ${factText(k)}` });
    }
  const lastStatusEvent = (id: string) => [...events].reverse().find((e) => (e.type === 'concern_status' && e.data.concern === id) || (e.type === 'concern_raised' && e.data.concern.id === id))?.id ?? '';
  const rctx: RapporteurContext = {
    role: 'rapporteur',
    issue: setup.issue,
    stop,
    outcomes: outcomes.map((o) => ({
      label: o.label,
      version: o.version,
      changesText: describe(o.changes),
      stances: setup.communities.flatMap((com) => {
        const s = o.stances[com.id];
        return s ? [{ community: com.name, stance: s.stance, why: s.why, event: s.event }] : [];
      }),
    })),
    concerns: [...concerns.values()].map((k) => ({ id: k.spec.id, community: comById.get(k.community)!.name, text: k.spec.text, status: k.status, facts: factText(k), event: lastStatusEvent(k.spec.id) })),
    communities: setup.communities.map((c) => ({ id: c.id, name: c.name })),
    eventIds: events.map((e) => e.id),
  };
  const sum = await callRole<RapporteurOutput>('rapporteur', 'rapporteur', round, rctx, rapporteurPrompt(rctx), rapporteurSchema(), 'negotiation_summary', (o) => ({
    errors: o.sentences.length ? [] : ['write at least one sentence'],
  }));
  if (sum) {
    const known = new Set(events.map((e) => e.id));
    const raw = sum.sentences.slice(0, 5);
    const sentences = raw.map((s) => ({ text: s.text, cites: s.cites.filter((c) => known.has(c)) }));
    const uncited = sentences.filter((s) => !s.cites.length).length;
    if (uncited) flag(round, 'rapporteur', 'summary_uncited', `${uncited} sentence(s) cite no existing event`);
    // coverage: every community that opposes a final candidate or has an unresolved concern some final candidate
    // does not meet must be cited or named (one that every option meets is not an open conflict)
    const citedEvents = new Set(sentences.flatMap((s) => s.cites));
    const text = sentences.map((s) => s.text.toLowerCase()).join(' ');
    const mustCover = new Set([...outcomes.flatMap((o) => o.opposing), ...[...concerns.values()].filter((k) => k.status === 'unresolved' && !metByEvery(k)).map((k) => k.community)]);
    const covered = (cid: string) =>
      text.includes(comById.get(cid)!.name.toLowerCase()) ||
      events.some(
        (e) =>
          citedEvents.has(e.id) &&
          ((e.type === 'stance' && e.data.community === cid) ||
            (e.type === 'concern_status' && concerns.get(e.data.concern)?.community === cid) ||
            (e.type === 'concern_raised' && e.data.community === cid)),
      );
    const missing = [...mustCover].filter((c) => !covered(c));
    if (missing.length) flag(round, 'rapporteur', 'summary_coverage', `summary does not cover: ${missing.map((c) => comById.get(c)!.name).join(', ')}`);
    add('summary', round, 'rapporteur', { sentences });
  }

  // the developer's quick check, after the negotiation: no agent sees it (the sandbox is the designer's next step)
  if (opts.effects)
    for (const o of outcomes) {
      const fx = opts.effects(o.changes);
      if (fx) add('effect', round, 'sandbox', { label: o.label, version: o.version, ...fx });
    }

  return {
    schema: 'balancebuddies.negotiation-record/draft-0.2',
    runId: opts.runId ?? `${setup.scenarioId}-${startedAt}`,
    scenarioId: setup.scenarioId,
    startedAt,
    finishedAt: now().toISOString(),
    config: {
      client: client.name,
      model: client.model,
      drafterModel: drafterClient.model,
      setup: { advocates: describeClient(client), drafter: describeClient(drafterClient) },
      temperature: proto.temperature,
      seed: proto.seed,
      promptVersion: PROMPT_VERSION,
      protocol: proto,
    },
    setup,
    events,
    calls,
    usage,
    views: deriveViews(setup, events),
  };
}
