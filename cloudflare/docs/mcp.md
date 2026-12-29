# pzz-link Workers MCP — audit, design and verification


**État au 2026-12-29 : le MCP Workers est en production sur `https://pzz-link.bc1pzzfnxl.com` (`/mcp` public read-only, `/mcp-private` privé avec jeton) ; les mentions « staging uniquement / aucun déploiement prod » ci-dessous sont historiques.**
- Status: skeleton implemented and tested locally; **staging preview deployed** on the single Worker `pzz-link` (`https://staging-pzz-link.bc1pzzfnxl.workers.dev`) with preview D1/R2 and a preview-only secret. **No production deployment, no DNS change, no production D1/secret.**
- Scope: MCP only — `cloudflare/mcp/` and this document. Worker router, D1 migrations, R2, CI and DNS are owned elsewhere.
- Date: 2026-12-26.

## 1. Audit of the existing Bun MCP

Source: `src/mcp/http.ts`, `src/mcp/server.ts`, ADR 0002, ADR 0007, `tests/mcp.test.ts`.

| Aspect | Bun server today | Consequence for Workers |
| --- | --- | --- |
| Transport | Streamable HTTP via `WebStandardStreamableHTTPServerTransport` (SDK 1.32.3), stateful sessions in an in-memory `Map`. | In-memory sessions do not survive Workers isolates; a stateless handler is the natural fit. |
| `Mcp-Session-Id` | Issued on `initialize`; required on every later POST/GET/DELETE; unknown id → 404, missing id on non-init → 400. | Stateless mode issues no id and ignores client-sent ids (see §3). |
| Responses | SSE (`text/event-stream`, `data:` lines) by default; JSON negotiation supported by the SDK. | JSON mode is simpler on Workers; SSE mode is available via `MCP_RESPONSE_MODE=sse`. |
| GET / DELETE | GET opens a standalone SSE stream per session; DELETE closes the session. No event store/resumability (ADR 0002 #6). | Stateless: GET/DELETE answer 405 `Allow: POST`; no server-initiated messages. |
| Auth | Private `/mcp`: `Authorization: Bearer`, SHA-256 + `timingSafeEqual`, 401 + `WWW-Authenticate: Bearer realm="pzz-link"`, body `{error:"unauthorized"}`. Public `/mcp`: no auth. | Same status/header/body contract; Workers uses Web Crypto SHA-256 + XOR compare. |
| Write gate | `PZZ_LINK_MCP_ENABLE_WRITE`; disabled writes return `{ok:false, code:"write_disabled"}` as a normal tool result. | `MCP_WRITE_ENABLED` on the Worker, same envelope and default-off semantics. |
| Public/private split | Two listeners/ports (8090/8091), public exposes only `MCP_PUBLIC_TOOL_NAMES` (9), never registers writes or `fetch_url_metadata`. | Two paths on one Worker (`/mcp`, `/mcp-private`); public server registers only the 9 read tools. |
| Headers | `WWW-Authenticate` on 401; no CORS; no redirects. | Same, plus `Cache-Control: no-store` and `X-Content-Type-Options: nosniff` on every MCP response. |
| Redirects | None from the MCP app. | None from the handler; edge redirect rules must not cover `/mcp` or `/mcp-private` (see §9). |
| Tool contract | 18 tools, fixed order, zod input schemas, `{ok,data}` / `{ok:false,code,message,details?}` in `structuredContent` and `content[0].text`; destructive tools default `dry_run=true`. | Re-implemented over D1 with the same names, order, schemas and envelopes; parity asserted by tests. |

Documented raw-client expectation (ADR 0002, `.agents/skills/pzz-link/SKILL.md`): a `curl`
flow that reads `Mcp-Session-Id` from the `initialize` response and parses SSE `data:` lines.
That flow is the one concrete client that does **not** work unchanged against a stateless
JSON endpoint; see §7 and §8.

## 2. Decision: stateless handler (no Durable Object)

`cloudflare/mcp/handler.ts` creates a fresh `McpServer` and
`WebStandardStreamableHTTPServerTransport` per request with:

```ts
new WebStandardStreamableHTTPServerTransport({
  sessionIdGenerator: undefined,   // stateless: no Mcp-Session-Id, no session validation
  enableJsonResponse: true,        // JSON POST responses (default; MCP_RESPONSE_MODE=sse switches)
  maxRequestBodySize: 4 * 1024 * 1024,
});
```

Why stateless:

- Works on the Workers Free plan with no Durable Object class, storage or cost.
- No session affinity, no in-memory state to lose on isolate eviction or deploy; every request is independent.
- Tool calls are single request/response; nothing in the 18 tools needs server-initiated messages, subscriptions or resumability.
- Verified with the real clients: Hermes (Python `mcp` 2.3.0) and `scripts/verify-mcp.ts` (TS SDK) both work without a session id and without GET SSE (§7).

When a Durable Object becomes necessary (not now):

- a client refuses to proceed unless `initialize` returned an `Mcp-Session-Id`;
- you need server-initiated notifications, subscriptions or GET SSE resumability;
- you need per-session rate limiting/state that cannot live in a stateless request.

Path then: one SQLite-backed DO per session (Free plan supports SQLite-backed DOs), stateful
transport with `sessionIdGenerator`, `Mcp-Session-Id` routing, GET SSE stream. Keep the same
`createPzzMcpServer` and auth helpers; only `handler.ts` changes.

## 3. Wire behaviour

| Request | Response |
| --- | --- |
| `POST /mcp` (public enabled) | 200 JSON-RPC result/error, `application/json`, no `Mcp-Session-Id` |
| `POST /mcp` when `MCP_PUBLIC_ENABLED=false` | 404 `{error:"not_found"}` |
| `POST /mcp-private` without/with wrong bearer | 401 `{error:"unauthorized"}`, `WWW-Authenticate: Bearer realm="pzz-link"` |
| `POST /mcp-private` when no token secret is configured | 503 `{error:"private_mcp_not_configured"}` (fail closed, even with a header) |
| `POST /mcp-private` with valid bearer | 200 JSON-RPC, 18 tools, write gate applied |
| `POST` notification (`notifications/initialized`, ...) | 202, empty body |
| `GET`, `DELETE`, `OPTIONS`, `PUT`, `PATCH` | 405 JSON-RPC error `-32000 "Method not allowed."`, `Allow: POST` |
| `HEAD` | 405, empty body, `Allow: POST` |
| `POST` without `Accept: application/json, text/event-stream` | 406 (SDK requirement, same as Bun) |
| `POST` with non-JSON `Content-Type` | 415 |
| Malformed JSON | 400 `-32700` |
| Unsupported `MCP-Protocol-Version` header | 400 |
| Body > 4 MiB | 413 |
| `/mcp/`, `/mcp-private/`, any sub-path | 404 JSON `{error:"not_found"}`, **no redirect** |
| Any other path | handler returns `null` (caller routes) |

Stateless specifics:

- No `Mcp-Session-Id` response header is ever emitted.
- A client-sent `Mcp-Session-Id` (for example cached from the old Bun server) is ignored: `tools/list` with `Mcp-Session-Id: stale` returns 200, not 404. This makes client cut-over forgiving.
- `tools/list` and `tools/call` work without a preceding `initialize` on the same connection (each request gets a fresh server); `initialize` still negotiates the protocol version and returns `serverInfo`/`capabilities`.
- `MCP-Protocol-Version` is validated when present (`2025-11-25`, `2025-06-18`, `2025-03-26`, `2024-11-05`, `2024-10-07`); absent is accepted.
- `MCP_RESPONSE_MODE=sse` keeps the legacy `text/event-stream` + `data:` POST response shape (still no session id). The transport is kept open until the stream is consumed, then closed.

Headers on every MCP response: `Cache-Control: no-store`, `X-Content-Type-Options: nosniff`.
No CORS headers are sent; browser-origin MCP clients are not supported by default (server-side
clients are the target). If browser clients are ever needed, add an allowlist of origins —
never `*` together with credentials — and remember CORS is not an auth boundary for the
bearer-protected endpoint.

## 4. Private authentication, rotation, fail-closed

- `MCP_PRIVATE_TOKEN` is a Worker **secret** (never in `cloudflare.config.ts`, the archived `cloudflare/legacy/*.wrangler.toml` configs, the repo or logs).
- `MCP_PRIVATE_TOKEN_PREVIOUS` is an optional second secret for rotation.
- Both sides are hashed with SHA-256 (Web Crypto) and the 32-byte digests are compared with an XOR accumulator; every configured token is compared (no short-circuit), so neither length nor prefix leaks.
- Missing secret → 503 for every `/mcp-private` request, with or without an `Authorization` header. There is no anonymous fallback.
- Malformed header (`Basic ...`, empty, `Bearer` without token) → 401.
- 401 body is always `{error:"unauthorized"}`; it does not reveal whether a token is configured (503 does, by design, so operators can spot a missing secret).
- Recommended token: at least 32 random bytes (`openssl rand -base64 32`), stored only in the Worker secret and the client's secret store.

Rotation runbook (no code change, no downtime):

1. Set `MCP_PRIVATE_TOKEN_PREVIOUS` to the current token (dashboard > Worker > Settings > Variables and Secrets, or `cf workers secrets update MCP_PRIVATE_TOKEN_PREVIOUS --worker pzz-link`).
2. Set `MCP_PRIVATE_TOKEN` to the new token; deploy/apply.
3. Update clients (Hermes `headers.Authorization` template / `verify-mcp` env) to the new token; verify with `mcp:verify`.
4. Delete `MCP_PRIVATE_TOKEN_PREVIOUS`; deploy/apply. The old token now gets 401.

For previews, set the preview-only secret with `cf previews deploy --secrets-file <file>` (file outside the repo, mode 600); never reuse the production token in a preview.

Revocation is immediate on step 4 (or step 2 if no previous token was set).

## 5. Public/private separation and write gate

- `/mcp` (public): no auth, only `MCP_PUBLIC_TOOL_NAMES` registered (9 read tools). Write tools and `fetch_url_metadata` are not registered at all, so a raw `tools/call` for `add_bookmark` fails with "tool not found" and never reaches D1. `pzz_link_status` always reports `write_enabled:false`, `role:"reader"`, even if `MCP_WRITE_ENABLED=true`.
- `/mcp-private`: all 18 tools registered. `MCP_WRITE_ENABLED` is parsed strictly (`true`/`1`/`yes`/`on`, case-insensitive); anything else, including unset or invalid, is **off**. When off, write tools answer `{ok:false, code:"write_disabled", message:...}` as a normal tool result (not a transport error), reads still work, and `pzz_link_status` reports `write_enabled:false`, `role:"reader"`.
- Destructive tools default to `dry_run=true`: `delete_bookmarks` returns `would_delete`/`missing`; `delete_tag` returns the tag subtree and affected bookmark count. `dry_run:false` performs the delete.
- D1 has no read-only binding/credential: both endpoints share `env.DB`. The boundary is the Worker code path (public server never registers writes; write gate only on the private path). Do not expose the D1 binding or another write route without the same gate.
- Public `export_bookmarks` returns the whole collection (ADR 0007 already includes it in the 9 tools). If the data becomes sensitive, remove it from the public list or rate-limit `/mcp` at the edge.

## 6. Tool parity and Workers differences

Implemented against D1 with the same names, order, zod schemas and envelopes as `src/mcp/server.ts`:

- Read (9, public + private): `pzz_link_status`, `list_bookmarks`, `get_bookmark`, `search_bookmarks`, `list_tags`, `get_tag`, `collection_stats`, `find_duplicates`, `export_bookmarks` (json/csv/markdown).
- Private writes: `add_bookmark`, `update_bookmark`, `delete_bookmarks`, `tag_bookmarks`, `create_tag`, `update_tag`, `delete_tag`, `import_bookmarks`.
- Private fetch: `fetch_url_metadata`.

Deliberate differences / skeleton limits:

| Area | Workers skeleton | Bun server | Follow-up |
| --- | --- | --- | --- |
| `import_bookmarks` | JSON export via `content_base64` only; `html`/`pocket_zip` → `{ok:false, code:"not_supported"}`; `path` rejected (no filesystem). | HTML, Pocket ZIP, JSON; optional local path. | Port parsers or keep JSON-only and document; large imports exceed the 4 MiB body limit anyway. |
| `fetch_url_metadata` | Blocks `localhost`, `.localhost`/`.local`/`.internal`/`.home.arpa`, private/loopback IPv4 literals, IPv6 literals, URL credentials; does not follow redirects; 10 s timeout; 2 MiB page cap. No DNS resolution before fetch. | DNS lookup + public-IP pinning + redirect handling (`src/domain/ssrf.ts`). | Workers cannot resolve DNS manually. Either disable this tool on Workers, route it through an egress proxy/service binding, or accept the reduced guarantee. Treat as the main security gap. |
| Transactions | `db.batch()` for multi-statement writes; `add_bookmark`/`update_bookmark` do read-check-then-write without an interactive transaction. Tag creation and item insert are separate statements, so a failure between them can leave an unused tag. | `withTransaction` around read+write. | D1 serializes writes but not the read-check; low risk for a single owner. Re-check after metadata await is kept. |
| Image cache cleanup | Not hooked: `delete_bookmarks`, `update_bookmark` (empty image), `delete_tag(delete_items)` do not delete R2 objects. | Removes `<imageDir>/<item_id>`. | R2 cleanup hook owned by the storage/R2 work. |
| Timestamps | `nowSql()` formats Europe/Paris wall clock via `Intl.DateTimeFormat` (Workers run in UTC). | Server local time (Europe/Paris on the reference deployment). | Matches `cloudflare/d1/src/time.ts`; format `YYYY-MM-DD HH:MM:SS` unchanged. |
| Unexpected errors | Generic `{ok:false, code:"internal", message:"Internal error"}`; details logged server-side. | Non-domain errors become transport errors. | Avoids leaking D1/SQL messages to clients. |
| `pzz_link_status` | `version` defaults to `1.4.0` (`MCP_VERSION`), `base_url` from `MCP_SITE_URL` or request origin. | `config.version` / `config.siteUrl`. | Set `MCP_VERSION`/`MCP_SITE_URL` in Wrangler vars. |
| Reads | Loads the full collection with 3 SELECTs in one D1 `batch()` (consistent snapshot), same pure logic as Bun. | Same full snapshot from SQLite. | Fine for hundreds/thousands of rows; watch D1 rows-read limits and CPU on large collections. |

The schema (`items`, `tags`, `items_tags`, `users`) is untouched; no migrations are created here.

## 7. Client compatibility (verified)

All checks ran against `cloudflare/mcp/tests/dev-server.ts` (real handler, Bun.serve, seeded D1 mock).

| Client | Public `/mcp` | Private `/mcp-private` | Notes |
| --- | --- | --- | --- |
| `scripts/verify-mcp.ts` (TS SDK `StreamableHTTPClientTransport`) | pass — 9 tools, status/list_tags/list_bookmarks | pass — 18 tools, `write_enabled:true` | JSON mode and `MCP_RESPONSE_MODE=sse` both pass. |
| Hermes Python MCP client (`mcp` 2.3.0, `httpx2`) | pass — 9 tools | pass — 18 tools | `server/discover` → `-32601` → falls back to `initialize` (`2025-11-25`) → `tools/list` → `tools/call`. JSON and SSE modes both pass. |
| TS SDK `Client` in `cloudflare/mcp/tests/mcp.test.ts` | pass | pass | Includes write flows, write gate, rotation, stale session header. |
| Raw `curl` flow from `.agents/skills/pzz-link/SKILL.md` | **breaks as written** | **breaks as written** | It greps `mcp-session-id` and parses SSE `data:` lines. With `MCP_RESPONSE_MODE=sse` the `data:` lines work, but there is still no session header (the script sends an empty `Mcp-Session-Id`, which the stateless handler ignores). Update the skill/docs for the Workers URL or keep the Bun endpoint for that workflow. |

Hermes specifics checked in the Python client source and in the smoke test:

- Hermes `protocol: auto` first calls `server/discover` (2026-07-28 stateless envelope). The SDK 1.32.3 server answers `-32601`; Hermes catches it and falls back to `initialize`. Verified.
- Hermes only opens the GET SSE stream when the server issued a session id (`handle_get_stream` returns early without `session_id`). No GET is attempted against the stateless endpoint.
- Hermes sends `Accept: application/json, text/event-stream` and handles both `application/json` and `text/event-stream` POST responses. Verified in both modes.
- Hermes preflight: `HEAD` → 405, then `GET` → 405; neither is a 2xx non-MCP page, so no false "not an MCP endpoint" error. Verified by the smoke test.

## 8. Unknowns / client questions

1. **Clients that require `Mcp-Session-Id`.** Hermes, `verify-mcp` and the TS SDK do not. Any third-party client that refuses to continue when `initialize` has no session header would need the Durable Object variant. The old Bun server did issue one, so a client that cached it will send it; the stateless handler ignores it (200), which covers cached-id clients, not clients that *require* a fresh id.
2. **GET SSE.** No GET stream is offered (405). Hermes does not open one without a session id; the TS SDK treats 405 as "no SSE stream". A client that insists on a GET SSE stream after initialize would fail → DO variant.
3. **SSE-only clients.** JSON POST responses are spec-compliant and verified with both real clients. If a client only parses SSE, set `MCP_RESPONSE_MODE=sse` (no code change) — verified with Hermes and `verify-mcp`.
4. **Raw curl scripts / skills** documented in this repo expect `Mcp-Session-Id` + SSE. They need a docs update for the Workers URL, or `MCP_RESPONSE_MODE=sse` plus ignoring the missing session header. This is the most likely cut-over surprise.
5. **Redirects.** No redirect is emitted by the handler. Edge rules (Always Use HTTPS, Bulk Redirects, legacy DuckDNS 301) must not cover `/mcp` or `/mcp-private`: Hermes only follows same-origin redirects that preserve method (307/308 for POST) and strips configured headers on cross-origin redirects; a 301 on POST fails. Clients must be configured with the final `https://…/mcp` URL.
6. **Protocol 2026-07-28.** Hermes probes it via `server/discover`; the current SDK 1.32.3 does not implement it. Fallback works today. If a future Hermes drops the fallback, upgrade the SDK or implement the stateless envelope.
7. **Workers runtime limits (not yet measured on a real Worker).** Free plan CPU (10 ms) and D1 latency: each tool call loads the full collection (3 SELECTs) and parses JSON; `export_bookmarks` and imports are the heavy cases. Body limit is 4 MiB (imports above ~3 MiB raw fail with 413). Measure on a preview before cut-over.
8. **Edge rate limiting on Free plan.** Public `/mcp` is unauthenticated and `export_bookmarks` can return the whole collection. Free-plan rate limiting rules are limited; monitor and consider removing export from the public list if abuse appears.

## 9. Risks and mitigations

| Risk | Severity | Mitigation |
| --- | --- | --- |
| `fetch_url_metadata` SSRF on Workers (no DNS pinning) | High if enabled | Keep private-only; disable the tool or route through an egress proxy until a Workers-safe SSRF strategy exists. Current guard blocks obvious local/private literals and redirects. |
| Public endpoint abuse / full export | Medium | Edge rate limit/WAF on `/mcp`; monitor; optionally drop `export_bookmarks` from the public list. |
| Private token leak | Medium | Worker secret only, rotation window, immediate revocation, no token logging; 32+ random bytes. |
| Missing secret misconfiguration | Low | Fail closed (503); `mcpHealth(env)` exposes only booleans for `/healthz`. |
| Edge 301/redirect on MCP paths | Medium | No redirects in code; add a CI/preview check that `/mcp` and `/mcp-private` return no `Location`; configure clients with the final HTTPS URL. |
| Client requiring sessions/GET SSE | Medium | Verified clients do not; fallback is `MCP_RESPONSE_MODE=sse`, then DO variant. |
| D1 read-check-write races | Low | Single owner; D1 serializes writes; re-check after metadata await. |
| D1 rows-read/CPU cost on large collections | Medium | Full snapshot per call like Bun; measure; later SQL-filtered queries/pagination. |
| Import body/CPU limits | Medium | 4 MiB cap; JSON-only; document limits; large imports stay on Bun/CLI. |
| No CORS | Low | Server-side clients only; add allowlisted CORS if browser clients are required. |
| Tool-list drift vs Bun | Low | `MCP_TOOL_NAMES`/`MCP_PUBLIC_TOOL_NAMES` duplicated in `cloudflare/mcp/server.ts`; tests assert exact order and schemas; update both when tools change. |

## 10. Files and tests

Created (all under `cloudflare/mcp/` plus this doc):

- `cloudflare/mcp/worker.ts` — standalone Worker entry (`/healthz` + `handleMcpRequest`), kept as a fallback; the active entry is `cloudflare/src/index.ts`.
- `cloudflare/legacy/mcp.wrangler.toml` — archived standalone Wrangler scaffold (`pzz-link-mcp`, D1 binding, vars; no routes/DNS, no secrets); not used by cf.
- `cloudflare/mcp/handler.ts` — stateless routing/auth/headers/transport.
- `cloudflare/mcp/auth.ts` — bearer, constant-time compare, rotation, write gate, public switch.
- `cloudflare/mcp/server.ts` — `McpServer` + 18/9 tool registrations, `MCP_TOOL_NAMES`, `MCP_PUBLIC_TOOL_NAMES`.
- `cloudflare/mcp/read.ts`, `write.ts`, `collection.ts`, `metadata.ts`, `d1.ts`, `errors.ts`, `url.ts`, `time.ts`, `types.ts`, `index.ts`.
- `cloudflare/mcp/tsconfig.json` — standalone typecheck config (`tsc -p cloudflare/mcp/tsconfig.json`).
- `cloudflare/mcp/README.md` — integration contract and bindings.
- `cloudflare/mcp/tests/d1-mock.ts` — D1 mock on `bun:sqlite` (Faved schema + seed from `tests/helpers.ts`).
- `cloudflare/mcp/tests/mcp.test.ts` — 10 tests, 415 assertions.
- `cloudflare/mcp/tests/dev-server.ts` — local Bun server with mock D1 for client checks.
- `cloudflare/mcp/tests/hermes-smoke.py` — Hermes Python client smoke test.
- `cloudflare/docs/mcp.md` — this document.

Tests cover: `initialize` (2025-11-25 and 2025-06-18), `notifications/initialized` (202), `tools/list` (9/18, exact order), read tools, write tools (add/update/delete/tag/create/update/delete tag, import JSON), dry-run defaults, write gate (`undefined`/`false`/`0`/`banana`), 401 (missing/wrong/Basic), 503 fail-closed, rotation window, 405 GET/DELETE/HEAD/OPTIONS, 406/415/400, unsupported protocol version, stale `Mcp-Session-Id` ignored, no `Mcp-Session-Id`/`Location` headers, trailing-slash 404, public disabled, no CORS, SSE response mode, Hermes `server/discover` fallback.

Commands run locally:

```sh
bun test cloudflare/mcp/tests/mcp.test.ts          # 10 pass
bun test tests/mcp.test.ts cloudflare/mcp/tests/mcp.test.ts  # 18 pass (Bun server unchanged)
cd cloudflare && bun run typecheck && bun run test  # Worker unique (bun-types)
./node_modules/.bin/tsc -p cloudflare/mcp/tsconfig.json      # exit 0
bun build cloudflare/mcp/index.ts --target=browser --outdir=… # 258 modules, 0.83 MB, no node: polyfills
# verify-mcp public + private against dev-server (JSON and SSE modes): pass
# Hermes Python client public + private against dev-server (JSON and SSE modes): pass
```

Not verified: real Workers runtime (no deploy), real D1 latency/CPU, Cloudflare edge redirect/rate-limit rules, Wrangler bundling (only a browser-target Bun bundle was checked).

## 11. Next steps / handoff

1. **Worker routing (done):** the active single Worker `pzz-link` (`cloudflare/src/index.ts`) imports `handleMcpRequest`/`mcpHealth` before the viewer fallback and routes `/healthz`, `/mcp`, `/mcp-private`. `cloudflare.config.ts` sets `runWorkerFirst: ["/mcp", "/mcp/*", "/mcp-private", "/mcp-private/*"]` so the Assets layer never serves those paths. The standalone `cloudflare/mcp/worker.ts` + `cloudflare/legacy/mcp.wrangler.toml` remain archived as a fallback; no Workers Routes are needed.
2. **Config (done):** `cloudflare/cloudflare.config.ts` declares `DB`, `IMAGES`, `ASSETS`, `MCP_WRITE_ENABLED="false"`, `MCP_VERSION="1.4.0"`, `MCP_RESPONSE_MODE="json"`, `MCP_PRIVATE_TOKEN: bindings.secret()`. Preview uses `pzz-link-preview` (D1) and `pzz-link-images-preview` (R2) via `isPreview`. Set secrets via dashboard or `cf previews deploy --secrets-file` (preview) / `cf deploy --secrets-file` (prod); no secret values in the repo. If a transitive Node import appears, add `nodejs_compat`; the browser-target bundle currently needs none.
3. **D1 (other owner):** separate versioned migrations for `items`, `tags`, `items_tags`; import the read-only 1.4.0 dataset; verify `items`/`tags` counts via `pzz_link_status`. Note: `cloudflare/d1/src/repository.ts` now implements the same D1 write operations as `cloudflare/mcp/write.ts` (with Paris timestamps, tag planning and unique-conflict retries). Consolidate the MCP tools onto that repository once its tests are green to avoid two implementations drifting; the MCP `read.ts` pure helpers can likewise be reduced to `src/domain/` imports (`collection.ts`, `tags.ts`) where they are runtime-safe.
4. **R2 (other owner):** hook image cleanup for `delete_bookmarks`, `update_bookmark` (empty image) and `delete_tag(delete_items)`.
5. **CI (done in templates):** `cloudflare/ci/workflows/cloudflare-*.yml` run `bun run typecheck` and `bun run test` (with `bun-types` in `cloudflare/package.json`), plus `cf workers types`, `cf build`, `cf deploy --prebuilt --dry-run`. Still to add: a preview smoke with `scripts/verify-mcp.ts` using a CI-only test token, asserting no `Location` header on `/mcp*`.
6. **Staging on real Workers (done for preview):** preview `staging` tested on `workers.dev`: `/healthz`, `/`, `/mcp` (9 tools), `/mcp-private` (18 tools, 401/200/405), write gate off, no 301; CPU profile 26 ms over 5 s under traffic, median latency ~130–230 ms from the Pi. Still to confirm: JSON and SSE modes with real clients, rotation with real secrets, Free-plan rate limiting, and production measurements.
7. **Client cut-over:** update Hermes `mcp_servers` URL/headers (token via env template, never in `config.yaml`), run `hermes mcp test`/`mcp:verify`; update `.agents/skills/pzz-link/SKILL.md` curl flow for the Workers URL (no session header; JSON or `MCP_RESPONSE_MODE=sse`); do not rely on a 301 from the old host.
8. **Decide on `fetch_url_metadata`:** disable on Workers or provide an egress-proxy/SSRF-safe path before enabling writes in production.
