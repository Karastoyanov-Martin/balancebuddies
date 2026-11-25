import type { FlagKind, NegotiationRecord, ProblemNote, StanceLabel } from '../../negotiation/types';
import { download, Icon } from '../common';
import { AgentIcon, CommunityAgent } from './agents';
import { communityName, concernTitle, duration, money, paramName, roundName } from './format';
import { gatesOf } from './negotiation';
import { RichText } from './text';

type Flag = NegotiationRecord['views']['flags'][number];

/** what the fact check finds in an answer (sent back once; what is still wrong after that is recorded under its kind) */
const FACT_KINDS = new Set<FlagKind>([
  'misread_candidate', 'wrong_check', 'missing_check', 'softened_red_line', 'bad_reference', 'unexplained_retraction', 'unexplained_concession',
  'late_concern_rejected', 'unfounded_objection', 'off_role_objection', 'label_move', 'misstated_limit', 'missing_stance', 'duplicate_stance',
]);
const SENT_BACK = /sent back for (correction|a new answer)/;
/** what the chair did on its own: shown as plain notes (the round slides show them too) */
const NOTE_WORDS: Partial<Record<FlagKind, string>> = {
  revision_moved: 'Kept an option that had to stay, and listed the drafter’s revision of it as a new option',
  revision_left_out: 'Left out a revision of an option that had to stay: the table had no room',
  protected_kept: 'Put back the best-supported option, which the drafter had dropped',
  dropped_best_option: 'Put back the only option one community could accept',
  inconsistent_status: 'Reopened a concern whose community still objected because of it',
  candidate_rejected: 'Turned down an option that broke your hard limits',
  duplicate_candidate: 'Merged two identical options',
  unjustified_concession: 'Noted a community moving toward agreement without a reason',
  retraction_without_evidence: 'Noted a community turning against an unchanged option without new evidence',
  missing_response: 'The drafter did not answer every open concern for an option',
  not_owner: 'Ignored a community changing a concern that is not its own',
  summary_uncited: 'A sentence of the summary cites nothing from the record',
  summary_coverage: 'The summary leaves out a community that objects',
};
const TECHNICAL = new Set<FlagKind>(['retry', 'invalid_output', 'llm_error', 'unknown_id', 'out_of_scope_param', 'budget']);

const SAID: Record<string, string> = { met: 'fully meets', partly: 'only partly meets', not_met: 'does not meet', unclear: 'might meet' };
const TRUTH: Record<string, string> = { met: 'fully meets it', partly: 'meets it partly (inside what the community can live with, short of what it wants)', not_met: 'does not meet it' };
const STATUS: Record<string, string> = { addressed: 'met', partly: 'partly met', declined: 'not met' };
const DID: Record<StanceLabel, string> = { endorse: 'Supported', accept: 'Accepted', conditional: 'Accepted with conditions', no_stake: 'Said it has no stake in', oppose: 'Opposed', block: 'Blocked' };
const WAS: Record<StanceLabel, string> = { endorse: 'supporting', accept: 'accepting', conditional: 'accepting with conditions', no_stake: 'no stake', oppose: 'opposing', block: 'blocking' };

/** IDs a person cannot read: parameter IDs become their names (concern IDs and options are handled by RichText) */
function humanize(rec: NegotiationRecord, text: string): string {
  let t = text;
  for (const p of rec.setup.params) t = t.split(p.label).join(paramName(rec.setup, p.id));
  for (const p of [...rec.setup.params].sort((a, b) => b.id.length - a.id.length)) t = t.split(p.id).join(paramName(rec.setup, p.id));
  return t;
}

/**
 * Records from before the structured notes keep one short line per problem; the common shapes are read back into
 * notes so they read the same (anything else is shown with readable names).
 */
function parseShort(line: string): ProblemNote | null {
  let m: RegExpMatchArray | null;
  const verdict = (x: string) => x.trim().replace(' ', '_');
  if ((m = line.match(/^([A-H]): says ([KN]\d+) (met|partly|not met|unclear), but by its limit it is (met|partly|not met) \((.*)\)$/)))
    return { kind: 'wrong_check', ref: m[1], concern: m[2], said: verdict(m[3]), truth: verdict(m[4]), values: m[5] };
  if ((m = line.match(/^([A-H]): ([KN]\d+) "(addressed|partly|declined)", but (?:[A-H] (meets|does not meet) [KN]\d+'s limit|by its range [KN]\d+ is (met|partly|not met)) \((.*)\)$/)))
    return { kind: 'wrong_check', ref: m[1], concern: m[2], said: m[3], truth: m[4] ? (m[4] === 'meets' ? 'met' : 'not_met') : verdict(m[5]), values: m[6] };
  if ((m = line.match(/^([A-H]): judged "(.*)", but [A-H] v\d+ is "(.*)"$/))) return { kind: 'misread_candidate', ref: m[1], said: m[2], truth: m[3] };
  if ((m = line.match(/^([A-H]): blocks, but no red line of its own is broken$/))) return { kind: 'unfounded_objection', ref: m[1], stance: 'block' };
  if ((m = line.match(/^([A-H]): opposes, but every concern of its own is met$/))) return { kind: 'unfounded_objection', ref: m[1], stance: 'oppose' };
  if ((m = line.match(/^([A-H]): (blocks|opposes) without citing a concern of its own$/))) return { kind: 'off_role_objection', ref: m[1], stance: m[2] === 'blocks' ? 'block' : 'oppose' };
  if ((m = line.match(/^([A-H]): no stance$/))) return { kind: 'missing_stance', ref: m[1] };
  if ((m = line.match(/^([A-H]): \d+ stances/))) return { kind: 'duplicate_stance', ref: m[1] };
  if ((m = line.match(/^([A-H]) now has ([A-H]) v\d+'s changes$/))) return { kind: 'label_move', ref: m[1], said: m[2] };
  if ((m = line.match(/^([A-H]) and ([A-H]) are identical$/))) return { kind: 'duplicate_candidate', ref: m[2], said: m[1] };
  if (/compromise round: every candidate came back unchanged/.test(line)) return { kind: 'fact_check' };
  return null;
}

const PUSH_WORDS = 'Left every option unchanged in the compromise round, so it was asked once to try a compromise.';

/** One fact-check problem in plain words. */
function problemWords(rec: NegotiationRecord, n: ProblemNote, drafter: boolean): string | null {
  const k = n.concern ? `“${concernTitle(rec, n.concern)}”` : 'one of its concerns';
  const o = n.ref ? `option ${n.ref}` : 'an option';
  const values = n.values ? ` (${n.ref ?? 'it'} has ${humanize(rec, n.values).replace(/ [−-]?0%/g, ' unchanged')})` : '';
  switch (n.kind) {
    case 'wrong_check':
      if (drafter) return `Marked ${k} as ${STATUS[n.said ?? ''] ?? n.said} by ${o}; by that concern’s limit, ${n.ref ?? 'it'} ${TRUTH[n.truth ?? ''] ?? n.truth}${values}.`;
      return `Said ${o} ${SAID[n.said ?? ''] ?? n.said} ${k}; by the limit of that concern, ${n.ref ?? 'it'} ${TRUTH[n.truth ?? ''] ?? n.truth}${values}.`;
    case 'misread_candidate':
      return `Judged ${o} as “${n.said}”, but ${n.ref} is “${n.truth}”.`;
    case 'missing_check':
      return `Did not say whether ${o} meets ${k}.`;
    case 'softened_red_line':
      return `${n.stance ? DID[n.stance] : 'Accepted'} ${o}, although it crosses its red line ${k}.`;
    case 'unfounded_objection':
      return n.stance === 'block' ? `Blocked ${o}, although it crosses none of its red lines.` : `Opposed ${o}, although by their limits it meets every one of its concerns.`;
    case 'off_role_objection':
      return `${n.stance === 'block' ? 'Blocked' : 'Opposed'} ${o} without naming which of its own concerns it fails.`;
    case 'unexplained_retraction':
    case 'unexplained_concession':
      return `Went from ${WAS[(n.said ?? '') as StanceLabel] ?? n.said} to ${WAS[(n.stance ?? '') as StanceLabel] ?? n.stance} on ${o}, unchanged since round ${n.truth}, without saying what changed.`;
    case 'bad_reference':
      return `Cited something that does not exist or that it was not shown${n.ref ? ` (on ${o})` : ''}.`;
    case 'late_concern_rejected':
      return 'Raised a new concern that did not qualify: after the start, a new concern must be important or a red line and follow from a new change or new evidence.';
    case 'label_move':
      return `Put option ${n.said}’s earlier changes under label ${n.ref}; each option keeps its own line of revisions.`;
    case 'duplicate_candidate':
      return `Wrote ${o} identical to option ${n.said}.`;
    case 'misstated_limit':
      return n.said === 'keep'
        ? `Stated the limit for ${k} so that keeping ${n.ref ? paramName(rec.setup, n.ref) : 'the number'} as it is would not meet it, although it wants it kept.`
        : `Stated the limit for ${k} the wrong way round: it wants ${n.said === 'increase' ? 'an increase' : 'a cut'} to ${n.ref ? paramName(rec.setup, n.ref) : 'a number'}, but by the numbers it gave, no change would meet it.`;
    case 'missing_stance':
      return `Gave no answer on ${o}.`;
    case 'duplicate_stance':
      return `Gave two different answers on ${o}.`;
    case 'fact_check':
      return PUSH_WORDS;
    default:
      return null;
  }
}

/**
 * The full messages behind a flag, one per problem (the detail keeps every one; the short line stops after three).
 * A sent-back flag starts "who: N problem(s) sent back … — "; a leftover one "Community — ".
 */
const flagItems = (rec: NegotiationRecord, f: Flag) => {
  const text = f.detail;
  const sent = text.match(/^[^—]*?sent back for (?:correction|a new answer) — /)?.[0];
  const community = rec.setup.communities.map((c) => `${c.name} — `).find((h) => text.startsWith(h));
  const head = sent ?? community;
  return (head ? text.slice(head.length) : text).split(' | ').map((x) => x.trim()).filter(Boolean);
};

/** The full message an agent was told (records from before the structured notes), read back into a note. */
function parseLong(line: string): ProblemNote | null {
  let m: RegExpMatchArray | null;
  const verdict = (x: string) => (x.startsWith('partly') ? 'partly' : x.trim().replace(' ', '_'));
  if ((m = line.match(/^([A-H]): you say ([KN]\d+) is (met|partly|not met|unclear), but [KN]\d+'s limit is ".*" and [A-H](?: v\d+)? has (.*) — so [KN]\d+ is (met|not met|partly met)/)))
    return { kind: 'wrong_check', ref: m[1], concern: m[2], said: verdict(m[3]), truth: verdict(m[5]), values: m[4] };
  if ((m = line.match(/^([A-H]): you answered ([KN]\d+) "(addressed|partly|declined)", but [KN]\d+'s limit is ".*" and [A-H](?: v\d+)? has (.*) — so [KN]\d+ is (met|not met|partly met)/)))
    return { kind: 'wrong_check', ref: m[1], concern: m[2], said: m[3], truth: verdict(m[5]), values: m[4] };
  if ((m = line.match(/^([A-H]): you judged "(.*)", but [A-H] v\d+ is "(.*)" — /))) return { kind: 'misread_candidate', ref: m[1], said: m[2], truth: m[3] };
  if ((m = line.match(/^([A-H]): add a check for your concern ([KN]\d+)$/))) return { kind: 'missing_check', ref: m[1], concern: m[2] };
  if ((m = line.match(/^([A-H]) breaks your red line ([KN]\d+)/))) return { kind: 'softened_red_line', ref: m[1], concern: m[2] };
  if ((m = line.match(/^([A-H]): you block it, but none of your red lines is broken/))) return { kind: 'unfounded_objection', ref: m[1], stance: 'block' };
  if ((m = line.match(/^([A-H]): you oppose it, but by its limits every concern of yours is met/))) return { kind: 'unfounded_objection', ref: m[1], stance: 'oppose' };
  if ((m = line.match(/^([A-H]): you (block|oppose) it without citing a concern of yours/))) return { kind: 'off_role_objection', ref: m[1], stance: m[2] as StanceLabel };
  if ((m = line.match(/^([A-H]) has not changed since you (accepted|endorsed) it in round (\d+); to (make it conditional|oppose|block) now/)))
    return { kind: 'unexplained_retraction', ref: m[1], said: m[2] === 'endorsed' ? 'endorse' : 'accept', truth: m[3], stance: m[4] === 'make it conditional' ? 'conditional' : (m[4] as StanceLabel) };
  if ((m = line.match(/^([A-H]) has not changed since your (\w+) in round (\d+); to (\w+) it now/)))
    return { kind: 'unexplained_concession', ref: m[1], said: m[2], truth: m[3], stance: m[4] as StanceLabel };
  if ((m = line.match(/^([A-H]): you gave no stance/))) return { kind: 'missing_stance', ref: m[1] };
  if ((m = line.match(/^([A-H]): you gave \d+ stances/))) return { kind: 'duplicate_stance', ref: m[1] };
  if ((m = line.match(/^([A-H]) now has the changes ([A-H]) v\d+ had/))) return { kind: 'label_move', ref: m[1], said: m[2] };
  if ((m = line.match(/^([A-H]) and ([A-H]) are identical/))) return { kind: 'duplicate_candidate', ref: m[2], said: m[1] };
  if ((m = line.match(/^([KN]\d+) · ([\w.@-]+): your community wants (a cut|an increase|the number kept)/)))
    return { kind: 'misstated_limit', concern: m[1], ref: m[2], said: m[3] === 'a cut' ? 'cut' : m[3] === 'an increase' ? 'increase' : 'keep' };
  if (/^new concern: /.test(line)) return { kind: 'late_concern_rejected' };
  if (/^([A-H]: )?(concern|evidence|event) \S+ (does not exist|is not one of your concerns)|you were not shown evidence|is not (a concern|an evidence|a round-event) ID/.test(line)) return { kind: 'bad_reference', ref: line.match(/^([A-H]):/)?.[1] };
  if (/this is the compromise round and every candidate came back unchanged/.test(line)) return { kind: 'fact_check' };
  return null;
}

/** whose answer a flag is about: a community (by its representative or itself), the drafter, or the chair */
function whoOf(rec: NegotiationRecord, actor: string | undefined): { kind: 'community'; id: string } | { kind: 'drafter' } | { kind: 'other'; name: string } {
  if (!actor) return { kind: 'other', name: 'The chair' };
  const c = rec.setup.communities.find((x) => x.id === actor || x.representatives.some((r) => r.id === actor));
  if (c) return { kind: 'community', id: c.id };
  if (actor === 'drafter') return { kind: 'drafter' };
  if (actor === 'rapporteur') return { kind: 'other', name: 'The summary' };
  if (actor === 'developer') return { kind: 'other', name: 'Hard-limit check' };
  return { kind: 'other', name: actor.startsWith('round0') ? 'A community' : 'The chair' };
}

interface Entry {
  key: string;
  round: number;
  who: ReturnType<typeof whoOf>;
  /** what was sent back (plain words) */
  sent: string[];
  /** what was still wrong after the one re-ask */
  left: string[];
}

/** The fact check as a person reads it: per round and per agent, what was sent back and whether it was put right. */
/** the flags with their round and actor (records saved before 23 Nov keep those only on the events) */
const flagsOf = (rec: NegotiationRecord): Flag[] =>
  rec.events.flatMap((e) => (e.type === 'flag' ? [{ ...e.data, event: e.id, round: e.round, actor: e.actor }] : []));

function factEntries(rec: NegotiationRecord): Entry[] {
  const fl = flagsOf(rec);
  const keyOf = (f: Flag) => {
    const w = whoOf(rec, f.actor);
    return `${f.round ?? 0}|${w.kind === 'community' ? w.id : w.kind === 'drafter' ? 'drafter' : w.name}`;
  };
  const entries = new Map<string, Entry>();
  const at = (f: Flag) => {
    const k = keyOf(f);
    if (!entries.has(k)) entries.set(k, { key: k, round: f.round ?? 0, who: whoOf(rec, f.actor), sent: [], left: [] });
    return entries.get(k)!;
  };
  const words = (f: Flag, drafter: boolean) => {
    const items = flagItems(rec, f);
    // new records: every problem in structured form; older ones: each full message read back (else its short line)
    if (f.problems?.length) return f.problems.map((p, i) => problemWords(rec, p, drafter) ?? humanize(rec, items[i] ?? f.short ?? f.detail));
    return items.map((x) => {
      const n = parseLong(x) ?? parseShort(x);
      return (n && problemWords(rec, n, drafter)) ?? humanize(rec, x);
    });
  };
  for (const f of fl) {
    if ((f.kind === 'fact_check' || f.kind === 'retry') && SENT_BACK.test(f.detail)) {
      const e = at(f);
      e.sent.push(...words(f, e.who.kind === 'drafter'));
    } else if (FACT_KINDS.has(f.kind)) {
      const e = at(f);
      e.left.push(...words(f, e.who.kind === 'drafter'));
    } else if (f.kind === 'invalid_output' && /could not be used|still points against/.test(f.detail)) {
      at(f).left.push(humanize(rec, f.short ?? f.detail).replace(/^[^:]*: /, ''));
    }
  }
  return [...entries.values()].sort((a, b) => a.round - b.round || a.key.localeCompare(b.key));
}

function Who({ rec, who }: { rec: NegotiationRecord; who: Entry['who'] }) {
  if (who.kind === 'community')
    return <><CommunityAgent rec={rec} id={who.id} /><b>{communityName(rec.setup, who.id)}</b></>;
  if (who.kind === 'drafter') return <><AgentIcon mark="Dr" color="#334155" size={18} title="The drafter" /><b>The drafter</b></>;
  return <b>{who.name}</b>;
}

/** What the chair checked: the fact check in plain words, the chair's own moves, the technical side, and the answer key. */
export function Checks({ rec }: { rec: NegotiationRecord }) {
  const gates = gatesOf(rec);
  const entries = factEntries(rec);
  const pushOnly = (e: Entry) => e.sent.length > 0 && e.sent.every((t) => t === PUSH_WORDS);
  const corrected = entries.filter((e) => e.sent.length && !e.left.length && !pushOnly(e)).length;
  const pushes = entries.filter((e) => !e.left.length && pushOnly(e)).length;
  const stillWrong = entries.filter((e) => e.left.length).length;
  const flags = flagsOf(rec);
  const notes = flags.filter((f) => NOTE_WORDS[f.kind]);
  const technical = flags.filter((f) => TECHNICAL.has(f.kind) && !SENT_BACK.test(f.detail) && !/could not be used|still points against/.test(f.detail));
  const rounds = [...new Set(entries.map((e) => e.round))];
  return (
    <details className="card neg-fold">
      <summary>
        <b>What the chair checked</b>{' '}
        {corrected > 0 && <span className="chip good">{corrected} {corrected === 1 ? 'answer' : 'answers'} corrected</span>}{' '}
        {stillWrong > 0 && <span className="chip bad">{stillWrong} still wrong</span>}{' '}
        {pushes > 0 && <span className="chip">{pushes === 1 ? 'drafter pushed to compromise' : `${pushes} pushes to compromise`}</span>}{' '}
        {!entries.length && <span className="chip">nothing to correct</span>}{' '}
        {gates && <span className="chip">{gates.filter((g) => g.pass).length}/{gates.length} test checks</span>}
      </summary>
      <p className="small muted" style={{ marginTop: 8 }}>
        Code checks every answer against the options on the table and the limits each community stated. An answer with a problem goes back once; whatever is still wrong after that stays on the record.
      </p>
      {rounds.map((r) => (
        <div key={r} className="neg-checks-round">
          <h4>{roundName(r)}</h4>
          {entries.filter((e) => e.round === r).map((e) => (
            <div key={e.key} className="neg-check">
              <div className="neg-head">
                <Who rec={rec} who={e.who} />
                <span className="grow" />
                {e.left.length ? (
                  <span className="chip bad">still wrong after one re-ask</span>
                ) : pushOnly(e) ? (
                  <span className="chip">asked again</span>
                ) : e.sent.length ? (
                  <span className="chip good">corrected</span>
                ) : null}
              </div>
              {e.sent.length > 0 && (
                <ul className="neg-check-list">
                  {e.sent.map((t, i) => <li key={i}><RichText text={t} rec={rec} /></li>)}
                </ul>
              )}
              {e.left.length > 0 && (
                <ul className="neg-check-list bad">
                  {e.left.map((t, i) => <li key={i}><RichText text={t} rec={rec} /></li>)}
                </ul>
              )}
            </div>
          ))}
        </div>
      ))}
      {notes.length > 0 && (
        <details className="neg-sub">
          <summary>What the chair did on its own <span className="tiny muted">({notes.length})</span></summary>
          <ul className="neg-check-list">
            {notes.map((f, i) => (
              <li key={i}>
                <b>{roundName(f.round ?? 0)}:</b> {NOTE_WORDS[f.kind]}.
                <div className="tiny muted"><RichText text={humanize(rec, f.short ?? f.detail)} rec={rec} /></div>
              </li>
            ))}
          </ul>
        </details>
      )}
      {technical.length > 0 && (
        <details className="neg-sub">
          <summary>Technical <span className="tiny muted">({technical.length}: answers that could not be read and were asked again, failed calls)</span></summary>
          <ul className="neg-check-list">
            {technical.map((f, i) => <li key={i} className="tiny"><b>{roundName(f.round ?? 0)}:</b> {humanize(rec, f.short ?? f.detail)}</li>)}
          </ul>
        </details>
      )}
      {gates && (
        <details className="neg-sub">
          <summary>Test checks for this scenario <span className="tiny muted">({gates.filter((g) => g.pass).length}/{gates.length} passed — the answer key of a seeded scenario)</span></summary>
          <table className="t">
            <tbody>
              {gates.map((g) => (
                <tr key={g.id}>
                  <td style={{ width: 22 }}>{g.pass ? <span style={{ color: 'var(--good)' }}><Icon.check /></span> : <span style={{ color: 'var(--bad)' }}><Icon.x /></span>}</td>
                  <td><b>{g.id}</b> {g.name}<div className="tiny muted">{g.detail}</div></td>
                </tr>
              ))}
            </tbody>
          </table>
        </details>
      )}
      <h4 style={{ marginTop: 12 }}>Run</h4>
      <p className="small">
        {rec.usage.calls} calls · {(rec.usage.inputTokens + rec.usage.outputTokens).toLocaleString()} tokens · {money(rec.usage.cost)} · {duration(rec.startedAt, rec.finishedAt)} · seed {rec.config.seed}
      </p>
      <p className="tiny muted" style={{ marginTop: 4 }}>
        {rec.config.setup ? `advocates: ${rec.config.setup.advocates} | drafter: ${rec.config.setup.drafter}` : rec.config.model} · prompts {rec.config.promptVersion}
      </p>
      <button className="btn sm" style={{ marginTop: 8 }} onClick={() => download(`${rec.runId}.json`, JSON.stringify(rec, null, 1))}>
        <Icon.download /> Download this record
      </button>
    </details>
  );
}
