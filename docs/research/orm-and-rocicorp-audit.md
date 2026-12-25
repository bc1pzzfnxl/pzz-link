# ORM and Rocicorp audit — Drizzle, Prisma, Zero and related projects

- Date: 2026-12-24
- Scope: Drizzle ORM vs Prisma performance/fit for pzz-link (Bun + `bun:sqlite` + existing Faved schema), and a review of `https://github.com/rocicorp` projects (mono, Zero, Replicache, zero-sqlite3, zero-sqlite3-related tools).
- Status: assessment only; no ORM or sync engine is added to pzz-link.

## Executive summary

- **Rocicorp** is best known for **Zero** and **Replicache**. Zero is a realtime sync engine: a Postgres-backed `zero-cache` server keeps a SQLite read replica and streams incremental query results to a client-side store; it is not an embedded SQLite replacement or an ORM for pzz-link.
- **None of the Rocicorp stack is a good fit for pzz-link as it exists today.** pzz-link is a single-process Bun app with an existing SQLite/Faved database, a read-only SSR viewer and MCP writes. Zero requires Postgres, a separate `zero-cache` service and a client sync layer. `zero-sqlite3` is a Node `better-sqlite3` fork against the experimental SQLite `bedrock` branch; pzz-link uses Bun's built-in native SQLite and does not need concurrent writers.
- **Do not add an ORM to pzz-link's core path now.** The data layer is already small, synchronous and fast (`bun:sqlite`); an ORM adds a schema definition/codegen layer over a schema that must remain Faved-compatible.
- If a typed query layer is wanted later, **Drizzle is the only sensible choice for Bun + SQLite**: it works directly with `drizzle-orm/bun-sqlite` and the existing `bun:sqlite` connection, has negligible runtime dependencies and no codegen requirement. **Prisma is not recommended here**: on Bun with SQLite, Prisma's documented path uses `@prisma/adapter-libsql` (extra libSQL driver) rather than `bun:sqlite`, plus generated client files and a schema/migration workflow; it is slower and heavier in our local measurement.
- The most interesting borrowing from Rocicorp is **ideas/tooling**, not dependencies: SQLite query/statement diagnostics (`EXPLAIN QUERY PLAN`/`PRAGMA optimize`, inspired by `zero-sqlite3`'s `stmt_scanstatus`), and possibly Zero only if pzz-link later needs live/offline multi-client sync (which would require a Postgres + zero-cache architecture change).

## Rocicorp repositories review (checked 2026-12-24)

| Repository | What it is | Status / license | Relevance to pzz-link |
|---|---|---|---|
| [`rocicorp/mono`](https://github.com/rocicorp/mono) | Monorepo for **Zero** and **Replicache**: `packages/zero-client`, `packages/zero-cache`, `packages/zql` (IVM query engine), `packages/zqlite` (SQLite source provider, depends on `@rocicorp/zero-sqlite3`), apps/examples (`zbugs`, `ztunes`, etc.) | Active, Apache-2.0; some tests/source not published in the public repo (README notes zero-cache/zqlite tests were removed Sept 2026) | Architecture inspiration only; heavy stack |
| **Zero** (`zero.rocicorp.dev`, inside `mono`) | Client sync engine: `zero-cache` replicates Postgres to a SQLite replica; `zero-client` holds active query rows locally; ZQL queries run locally first then authoritatively via a server query endpoint; mutations use server-side mutators; WebSocket sync; incremental view maintenance | Reached 1.0 in June 2026 per InfoQ; active | Only for a future live/offline UI or multi-client synced app. Requires PostgreSQL + `zero-cache` service(s), not SQLite-only |
| [`rocicorp/replicache`](https://github.com/rocicorp/replicache) | Realtime sync library, predecessor to Zero | Archived/legacy (last push 2022 in public repo); Zero supersedes it | Do not adopt for new work |
| [`rocicorp/zero-sqlite3`](https://github.com/rocicorp/zero-sqlite3) | Fork of `better-sqlite3` built against SQLite's `bedrock` branch: enables `begin concurrent`, adds CLI, `stmt_scanstatus`, removes loadable extensions; Node.js 22/24/26 | Active (Dec 2026), MIT; npm `@rocicorp/zero-sqlite3` | Not compatible with pzz-link's Bun-native `bun:sqlite`; single-writer app does not need `BEGIN CONCURRENT`. `stmt_scanstatus`/query diagnostics are useful ideas |
| `zqlite` (`rocicorp/mono/packages/zqlite`) | Server-side SQLite source provider for ZQL, using `@rocicorp/zero-sqlite3` | Private workspace package | Only relevant with Zero |
| [`rocicorp/drizzle-zero`](https://github.com/rocicorp/drizzle-zero) | Generate Zero schema definitions from Drizzle ORM schemas | Active, Apache-2.0 | Only relevant if adopting Zero; shows Drizzle as the favored Zero companion |
| [`rocicorp/prisma-zero`](https://github.com/rocicorp/prisma-zero) | Generate Zero schemas from Prisma schemas (Prisma generator) | Active, Apache-2.0 | Only relevant if adopting Zero + Prisma |
| [`rocicorp/zero-skills`](https://github.com/rocicorp/zero-skills) | Agent skills for Zero users | Active, Apache-2.0 | Not needed for pzz-link; Zero-specific |
| [`rocicorp/zero-virtual`](https://github.com/rocicorp/zero-virtual) | Infinite virtual scroller for Zero | Active | Not applicable to pzz-link's SSR paginated viewer (no client framework) |
| [`rocicorp/fractional-indexing`](https://github.com/rocicorp/fractional-indexing) | Fractional indexing utility for ordering items | Active, popular utility | Interesting only if manual bookmark ordering is added later; Faved schema has no order column and stays untouched |
| [`rocicorp/undo`](https://github.com/rocicorp/undo), [`lock`](https://github.com/rocicorp/lock), [`logger`](https://github.com/rocicorp/logger), `compare-utf8` | Small utilities used by Zero/Replicache | Active/archived as noted | Not needed by pzz-link's simpler single-process model |
| Other repos (`reflect-*`, `hello-zero*`, `ztunes`, `zslack`, `zero-music`, etc.) | Demos, samples, archived experiments | Mostly samples/archived | No direct addition |

### Zero architecture in one paragraph

A Zero app defines ZQL queries and mutators. `zero-cache` (Node service) receives Postgres logical replication, maintains a SQLite replica (`zero.db`, hence `zqlite`/`zero-sqlite3`), and serves ZQL query results over WebSockets. The browser/client runs its own store, answers queries locally first for instant UI, then applies authoritative results from `zero-cache`; ZQL's incremental view maintenance (IVM) keeps results updated as rows change. Self-hosting requires Postgres, one replication-manager, one or more view-syncers, plus frontend/API services. That is a substantial infrastructure layer pzz-link does not currently need: pzz-link's viewer is server-rendered GET-only and its MCP clients already read SQLite directly.

## ORM audit: Drizzle vs Prisma for pzz-link

### Versions checked (2026-12-24)

- **Drizzle ORM** `0.45.4` (`latest`; `1.0.0-rc.6` on `rc`); `drizzle-kit` `0.31.11` (`latest`, `1.0.0-rc.6` on `rc`). License MIT/Apache-2.0 ecosystem; `drizzle-orm` has no runtime dependencies in its package metadata.
- **Prisma** `@prisma/client` `7.10.1` (`latest`), `prisma` CLI `8.0.1` (`latest`) with `7.10.1` on `prev`; Prisma 7 is the current stable docs line with Rust-free query compiler, Prisma 8 is the new generation announced/benchmarked Dec 2026. SQLite adapter for Node: `@prisma/adapter-better-sqlite3` `7.10.1`; for Bun, Prisma docs explicitly say to use `@prisma/adapter-libsql` instead of `better-sqlite3` (extra `@libsql/client`).

### Fit with Bun, SQLite and the Faved schema

| Criterion | Drizzle | Prisma |
|---|---|---|
| Bun + SQLite integration | Native `drizzle-orm/bun-sqlite` using existing `bun:sqlite` `Database`; docs supported | Bun docs direct to `@prisma/adapter-libsql`; adds libSQL client/WASM or native binding instead of `bun:sqlite`; `@prisma/adapter-better-sqlite3` not the Bun path |
| Runtime architecture | TypeScript SQL builder + query result mapper; no generated runtime engine | `schema.prisma` + `prisma generate` + generated client + query compiler (Rust-free since v7) + driver adapter |
| Schema ownership | Define TS schema or introspect existing tables; migrations optional (`drizzle-kit` dev tool) | `schema.prisma` is the source of truth; migrations/introspection via Prisma CLI; generated client must match DB |
| Existing Faved DB compatibility | Can map tables 1:1 without migrations; keep raw `bun:sqlite` for PRAGMAs/transactions; risk of accidental `drizzle-kit` changes must be avoided | Mapping existing schema requires Prisma models; Prisma migrations could attempt to alter the Faved schema unless strictly avoided; extra generated files |
| Runtime footprint | Small: `drizzle-orm` on disk measured 17 MB dev/install; minified bundle order of hundreds of KB (published comparisons 196–448 KB) | Much larger: `@prisma` tree measured ~167 MB, `prisma` CLI ~41 MB, in addition to libSQL; generated client; published bundled cold starts ~75–126 ms vs Drizzle ~28–39 ms (independent 2026 tests) |
| Query performance | Near-raw for simple queries; one extra JS builder/mapper layer | Simple query latency close to Drizzle in published Postgres tests after v7 improvements; startup/bundle heavier. Prisma 8 vendor benchmark claims ~42% throughput over v7 and ~91% of raw `pg` driver; still a new major line and larger than Drizzle |
| Maturity | 0.x stable line with 1.0 RC ongoing (API changes possible at 1.0) | Mature migration ecosystem and tooling; v7 Rust-free migration changed bundle/perf; v8 transition ongoing |

### Local performance microbenchmark (Bun 1.5.0, SQLite 3.54.1)

Method: `/tmp` synthetic SQLite database with 400 `items` rows; one primary-key `SELECT * FROM items WHERE id = ?` executed 2,000 times per process after warm-up; five fresh processes per engine, medians reported. Drizzle uses `drizzle-orm/bun-sqlite` `0.45.4`; Prisma uses `@prisma/client` `7.10.1` + `@prisma/adapter-libsql` `7.10.1` (official Bun SQLite path); raw uses `bun:sqlite`. Machine-local numbers are order-of-magnitude only, not a universal benchmark.

| Engine | Startup/first query (median) | Per point query | 2,000 queries total | RSS after run | Installed node_modules footprint |
|---|---:|---:|---:|---:|---:|
| **Raw `bun:sqlite`** | **2.0 ms** | **4.2 µs** | **8.4 ms** | **22 MB** | built into Bun |
| **Drizzle 0.45.4** | 29.8 ms | 90.4 µs | 180.8 ms | 60 MB | ~17 MB (`drizzle-orm`), CLI separate |
| **Prisma 7.10.1** (libSQL adapter) | 143.2 ms | 251.5 µs | 503.0 ms | 121 MB | ~208 MB (`@prisma` + `prisma` + `@libsql/client`), generated client extra |

Interpretation for pzz-link:

- ORM overhead is real at micro level (Drizzle ~20× raw per point query, Prisma ~60× via libSQL adapter), but in pzz-link the per-request cost is already dominated by `loadCollection()` JS loading (~1.3 ms at 400 items); an ORM would not be the main bottleneck, nor would it make anything faster. It only adds dependencies, schema duplication and indirection.
- Drizzle is much closer to Bun/SQLite idiomatic usage and has a credible path if you want typed queries or dynamic SQL later. Prisma's Bun SQLite path requires leaving `bun:sqlite` for libSQL and adding codegen/migrations; that is the opposite direction for a project whose invariant is "keep Faved schema untouched and minimal".

### Published benchmarks cross-check

- Independent 2026 comparisons (Postgres-focused) consistently find Drizzle much smaller/faster cold start (e.g. ~196–448 KB bundle vs ~1.6–5 MB for Prisma 7; ~28–39 ms vs ~75–126 ms to first query) and simple indexed query latency within noise. Some tests show Prisma's multi-query relational loading winning on certain shapes; pzz-link does not use ORM relation loading.
- Prisma's own benchmarks show substantial improvement from Rust-free v7 to v8 (13,336 req/s vs 9,393 on their Postgres benchmark; 268.5 KB gzipped bundle vs 1.32 MB), confirming v8 is worth watching, but vendor-run and not SQLite/Bun-specific.

## Recommendation: what is interesting to add (and what not)

1. **No Rocicorp runtime dependency now.** Don't add Zero, Replicache, `zero-sqlite3` or `zqlite` to pzz-link 1.0.x.
2. **Adopt the diagnostics idea from `zero-sqlite3`:** add a small dev/maintenance script (using native SQLite, no fork) such as `bun run db:analyze` that runs `EXPLAIN QUERY PLAN` on key queries, `PRAGMA optimize`, `PRAGMA integrity_check` and reports table/row counts. This gives the useful observability of `stmt_scanstatus` without changing the engine.
3. **Keep `bun:sqlite` raw SQL as the core.** If performance work is desired, implement snapshot caching/invalidation and PRAGMA tuning (see [`sqlite-engines.md`](sqlite-engines.md)) before any ORM.
4. **Optional Drizzle only:** if typed schema/query ergonomics become important, add `drizzle-orm` with `drizzle-orm/bun-sqlite`, map the existing tables in a `schema.ts`, keep the existing `Database` connections/PRAGMAs/transactions, and never run `drizzle-kit push/migrate` against the live Faved database. Treat it as a developer convenience, not a performance improvement. Do not add Prisma for this stack.
5. **Zero only for a deliberate product pivot:** if pzz-link later becomes a synced mobile/offline collaborative app with Postgres as source of truth, re-evaluate Zero + `drizzle-zero` + `zql` (or `prisma-zero` if Prisma is already chosen). That is an architecture project (Postgres + zero-cache + view-syncers + WebSocket client), not a small feature.
6. **Small utilities only on demand:** `fractional-indexing` if manual ordering is added (would need a schema/contract decision), `zero-virtual` only if a client-side infinite list is introduced, `undo` only if the product adds interactive edits. Current viewer is SSR/paginated and MCP writes are tool calls; none are needed today.

## Sources

- Rocicorp GitHub organization and repositories: https://github.com/rocicorp ; `rocicorp/mono` README; `rocicorp/zero-sqlite3` README; `rocicorp/drizzle-zero` / `rocicorp/prisma-zero` READMEs; `rocicorp/replicache` README (archived) — checked 2026-12-24 via GitHub API/raw files.
- Zero docs and llms text: https://zero.rocicorp.dev/ ; https://zero.rocicorp.dev/docs/reading-data ; https://zero.rocicorp.dev/docs/self-host ; https://zero.rocicorp.dev/docs/deployment (architecture, Postgres + SQLite replica + ZQL/IVM); InfoQ Zero 1.0 (2026-06-08).
- Drizzle ORM docs / Bun guide: https://orm.drizzle.team/ ; https://bun.com/guides/ecosystem/drizzle
- Prisma docs: SQLite + Bun adapter guidance https://www.prisma.io/docs/orm/overview/databases/sqlite and https://www.prisma.io/docs/v7/prisma-orm/add-to-existing-project/sqlite ; Prisma 7.3.0 query compiler notes https://www.prisma.io/changelog/2026-01-21 ; Prisma 8 benchmarks https://benchmarks.prisma.io/
- npm registry metadata checked 2026-12-24: `drizzle-orm@0.45.4`, `prisma@8.0.1`/`7.10.1`, `@prisma/client@7.10.1`, adapters, `@libsql/client@0.18.0`.
- Local benchmark on 2026-12-24 with Bun 1.5.0 (`bun:sqlite` SQLite 3.54.1), `/tmp/opencode/orm-bench` (Drizzle 0.45.4, Prisma 7.10.1 + `@prisma/adapter-libsql` + `@libsql/client` 0.18.0).
- Independent 2026 performance comparisons (secondary): Stack Dispatch (2026-11-07), Shipmunks (2026-10-30), Waseem Anjum (2026-10-17), Nodewire (2026-04-24); treat as illustrative, not primary specs.
