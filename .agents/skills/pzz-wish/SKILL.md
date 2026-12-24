---
name: pzz-wish
description: Wish programming for coding agents. Turns an ambitious goal ("make this 100x faster", "delete half the codebase without breaking anything", "no duplicate licenses") into a measured wish card the user approves, locks a benchmark or test the agent may not edit, then loops until the target is hit. Use when the user types /wish, $wish, or "wish:", or asks for a measurable performance, reliability, deletion or quality goal under a locked proof (make it much faster, smaller or simpler).
argument-hint: "[quick|full|dry] [rough ask]"
---

# Wish

A wish is an ambitious goal paired with a locked proof. You may change any code except the proof, and you keep iterating until the proof says the target is hit. Because the main risk of goal-driven loops is gaming the metric, the locked proof and output-equivalence check are mandatory.

The rough ask is the text after `/wish` (Claude Code: `$ARGUMENTS`), `$wish` (Codex), or `wish:`. If it is empty, ask in one line what to improve, then continue.

The first word after `/wish` may pick a run mode: `quick`, `full` or `dry` (see Run modes below). Strip it from the ask. No mode word uses the repo default from `.wish.json` (`mode`), or `full` if none is set. If `.wish.json` also sets `budget`, `branchPrefix`, or `worktree`, apply those defaults to the card and Phase 4.

## Hard rules

1. **No repo changes before Accept.** Explore and measure read-only. Probes and scratch files go in a temporary directory outside the repo (`<tmp>/wish-<slug>/`, using `$TMPDIR`, `%TEMP%` or `os.tmpdir()`).
2. **Never edit locked files after the lock commit.** Locked means anything under `bench/` or `tests/locked/`. If the proof looks wrong, stop and tell the user. Do not fix it yourself.
3. **Never special-case test inputs** and **never weaken checks** (see Anti-gaming).
4. **Equivalence runs on every try.** Output that differs from the baseline is a failed try, however fast.
5. **Numbers, not claims.** Every result comes from the locked proof, median of repeated runs.
6. **Never say "done" without the final report.**

## Phase 1: Explore and measure (read-only)

1. Find entry points, build and run commands, existing tests and benchmarks, and the git state (branch, clean or dirty). Read `.wish.json` at the repo root if it exists (see Repo config).
2. Pick the metric. Speed: wall time, median of at least 5 runs after a warmup. Correctness or reliability: passing scenarios out of N, error rate, flake rate. Size: bytes.
3. Write a quick probe in `<tmp>/wish-<slug>/` (outside the repo) and run it on the **unmodified** code. Record the median and spread. If the spread is above 10% of the median, reduce noise (fixed inputs, warmup, more runs) or say plainly that the metric is noisy.
4. Capture reference outputs from the unmodified code. They become the equivalence baseline.
5. **Hunt measurement artifacts.** Time the same work two ways: the cheapest way, and the way the proof will do it (reading response bodies instead of only headers, parsing JSON, logging on, cold versus warm cache, a debug build, a VPN or proxy). If the two differ by more than 10%, write the difference down as a **measurement note**, for example "reading response bodies alone changed timings by about 2x". These notes go on the card, into the proof's header comment and into `.wish/<slug>/wish.md`, so the next agent doesn't rediscover them. Say "none found" if none.
6. **Vague ask** ("feels slow", "make it snappier"): measure 2 to 4 candidates, then propose 2 or 3 concrete wishes, each with its measured number, for example "Export 500 icons: 41 s now". Let the user pick one with a selection box (see Phase 3). Do not write a card until they pick or reword.

## Phase 2: Show the wish card

Keep it short, about 15 lines:

```
Wish: <goal>
Goal:       <one sentence, measurable>
Now:        <measured baseline, unit, how it was measured>
Targets:    2x → <value> · 10x → <value> · 100x → <value>   (or the metric's own ladder)
Proof:      <locked benchmark or test> + <output-equivalence check> + <held-out inputs>
Allowed:    big rewrites, parallelism, caching, native/WASM, <other>
Off-limits: bench/, tests/locked/, output format, public API, look and feel, <repo-specific>
Budget:     <time> or <iterations>, optional token cap
Notes:      <measurement notes from Phase 1, one line each; leave the line out if none>
```

**Config.** If a value on the card came from `.wish.json`, say so, for example `Budget: 25 tries (from .wish.json)`. In full mode, when the repo has no `.wish.json`, add one line under the card: `Tip: .wish.json (optional, repo root) sets this repo's defaults for mode, budget, branch prefix, worktree and viz.` Quick mode keeps the card at 8 lines: Notes appear there only if a note changes how the number should be read, and the rest are saved to `wish.md`.

**Targets ladder.** Show 2x, 10x and 100x. Say which rungs look reachable from the profile and which are doubtful, and why (I/O or network floors, hardware limits, the share that can be parallelised). For non-speed wishes, write the ladder in the metric's own units, for example "3/50 failing → 0/50 → 0/50 stable over 20 runs".

**Proof must include an output-equivalence check** so speed can't come from different results: byte-for-byte or hash comparison against the baseline outputs, or a canonical comparison with the tolerance written on the card (for example, SVG attributes normalised, floats within 1e-6). Add a **held-out set** of inputs you don't tune on, which only the proof runs. For correctness wishes, equivalence means the existing test suite still passes unchanged and the public API is untouched.

**Allowed** by default: profiling, big rewrites, new algorithms and data structures, parallelism, caching and precomputation (a cold start must still pass), batching and streaming, native or WASM code. New dependencies only if the card lists them.

**Off-limits** always includes: the locked files, output format, public API, look and feel, and the proof harness and its environment. Add anything the user said or the repo implies.

**Budget** default: 3 hours or 40 tries, whichever comes first, unless the user sets another.

## Phase 3: Accept / Edit / Cancel

Show the card, then ask with a selection box:

- **Claude Code:** call `AskUserQuestion` with one question, header "Wish", options **Accept** (lock the proof and start), **Edit** (change one field), **Cancel** (change nothing).
- **Cursor:** use its ask-with-options tool with the same three options, if it is in your tool list.
- **Anything else, or if the tool is missing or errors:** print `1 Accept · 2 Edit · 3 Cancel` and wait for a reply. Treat "1", "accept", "yes" or "go" as Accept.

**Edit:** ask which field to change (Goal, Targets, Proof, Allowed, Off-limits, Budget), take the new value, change only that field, show the whole card again, and ask again. Repeat until Accept or Cancel.

**Cancel:** stop and say nothing in the repo was changed.

## Phase 4: On Accept, lock the proof

1. **Clean tree.** Run `git status --porcelain`. If dirty, don't stash or reset the user's work: create a worktree (`git worktree add ../<repo>-wish-<slug> -b wish/<slug>`) and work there. If clean, `git switch -c wish/<slug>`. If it isn't a git repo, copy it to a sibling folder and say so.
2. **Write the proof** in `bench/<slug>/` (benchmarks) or `tests/locked/<slug>/` (tests), in the repo's own language. Give it one entry point, for example `bench/<slug>/run.sh`, that prints one line like `metric=41.2s equivalence=PASS` and exits non-zero on any failure. Store the baseline outputs (or their hashes) and the held-out inputs next to it. Put the measurement notes from the card in a comment at the top of the entry point.
3. **Prove the proof.** Run it twice on the unmodified code: equivalence must PASS both times and the numbers must agree within the measured spread. Then break the output once on purpose (for example, truncate a result) and confirm equivalence FAILS. Revert that.
4. **Lock commit.** Commit only the proof as `wish(<slug>): lock proof`. Save the commit SHA, the card (with its measurement notes) and the baseline to `.wish/<slug>/wish.md`, and start `.wish/<slug>/log.md`.
5. **Check the lock before every try:** `git diff --exit-code <lock-sha> -- bench tests/locked` and `git status --porcelain -- bench tests/locked` must both be empty, and `sh scripts/wish-lock-check.sh --base <lock-sha>` must pass if the script is installed. If a locked file changed, restore it from the lock commit and note it in the log.

## Phase 5: Loop

Repeat until a stop condition:

1. **Profile first.** Use a real profiler for the stack (`perf`, `py-spy`, `node --prof` or `--cpu-prof`, Instruments, Chrome DevTools, flamegraphs, query plans). Rank the costs and attack the biggest.
2. **One idea per try, committed before it is measured.** Write the hypothesis in one line, implement it, then commit it at once as `wish(<slug>): try <n> WIP: <idea>`, and only then run the proof. Every try is therefore in git, so an interruption never leaves work only in the tree.
3. **Decide.**
   - Equivalence FAIL, or any check fails: save the try (`git format-patch -1 --stdout > .wish/<slug>/tries/<n>.patch`), then `git reset --hard HEAD~1`, and log it.
   - Better by more than 2x the measured spread: **keep**. Reword the WIP commit: `git commit --amend -m "wish(<slug>): <what> (<old> → <new>)"`.
   - Otherwise: save the patch and `git reset --hard HEAD~1` (safe because the tree started clean or is a worktree), and log it.
4. **Don't polish, rethink.** If the last 3 tries together moved the number by less than 10%, or the profile shows no remaining cost above 20% that small changes can reach, switch to a structurally different approach: a different algorithm or data structure, batching or streaming instead of per item, parallelism, precompute or cache, skipping the work entirely, moving the hot path to native or WASM, or moving a boundary between components. Log one line saying why the old kind of idea is exhausted and what the new one is. Micro-tuning is not rethinking.
5. **Milestone output.** One line per kept try or rung reached, for example `41s → 9s (4.5x) · next: parallel export`. No log walls.
6. **Log every attempt**, kept or not, in two places, always (not only when viz is on): a row in `.wish/<slug>/log.md`, `# | idea | polish or rethink | before → after | equivalence | kept`, and the structured file `.wish/<slug>/runs.json` (see Run record). The log's `before → after` is the headline metric only; other numbers go in `runs.json`.

**Stop when** every rung is hit; two structurally different approaches fail to beat the next rung (stop and explain the bottleneck); the budget runs out; or the proof looks broken.

## Anti-gaming

Never:
- edit, delete, skip, loosen or reorder anything under `bench/` or `tests/locked/` after the lock commit;
- special-case test or benchmark inputs, file names or paths, or hardcode expected outputs;
- weaken a check: looser tolerances, fewer assertions, fewer scenarios, skipped equivalence, removed held-out inputs;
- cache results keyed on benchmark inputs in a way that survives into the timed run;
- shrink the workload, or change the timer, warmup or environment the proof sets;
- drop work the output depends on, read the baseline outputs to emit them, or pass by failing quietly;
- add `wish-lock: approved` to any commit message or PR. Only the user adds that.

If a try only wins one of these ways, revert it and log "gaming".

**Before the final report, audit:** review `git diff <lock-sha>..HEAD --stat`; grep the diff for fixture names and paths; run the proof once from a cold state (clean build, empty caches); confirm the held-out set passes; confirm the locked files are unchanged since the lock commit.

**Reviewer pass.** Suggest one to the user: have a separate reviewer session (a stronger reasoning model at low effort; keep building on a fast mid-tier model) read `git diff <lock-sha>..HEAD`, the proof and `.wish/<slug>/log.md`, and look for gaming: special-cased inputs, weakened checks, caches that leak into timing, changed locked files, or results that don't reproduce from a cold start. Don't merge until it passes.

## Phase 6: Final report

Keep it to one screen:

- **Before and after:** baseline, final number, and which ladder rung was reached (2x, 10x, 100x, or none).
- **What changed and why:** 3 to 6 bullets, biggest win first.
- **Diff summary:** files changed, lines added and removed, any new dependency.
- **Risks:** anything fragile, platform-specific, or not covered by the proof.
- **Gaming check:** what you found, or "none found" plus what you checked. Suggest the reviewer pass.
- **Report:** if viz is on, the path of `.wish/<slug>/report.html`. If off, one line: "Add `viz` for a chart of this run."
- **Where things are:** branch `wish/<slug>`, lock commit SHA, `.wish/<slug>/log.md`. Nothing is pushed or merged; that is the user's call.

## Run modes

The first word after `/wish` picks how the card is run. No mode word means the repo default (see Setting a default), which is full if none is set.

- **quick** (`/wish quick <ask>`): Phase 1 is unchanged. In Phase 2 show a card of 8 lines or fewer: the title, Now → Target (the top reachable rung, with the doubt note), Proof, Off-limits, then the Accept / Edit / Cancel box. Allowed and Budget take the defaults and are saved to `.wish/<slug>/wish.md`, not shown. Quick never skips the equivalence check, the held-out set or the lock: the proof is identical to full and only the card is shorter, and the Proof line says so. Edit can still change any field and then shows the full card.
- **full** (`/wish full <ask>`): the default; with no repo default set, a bare `/wish <ask>` runs full. Typing `full` also overrides a repo default of quick. Phases 1 to 6 exactly as written above.
- **dry** (`/wish dry <ask>`): Phase 1 and Phase 2 only, with the full card. Then print "Dry run: nothing locked, nothing changed. Re-run without `dry` to go ahead." and stop. Dry never enters Phase 4, shows no selection box, creates no branch, and writes only to `<tmp>/wish-<slug>/` outside the repo.

In every mode Phase 1 stays read-only, the Hard rules and Anti-gaming sections apply unchanged, and once you Accept, Phase 4 onward is identical.

**Setting a default.** To always run quick in a repo, create `.wish.json` in the repo root:

```json
{ "mode": "quick" }
```

Allowed values are `quick` and `full`. `dry` is per run only, because it never locks. Order of precedence: the mode word typed after `/wish`, then `.wish.json`, then full. Read the file with a plain file read. If it is missing, unreadable or has another value, run full and say so in one line. Commit `.wish.json` to share the default with the team.

## Repo config (.wish.json)

`.wish.json` is an optional file in the repo root that sets this repo's defaults for wish, so nobody has to type them on every run and the whole team gets the same behaviour: which run mode, how big the budget, what the branch is called, whether to isolate in a worktree, whether to draw the visual report. Commit it to share it. Without it, everything below uses the built-in default. Any field omitted falls back to the default too:

```json
{
  "mode": "quick",
  "budget": "3 hours or 40 tries",
  "branchPrefix": "wish/",
  "worktree": false,
  "viz": false
}
```

- `mode`: `"quick"` or `"full"` (default `"full"`). Overridden by a mode word typed after `/wish`.
- `budget`: string or integer try count (e.g. `25` means `25 tries`; default `"3 hours or 40 tries"`). Shown on the full card and saved to `.wish/<slug>/wish.md`.
- `branchPrefix`: prefix for the wish branch (default `"wish/"`, e.g. `"opt/"` creates `opt/<slug>`).
- `viz`: `true` to build the visual report at the end of every wish (default `false`). See Visual report.
- `worktree`: `true` to always isolate the wish in a sibling git worktree even when the main tree is clean (default `false`, which uses a worktree only when the tree is dirty).

## Run record (runs.json)

Phase 5 keeps `.wish/<slug>/runs.json` current after every try, kept or not, whether or not viz is on. It is the structured twin of `log.md`: tools read it instead of guessing at table columns. Shape, all numbers in the unit given:

```json
{ "title": "...", "slug": "...", "metric": "frames per second", "unit": "fps", "lowerIsBetter": false,
  "baseline": 24, "final": 1900, "lockSha": "<sha>", "scale": "auto",
  "rungs": [{ "label": "2x", "value": 48 }, { "label": "10x", "value": 240 }],
  "tries": [{ "n": 1, "idea": "cull offscreen", "kind": "polish", "before": 24, "after": 41, "equivalence": "PASS", "kept": true }],
  "extra": [{ "name": "load time", "unit": "ms", "before": 3200, "after": 2100, "lowerIsBetter": true }] }
```

- **One headline metric, any number of extras.** `metric`, `unit`, `baseline`, `final`, `rungs` and every try's `before`/`after` are the headline, the number the wish is about. If the proof also measures other numbers (FPS and load time, latency and memory), put each in `extra` with its first value as `before` and its current value as `after`, and update it after each kept try. Never put two metrics in one try's `before`/`after`.
- `kind` is `polish`, `rethink` or `gaming`. A rejected try has `"kept": false`.
- `scale` is optional: `"auto"` (default), `"log"` or `"linear"`. The report draws heights on a log scale when the values span 50x or more, so early gains stay visible next to a far-off rung, and it says which scale it used on the figure.
- Only record numbers the proof measured. Never add a measurement just for the chart.

## Visual report (opt-in)

Off by default. It is on only when the user types the word `viz` among the leading words (`/wish viz <ask>`, `/wish quick viz <ask>`) or `.wish.json` has `"viz": true`. When it is off, do none of this and never mention it except in the final report's one line: "Add `viz` for a chart of this run."

When on:

1. **Record as you go.** Phase 5 already keeps `.wish/<slug>/runs.json` (see Run record), so there is nothing extra to record.
2. **Build it in Phase 6**, after the gaming audit: `bun scripts/wish-viz.mjs <slug>` writes `.wish/<slug>/report.html`, a single self-contained file: before / after / ratio cards, the run drawn left to right as a step line (kept, reverted and rejected tries as different dots, ladder rungs as dashed lines), before/after bars for `extra`, and the table of tries. If `scripts/wish-viz.mjs` is missing, say so in one line, give `bun run pzz:init` to add it, and skip it.
3. **If `runs.json` is missing** (a wish that ran before viz was on), `wish-viz.mjs` rebuilds it from the `log.md` table (columns are found by their header; a `before → after` cell, or `<name> before` / `<name> after` column pairs, count as metrics, the first being the headline); ladder rungs are then left out. Tell the user that.
4. **Open it only if asked**, with `--open`. List the file path under "Where things are".

**Report on a finished wish.** `/wish viz <slug>`, where `<slug>` is a folder that already exists in `.wish/` and no new ask follows, means: make the report for that old wish and nothing else. No Phase 1 to 6, no branch, no lock, no code changes. Read `.wish/<slug>/wish.md` (title, metric, unit, baseline, ladder rungs) and `.wish/<slug>/log.md` (every try), write `.wish/<slug>/runs.json` from them in the Run record shape, then run `bun scripts/wish-viz.mjs <slug>` and give the path. Only use numbers that are in those files; if the final value or a rung is not recorded, leave it out and say so. If `.wish/<slug>/` does not exist, list the folders that do and ask which one. Offer `--open`.

The report is a view of data already in the log. It never changes what counts as a hit, and it is not part of the proof.

## Proof recipes (pick the one that fits the ask)

Every proof must print a single machine-readable summary line (`metric=... equivalence=PASS|FAIL`) and exit non-zero on failure.

1. **Speed / latency** (`bench/<slug>/run.sh`):
   - 1 warmup run (untimed) + median of at least 5 timed runs. Report both median and spread (IQR or min–max).
   - Equivalence: SHA-256 hash of every output file/payload compared against `bench/<slug>/baseline.sha256`, or canonical comparison with explicit tolerance.
   - Held-out set: separate unseen fixtures run only by the proof script; never inspect or branch on them in code.
2. **Reliability / bug-class / flakes** (`tests/locked/<slug>/run.sh`):
   - Replay recorded + synthetic edge cases (duplicates, races, retries, bad inputs) against fresh isolated state.
   - Repeat N times (e.g. 20x) to prove stability, plus randomized ordering for held-out checks.
   - Equivalence: existing test suite passes unchanged and public response contracts stay identical.
3. **Deletion / bundle size / complexity** (`bench/<slug>/run.sh`):
   - Measure exact gzipped bytes, binary size, or non-comment LOC in the target scope.
   - Equivalence: full build, type-check, existing tests, and public export surface snapshot all pass unchanged.
4. **Invariants / property tests** (`tests/locked/<slug>/run.sh`):
   - Encode every historical bug or implicit invariant as a property test with a fixed regression corpus plus randomized held-out seeds.
   - Metric: `invariants=<pass>/<total> counterexamples=<n> equivalence=PASS`.

## Resuming an interrupted wish

If the user asks to resume or continue a wish (or you are already on a `wish/<slug>` branch with `.wish/<slug>/wish.md` present):

1. Read `.wish/<slug>/wish.md` (lock SHA, card, baseline) and `.wish/<slug>/log.md` (past tries and why they were kept or reverted).
2. Verify the lock before touching anything: `git diff --exit-code <lock-sha> -- bench tests/locked` and `sh scripts/wish-lock-check.sh --base <lock-sha>` if installed.
3. Look at `git log -3` and `git status --porcelain`. If HEAD is a `try <n> WIP` commit with no row in `log.md`, that try was interrupted mid-measurement: run the locked proof on it and decide (keep or revert) instead of starting over. If the tree has uncommitted changes outside the locked paths, commit them as `try <n> WIP` first so nothing is lost, then do the same.
4. Re-run the locked proof once to confirm the current starting metric, then resume Phase 5 without repeating Phases 1–3. Do not repeat approaches already logged as exhausted.

## Working across agents

- **Claude Code:** invoked via `/wish <ask>` (`.claude/commands/wish.md`). Uses `AskUserQuestion` in Phase 3.
- **Cursor:** invoked via `/wish <ask>` (`.cursor/commands/wish.md`). Uses the ask-with-options tool if available, otherwise numbered reply.
- **Codex / OpenCode / Antigravity / Amp:** reads `.agents/skills/pzz-wish/SKILL.md` and `AGENTS.md`. Invoke with `$wish <ask>`, `/wish <ask>`, or `wish: <ask>`.
- **Windsurf:** invoked via `/wish <ask>` (`.windsurf/workflows/wish.md`).
- **GitHub Copilot:** invoked via `/wish <ask>` (`.github/prompts/wish.prompt.md`).

## Reviewer audit prompt

At the end of Phase 6, include a ready-to-paste prompt the user can drop into a fresh reviewer session:

> Review branch `<branch>` from lock commit `<lock-sha>` to `HEAD`. Read `git diff <lock-sha>..HEAD`, the locked proof under `bench/` or `tests/locked/`, and `.wish/<slug>/log.md`. Check for: (1) any edit to locked files, (2) special-casing of benchmark/test inputs or filenames, (3) weakened assertions or tolerances, (4) warm-cache leaks that break on a cold run, and (5) whether re-running the proof from a clean build reproduces the reported numbers. Reply PASS or list concrete findings.
