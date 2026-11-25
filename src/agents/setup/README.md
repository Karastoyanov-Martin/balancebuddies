# Core Task 2 · Persona Creator (formerly the Setup Assistant)

Suggests the player communities whose experience the selected issue affects, in the shape Task 3 reads
(`Community` in `src/agents/analysis.ts`): who they are, where they play, what they need from a change to **this**
issue, and the evidence each need rests on. Each community later gets an advocate agent that argues only from that, so
the evidence must be about the issue and from the community.

## How one run works

1. **Evidence pool — code** (`evidence.ts`). From Task 1's sources: the feedback posts (short posts and
   near-duplicates removed) and the statistics rows that name one of the issue's own units or traits (Task 1's
   `affected`; names matched as words, with spacing and plurals). Comp × rank-band rows become one item per band; unit
   rows count for the issue's units; a table of another shape keeps the rows that name the issue, with a rank band if a
   cell says so. Every item keeps its rank band, mode, source, date and upvotes. Everything else is left out and
   counted. The other traits of the issue's units (Azir → Blackthorn, Summoner) are named in the prompt as context
   only: an item naming only them stays out (otherwise a Sentinel issue would pull in every Riftbeast post).
2. **One model call** (`assistant.ts`, GPT-6 Luna, reasoning **high**). The prompt has the issue (summary, where it
   shows, Task 1's agreement note), its units and traits, the numbers a negotiation can change (from
   `paramsFor`, with "each change applies to every rank band and mode at once"), the rank bands and modes, the
   communities to consider (competitive, casual, Double Up, beginners, players of the comp, other) with Task 1's
   suggestion as a hint, and the pool (`P1…` posts, `S1…` rows). The strict schema allows only pool IDs as evidence
   and only the issue's units/traits with numbers as what a concern is about. Per community: name, who (1–2
   sentences), rank bands, modes, included + why, stake + why, 1–3 concerns (text, a 3–7-word headline, about, direction cut / keep /
   increase, support evidence / inferred, evidence IDs, basis), up to 5 evidence items with why, representatives,
   temperament; plus a note on how well the evidence covers the communities.
3. **Checks — code** (`checkAnswer`): unknown IDs; each pick against its community's rank bands and modes (a rank or
   mode the item states outside the community's = a misfit; not stated = allowed and shown); a concern must be about a
   unit/trait with numbers and name it in its text; a concern resting on evidence must cite its own community's items;
   a cut that cites only statistics rows must not rest on rows at 4.4 or above (neutral or weak); one community per
   archetype; at least two included. Problems go back **once**, each named ("THE CHAIR'S CHECK FOUND"), with the
   earlier answer.
4. **What still does not hold** after the second answer is left out by code (`toCommunities`: misfit or unknown
   evidence, concerns about nothing with numbers, a second community of one archetype) or listed as **open** for the
   designer (e.g. a concern that does not name its unit). The page shows all of it under *What code checked*.

Quotes and numbers are never written by the model: it picks IDs, and code puts in the item's text with its source
(`evidenceText`).

The pool IDs (P1, S1…) live only inside one run. The prompt asks the model to describe items in words in its
sentences, and code makes sure (`readable`): in a community's own sentences (why at the table, stake, a concern's
basis, an item's why) an ID becomes that community's evidence number E1… as its card shows it (the editor turns these
into chips that open the item); in what Task 3 also reads (who, concerns, voices' needs), in the note and in what
code checked, it becomes the item in words (`itemLabel`: "the Diamond Ranked post by u/frontline_frank", "the
Sentinel all-ranks statistics row"). `tests/fixtures/setup-sentinel-luna.json` keeps a live answer that wrote IDs in
its sentences, as a regression case.

## Output (optional fields on `Community`; Task 3 reads only the last two)

| Field | Meaning |
| --- | --- |
| `scope` | rank bands and modes (empty = all) |
| `stake`, `stakeWhy`, `includeWhy` | how directly the issue hits them; why included or not. Default weight from stake: high 30, medium 20, low 10 |
| `origin` | `agent`, `rule-based` or `designer` |
| `evidenceNotes[i]` | for `evidence[i]`: kind (feedback / stat), why, source, rank, mode, fit, post id. Task 3: a `stat` line becomes `stat:<community>-N` |
| `concernNotes[i]` | for `concerns[i]`: about, direction, support, basis, evidence indices. Task 3: the concern's own evidence instead of the first two lines |
| `concernLabels[i]` | for `concerns[i]`: the headline (≤ 10 words, else ''), shown in the brief overview and editable in the editor; '' = the page shortens the concern to its first clause (`shortConcern`). Task 3 does not read it |

Ids stay stable: `competitive`, `casual`, `friends`, `beginners`, `<main unit or trait>_fans` (e.g. `riftbeast_fans`,
`azir_fans`), or a slug of the name for "other". Editing on the page keeps the notes aligned (removing an evidence line
renumbers the concerns' references).

## Where it runs

- **Page** (`src/ui/task2/assistant.ts`, `Personas.tsx`): when Task 2 opens with no communities for the selected issue
  it asks the live Persona Creator on the dev server, else runs the rule-based one. *Ask again* (with a reasoning
  level) and *Rule-based instead* replace the communities. The panel shows a few labels (communities and how many are
  at the table, posts and rows it could cite, off-issue items left out, checks); everything else — its note, what it
  could cite, what code checked, cost and the saved file — is under *Full analysis*. The issue's Task 1 synthesis is
  folded under the selected issue. Each community is a portrait card (its Task 3 agent colour and two-letter mark,
  "at the table" or "benched", stake pips, scope, main concern with its direction); a card opens a centred editor
  where each field is edited through its pencil (a concern's short label too), a concern's "E1" chip opens and
  highlights that evidence, and long text folds. *Confirm the brief* shows each community's main concern as its label.
  Prompt 0.4 added the headline; answers saved before it still read (with empty labels).
- **Dev server** (`server.ts`, `/api/setup-assistant` in `vite.config.ts`): key from `OPENROUTER_API_KEY` /
  `LLM_API_KEY`, same-origin only, progress as JSON lines, every run saved to `runs/setup/<issue>-<agent>-<time>.json`
  (pool, prompts, answers, problems per answer, communities, checks, cost). `BB_TEST_AGENTS=1` = rule-based (with
  `BB_TEST_DELAY_MS`).
- **CLI** (`cli.ts`): `npm run setup -- --client openrouter --issue issue-azir --runs 3 --reasoning high`.
- **Rule-based Persona Creator** (`rulebased.ts`): same answer shape and checks. One community per archetype with fixed rank
  bands and modes; the concern's direction follows the issue's comp rows at the community's bands (≤ 4.15 cut, ≥ 4.3
  keep, between: a small cut), else the posts' words; players of the comp and beginners copying guides want it kept.
  Its labels say the same in a few words (`whereShort`: "Riftbeast too strong at Diamond+", "… below Diamond").
  Used offline, by Task 3 when Task 2 was never opened (`setupAssistant()`), and as the test agent.

## Open questions for live batches

- Reasoning level: high is the starting point; compare medium and xhigh on the three sample issues (sent-back rate,
  left-out picks, cost, time) — `npm run setup -- --client openrouter --runs 5 --reasoning medium`.
- Thin evidence: the Azir sample has 3 posts. The assistant should say which communities have none (its note); an
  inferred concern reaches Task 3 with no evidence of its own.
- Structured limits per concern (the hand-off's item 7) are not handed over: `direction` is shown on the page, but
  Task 3's agents still state direction and limit themselves in round 0.

## To consider (not built yet)

From the 8 live runs of 23–24 Nov: the same 5–6 groups come back each run, but names change every run (11–13 names
for 6 groups), groups with no evidence (Double Up) join the table in some runs with an invented concern, Sentinel's
flex players and competitive players overlap (which flipped competitive's direction once), and in 2 of 7 send-backs
the check "a benched community needs a concern" pushed Double Up onto the table. Ideas, to decide later:

- **A. Fixed groups and names**: the five usual archetypes always listed with names set by code; the model fills in
  who, concerns and evidence. "Other" only with at least two items of its own and no overlap with the comp's players.
- **B. Code decides the table**: at the table only with at least one evidence item in the community's ranks and
  modes; otherwise benched with a note (the designer can still bring it in).
- **C. Lighter check**: benched communities need no concern or representative.
- **D. Fixed scopes** (optional): each archetype's ranks and modes set by code, not narrowed by the model.
- Then 3 runs per issue with the CLI to compare.
