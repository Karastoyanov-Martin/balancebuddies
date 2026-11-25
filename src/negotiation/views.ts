/*
 * Every designer-facing view is recomputed from the append-only event log (plus the setup).
 * Nothing here calls an LLM, so the views can always be rebuilt from a saved record —
 * including a "what if the weights were different" re-ranking.
 */
import { allConditionsHold, concernSatisfaction, hasRange, STANCE_SCORE } from './params';
import { findZone, fitOf, type ZoneConcern } from './zone';
import { normaliseWeights, outcomeFor, stanceDelta } from './rules';
import type {
  CandidateView,
  CommunityStance,
  ConcernView,
  EventOf,
  FlagKind,
  MinorityReport,
  NegEvent,
  NegotiationProgress,
  NegotiationSetup,
  RecordViews,
  StanceLabel,
} from './types';

export function deriveViews(setup: NegotiationSetup, events: NegEvent[], weightsOverride?: Record<string, number>): RecordViews {
  const weights = weightsOverride ?? normaliseWeights(setup.communities);

  const cands = new Map<string, CandidateView>();
  for (const e of events) {
    if (e.type === 'candidate') {
      let c = cands.get(e.data.label);
      if (!c) {
        c = { label: e.data.label, status: 'live', versions: [] };
        cands.set(e.data.label, c);
      }
      c.status = 'live';
      c.versions.push({
        version: e.data.version,
        event: e.id,
        changes: e.data.changes,
        addresses: e.data.addresses,
        leavesOpen: e.data.leavesOpen,
        rationale: e.data.rationale,
        responses: e.data.responses,
        expectedEffect: e.data.expectedEffect,
        effectEvidence: e.data.effectEvidence,
        hard: [],
        soft: [],
      });
    } else if (e.type === 'limit_check') {
      const v = cands.get(e.data.label)?.versions.find((x) => x.version === e.data.version);
      if (v) {
        v.hard = e.data.hard;
        v.soft = e.data.soft;
      }
    } else if (e.type === 'withdrawn') {
      const c = cands.get(e.data.label);
      if (c) c.status = 'withdrawn';
    }
  }
  for (const c of cands.values()) if (c.status === 'live' && !c.versions.some((v) => v.hard.length === 0)) c.status = 'rejected';

  const latest = new Map<string, EventOf<'stance'>>();
  for (const e of events) if (e.type === 'stance') latest.set(`${e.data.community}|${e.data.label}`, e);
  const effects = new Map<string, EventOf<'effect'>>();
  for (const e of events) if (e.type === 'effect') effects.set(`${e.data.label}|${e.data.version}`, e);

  const outcomes = [...cands.values()]
    .filter((c) => c.status === 'live')
    .map((c) => {
      const v = [...c.versions].reverse().find((x) => x.hard.length === 0)!;
      const stances: Record<string, CommunityStance | null> = {};
      for (const com of setup.communities) {
        const s = latest.get(`${com.id}|${c.label}`);
        // a stance on an earlier version does not count for the current one
        stances[com.id] =
          s && s.data.version === v.version
            ? { stance: s.data.stance, score: STANCE_SCORE[s.data.stance], why: s.data.why, wouldChangeIf: s.data.wouldChangeIf, conditions: s.data.conditions, event: s.id }
            : null;
      }
      const o = outcomeFor({ label: c.label, version: v.version, changes: v.changes, hard: v.hard, soft: v.soft, stances, weights, maxOpposing: setup.protocol.maxOpposingForViable });
      const fx = effects.get(`${c.label}|${v.version}`);
      if (fx) {
        const { label: _l, version: _v, ...effect } = fx.data;
        o.effect = effect;
      }
      return o;
    });

  const concerns = new Map<string, ConcernView>();
  for (const com of setup.communities)
    for (const k of com.concerns)
      concerns.set(k.id, { id: k.id, community: com.id, text: k.text, severity: k.severity, kind: k.kind, status: 'open', history: [], seeded: true, raisedRound: null, limit: k.acceptIf?.length ? k.acceptIf : null, metBy: null });
  for (const e of events) {
    if (e.type === 'concern_raised') {
      const k = e.data.concern;
      concerns.set(k.id, {
        id: k.id,
        community: e.data.community,
        text: k.text,
        severity: k.severity,
        kind: k.kind,
        status: 'open',
        history: [{ status: 'open', by: e.data.agent, event: e.id, why: 'raised' }],
        seeded: false,
        raisedRound: k.raisedRound ?? e.round,
        limit: k.acceptIf?.length ? k.acceptIf : null,
        metBy: null,
      });
    } else if (e.type === 'concern_limit') {
      // a concern in plain words, with the limit its community's agent stated in round 0
      const c = concerns.get(e.data.concern);
      if (c && !c.limit) c.limit = e.data.acceptIf;
    } else if (e.type === 'caucus') {
      for (const [id, sev] of Object.entries(e.data.severities)) {
        const c = concerns.get(id);
        if (c) c.severity = sev;
      }
    } else if (e.type === 'concern_status') {
      const c = concerns.get(e.data.concern);
      if (c) {
        c.status = e.data.status;
        c.history.push({ status: e.data.status, by: e.data.by, event: e.id, why: e.data.why });
      }
    }
  }

  // no stake counts towards an agreement only when the option leaves none of that community's concerns unmet
  for (const o of outcomes)
    o.noStakeOpen = o.noStake.filter((cid) =>
      [...concerns.values()].some((k) => k.community === cid && k.status !== 'withdrawn' && !(k.limit ? allConditionsHold(o.changes, k.limit) : k.status === 'accepted')),
    );

  // the facts behind each concern at the end: which final candidates meet its limit (for a range: how far each gets)
  for (const c of concerns.values()) {
    if (!c.limit) continue;
    c.metBy = outcomes.filter((o) => allConditionsHold(o.changes, c.limit!)).map((o) => o.label);
    if (hasRange(c.limit)) c.satisfaction = Object.fromEntries(outcomes.map((o) => [o.label, concernSatisfaction(o.changes, c.limit!) ?? null]));
  }
  // how well each final candidate fits everyone's limits, and the zone they leave (arithmetic, not a verdict)
  const zc: ZoneConcern[] = [...concerns.values()].filter((c) => c.limit && c.status !== 'withdrawn').map((c) => ({ id: c.id, community: c.community, severity: c.severity, acceptIf: c.limit! }));
  for (const o of outcomes) {
    const f = zc.length ? fitOf(o.changes, zc, weights) : null;
    // a fit only inside the zone: weights decide where in it to land, never whether a red line counts
    o.fit = f?.acceptable && f.score != null ? Math.round(f.score * 10) / 10 : null;
    o.fitsAll = f ? f.acceptable : null;
    o.outsideFor = f && !f.acceptable ? f.outside : null;
  }

  const minorityReports: MinorityReport[] = outcomes.flatMap((o) =>
    Object.entries(o.stances).flatMap(([community, s]) =>
      s && (s.stance === 'oppose' || s.stance === 'block' || s.stance === 'conditional')
        ? [{
            community,
            label: o.label,
            version: o.version,
            stance: s.stance,
            statement: s.why,
            wouldChangeIf: s.wouldChangeIf,
            openConcerns: [...concerns.values()].filter((k) => k.community === community && (k.status === 'unresolved' || k.status === 'open')).map((k) => k.id),
            event: s.event,
          }]
        : [],
    ),
  );

  const stopEv = [...events].reverse().find((e): e is EventOf<'stop'> => e.type === 'stop');
  const summaryEv = [...events].reverse().find((e): e is EventOf<'summary'> => e.type === 'summary');
  return {
    candidates: [...cands.values()],
    outcomes,
    concerns: [...concerns.values()],
    minorityReports,
    weights,
    stop: {
      reason: stopEv?.data.reason ?? 'error',
      detail: stopEv?.data.detail ?? 'the run did not finish',
      rounds: events.reduce((m, e) => (e.type === 'round_end' ? Math.max(m, e.round) : m), 0), // critique rounds held
      ...(stopEv?.data.unchangedBecause ? { unchangedBecause: stopEv.data.unchangedBecause } : {}),
    },
    flags: events.filter((e): e is EventOf<'flag'> => e.type === 'flag').map((e) => ({ ...e.data, event: e.id, round: e.round, actor: e.actor })),
    summary: summaryEv?.data.sentences ?? [],
    progress: progressOf(events),
    zone: findZone(zc, weights),
  };
}

/** Problems the fact-check step looks for; as flags they are what remained after the one re-ask. */
export const FACT_PROBLEMS: FlagKind[] = ['misread_candidate', 'wrong_check', 'missing_check', 'softened_red_line', 'bad_reference', 'unfounded_objection', 'off_role_objection', 'unexplained_retraction', 'unexplained_concession'];

/** Did the negotiation negotiate? Revisions and packages after the first critiques, and whom they won over. */
export function progressOf(events: NegEvent[]): NegotiationProgress {
  const p: NegotiationProgress = { revisions: 0, moved: 0, packages: 0, improved: 0, worsened: 0, counterproposals: 0, tradeOffers: 0, factChecks: 0, factProblemsLeft: 0 };
  const seenLabels = new Set<string>();
  const last = new Map<string, { stance: StanceLabel; version: number }>(); // community|label
  for (const e of events) {
    if (e.type === 'candidate') {
      const from = e.data.movedFrom;
      if (e.round >= 2) {
        // a revision the chair put under a new label is still a revision
        if (seenLabels.has(e.data.label) || from) p.revisions++;
        else p.packages++;
        if (from) p.moved!++;
      }
      // …and it is judged against the option it revised: whom it won over, whom it lost
      if (from && !seenLabels.has(e.data.label))
        for (const [key, s] of [...last]) {
          const [community, label] = key.split('|');
          if (label === from.label && s.version === from.version) last.set(`${community}|${e.data.label}`, { stance: s.stance, version: -1 });
        }
      seenLabels.add(e.data.label);
    } else if (e.type === 'stance') {
      const key = `${e.data.community}|${e.data.label}`;
      const prev = last.get(key);
      if (prev && prev.version !== e.data.version) {
        const d = stanceDelta(prev.stance, e.data.stance);
        if (d === 'up') p.improved++;
        else if (d === 'down') p.worsened++;
      }
      last.set(key, { stance: e.data.stance, version: e.data.version });
    } else if (e.type === 'suggested_edit') p.counterproposals++;
    else if (e.type === 'trade_offer') p.tradeOffers++;
    else if (e.type === 'flag') {
      if (e.data.kind === 'fact_check') p.factChecks++;
      else if (FACT_PROBLEMS.includes(e.data.kind)) p.factProblemsLeft++;
    }
  }
  return p;
}
