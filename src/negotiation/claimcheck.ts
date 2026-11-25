/*
 * A fact checker for free text — the claims code cannot check. Code already verifies everything with a structure
 * (which candidate, which limit, met or not, the stance against the checks, the IDs). This agent reads an answer next
 * to the information that agent was given and lists statements in its reasons, rationale, expected effects or
 * summary sentences that contradict that information or state as fact something it does not contain.
 *
 * It is tested offline first (`npm run claimcheck`) on saved records, so its false alarms can be measured before
 * its findings go back to agents as questions. It should be a different model from the agents it checks.
 */
import type { LlmClient } from './llm';
import { metByLimit } from './factcheck';
import { arr, nullable, obj, str, type JsonSchema } from './schema';
import type { CallLog, ConcernSpec, NegotiationRecord } from './types';

export interface ClaimFinding {
  /** where the claim is: the candidate and concern it belongs to (null if not about one), and the field */
  candidate: string | null;
  concern: string | null;
  field: string;
  /** the claim, quoted briefly */
  claim: string;
  issue: 'contradicts' | 'unsupported';
  /** what the given information says instead, with its IDs */
  fact: string;
  severity: 'major' | 'minor';
}

export interface ClaimCheckOutput {
  findings: ClaimFinding[];
}

export const CHECKER_SYSTEM = `You are a fact checker for a structured negotiation about one balance change in an auto-battler game. You get the information an agent was given and the answer it wrote. List every statement in the answer's free-text fields (reasons, rationale, expected effects, summary sentences) that contradicts the information given, or states as fact something the information does not contain.

Rules:
- Check facts only: numbers and percentages, which parameters a change touches, what a concern is about and what its limit allows, what a piece of evidence says, which community took which stance. Do not judge opinions, priorities or how persuasive an argument is.
- A concern is only about the parameters its limit names; a parameter a candidate does not change counts as 0%.
- Statuses, verdicts and IDs are already checked by code: report them only if the text itself states a wrong fact.
- Quote each claim briefly (at most 20 words) and say what the information says instead, citing its IDs (concern, evidence or event).
- major = a wrong fact someone could act on (a misread limit, a wrong number, a stance attributed to the wrong community); minor = loose or imprecise wording.
- If everything is consistent, return an empty list. Do not invent problems to have something to report.
Respond with JSON only, matching the provided schema.`;

export function checkerSchema(): JsonSchema {
  return obj({
    findings: arr(
      obj({
        candidate: nullable(str('candidate label, if the claim belongs to one')),
        concern: nullable(str('concern ID, if the claim is about one')),
        field: str('the field, e.g. responses.why, rationale, expectedEffect, why, sentence 2'),
        claim: str('the claim, quoted briefly'),
        issue: str(undefined, ['contradicts', 'unsupported']),
        fact: str('what the information given says instead, with IDs'),
        severity: str(undefined, ['major', 'minor']),
      }),
    ),
  });
}

export function checkerPrompt(call: Pick<CallLog, 'user' | 'response' | 'role'>): { system: string; user: string } {
  return {
    system: CHECKER_SYSTEM,
    user: `THE INFORMATION THE ${call.role.toUpperCase()} WAS GIVEN:
<given>
${call.user}
</given>

ITS ANSWER:
<answer>
${call.response ?? ''}
</answer>

List the statements in the answer's free text that do not match the information given.`,
  };
}

/** The answers worth checking: full answers (first tries and whole new answers), not correction patches. */
export function answersToCheck(rec: NegotiationRecord, roles: string[]): CallLog[] {
  return rec.calls.filter((c) => roles.includes(c.role) && c.response && (c.kind ?? 'answer') !== 'correction' && looksLikeJson(c.response));
}

const looksLikeJson = (t: string) => {
  try {
    JSON.parse(t);
    return true;
  } catch {
    return false;
  }
};

/**
 * Errors code already knows about in a drafter answer: responses whose status contradicts the concern's limit. Their
 * reason text states the wrong fact too ("K5 declined: the growth cut exceeds 5%"), so a useful checker finds them.
 */
export function knownDrafterErrors(rec: NegotiationRecord, call: CallLog): { candidate: string; concern: string }[] {
  if (call.role !== 'drafter' || !call.response) return [];
  const concerns = new Map<string, ConcernSpec>();
  for (const c of rec.setup.communities) for (const k of c.concerns) concerns.set(k.id, k);
  for (const e of rec.events) if (e.type === 'concern_raised') concerns.set(e.data.concern.id, e.data.concern);
  let out: { candidates?: { label: string; changes: { param: string; changePct: number }[]; responses?: { concern: string; status: string }[] }[] };
  try {
    out = JSON.parse(call.response);
  } catch {
    return [];
  }
  const known: { candidate: string; concern: string }[] = [];
  for (const cand of out.candidates ?? [])
    for (const r of cand.responses ?? []) {
      const k = concerns.get(r.concern);
      const met = k ? metByLimit(k, cand.changes) : null;
      if (met !== null && (r.status === 'addressed') !== met) known.push({ candidate: cand.label, concern: r.concern });
    }
  return known;
}

export interface CheckedAnswer {
  /** the checker's model */
  model: string;
  run: string;
  role: string;
  agent: string | null;
  round: number;
  attempt: number;
  findings: ClaimFinding[];
  /** errors code knows about in this answer, and whether the checker found each */
  known: { candidate: string; concern: string; found: boolean }[];
  usage: { input: number; output: number; cost: number | null; reasoning?: number };
  error: string | null;
}

export async function checkAnswer(client: LlmClient, rec: NegotiationRecord, call: CallLog): Promise<CheckedAnswer> {
  const p = checkerPrompt(call);
  const base = { model: client.model, run: rec.runId, role: call.role, agent: call.agent, round: call.round, attempt: call.attempt };
  const known = knownDrafterErrors(rec, call);
  try {
    const res = await client.complete({
      role: 'checker',
      agent: 'checker',
      system: p.system,
      user: p.user,
      schemaName: 'claim_check',
      schema: checkerSchema(),
      temperature: 0,
      maxTokens: 2000,
      context: { role: 'checker' },
    });
    const parsed = JSON.parse(res.text) as ClaimCheckOutput;
    const findings = Array.isArray(parsed.findings) ? parsed.findings : [];
    return {
      ...base,
      findings,
      known: known.map((k) => ({ ...k, found: findings.some((f) => f.candidate === k.candidate && f.concern === k.concern) })),
      usage: res.usage,
      error: res.truncated ? 'cut off at the token limit' : null,
    };
  } catch (e) {
    return { ...base, findings: [], known: known.map((k) => ({ ...k, found: false })), usage: { input: 0, output: 0, cost: null }, error: (e as Error).message };
  }
}

export interface ClaimCheckSummary {
  answers: number;
  byRole: Record<string, { answers: number; withFindings: number; major: number; minor: number }>;
  /** errors code knows about (drafter statuses against limits) and how many the checker found */
  known: number;
  knownFound: number;
  failed: number;
  cost: number | null;
  input: number;
  output: number;
}

export function summarise(results: CheckedAnswer[]): ClaimCheckSummary {
  const s: ClaimCheckSummary = { answers: results.length, byRole: {}, known: 0, knownFound: 0, failed: 0, cost: null, input: 0, output: 0 };
  for (const r of results) {
    const b = (s.byRole[r.role] ??= { answers: 0, withFindings: 0, major: 0, minor: 0 });
    b.answers++;
    if (r.findings.length) b.withFindings++;
    b.major += r.findings.filter((f) => f.severity === 'major').length;
    b.minor += r.findings.filter((f) => f.severity !== 'major').length;
    s.known += r.known.length;
    s.knownFound += r.known.filter((k) => k.found).length;
    if (r.error) s.failed++;
    s.input += r.usage.input;
    s.output += r.usage.output;
    if (r.usage.cost != null) s.cost = (s.cost ?? 0) + r.usage.cost;
  }
  return s;
}

const cell = (t: string | null) => (t ?? '').replace(/\|/g, '\\|').replace(/\s+/g, ' ').trim();

/** A table to review by hand: is each finding a real error? (the last column is for your verdict) */
export function reviewMarkdown(results: CheckedAnswer[], model: string): string {
  const rows = results.flatMap((r) =>
    r.findings.map((f) => `| ${cell(r.run.split('-').pop() ?? r.run)} | ${r.role} r${r.round} try ${r.attempt}${r.agent && r.agent !== r.role ? ` (${r.agent})` : ''} | ${cell(f.candidate)} | ${cell(f.concern)} | ${f.severity} | ${cell(f.claim)} | ${cell(f.fact)} |  |`),
  );
  const s = summarise(results);
  return [
    `# Fact-checker test (${model})`,
    '',
    `${s.answers} answers checked · ${results.reduce((n, r) => n + r.findings.length, 0)} findings · known errors found: ${s.knownFound}/${s.known}${s.failed ? ` · ${s.failed} check(s) failed` : ''}`,
    '',
    'Mark each finding in the last column: real (the text states a wrong fact) or false alarm.',
    '',
    '| run | answer | candidate | concern | severity | claim | what the information says | real? |',
    '|---|---|---|---|---|---|---|---|',
    ...(rows.length ? rows : ['| – | – | – | – | – | no findings | – | – |']),
    '',
  ].join('\n');
}
