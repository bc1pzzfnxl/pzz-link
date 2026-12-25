---
name: pzz-init
description: Use to add or install pzz in an existing Bun project and run the whole pzz toolbox (portless, lat.md, env.style, Tear, TLA-ts, glyph-kit, Vite+, Wish, deepsec and the managed AGENTS.md notice) without asking the user to type commands. Triggers on "pzz init", "pzz setup", "pzz update", "add pzz to this project", "install pzz", "set up the pzz toolbox", "bootstrap pzz", "initialize pzz", "update pzz", "refresh AGENTS.md pzz notice". Not for configuring a single tool when pzz is already initialized (use that tool's skill).
---

# pzz init

You run the toolbox. The user should not have to type the commands. `pzz init`
is the single setup command: it bootstraps pzz, installs the skills,
dependencies and tools, and writes or refreshes the managed AGENTS.md notice.

## 1. Check the project

- `package.json` must exist at the repo root. If it does not, stop and ask the
  user to scaffold the app first. `pzz init` never scaffolds.
- Never run `pzz init` on the pzz package repository itself (`pzz` refuses it).
- If pzz is not installed yet in the target project, run directly:

  ```bash
  bunx @bc1pzzfnxl/pzz init
  ```

  This adds `@bc1pzzfnxl/pzz` to devDependencies, writes the `pzz:*` scripts,
  and performs the full initialization in one step. `pzz setup` still works as
  a deprecated alias for old scripts.

## 2. Preview

```bash
bun run pzz:init --dry-run
```

Read the printed plan and the env.style diff. The command is non-interactive
and idempotent; a second run prints no actions. The only options are
`--dry-run` and `--help`; the whole toolbox is always applied.

## 3. Apply

```bash
bun run pzz:init
```

- Adds `portless@0.19.0`, `lat.md@0.13.14`, `env.style@1.0.1`,
  `@anomaly/tear@0.4.0`, `tla@0.0.24` and `vite-plus@1.12.0` as exact
  devDependencies when missing (existing versions are left alone and
  mismatches are noted).
- Installs all ten `.agents/skills/pzz-*/SKILL.md` skills recursively.
  `pzz-portless` also ships `references/portless.md`; `pzz-tla` ships its
  `draw.ts`, `layout.ts` and `statechart.ts` helpers; `pzz-glyph-kit` ships its
  self-contained scripts, reference, examples and templates (no npm dependency;
  its scripts need Node.js 18+).
- Adds missing Vite+ scripts (`check` → `vp check`, `lint`, `format`,
  `format:check`, `typecheck` → `vp check --no-fmt --no-lint`) and, when no
  `vite.config.*` exists, writes `vite.config.ts` with `lint.options.typeAware`
  and `typeCheck`, ignoring `.agents/**`, `.deepsec/**`, `.wish/**` and
  `scripts/wish-*`. Existing configs and custom scripts are preserved; an
  existing non-Vite+ Vite config gets a warning to run `vp migrate`. Vite+
  requires Node.js `^22.18 || ^24.11 || >=26`.
- Writes `pzz:init` and `pzz:update` scripts only when missing or still equal
  to a known pzz default. A custom script is preserved. The removed `pzz:logo`
  script is cleaned up when it is a former pzz logo command. `pzz:update` is
  `bun add -d @bc1pzzfnxl/pzz@latest && bun run pzz:init`.
- Wires `dev:portless`, `dev:test` (`pzz dev-test`), `lat:init`, `lat:check`;
  runs `lat init` with defaults
  (run `bun run lat:init` interactively later for agent hooks and the
  `lat-md` skill). No harness-specific plugin files are generated.
- Installs the Wish kit (`.wish.json` with `"viz": true`, `scripts/wish-*`,
  the GitHub workflow, `.wish/` in `.gitignore`, the `## Wish programming`
  section in `AGENTS.md`, the local `commit-msg` hook when `sh` is available
  and no foreign hook blocks it) and scaffolds `.deepsec/` with
  `npx -y deepsec@2.3.16 init --scaffold-only` (no `.deepsec` dependency
  install, login or AI scan; `npx` failures warn and continue).
- Writes or refreshes the single managed pzz block in `AGENTS.md` between
  `<!-- pzz:begin v1 -->` and `<!-- pzz:end v1 -->`, preserving all user text
  outside the markers. The block is a short router: triggers for every skill
  and the path to its detailed `.agents/skills/pzz-*/SKILL.md`. Existing
  legacy pzz-generated AGENTS files are migrated; malformed markers are
  reported and left intact. `CLAUDE.md` is not modified.
- If portless has no `dev` script, the plan warns; add one or leave portless
  unwired. If `bench/` or `tests/locked/` exists, its files become locked proof
  paths (see `WISH_LOCKED_PATHS` / `wish-lock: approved`).

## 4. Update

```bash
bun run pzz:update
```

This single command updates `@bc1pzzfnxl/pzz` to latest and re-runs the
project's `pzz:init` script, so new dependencies, scaffolds, skills and the
AGENTS notice are applied automatically.

## 5. Verify

```bash
git status --short
bun run lat:check
```

Check `package.json` (including `vite-plus`, `dev:test` and `check`/`lint`/
`format`/`format:check`/`typecheck` scripts), `vite.config.ts` when planned, `.agents/skills/pzz-*`,
`AGENTS.md` (managed notice and Wish section), `lat.md/`, `.wish.json`,
`scripts/wish-*`, `.github/workflows/wish-lock.yml` and
`.deepsec/deepsec.config.ts` when the scaffold was planned. Report exactly what changed.

## Rules

- Never commit.
- Never overwrite existing configs, generated files or custom scripts without asking.
- Do not hand-edit `scripts/wish-*` or `.github/workflows/wish-lock.yml`:
  pzz rewrites them when they differ from its vendored copy. Use
  `WISH_LOCKED_PATHS` or a human's `wish-lock: approved` to allow a locked
  proof change instead.
- Never edit inside the pzz managed AGENTS.md markers by hand, and never run
  paid deepsec scans automatically.
