/*
 * What the three Task 1 agents share: the client they talk to, the record of each call, the checks shown to the
 * designer, and the loop every agent runs — ask, let code check the answer, send it back once with every problem
 * named (Task 3's fact-check pattern), keep the better answer.
 */
import type { LlmResponse } from '../../negotiation/llm';
import { parseJsonLoose, validateJson, type JsonSchema } from '../../negotiation/schema';

export type Role = 'quant' | 'qual' | 'synth';

export interface AgentRequest {
  role: Role;
  system: string;
  user: string;
  schemaName: string;
  schema: JsonSchema;
  temperature: number;
  maxTokens: number;
  /** what the rule-based agents read (a real model never sees it) */
  context: unknown;
  /** 1 = first ask, 2 = the send-back */
  attempt: number;
}

export interface AgentClient {
  readonly name: string;
  readonly model: string;
  complete(req: AgentRequest): Promise<LlmResponse>;
}

export interface AgentCall {
  attempt: number;
  system: string;
  user: string;
  text: string;
  usage: LlmResponse['usage'];
  truncated?: boolean;
  reasoning?: string | null;
  /** what code found in this answer */
  problems: string[];
}

/** what code did with an agent's answer, in plain words, for the page */
export interface Check {
  kind: 'sent_back' | 'fixed' | 'left_out' | 'open' | 'note';
  text: string;
}

export const usageOf = (calls: AgentCall[]) => ({
  calls: calls.length,
  input: calls.reduce((a, c) => a + c.usage.input, 0),
  output: calls.reduce((a, c) => a + c.usage.output, 0),
  cost: calls.reduce<number | null>((a, c) => (c.usage.cost != null ? (a ?? 0) + c.usage.cost : a), null),
});

/** Read an answer: JSON (fenced or not), checked against the schema (unknown IDs are left to the agent's checks). */
export function readJson<A>(text: string, schema: JsonSchema, fill?: (raw: unknown) => void): { answer: A | null; problems: string[] } {
  let raw: unknown;
  try {
    raw = parseJsonLoose(text);
  } catch {
    return { answer: null, problems: ['The answer is not valid JSON.'] };
  }
  fill?.(raw);
  const errs = validateJson(raw, schema, '$', { relaxIds: true });
  if (errs.length) return { answer: null, problems: errs.slice(0, 6).map((e) => `The answer does not match the format: ${e}`) };
  return { answer: raw as A, problems: [] };
}

export interface AgentSpec<A> {
  role: Role;
  schemaName: string;
  schema: JsonSchema;
  maxTokens: number;
  prompt: { system: string; user: string };
  retry: (previous: string, problems: string[]) => { system: string; user: string };
  read: (text: string) => { answer: A | null; problems: string[] };
  check: (a: A) => string[];
  context: unknown;
}

export interface Asked<A> {
  answer: A;
  /** what is still wrong with the kept answer */
  problems: string[];
  checks: Check[];
  calls: AgentCall[];
}

type Step = { answer: unknown; problems: string[]; text: string };

function finish<A>(name: string, first: Step, second: Step | null): Omit<Asked<A>, 'calls'> {
  const checks: Check[] = [];
  if (!second) return { answer: first.answer as A, problems: first.problems, checks };
  for (const p of first.problems) checks.push({ kind: 'sent_back', text: p });
  if (second.answer) {
    const still = new Set(second.problems);
    checks.push({ kind: 'fixed', text: `The second answer fixed ${first.problems.filter((p) => !still.has(p)).length} of ${first.problems.length}${second.problems.length ? `; ${second.problems.length} remain` : ''}.` });
    return { answer: second.answer as A, problems: second.problems, checks };
  }
  if (!first.answer) throw new Error(`The ${name}'s answer could not be read twice: ${second.problems[0] ?? first.problems[0]}`);
  checks.push({ kind: 'fixed', text: 'The second answer could not be read, so the first one is used.' });
  return { answer: first.answer as A, problems: first.problems, checks };
}

const NAMES: Record<Role, string> = { quant: 'Quantitative Agent', qual: 'Qualitative Agent', synth: 'Synthesizing Agent' };

/** Ask, check, send back once with the problems named; the answer that holds best is kept. */
export async function askChecked<A>(client: AgentClient, spec: AgentSpec<A>, onState?: (state: 'thinking' | 'checking' | 'sent_back', text: string) => void): Promise<Asked<A>> {
  const calls: AgentCall[] = [];
  const ask = async (attempt: number, p: { system: string; user: string }): Promise<Step> => {
    onState?.('thinking', attempt === 1 ? `${NAMES[spec.role]} is reading…` : `${NAMES[spec.role]} is answering again…`);
    const res = await client.complete({ role: spec.role, ...p, schemaName: spec.schemaName, schema: spec.schema, temperature: 0.3, maxTokens: spec.maxTokens, context: spec.context, attempt });
    onState?.('checking', 'Code is checking the answer…');
    const call: AgentCall = { attempt, system: p.system, user: p.user, text: res.text, usage: res.usage, ...(res.truncated ? { truncated: true } : {}), ...(res.reasoning ? { reasoning: res.reasoning } : {}), problems: [] };
    calls.push(call);
    const read = res.truncated ? { answer: null, problems: ['The answer was cut off before it ended.'] } : spec.read(res.text);
    const problems = read.answer ? spec.check(read.answer) : read.problems;
    call.problems = problems;
    return { answer: read.answer, problems, text: res.text };
  };
  const first = await ask(1, spec.prompt);
  let second: Step | null = null;
  if (first.problems.length) {
    onState?.('sent_back', `Code found ${first.problems.length} problem${first.problems.length === 1 ? '' : 's'}; sent back once.`);
    second = await ask(2, spec.retry(first.text, first.problems));
  }
  return { ...finish<A>(NAMES[spec.role], first, second), calls };
}

/** The same loop for an agent that answers at once (the rule-based agents in the page). */
export function askCheckedNow<A>(complete: (req: AgentRequest) => LlmResponse, spec: AgentSpec<A>): Asked<A> {
  const calls: AgentCall[] = [];
  const ask = (attempt: number, p: { system: string; user: string }): Step => {
    const res = complete({ role: spec.role, ...p, schemaName: spec.schemaName, schema: spec.schema, temperature: 0.3, maxTokens: spec.maxTokens, context: spec.context, attempt });
    const read = spec.read(res.text);
    const problems = read.answer ? spec.check(read.answer) : read.problems;
    calls.push({ attempt, system: p.system, user: p.user, text: res.text, usage: res.usage, problems });
    return { answer: read.answer, problems, text: res.text };
  };
  const first = ask(1, spec.prompt);
  const second = first.problems.length ? ask(2, spec.retry(first.text, first.problems)) : null;
  return { ...finish<A>(NAMES[spec.role], first, second), calls };
}

export const retryPrompt = (prompt: { system: string; user: string }, previous: string, problems: string[]) => ({
  system: prompt.system,
  user: `${prompt.user}\n\n## Your previous answer\n${previous}\n\n## What code found wrong with it\n${problems.map((p) => `- ${p}`).join('\n')}\n\nAnswer again in full, in the same format: fix each problem above and keep everything that was right.`,
});

export const bullet = (xs: string[]) => (xs.length ? xs.map((x) => `- ${x}`).join('\n') : '- (none)');
export const listWords = (xs: string[]) => (xs.length <= 1 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
