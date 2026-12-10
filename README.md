# BalanceBuddies — high-fidelity prototype

> **About this README:** it was generated with an AI assistant (Claude). The authors reviewed it and confirmed that its content is factually correct.

Multi-agent decision support for game balancing, demonstrated on **TFT Set 18 “Enchanted Wilds”, patch 18.5**.
The prototype walks through all four core tasks end to end in the browser. The agents of Tasks 1–3 (the Quantitative, Qualitative and Synthesizing Agents, the Persona Creator and the negotiation agents) run on **GPT-6 Luna through OpenRouter** with an API key — either from the terminal when you run it locally, or entered on the Overview page when it is hosted (see [Run it](#run-it)). Without a key, Tasks 1–2 fall back to rule-based agents and Task 3 opens saved runs; Task 4's combat sandbox never needs a key.

| Core task | What the designer does | What is real vs. simulated |
|---|---|---|
| **1 · Investigate the issue** | Collect evidence for a patch (default 18.5): its days (from a patch calendar, checked against the patch-notes posts on Reddit; the first days can be skipped), keywords, subreddits, an optional website filter, and how — crawler + agents, agents only, or crawler only — with a model per collector and an optional Referee; watch the results come in, search and filter them, remove what should not go on and add what you have checked (or upload CSV/TXT/JSON evidence, or add the samples) → *Send to agents*: the Quantitative and Qualitative Agents analyse the statistics and the player feedback in parallel, the Synthesizing Agent compares their reports and proposes issue candidates → the designer reviews the candidates, with the statistics (*Quantitative data*) and the players' themes (*Thematic analysis*) beside them, and selects one | CSV parsing, filtering, de-duplication, keyword clustering and statistics are real code. The three agents are real (`src/agents/investigate/`): GPT-6 Luna (analysts reasoning medium, synthesis medium), each answer checked by code (every number against the rows it cites, every post against who it says raises the concern) and sent back once. Rule-based agents without a key. **Evidence collection is real** (`src/agents/collect/`, see its README): a Reddit crawler reads the patch's posts and comment threads from the Arctic Shift archive (Reddit's own API is closed) and matches the keywords in code; two Quantitative and two Qualitative Collectors (any OpenRouter models, GPT-6 Luna and Claude Haiku 5.5 by default) each plan their own searches — Reddit ones run on the archive (the web search engine returns no Reddit pages), web ones on Exa via OpenRouter — read the crawler's items and their own results, and copy out statistics or feedback; code checks every quote, number and date (one send-back), and only what both collectors of a pair found is kept — the same row of a page counts as one statistic whatever each collector called it, and an optional Referee agent decides the names code cannot match. **MetaTFT's statistics are read by code** from its data service (with MetaTFT's permission): every unit's — and, within a week of the patch, every trait level's — average placement, top-4 rate, win rate and share of ranked games for the patch's days; what the keywords name is passed on, any other row can be added. Results appear while the run goes on; the designer searches them (matches marked), filters, removes, and adds by hand what only one collector found or any post the crawler found. Crawler only needs no key. The sample feedback posts are written for the prototype. |
| **2 · Configure perspectives** | The Persona Creator suggests the communities for the selected issue — who they are, where they play (rank bands, modes), directional concerns about the issue's units and traits, and the evidence each concern rests on — as portrait cards; the designer opens a card to read and edit it (a pencil per field), reviews what code checked, edits concerns and evidence, splits/adds representatives, sets weights (whole numbers that share 100 points), ranked priorities and hard limits in plain English (each in a card that opens an editor) → confirms an overview of the negotiation brief (JSON) | The Persona Creator is real (`src/agents/setup/`): code builds the evidence pool (only posts and statistics rows that name the issue's units or traits), GPT-6 Luna (reasoning high) picks by ID, code checks every pick and sends the answer back once. Rule-based Persona Creator without a key. Limits are parsed and enforced later in Task 4. |
| **3 · Negotiate** | Negotiate the issue selected in Task 1 with the communities, priorities and limits from Task 2: pick a negotiation strategy (flexible limits / standing ground / strict limits), set the round limit and the stopping rules, run one negotiation or many at once, then open the results — every final option with who accepts and who objects, each community's concerns and moves (with the model's thought process and answers), and the negotiation round by round; open saved runs (`runs/*.jsonl`); carry any option into Task 4 | The negotiation engine is real (`src/negotiation/`, see its README), with GPT-6 Luna via OpenRouter. The numbers on the table are built from the game data by template for the issue's units and traits (`src/negotiation/template.ts`); each community's agent states what its concerns mean in numbers, the way the strategy asks. |
| **4 · Test & reassess** | Place any of the 65 units (1–3★) on a hex board, move them, run a fight with live HP/mana bars, edit trait/unit numbers, A/B-test baseline vs. proposal, compare expected vs. actual, decide keep / investigate / reopen | Real deterministic combat simulation (simplified rules, see below). |

Decisions from every task are appended to **Shared memory** (top-right) and persisted in `localStorage`; *Export* downloads the whole project as JSON.

## Run it

There are two ways to run the prototype with the live agents. Both use an [OpenRouter](https://openrouter.ai/keys) API key; use one with a credit limit (a walk-through costs a few cents, one negotiation about $0.015).

### Option 1 — Locally, with the key in the terminal (environment variable)

1. `npm install`
2. Set the key in the terminal that will run the dev server:
   - PowerShell: `$env:OPENROUTER_API_KEY = "sk-or-…"`
   - macOS / Linux: `export OPENROUTER_API_KEY="sk-or-…"` (`LLM_API_KEY` works too)
3. `npm run dev` and open the address it prints (e.g. `http://localhost:5173`).

The agents run inside the Vite dev server (`vite.config.ts` → `/api/investigate`, `/api/setup-assistant`, `/api/negotiate`), so the key stays in the terminal and never reaches the browser or a file, and only pages served from this machine may start them. Every run is saved with its prompts, answers and checks: Task 1 to `runs/analysis/*.json`, Task 2 to `runs/setup/*.json`, Task 3 to `runs/ui/*.jsonl` (up to 30 negotiations at once). `$env:BB_TEST_AGENTS = "1"` swaps in the rule-based test agents (free) for work on the page itself.

The same agents run from the command line, saving to the same folders (without `--client openrouter`: the rule-based agents):

- Task 1: `npm run investigate -- --client openrouter --runs 3 [--reasoning high]` (see `src/agents/investigate/README.md`)
- Task 2: `npm run setup -- --client openrouter --issue issue-azir --runs 3 [--reasoning medium]` (see `src/agents/setup/README.md`)
- Task 3: `npm run negotiate -- --client openrouter --runs 5` on the seeded scenarios, `npm run report -- <folder>` for a batch report (see `src/negotiation/README.md`)

### Option 2 — GitHub Pages (or any static host), with the key in the browser

1. `npm install` → `npm run build` writes one self-contained `dist/index.html` (all JS/CSS inlined via `vite-plugin-singlefile`, relative paths), so it works from any folder, e.g. `https://<user>.github.io/<repo>/`.
2. Publish `dist/index.html` with GitHub Pages (or open it directly in a recent desktop Chrome, Edge or Firefox; best at ≥ 1280 px wide).
3. On the **Overview** page, enter your OpenRouter API key under *OpenRouter API key for the live agents* and press *Save key*.

There is no server here, so the agents run in the browser and call openrouter.ai directly. The key is kept only in that browser's `localStorage` (`balancebuddies-openrouter-key`, outside the project state, so *Export* and *Reset* never include it) until you press *Remove key*, and it is sent only to openrouter.ai. Saving it checks it for free with OpenRouter (`GET /key`) and shows what it has used and has left. Runs are not saved as files: they stay in the page, and Task 3's *Records* button downloads them. All GitHub Pages sites of one account share a single origin, so a key stored here could be read by that account's other Pages sites: another reason to use a key with a credit limit, and to remove it when you are done.

### Which agents run

Per task: the dev server when it has a key (Option 1), else the key entered on the Overview page (Option 2), else the rule-based agents (Tasks 1–2) or saved runs only (Task 3). Task 1's evidence collection: on the dev server it saves every run under `runs/collect/` (its crawler runs there even without a key, for *Crawler only*); hosted, it runs in the browser (the Reddit archive, MetaTFT and OpenRouter all answer browsers) and the full record can be downloaded from the run's details. Code: `src/live/openrouter.ts` (key check), `src/ui/apiKey.ts` and `src/ui/ApiKeyCard.tsx` (the key in the browser), and each task's part that runs in both places — `src/agents/collect/live.ts`, `src/agents/investigate/live.ts`, `src/agents/setup/live.ts`, `src/negotiation/live-core.ts` — with `server.ts` / `live-runs.ts` beside them adding the terminal's key and the saved files.

### Tests and data

- **Test:** `npm test` (Vitest, ~740 tests incl. a check that our data matches every value both research agents agreed on, and the evidence collection against a fake Reddit archive).
- **Try the collection for free:** `$env:BB_TEST_AGENTS = "1"` before `npm run dev` swaps in rule-based test collectors (the crawler still reads the real archive); `BB_ARCHIVE_URL` points the dev server's crawler at another copy of the archive API (offline tests).
- **Re-verify data:** `npm run verify:data` rebuilds `src/data/verification.json` and `research/RECONCILIATION.md` from the two agents' reports.

## Code map

```
src/
  main.tsx, App.tsx          app shell: sidebar walk path, shared-memory drawer, export/reset
  store/project.ts           zustand store persisted to localStorage (all task state + shared memory)
  store/demo.ts              shortcuts that load demo evidence / brief for evaluators
  data/units.ts              all 65 Set 18 units: stats per star, mana, range, simplified ability effects
  data/traits.ts             all 36 traits: breakpoints, editable params, simulated/approximated/not-simulated tag
  data/verification.json     per-unit verification status generated from research/
  sim/                       ← the combat simulation (pure TypeScript, no UI)
    engine.ts                tick-based combat: targeting, BFS movement, attacks, crits, mana, abilities, traits
    types.ts                 data model (UnitDef, TraitDef, Effect, Placement, CombatResult …)
    hex.ts / rng.ts          7×8 hex board geometry + pathfinding; seeded PRNG
    traitCount.ts            trait counting (unique units, Apex Predator +2 Riftbeast, Eclipse)
    batch.ts / compare.ts    batch runs, A/B summaries, paired 95% CI, expected-vs-actual verdict
    describe.ts              shared scaling formula + readable ability numbers at a unit's current stats
    patch.ts                 diff of designer edits vs. 18.5 baseline; plain-English limit parsing + checks
  live/openrouter.ts         what every live agent shares: OpenRouter, the model, the free key check (Node and browser)
  agents/                    the agents of Tasks 1–2
    collect/                 Task 1, step 1: patch window, Reddit archive crawler, MetaTFT's statistics, four collector agents with web search, code checks, cross-check, Referee, results as they come (own README)
    investigate/             Task 1: evidence pools, Quantitative + Qualitative + Synthesizing Agents (live and rule-based)
    setup/                   Task 2: the Persona Creator (live and rule-based)
    preprocess.ts            CSV parser, feedback extraction, filtering, near-duplicate removal
    analysis.ts              shared types (IssueCandidate, Community) + the prototype's rule-based analysis
    revision.ts              report revisions: remove an issue from the report / bring it back, with the version diff
    brief.ts                 negotiation-brief JSON builder (vote share = community weight ÷ representatives)
  mock/                      sample feedback (written for the prototype; offered in Task 1 and used by the demo), stats CSVs, placeholder proposals & board presets
  negotiation/               ← the negotiation engine (Task 3): code chair, agent roles, fact check, zone, CLI, setups from Tasks 1–2 (template.ts; own README)
  ui/icons.ts, ui/Avatar.tsx champion icons (Riot Data Dragon, the newest version that still lists Set 18; cached) with initials fallback
  ui/HowItWorks.tsx          plain-language explanation of the simulation
  ui/                        React views: Home, task1/, task2/, task3/, task4/ (Board, Pool, Panels, BalanceEditor, TestPanel), charts
  ui/apiKey.ts, ApiKeyCard   the OpenRouter key entered on the Overview page (hosted version)
  ui/task1/                  Collect evidence (Collect.tsx: settings, progress strip; CollectResults.tsx: the results as they come, search and filters; CollectTray.tsx: what goes to the agents; collection.ts: the run and the evidence; find.ts: search), Analysis, the report and its review
  ui/task3/                  Setup, Results (Outcome, Timeline = round gallery, Overlays), Saved runs; negotiation.ts runs a batch on the dev server or in the browser
tests/                       Vitest suites: hex, engine, roles & mana, every ability effect, every simulated trait, data integrity,
                             research agreement, agents, batch/patch, icons, perf
research/                    the two agents' independent reports, reconciliation report and scripts
```

## Simulation model (Task 4)

Prototype rules: **no items, no shop (spawn any unit/star), no economy, positions editable before and after each fight.** The in-app *How it works* panel (Task 4 header / Home) explains the model in plain language.

**Set 18 roles drive mana:** Tanks 5 mana per attack + mana from damage taken (1% pre + 3% post-mitigation, cap 42.5) and are preferred as targets on ties; Casters 7 per attack + 2 mana/s; Fighters 10 + bonus attack speed (5–30% by stage, sandbox default 15%); Carries 10; Reapers 10 + 15% damage reduction from non-targets; Specialists have their own resource. After casting there is a 1 s mana lock; overflow mana carries into the next cast. Ability values with an AD icon are **% of current AD**; AP values are at 100 AP.
Each tick (50 ms) every unit: takes DoT/burn damage → regenerates → gains mana regen → if not stunned/moving, casts at full mana or attacks its target if in range, otherwise moves one hex (BFS) towards the nearest enemy. Damage pipeline: damage amp → armor/MR `100/(100+R)` → durability → shields → health; mana from attacks (10) and from damage taken (1% pre + 3% post-mitigation, cap 42.5). Base crit 25% / 140%. Fights end when a side is wiped or at 30 s (draw). All constants are editable under *Sim rules*.

**Live stats:** every playback frame records each unit's current AD, AP, AS, Armor, MR, range, crit, durability, amp, omnivamp and mana regen, so the Unit tab shows how buffs, trait growth and shred change them during the fight, plus the ability's numbers at that moment (e.g. `375 × 1.50 (150 AP) = 563`). Every unit has an editable Ability Power (100 by default). In the trait editor each column is one breakpoint; numbers that are the same at every breakpoint have one field, and "—" marks effects that only start at a higher breakpoint. Saved work from older builds is re-shaped to the current data on load, keeping edited numbers.

Abilities are simplified to composable effects (damage, DoT, heal, shield, stun, buffs, empowered attacks, taunt …) using each unit’s patch-18.5 numbers; every unit shows the real ability text next to the simplification. Traits are tagged **simulated**, **approximated** or **not simulated** (economy, shop, summons, player choices). A *seed* fixes a fight's random rolls (crits and ties between equally near targets), so the same board, numbers and seed always replay the same fight. A/B tests play N seeds twice — 18.5 baseline and proposal on the *same seeds* — so the win-rate difference is reported with a paired 95% CI. Each run draws new random seeds by default ("fixed seeds 1–N" makes a run repeatable); the seeds used are stored with the test.

## Data verification (27 Oct 2026)

Two research agents collected all 65 units and 36 traits independently, from different sources and without access to this code: **Agent A** (op.gg, metabot.gg, tftraits.com, Riot patch notes) and **Agent B** (LoL Wiki, tft.tools, leagueofgraphs, Riot patch notes incl. mid-patches to 27 Oct). Their raw outputs and reports are in `research/` (`agentA.json`, `agentB.json`, `agentA_report.md`, `agentB_report.md`); `research/RECONCILIATION.md` lists every remaining disagreement and how it was resolved. Costs were checked against Riot's Data Dragon. Each unit shows its verification status in the sandbox's Unit tab.

Champion icons are fetched at runtime from Riot's public Data Dragon CDN, cropped and cached in the browser so they also work offline afterwards (initials are shown until then). BalanceBuddies isn't endorsed by Riot Games.

## Data sources (retrieved 26–27 Oct 2026)

Unit stats & ability numbers: op.gg TFT meta-trends unit pages (v18.5); range/stat cross-check and the public unit-stats snapshot: metabot.gg (Set 18); traits: tftraits.com/set18; patch 18.5 changes (21 Oct 2026): esports.gg. Trait values the sources did not state precisely are marked `assumed` in `data/traits.ts`; per-unit corrections and remaining disagreements are documented in `research/RECONCILIATION.md`. Player feedback posts and the comp-by-rank table are **simulated** for the prototype.
