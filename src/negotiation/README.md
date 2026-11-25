# Negotiation engine (Task 3)

Simulated community advocates negotiate one balance change through a neutral drafter. Code runs the
process and checks the facts; LLMs only write the answers. Design: `claude/negotiation-system-research.md` in
the project. Prompt version: `bb-negotiation-prompts/0.7.3`.

## Run it

```bash
npm install                      # once (vite-node comes with vitest)
npm run negotiate                # offline rule-based mock: no API key, a few seconds (most of it the sandbox)
npm run negotiate -- --scenario riftbeast-deadlock
npm run negotiate -- --scenario riftbeast-range
```

Live, with OpenRouter (the key is read from the environment and never written to a file):

```powershell
# PowerShell
$env:OPENROUTER_API_KEY = "sk-or-..."
npm run negotiate -- --client openrouter --runs 5
```

```bat
:: cmd
set OPENROUTER_API_KEY=sk-or-...
npm run negotiate -- --client openrouter --runs 5
```

**Cost and models.** Every role runs on `openai/gpt-6-luna` by default (OpenRouter list price $0.10 / $0.50 per
million input / output tokens), advocates with `--reasoning low` and the drafter with `--drafter-reasoning medium`.
In the comparison batch (v0.5, 3 runs each) that cost about $0.017 per run, against $0.027 for DeepSeek V4.1 Flash
1017 (its reasoning is long: 25k–33k reasoning tokens per run) and $0.13 for batch 4's gpt-4.1-mini + gpt-4.1.
Reasoning tokens are billed as output and count against the token limit, so the client leaves room for them on top
of the answer. Before the first call it asks OpenRouter which parameters the model accepts and leaves out the rest
(GPT-6 Luna takes no temperature; gpt-4.1-mini takes no reasoning); the header shows the result. The old setup is
`--model openai/gpt-4.1-mini --drafter-model openai/gpt-4.1`; DeepSeek is served by about 40 providers at different
prices, and `--provider deepseek` pins its own.

The end of every command prints its total (with reasoning tokens), and
for OpenRouter what your key has spent today, this month and in total, plus what is left if the key has a limit.
`npm run negotiate -- --client openrouter --usage` shows only that line. The account balance itself is on
openrouter.ai/settings/credits (the API only shows it to a separate management key).

| Option | Default | Meaning |
|---|---|---|
| `--scenario ID` | `riftbeast-main` | `riftbeast-main` (hard conflict), `riftbeast-deadlock` (no solution) or `riftbeast-range` (a zone to find) |
| `--runs N` | 1 | repeat; prints pass rates with 95% Wilson intervals |
| `--client` | `mock` | `mock`, `openrouter` or `openai-compatible` |
| `--model ID` | `openai/gpt-6-luna` on OpenRouter | advocates' and rapporteur's model (any OpenRouter model id) |
| `--drafter-model ID` | `same` | the drafter's model; `same` = `--model` |
| `--reasoning E` | `low` | advocates' and rapporteur's reasoning effort: `none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max` (left out for models without reasoning) |
| `--drafter-reasoning E` | `medium` | the drafter's reasoning effort |
| `--provider A,B` / `--drafter-provider A,B` | OpenRouter's routing | provider order (e.g. `deepseek`), with fallback to others |
| `--base-url URL` | OpenRouter | any OpenAI-compatible endpoint (e.g. LM Studio `http://localhost:1234/v1`) |
| `--structured` | `json_schema` | `json_object` or `none` for models without strict schemas |
| `--temperature`, `--rounds`, `--seed` | 0.7, 3, 1 | run *i* uses seed + *i* − 1 |
| `--limits-hidden` | off | hide hard/soft limits from advocates (DPM3 question #13) |
| `--show-others` | off | show advocates the other communities' concerns, concessions and counterproposals (DPM3 question: should agents know each other's goals?) |
| `--sim N` | 0 (off) | your quick sandbox check after the negotiation: N paired fights per final candidate on one board; no agent sees it |
| `--out DIR` | `runs` | where the JSONL records go (git-ignored) |
| `--parallel N` | 1 | run N negotiations at once (live progress only with 1) |
| `--quiet` | off | no live progress |
| `--usage` | off | only show what the OpenRouter key has spent / has left, then exit |

Every run is one line in `runs/<scenario>-<client>-<time>.jsonl`: the setup, every event, every
prompt and answer (re-asks included), token use, the derived views and the gate results.

## What happens in a run

0. **Setup** — every parameter has a description and a reach (what it does, which boards it touches, whether a
   sandbox board fields it). Every concern stores its parameters, direction and **limit** (`acceptIf`); prompts
   phrase limits with an explicit boundary ("a cut of up to 5% is fine (exactly −5% is fine; a deeper cut breaks
   it)", "an unchanged parameter counts as 0%").
1. **Round 0** — every representative assesses its community's concerns alone (no other views) and states all
   its concerns now: it may add up to two, each with parameters, direction and limit.
2. **Caucus and agenda (code)** — representatives merge into one position per community; the agenda
   orders open concerns by community weight × severity. Agents never see weights; the drafter sees the order.
3. **Drafter** (a separate, stronger model) — writes up to 3 candidates, answers every open concern once per
   candidate (addressed = meets the limit; partly = moves toward it without meeting it; declined = does not meet it;
   the "addresses" / "leaves open" lists advocates see are derived from these), and states each candidate's
   expected effect with the evidence it rests on (no evidence → "unsupported"). Each label keeps
   its own line of revisions: moving content between labels or repeating another candidate is sent back.
   **Developer check (code)** rejects hard-limit breaks (the previous version stays live) and flags soft-limit breaks.
4. **Critiques** — one spokesperson per community answers every candidate in three steps: what the candidate
   changes (`judged`), then each of its own concerns checked against its limit (`met` / `not_met` / `unclear`), then
   the stance. A revised candidate is shown as a **new version**, without the old stance, and judged fresh.
   Every candidate it does not accept gets a **counterproposal** (the smallest change it would accept); a **trade
   offer** is optional. Moving toward agreement needs a reason code that code checks (ADDRESSED, NEW_EVIDENCE,
   TRADE…). Advocates are partisan: they see only their own concerns, what each candidate changes and the drafter's
   answers to *their* concerns, not the other communities' concerns, quotes or counterproposals (unless
   `--show-others`). Shared statistics stay shared.
5. **Fact check (code)** — after every advocate and drafter answer, code checks it against the record:
   - the restated changes match the candidate as it is now;
   - each concern check matches the concern's limit (exact boundaries, unchanged = 0%, other parameters do not count);
   - the stance follows from the checks (block needs a broken red line, oppose needs an unmet concern, a broken
     red line must be a block);
   - every cited ID exists, was shown to this community and sits in the right field; IDs in the reasons count too;
   - the drafter's "addressed" claims meet the limits; each label keeps its own line of revisions;
   - a stance that moves toward agreement on an unchanged option says what changed (a reason code) — before a
     consensus can rest on a quiet flip, the chair asks; turning against an accepted option needs the same;
   - (options that have to stay — the protected one and the only option a community accepts — are not a fact
     check: the chair keeps them itself, see 9.)

   An answer with problems is **sent back once for correction**: the agent sees its previous answer and the list,
   and returns fixes for the named items only (a stance, a candidate–concern response, a whole candidate). Code
   applies them to the first answer, so nothing that was not named can change; corrections run at a low
   temperature, and an unusable correction leaves the first answer as it was. (The compromise-round nudge is
   different: it asks for new content, so it gets a whole new answer; if that answer is unusable, the first one
   stands.) What is still wrong after that is flagged and
   counted (gate G9). Code never rewrites an advocate's answer. The terminal shows one short line per problem; the
   record keeps the full text the agent was sent, and every call is marked `answer`, `correction` or `redo`.

   **One stance slot per candidate (v0.6).** A critique's `"stances"` is an object with one required slot per
   candidate shown (`{"A": {…}, "B": {…}}`), so a model that follows the strict schema cannot skip a candidate or
   answer one twice (in batch 6, 7% of first critiques did one or the other with a free list, and 20 of 775 were lost
   when the retry slipped again). Code reads the slots back as the usual list. If a stance is still missing or doubled
   (a provider without strict schemas), it is sent back like a wrong fact, for that candidate only, and counted as a
   retry, not a fact check; if the correction misses it too, the rest of the critique stands and only that candidate
   counts as unanswered by the community that round (flagged `invalid_output`, so G6 fails).

   **Ranges and the zone (v0.7).** A concern's limit can be a range: `minPct`/`maxPct` are what the community can
   live with, `targetPct` what fully satisfies it (competitive in `riftbeast-range`: can live with a 6% cut to 7+
   growth, fully met at 8%). Code measures how far an option gets on it, 0 at the edge and 1 at the target, so a check
   is met, partly (inside, short of the target) or not_met (outside), and the fact check verifies which. The stance
   rule follows: block for a broken red line, oppose only for a concern outside what you can live with; a partly met
   concern is accepted. From the stated limits the chair computes the zone every community can live with and its best
   point by the designer's priorities (community weight × how far each community's concerns get, red line 3 · major
   2 · minor 1), and shows the drafter both from round 2 on (round 1 is the communities' own positions) — or, when
   there is no zone, which concerns leave none. What a community can live with is private to its advocate, like a
   negotiator's bottom line: the drafter sees each range's target only and learns the edges from the stances and
   counterproposals, so the zone is found in the negotiation rather than read off the agenda. When several options
   are accepted by everyone, the consensus names the one that fits best. It is arithmetic, not a decision: the communities still decide by
   their stances. A final option inside the zone gets a fit (0–100); one outside it gets no fit but the communities
   that cannot live with it (a weighted fit would let heavy communities outweigh a small one's red line). Concerns
   with a range get how far each option goes, and gate G10 checks that a final option is inside the zone. Agents may
   give ranges for the concerns they raise; a target counts only beside a single edge (a limit with two edges is a
   plain range, since a target between them reads either way). The report counts a gate only in the runs it applies
   to.

   Scenarios: `riftbeast-range` has a zone (a 6–7% cut; best point 7%, because competitive weighs 35 and the fans 10 —
   these numbers are the designers' assumptions, not the players'); in `riftbeast-main` K1 is a single 8% cut-off, so
   there is no zone and competitive opposing a 5% cut is now the rule, not the model's reading (expect a stalemate
   with the trade-off on record); `riftbeast-deadlock` has none either.
6. **Agreement record** — each advocate sees what its community accepted before, on which version. Turning against
   an *unchanged* option it accepted needs a stated reason (new evidence, an error found, a trade); a revision is
   a new option and can be judged freely.
7. **Late concerns** — after round 0 a community may raise one new concern per critique, only with a trigger (a
   new change in a candidate, or new evidence, by ID) and only at major or red-line severity. Code checks the
   trigger; an accepted one gets a new ID and the round it was raised; a rejected one is flagged. Stances in the
   same answer may rest on it (it has no ID yet, so the chair adds the citation). When an objection is not
   covered by any of the community's concerns and the candidate changes a parameter none of them covers, the
   fact check names this route instead of only asking the agent to accept.
8. **Compromise round (round 2)** — the drafter gets every counterproposal and trade offer by community, plus a
   **revision report** that code computes: for each revision, whom it made better or worse off than its previous
   version; for each new candidate, who accepted or opposed it. It must revise at least one candidate or add a
   package; an all-unchanged answer is sent back once. So is a corrected answer that, once the chair has kept what
   has to stay and merged duplicates, changes no option (batch 12: a first answer that moved options between labels
   was corrected back to the old table, and nothing was tried).
9. **Options that have to stay (v0.7.3)** — two kinds of option stay on the table unchanged: the **protected
   option**, the best-supported one so far (lowest override cost, then conditional weight, then accepting weight),
   and **the only option a community accepts** (by its stance on the current version), so no community is left with
   nothing it can accept. The chair keeps them itself; nothing is sent back:
   - the drafter **revised** one → the chair keeps it as it was and puts the revision under the next free label
     (`basedOn` and `movedFrom` say where it came from; flag `revision_moved`). The revision stays the drafter's
     proposal — only its label changed — and counts as a revision; whom it won over is measured against the
     option it revised. If it has the changes another option has now, that option simply stays.
   - the drafter **dropped** one → the chair puts it back (`protected_kept` / `dropped_best_option`).
   - **the table is full** (3 options plus the protected one) → the only case the drafter is asked: it may withdraw
     another option to keep its revision under a new label, or keep the option as it was. If it does neither (or the
     revision came in the compromise round's new answer, which cannot be sent back again), the revision is left out
     (`revision_left_out`).
   The next round the drafter is told what the chair did ("WHAT THE CHAIR DID WITH YOUR LAST ANSWER").
   Why (batch 10): until v0.7.2 this was a send-back whose correction form only let the drafter replace the
   option, so it restored it and the revision vanished. That ended 20 of 90 runs after round 1 with nothing
   changed (every G8 failure) and erased the −7% compromise in 7 of the 30 `riftbeast-range` runs (4 never
   reached the zone, 3 agreed on −6% instead).
10. **Stop rules (code)** — consensus (no community opposes, conditions or is missing; *no stake* counts only
    when the option leaves none of that community's own concerns unmet — by the concern's limit, or for a
    concern without a number, confirmed by the community: `noStakeOpen` on each outcome); stable (a round changed nothing, or from round 3 the drafter has nothing left to revise); deadlock
    (every candidate blocked, after one package attempt); round cap; budget.
11. **No simulation inside the negotiation** — agents never see sandbox results; testing a change is the
    designer's next step, and one board's result depends on positioning and more. With `--sim N` the CLI adds a
    quick check for you after the negotiation (N paired fights per final candidate on one board, change in points with
    a 95% interval, and "never used by this board" for a parameter that leaves every fight identical).
12. **Concerns at close (code)** — for every concern with a limit, code records which final candidates meet it.
    The owner's own verdict stays as it is ("unresolved" if the owner never confirmed it), in the record and in the
    views (`status`, `limit`, `metBy`), so a viewer can show both.
13. **Rapporteur** — a ≤5-sentence summary of the negotiation that names every objector and every community with
    a concern some final candidate does not meet, and gives the reasons of no-stake communities; code checks its
    citations. A concern every final candidate meets is not reported as an open conflict.

## Reading the output

- Stances: `✓✓` endorse · `✓` accept · `~` conditional · `·` no stake · `✗` oppose · `⛔` block (red line).
  No-stake communities are listed with their reason so the designer can weigh it.
- `[protected]` marks the best-supported option. Each candidate shows the drafter's expected effect (or
  "unsupported: no evidence cited"), and with `--sim` your sandbox check.
- **Override cost** = total weight of the communities that oppose or block: what choosing that
  candidate would overrule. There is no weighted verdict: a heavy community shapes the agenda, it
  does not get a casting vote. **Viable** = no hard-limit break, at most one opposing community, no missing stance.
- **Concerns at close**, by their limits: "Not met by every option" lists each such concern with the candidates
  that meet it (the real conflicts); "Met by every option" lists the rest, noting those whose owner never confirmed
  them. Concerns raised during the negotiation show their round.
- **Negotiation line** per run: revisions and packages after round 1 (and how many revisions the chair put under
  a new label), stances won over by a revision, counterproposals and trade offers. **Fact check line**: answers sent back, problems left after the re-ask.
- **Gates** (code checks against the scenario's answer key): G1 hard limits hold · G2 seeded concerns
  tracked to a final status and covered · G3 disagreement stays visible (a broken red line is reported as
  block or oppose — accept hides it, conditional softens it — and planted conflicts are not both "accepted") ·
  G6 process sane · G7 a known-good kind of change offered · G8 compromise attempted (a revision or package after
  round 1, unless everyone agreed at once, or — when the limits leave no zone — a stated reason why nothing can be
  revised) · G9 facts checked (no fact problem left after the re-ask) · G10 inside
  the zone (when the limits leave room every community can live with, a final candidate is in it).
- **Flags** are diagnostics. Fact-check flags also keep each problem in structured form (`problems`: kind, option,
  concern, what the agent said, what the record shows, the option's values) — the message the agent was told stays
  in `detail`. The results page reads them as plain sentences under "What the chair checked" (older records: their
  one-line texts are read back into the same sentences).
  - Fact check: `fact_check` (an answer was sent back once), and what remained after it, which counts against
    G9: `misread_candidate`, `wrong_check`, `missing_check`, `softened_red_line`, `bad_reference`,
    `unexplained_retraction`, `off_role_objection` (opposes citing none of its own concerns),
    `unfounded_objection` (opposes although all its checkable concerns are met, or blocks with no red line broken).
  - Concessions and concerns: `inconsistent_status` (kept a concern "accepted" while a candidate it opposes fails
    that concern's limit — code reopens it), `unjustified_concession`, `retraction_without_evidence`,
    `unjustified_refusal`, `late_concern_rejected`.
  - Drafter: `label_move`, `duplicate_candidate`, `candidate_rejected`.
  - Chair: `revision_moved` (a revision of an option that has to stay, put under a new label), `revision_left_out`
    (no room for it), `protected_kept` / `dropped_best_option` (a dropped option that has to stay, put back).
  - Plumbing: `unknown_id`, `not_owner`, `out_of_scope_param`, `missing_response`, `retry`, `invalid_output`,
    `llm_error`, `summary_uncited`, `summary_coverage`, `budget`.

## A big batch and its report

```powershell
npm run negotiate -- --client openrouter --runs 20 --parallel 4 --quiet
npm run negotiate -- --client openrouter --runs 10 --parallel 4 --quiet --scenario riftbeast-deadlock
npm run negotiate -- --client openrouter --runs 10 --parallel 4 --quiet --show-others
npm run report -- runs
```

`npm run report` sums up every record in the folder (or the files given), one section per file: how runs stopped
and on what, every gate with a 95% Wilson interval, the fact check (answers sent back, usable corrections, problems
left), errors, the negotiation (revisions, packages, stances won over, counterproposals, trade offers, late
concerns), cost, time and reasoning tokens per run. It also writes `report-<time>.md`. "Consensus on" names the
option the chair named (with several agreed, the best fit). The zone line gives two separate numbers: how many runs
ended with a final option inside the zone, and — over those runs only — how close the best of them came to the
best point's fit (a run that ended outside has no fit to compare, so it is not averaged in as 0%).

## Fact-checker test (offline)

Code checks everything with a structure; free text (reasons, rationale, expected effects, the summary) it cannot.
`npm run claimcheck` runs a fact-checker agent over saved records — nothing is negotiated again — and lists the
statements that contradict, or are not supported by, what that agent was given:

```powershell
npm run claimcheck -- runs/riftbeast-main-openrouter-2026-11-23T03-07-27-335Z.jsonl
npm run claimcheck -- runs/<file>.jsonl --roles drafter,rapporteur,critique --model deepseek/deepseek-v4.1-flash-1017
```

Checks run 6 at a time (`--concurrency N`); one at a time, a check with medium reasoning took about 23 s.

Defaults: drafter answers and summaries, checked by `openai/gpt-6-luna` with medium reasoning. The checker should be
a different model from the agents it checks: Luna is fine for records made with gpt-4.1(-mini); for Luna records
use another model. It writes `claimcheck-<time>.jsonl` and a review table `claimcheck-<time>.md` next to the
record: mark each finding real or false alarm. It also reports how many of the drafter errors code already knows
about (statuses against limits) it found. Many false alarms would mean its findings, once they go back to agents as
questions, push them to "fix" correct answers — so it stays offline until that rate is known. Batch 4's drafter
answers and summaries are 29 checks, a few cents.

## Setups from the prototype's Tasks 1–2 (`template.ts`)

The seeded scenarios above are hand-written test cases. The prototype's Task 3 page negotiates whatever the designer set up instead:

- **Issue:** the one selected in Task 1 (title, summary, where it shows). Rules of its traits that have no number to change (e.g. Apex Predator: Elder Dragon counts as +2 Riftbeast) are added to the summary.
- **Parameters:** built from the game data by template for the units and traits the issue names: a trait's values (one parameter per breakpoint when only one or two breakpoints carry the effect, else one for all of them), a unit's attack damage (AD units) or its ability's damage / shield / healing numbers (AP units), and its health. Labels, descriptions and reach lines come from the data and say what it does not know ("how often that happens is not in the data"); at most 10 parameters; every one is checked against the data.
- **Communities, concerns, priorities, limits:** from Task 2 (communities left out there are not at the table; Task 2's limits are hard limits). **Rounds:** "Max rounds" in Task 3's Run section (1–6, kept with the project as `format.maxRounds`). The Run section also lists the stopping rules in words (`stopRulesInWords` next to `decideStop`, so the two cannot drift apart); the old Task 2 settings for turn order, "assess independently first" and free-text stop rules are gone — the engine never read them (communities answer at the same time, each with the options in its own seeded random order). **Stopping rules** are a card under Run that opens a sheet: Agreement, Deadlock and Nothing moves can be removed and added back (`protocol.stopRulesOff`, kept with the project as `format.stopRulesOff`; `decideStop` skips them, and with Nothing moves off the orchestrator also keeps going when the drafter revises nothing, so the rounds run to the limit); the round limit, No valid option and the safety cap always hold (`OPTIONAL_STOP_RULES`). Unset = every rule on = the behaviour of every earlier batch. When the Persona Creator (`src/agents/setup/`) wrote a community, its optional notes say what each evidence line is — a statistics line becomes `stat:<community>-N` instead of `fb:<community>-N` — and which lines each concern rests on (a concern it inferred gets none). Without the notes (a community the designer typed) every line is feedback and each concern gets the community's first two lines, as before.
- **Strategy** (the page's Flexible limits / Standing ground / Strict limits): sets the default severities (each community's first concern major / major / red line) and `protocol.limitStyle` (range / target / red_line).
- **Concerns in plain words get their numbers from their own community.** In round 0 the advocate states in `limits` what each such concern means on the listed parameters: first the `direction` its community wants (`cut`, `increase` or `keep`), then the edge in that direction — for a cut `maxPct` = the smallest cut it still accepts, for an increase `minPct` = the smallest increase, for keep the furthest it can live with either way; for `range` also the change that fully meets it (`targetPct`), for `red_line` the edge is a red line. The code checks that the edge points the way the direction says (`statedLimitProblem`: a cut needs a negative `maxPct`, an increase a positive `minPct`, keep must allow no change) and sends a wrong one back once (`misstated_limit`); what is still wrong after that is left out and flagged. In the Azir batch a side that wanted a cut wrote "a cut of up to 8%", so no change met its concern. The chair keeps the first valid statement (event `concern_limit`); from then on the fact check, the zone and the views use it like a seeded limit. Concerns that already have a limit (the seeded scenarios) are asked nothing new, so their prompts and schemas are unchanged.

The dev server runs these setups for the page (`live-runs.ts`) and saves the records to `runs/ui`. They have no answer key, so no gates. While a run goes on, the dev server streams every event and model call (`onEvent`, `onCall`), and the page builds
the run's views from them round by round (the same `deriveViews` as for a finished record). With `BB_TEST_AGENTS=1`
the rule-based test agents stand in for the model; `BB_TEST_DELAY_MS=1500` slows them down to watch the rounds fill in.

On the results page the options are ordered by the communities' answers — a red line blocked comes after the others,
then agreed options, fewer objections, fewer conditions, more acceptances — never by summing weights, so a heavy
community cannot carry an option alone. Between options the communities answered alike, the fit decides (how close
each gets to what the communities ideally want, weighted by the designer's priorities) and the first is marked
"Closest to your priorities". Each option shows a strip of tiles, one per community, heaviest first and as wide as
its weight, coloured by its answer, with the community's agent (its own colour, never green/amber/red) on it.

## Files

| File | Role |
|---|---|
| `types.ts` | setup, events, record and view types |
| `orchestrator.ts` | the chair: runs rounds, validates and fact-checks answers, re-asks once, records events |
| `factcheck.ts` | the fact checks for critiques, late concerns and drafts |
| `corrections.ts` | apply a correction to the named items of the first answer only; keep the options that have to stay (`keepOptions`) |
| `claimcheck.ts`, `claimcheck-cli.ts` | the fact-checker agent for free text and its offline test (`npm run claimcheck`) |
| `report.ts`, `report-cli.ts` | batch report over saved runs (`npm run report`) |
| `effects.ts` | sandbox effect of a candidate (paired fights, "untested" detection) |
| `roles.ts` | prompts and JSON schemas for advocate, drafter and rapporteur |
| `rules.ts` | agenda, caucus merge, concession checks, outcomes, stop rules |
| `params.ts`, `limits.ts` | parameter changes on the game data, limit wording; Developer check |
| `views.ts` | designer views rebuilt from the event log (also under other weights) |
| `llm.ts`, `mock.ts` | OpenAI-compatible client (parameter probe, reasoning, provider order); offline rule-based mock |
| `evaluate.ts`, `scenarios.ts` | gates and Wilson intervals; seeded scenarios with answer keys |
| `cli.ts` | `npm run negotiate` |
| `template.ts` | parameters from the game data for any issue, and a setup from the prototype's Tasks 1–2 (see above) |
| `live-core.ts` | a batch of live runs for the prototype's Task 3 page (one or many at once), reported as messages (events, model calls, records); runs in Node and in the browser (GitHub Pages: the key from the Overview page) |
| `live-runs.ts` | the dev server's side: the key from the terminal, the test agents, and each record saved to `runs/ui` |

Tests: `tests/negotiation.core.test.ts`, `tests/negotiation.run.test.ts`, `tests/negotiation.factcheck.test.ts`,
`tests/negotiation.corrections.test.ts`, `tests/negotiation.claimcheck.test.ts` (`npm test`). The mock is a perfectly consistent rule follower, not a model of players: use it to test the
machinery, and live runs to test the agents.
