---
name: pzz-env-style
description: Use when working in a pzz project with env.style: configuring environment-tinted favicons, patching Next.js, Vite or Astro configs, changing env.style options, or debugging why a favicon is not tinted. Triggers on "env.style", "envStyle", "withEnvStyles", "tinted favicon". Not for creating brand assets or generic site icons.
---

# pzz-env-style

**env.style** tints an existing favicon per environment at build time, so dev,
preview and production tabs are distinguishable. It is made by QuadDepo (MIT);
upstream docs name Next.js and Vite. pzz treats Astro as Vite-based and wires
the Vite plugin into `astro.config.*`. The production favicon is never touched.

Source used for this skill: the official `env.style` v1.0.1 README
([QuadDepo/env.style](https://github.com/QuadDepo/env.style)). There is no
upstream skill or `llms.txt`; this pzz skill is written from that documentation.

## In pzz projects

`pzz init` adds `env.style@1.0.1` as an exact devDependency and patches the project config when the framework is Next.js, Vite or Astro:

- **Next.js**: imports `withEnvStyles` from `env.style` and wraps the default
  config: `export default withEnvStyles(nextConfig)`.
- **Vite**: adds `envStyle()` from `env.style/vite` to `plugins`.
- **Astro**: adds `envStyle()` from `env.style/vite` to `vite.plugins` in
  `astro.config.*`. Never skip Astro as unsupported; Astro runs on Vite.

`pzz init` never overwrites configs or existing `withEnvStyles`/`envStyle()`
calls. When the config is ambiguous, has a function/identifier export, or
cannot be patched safely, pzz prints the snippet to apply manually. Detection
parses the config AST, so comments mentioning `envStyle()` do not count. On an
unknown framework, `env.style` is still added with a warning and no config is
written.

## Options

Pass an options object to `withEnvStyles(nextConfig, options)` or
`envStyle(options)`:

- `enabled?: boolean` — kill switch for the whole tool (default `true`).
- `color?: Partial<Record<string, string>>` — override tint colors per
  environment name.
- `environment?: string` — force the environment instead of detecting it.
- `excludeColors?: string[]` — keep pixels near these colors untinted (for
  example a white background or a mark that should not shift).
- `icon?: string | Partial<Record<string, string>>` — path to a ready-made
  icon, or a per-environment map of paths served as-is for styled environments
  (tinting and `excludeColors` are skipped for mapped environments; an env
  missing from the map falls back to normal tinting).

```ts
export default withEnvStyles(nextConfig, {
  color: { staging: "#ff00ff" },
  excludeColors: ["#fff"],
});
```

## How it behaves

- Default colors: development `#3b82f6` (blue), preview `#f59e0b` (amber),
  anything else `#6b7280` (gray). Production is never tinted. Any environment
  name that is not a color key gets the gray fallback.
- Detection order: `environment` option → `ENV_STYLES_ENV` →
  `VERCEL_TARGET_ENV` → `VERCEL_ENV`. If none is set, Next.js falls back to
  `NODE_ENV`; Vite falls back to the command (dev server = development,
  `vite build` = production — set `ENV_STYLES_ENV` to tint a build).
- env.style tints the existing favicon with `sharp` and writes it under
  `public/__envstyle/`, which self-gitignores. Do not edit or commit those
  generated files.
- Next.js serves the tinted icon through `beforeFiles` rewrites with
  `Cache-Control: no-store`. Vite rewrites `<link rel="icon">` tags in
  `index.html` (injecting one if missing) and serves it with `no-store` from
  dev-server middleware.
- Known limits: the environment is resolved at build time, so one build
  promoted across environments is not restyled; CDN-only favicons and custom
  Next.js metadata `icons` paths are not intercepted; icon source changes need
  a dev server or build restart.

## Verify

Run the project's dev server and check the tab favicon differs per environment;
check that the production build is unchanged. If a config was not patched, apply
the printed snippet from `bun run pzz:init --dry-run` and confirm the config
still builds.
