# Core Task 1 · the Quantitative, Qualitative and Synthesizing Agents

The designer collects evidence (statistics tables, player feedback) and sends it to the agents. Code prepares the
evidence, two analysts read it in parallel, and a third agent compares their reports and writes the balance-issue
candidates the designer chooses from. Every answer is checked by code and sent back once with its problems named.

```
evidence ──▶ pools (code) ──┬──▶ Quantitative Agent (Luna, medium) ──▶ checks ──┐
                            └──▶ Qualitative Agent  (Luna, medium) ──▶ checks ──┴──▶ Synthesizing Agent (Luna, medium) ──▶ checks ──▶ issue candidates
```

## The parts

1. **Pools, code** (`pools.ts`). Statistics: every row of every table code can read, in words, with an ID (S1…),
   plus a few numbers code computes so an analyst can cite them (a composition over all rank bands weighted by games;
   each cost tier's mean). Feedback: the posts left after removing very short posts and near-duplicates, most
   upvoted first, with an ID (P1…) and code's keyword theme as a hint. Each item lists the units and traits it names.
2. **Quantitative Agent** (`quant.ts`). Up to 8 findings: title, kind (over, under, rank split, popular not strong,
   cost outlier, other), summary with numbers, context, rank bands, units/traits, severity, rows cited.
   Code checks: row IDs exist; **every number in the title and summary is in the cited rows** (as written or rounded,
   or a difference of two of them; small counts, 4.5 and the patch number are allowed); the units/traits are named by
   the rows (or are traits of named units / units of named traits); each rank band has a cited row there.
   Still wrong after the send-back: a finding that writes numbers its rows don't hold is left out.
3. **Qualitative Agent** (`qual.ts`). Up to 8 themes (title, concern, context, tone, what players ask for, who
   raises it — rank bands and modes —, units/traits, posts cited) and the disagreements between players (each side:
   who, view, posts). Code checks: post IDs exist; each cited post with a stated rank band or mode fits who the theme
   says raises it; units/traits named by the posts; a post belongs to one side of a disagreement only.
4. **Synthesizing Agent** (`synth.ts`). Reads the two checked reports (F1…, T1…, D1…) and code's list of where they
   name the same units and traits. Up to 5 issues: title, summary, conditions, main unit or trait, affected,
   findings/themes/disagreements it rests on, agreement (agree / partial / conflict) with a note, confidence,
   communities; plus why each unused finding or theme was not used. Code checks: IDs exist; "agree" cites both
   sources; the main unit/trait and the affected ones come from its evidence; no two issues share a main.
   After the send-back code fixes what it can: one source → "partial", confidence at most medium unless both sources
   agree on two or more items, an issue on nothing is left out.
5. **Hand-off** (`toIssues`). `IssueCandidate` as Tasks 2–3 read it: `id` = `issue-<main id>` (the sample data gives
   `issue-riftbeast`, `issue-azir`, `issue-sentinel`), `quant[]` and `qual[]` from the cited findings and themes,
   `affected` (main first), `suggestedCommunities` (`comp_players` → `<main>_fans`), plus `basis` (the F/T/D IDs) and
   `origin` for the page. IDs in any sentence are written in words (`readable`).

`run.ts` runs it (`runInvestigation`: analysts in parallel, then the synthesis; an analyst whose answer cannot be read
twice is skipped and the synthesis goes on with the other report) and keeps everything in the run record.
`investigateNow` is the same with the rule-based agents, at once.

## Rule-based agents (`rulebased.ts`)

The low-fidelity prototype's rules in the same answer shapes, through the same checks: compositions placing ≤ 4.1
over all bands (and the shift from Iron–Gold to Master+), the two weakest, units picked in ≥ 20% of games, units
≥ 0.35 better than their cost tier; code's keyword themes with tone from keywords and the known splits as
disagreements; the prototype's three issue templates, each tied to the findings and themes that name its units.
Used offline (static build, no key), by the demo shortcut, and as the test agents (`BB_TEST_AGENTS=1`).

## Run it

- **Page:** `npm run dev` with `OPENROUTER_API_KEY` in that terminal. Task 1 → *Send to agents*. The dev server
  (`server.ts`, `/api/investigate`) streams each agent's progress and saves every run to `runs/analysis/*.json`
  (pools, prompts, answers, problems per answer, reports, issues, checks, cost). Without the dev server or the key the
  rule-based agents run in the page. The synthesis' reasoning can be switched on the page (low / medium / high).
- **CLI:** `npm run investigate` (rule-based) · `npm run investigate -- --client openrouter --runs 3 [--reasoning high]
  [--input file.json] [--show-prompt] [--quiet]`.

## The page (Task 1 · Agent analysis)

The Synthesizing Agent's card is on top: while the agents work it shows the two analysts feeding the synthesis (each
with its state, time and "sent back"); when done, the issue candidates (agreement, confidence, what each rests on).
Clicking the card opens the two reports below it — the Quantitative Agent's findings on the left, the Qualitative
Agent's themes and disagreements on the right — each item folds out to its rows or posts, "#1 #2" marks which issues
use it, and an unused item shows the synthesis' reason. Clicking an issue marks and opens what it rests on.

## To check in live runs

- Number check: how often the quantitative answer is sent back for numbers (rounding, derived numbers).
- Whether the synthesis' issue ids stay stable between runs (main unit or trait), and how its issues compare with
  the rule-based templates.
- Time: the analysts run in parallel; the synthesis waits for both.
