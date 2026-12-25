---
name: pzz-vite-plus
description: Use Vite+ (vp), Oxlint, Oxfmt, tsrs and vp pack in a pzz project for linting, formatting, type checking, bundling libraries and migrating from Biome, ESLint, Prettier, tsc, Vitest or tsdown. Triggers on "Vite+", "vp check", "vp lint", "vp fmt", "vp pack", "vp test", "vp migrate", "Oxlint", "Oxfmt", "tsrs", "bundle", "library build", "dts", "tree-shake". Not for bootstrapping pzz itself (use pzz-init).
---

# Vite+

[Vite+](https://viteplus.dev/) is VoidZero's unified toolchain: one `vite-plus`
package bundles Vite/Rolldown, Vitest, Oxlint, Oxfmt, tsrs, tsdown (`vp pack`)
and Vite Task (`vp run`). Official agent index:
[`viteplus.dev/llms.txt`](https://viteplus.dev/llms.txt). This pzz skill is
written from the official Vite+ and Oxc docs; no upstream skill is vendored.

## In pzz projects

- `pzz init` adds `vite-plus@1.12.0` as an exact devDependency and, when no
  `vite.config.*` exists, writes `vite.config.ts` with `lint`/`fmt` blocks,
  `options.typeAware: true`, `options.typeCheck: true`, and ignores for
  `.agents/**`, `.deepsec/**`, `.wish/**` and `scripts/wish-*`. pzz never
  overwrites an existing Vite config; if it does not import `vite-plus`, run
  `vp migrate` or add the blocks manually.
- `pzz init` adds missing scripts and preserves existing custom ones:
  `check` (`vp check`), `lint` (`vp lint`), `format` (`vp fmt`),
  `format:check` (`vp fmt --check`), `typecheck`
  (`vp check --no-fmt --no-lint`). Run `bun run check` or `vp check`.
- `vite-plus` and its local `vp` CLI require Node.js
  `^22.18.0 || ^24.11.0 || >=26.0.0` (not Bun alone). Use the global `vp` CLI
  only if the project needs its runtime/package-manager management; the local
  `vite-plus` devDependency is enough for checks and builds.
- New or existing apps: put config in the root `vite.config.ts` using
  `defineConfig` from `vite-plus`. `pzz init` also patches `envStyle()` into
  the same Vite config (or `vite.plugins` in `astro.config.*`) when needed.

## Check, lint, format, type-check

```bash
vp check                    # format + lint + tsrs type-check in one pass
vp check --continue-on-error # report all enabled checks, fail if any fails
vp check --fix              # format + safe lint fixes
vp check --no-fmt --no-lint # type-check only (requires typeAware + typeCheck)
vp lint
vp fmt --check
```

Recommended root config:

```ts
import { defineConfig } from "vite-plus";

export default defineConfig({
  lint: {
    ignorePatterns: [
      "node_modules/**", "dist/**", "coverage/**", ".agents/**", ".deepsec/**",
      ".wish/**", ".lat-build/**", "lat.md/.cache/**", ".scratch/**",
      "scripts/wish-*", "AGENTS.md", ".wish.json",
    ],
    options: { typeAware: true, typeCheck: true },
  },
  fmt: {
    ignorePatterns: [
      "node_modules/**", "dist/**", "coverage/**", ".agents/**", ".deepsec/**",
      ".wish/**", ".lat-build/**", "lat.md/.cache/**", ".scratch/**",
      "scripts/wish-*", "AGENTS.md", ".wish.json",
    ],
  },
});
```

- Preserve existing rules when migrating ESLint/Prettier/Biome; use
  `vp migrate`, `vp lint --fix`, or `vp fmt --migrate=prettier|biome` as
  appropriate and review every rewrite.
- Oxlint's `--type-check` diagnostics cover files it lints; run
  `tsrs --noEmit` when a full TypeScript project check is required.
- Keep `bun test` when the project already uses Bun's runner. Do not replace
  it with `vp test` unless the user asks for Vitest.

## Pack libraries and CLIs

`vp pack` builds publishable packages/standalone executables with tsdown
(Rolldown): `dts`, ESM/CJS, sourcemaps, minification. It does not build web
apps; use `vp build` for apps.

```ts
export default defineConfig({
  pack: {
    entry: ["src/index.ts"],
    format: ["esm"],
    dts: true,
    sourcemap: true,
  },
});
```

```bash
vp pack
vp pack --watch
```

Declarations use `typescript` when installed or tsrs when
`isolatedDeclarations` is enabled and TypeScript is absent. Never add a `pack`
block to an app that is not a library/CLI.

## Test, cache, hooks

- `vp test` runs Vitest 5.1.2; import test APIs from `vite-plus/test`. It is
  opt-in in pzz projects.
- `vp run` / `vpr` runs package scripts and tasks; caching is opt-in with
  `--cache` or `tasks` in `vite.config.ts`. Only cache deterministic tasks and
  declare output-affecting environment variables.
- `vp staged` can replace Husky/lint-staged, but pzz already installs a Wish
  `commit-msg` hook; do not add a second hook manager without checking for
  conflicts.

## Migrate an existing project

```bash
vp migrate   # or: npx --package=vite-plus vp migrate
```

Migration updates dependencies, rewrites test/config imports to
`vite-plus/test` / `vite-plus`, and can merge ESLint/Prettier/tsdown configs.
Review the full diff before deleting old configs or dependencies, and never
run it automatically from `pzz init`.
