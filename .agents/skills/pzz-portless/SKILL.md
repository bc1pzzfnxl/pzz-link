---
name: pzz-portless
description: Set up and use portless in a pzz project for named local dev server URLs (e.g. https://myapp.localhost instead of http://localhost:3000). Use when configuring portless, dev:portless, portless.json, the local proxy, starting a dev server or browser smoke-testing a local app, .localhost domains, or troubleshooting port/proxy issues. Not for bootstrapping pzz itself (use pzz-init).
---

# Portless

> Vendored from `vercel-labs/portless` v0.19.0 (Apache-2.0, see
> `assets/portless/LICENSE`), renamed `pzz-portless` and extended with the
> pzz integration section below. The full upstream reference lives in
> [`references/portless.md`](references/portless.md).

Replace port numbers with stable, named `.localhost` URLs. For humans and agents.

## In pzz projects

- `pzz init` adds `portless@0.19.0` as an exact devDependency and wires
  `"dev:portless": "portless"` when a `dev` script exists, so
  `bun run dev:portless` runs the project's `dev` script through the proxy.
- If `portless` or `dev:portless` is missing, run `bun run pzz:init` (or
  `bunx @bc1pzzfnxl/pzz init` if pzz is not installed yet). Do not add tools
  with manual config edits when `pzz init` can add the missing pieces.
- Do **not** install portless globally for a pzz project unless the user
  explicitly asks for it. Use the local devDependency and scripts.
- If there is no `dev` script, `pzz init` warns and leaves portless unwired;
  add one first.
- `pzz dev-test` (wired as `dev:test` by `pzz init` when a `dev` script
  exists) runs the project's existing `check`, `test`, `test:tear`,
  `tla:check`, `lat:check` and `build` scripts, then starts the dev server
  through portless and smoke-tests its `.localhost` URL. It reuses a running
  proxy and only stops a proxy it started; `DEV_TEST_EXPECT`,
  `DEV_TEST_TIMEOUT_MS`, `PORTLESS_PORT` and `PORTLESS_HTTPS` configure it.
- To make a plain `bun run dev` execute portless, set `"dev": "portless"`, keep
  the framework command in `"dev:app"` and add `"script": "dev:app"` to
  `portless.json` (or the `package.json` `"portless"` key). `pzz init`
  preserves existing scripts and keeps `dev:portless` available.
- A `portless.json` at the project root is respected. In a monorepo, keep one
  `portless.json` at the repo root and let portless discover packages.
- Official docs and agent index: [portless.sh](https://portless.sh) and
  [llms.txt](https://portless.sh/llms.txt).

## Non-interactive and agent environments

- With a TTY and sudo, `bun run dev:portless` can auto-start the HTTPS proxy on
  port 443. Without a TTY or sudo (agents, CI, sandboxes), pre-start the proxy
  once on an unprivileged high port, then run the app:
  `bunx portless proxy start --port 1355 --https` (or `--no-tls` for plain HTTP
  when the browser cannot trust the local CA), then `bun run dev:portless`.
- The URL includes the port, for example `https://myapp.localhost:1355` or
  `http://myapp.localhost:1355` with `--no-tls`. Verify with
  `bunx portless list`, `bunx portless doctor`, or
  `curl --cacert ~/.portless/ca.pem https://myapp.localhost:1355/`. Stop the
  proxy with `bunx portless proxy stop` when finished.

## Quick start

```bash
# Runs the project's dev script through the local proxy
bun run dev:portless

# Explicit name / proxy controls via the local binary
bunx portless --name myapp
bunx portless proxy status
bunx portless proxy start
bunx portless proxy stop
```

The proxy auto-starts when you run an app. In non-interactive environments
(no TTY or `CI=1`), portless exits with a descriptive error instead of
prompting. Task runners such as Turborepo should pre-start the proxy.

Example `portless.json`:

```json
{ "name": "myapp" }
```

Use `bunx portless ...` for one-off subcommands because the package is a local
devDependency. Never use `npx` or `pnpm dlx` for one-off execution.

## Troubleshooting

- **Port already in use / wrong app on a port**: stop the stale server, then
  run `bun run dev:portless` again; check `bunx portless proxy status`.
- **App not reachable on `.localhost`**: confirm the proxy is running, the
  `dev` script exists and works directly, and `portless.json` has a valid name.
- **Monorepo**: pass the target package or pre-start the proxy as described in
  the full reference; a single root `portless.json` is usually enough.
- **No prompts in CI**: commands that need confirmation (`portless clean`,
  trust) require a terminal or an explicit flag such as `--yes`; pre-start the
  proxy before running task runners.

## More details

Read [`references/portless.md`](references/portless.md) for the complete
upstream CLI reference: integration patterns, monorepo setup, proxy, TLS/trust,
hosts, Cloudflare/tunnels, configuration, state directories, and exit codes.
