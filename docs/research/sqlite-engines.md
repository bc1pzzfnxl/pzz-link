# SQLite engine research — alternatives and performance audit

- Date: 2026-12-24
- Scope: pzz-link (`bun:sqlite`) and SQLite-compatible engines, especially Rust implementations (Turso Database, libSQL) and related embedded databases.
- Status: assessment only; no engine change is proposed for 1.0.x.

## Executive summary

**Keep upstream SQLite through Bun's native `bun:sqlite`.** It is the fastest, most compatible and least risky choice for pzz-link's workload: one Bun process, one small bookmark database (typically hundreds to a few thousand rows), read-mostly traffic, two local connections and an existing Faved-compatible SQLite file format.

The Rust project the user remembered is **Turso Database** (`tursodatabase/turso`, formerly Limbo): a ground-up SQLite-compatible engine in Rust. It is actively developed (latest checked release: `v0.8.4`, 2026-11-20) and supports SQLite files and an async JavaScript package, but is still pre-1.0 with partial SQL/C-API compatibility. Switching pzz-link now would mean rewriting the synchronous `bun:sqlite` data layer around an async binding and taking avoidable compatibility/data-format risk for no measurable gain at this scale.

## Landscape (as of 2026-12-24)

| Engine | Language / model | Compatibility with SQLite | Relevant strengths | Fit for pzz-link |
|---|---|---|---|---|
| **SQLite 3.x** (upstream) | C, in-process, single writer / WAL readers | Native format and API | Mature, ACID, tiny, battle-tested; `bun:sqlite` embeds it directly | **Best fit** — zero bridge, existing Faved schema, no migration |
| **Turso Database** (`tursodatabase/turso`, formerly Limbo) | Rust rewrite, in-process | SQLite **file format fully supported**; query language and C API **partially supported** (tracking SQLite 3.50.4 in `COMPAT.md`) | MVCC `BEGIN CONCURRENT`, async I/O, CDC, vector/FTS, encryption experiments, JS/Rust/Go/Python/Java/.NET bindings | Not now: pre-1.0, partial compatibility, async JS API, no benefit for single-writer pzz-link |
| **libSQL** (`tursodatabase/libsql`) | C fork of SQLite | Same file format and C API; full backwards compatibility | Embedded replicas, remote `sqld` server, extensions, WASM | Not needed: pzz-link is local single-process; Turso team now focuses new features on Turso Database |
| **Rusqlite** | Rust bindings to C SQLite | Native | Useful in Rust projects; not a replacement engine | Irrelevant to Bun/TypeScript; it still runs C SQLite under the hood |
| **DuckDB** | C++ columnar OLAP | Not SQLite; different dialect/format | Fast analytics | Wrong workload (OLTP bookmark writes/reads); not drop-in |
| **redb / sled** | Rust embedded key-value stores | Not SQLite/SQL | Fast embedded KV | Would require rewriting domain/storage and abandoning Faved schema compatibility |
| **SQLite WASM / sql.js** | WebAssembly build of SQLite | Same SQL/format | Portable, browser-friendly | Slower than native `bun:sqlite` and unnecessary on the server |

### Turso Database details

Primary sources checked on 2026-12-24:

- Repository: `https://github.com/tursodatabase/turso` — MIT, Rust, ~25.6k GitHub stars at check; description: "A SQL database in Rust: SQLite-compatible, now also speaking Postgres (experimental)." Latest checked release `v0.8.4` (2026-11-20).
- README / FAQ: states SQLite file format is fully supported, SQL dialect and C API are still catching up, and the project is **not yet 1.0**; recommends independent backups until 1.0. Tracks SQLite 3.50.4 in differential compatibility testing.
- `COMPAT.md`: guarantees SQLite file access and an opt-in path for incompatible features; limitations include strict UTF-8 text handling (SQLite preserves arbitrary bytes; Turso substitutes U+FFFD), partial query-language/C-API coverage, and no mixed SQLite/Turso multi-process use.
- JavaScript binding: `@tursodatabase/database` `0.8.4` (npm), async `connect()`/`prepare().run()`/`.all()` API, prebuilt native binaries including Linux ARM64 and x64, Linux/macOS/Windows/browsers. Not a drop-in replacement for synchronous `bun:sqlite`.
- Turso also ships a CLI (including an MCP server mode) and Postgres frontend experiments; these are outside pzz-link's needs.
- Vendor comparison page claims "fully compatible" and concurrent writes; treat marketing claims alongside the more precise `COMPAT.md` caveats.

### libSQL details

- Repository: `https://github.com/tursodatabase/libsql` — MIT, C fork of SQLite.
- README explicitly warns: **libSQL and Turso Database are two different projects**; libSQL is an actively maintained SQLite fork, but new features are developed in Turso Database. Its README recommends Turso Database for new projects.
- Latest checked GitHub release: `libsql-server-v0.24.32` (2025-02-14); repo is still receiving commits.
- Strengths are remote server/embedded replicas and extensions; pzz-link runs entirely in one local process, so these add a server dependency without solving a problem here.

### SQLite upstream and pzz-link today

- Local runtime check: Bun `1.5.0` embeds SQLite **`3.54.1`** with `THREADSAFE=1`, FTS3/FTS5/RTREE/JSON enabled; `bun:sqlite` is an in-process native binding with no FFI/network hop.
- Upstream SQLite download page at check: **`3.55.0`** (2026 amalgamation). A future Bun update may bump the embedded patch/minor; no pzz-link code change is needed for that.
- pzz-link's database layer uses only standard SQLite tables/SQL and `PRAGMA` settings (`WAL`, `synchronous=NORMAL`, `busy_timeout=5000`, `foreign_keys=ON`, `readonly` + `query_only` reader). It does not use triggers, views, custom C API, extensions or replication, so most features that Turso/libSQL add are unused.
- `faved-mcp` (historical Python process) also used standard SQLite via its client; no alternate SQLite engine was found in the pzz-link repository or local workspace. The Raspberry Pi deployment was intentionally not inspected for this report.

## pzz-link performance audit (local synthetic benchmark)

Method: local Bun 1.5.0 / SQLite 3.54.1, synthetic database created with pzz-link's schema, WAL mode, readonly reader, `cache_size=-20000`, `mmap_size=268435456`, warmed; 30 runs average for `loadCollection()` (current full snapshot loader) and a point `SELECT COUNT(*) ... WHERE id = ?`. Not representative of every hardware or workload; use as an order-of-magnitude baseline.

| Items | `loadCollection()` avg | Point query avg |
|---:|---:|---:|
| 400 | **1.28 ms** | 0.017 ms |
| 5,000 | 6.85 ms | 0.060 ms |
| 20,000 | 22.72 ms | 0.007 ms |

Interpretation:

- At pzz-link's usual scale (hundreds to low thousands of bookmarks), read latency is dominated by **application-level full collection loading and JS filtering**, not the SQLite engine. A faster engine cannot fix that because the engine is already sub-millisecond for point reads and ~1 ms for the whole 400-item snapshot.
- **Single writer:** pzz-link has one process and occasional MCP writes. Turso's MVCC/concurrent-writer advantage targets multi-writer/high-contention workloads; pzz-link does not have that bottleneck. The earlier mismatch (two concurrent `add_bookmark` calls) was an application check-then-act race, fixed with an in-transaction re-check, not an SQLite limitation.
- **Environment:** pzz-link runs on a Raspberry Pi with limited RAM/CPU. Native C SQLite is smaller/leaner than adding a Rust/WASM/native N-API engine or a local server; Turso's JS binding still ships a native binary and adds async API/rework risk.

### Performance ideas that preserve compatibility

If future collection sizes make latency visible, optimize in this order before considering an engine swap:

1. **Tune existing SQLite `PRAGMA`s** for the reader/writer: e.g. `cache_size=-20000` (20 MB), `mmap_size=67108864`–`268435456`, `temp_store=MEMORY`; keep `WAL` + `synchronous=NORMAL` + `busy_timeout` and `query_only` for readers. Measure on the Pi before/after.
2. **Cache the collection snapshot** in memory with invalidation on successful writes (pzz-link is already one process) or reuse a prepared `loadCollection` statement path; this removes per-request full reads without touching schema or engine.
3. **Reduce redundant `loadCollection()` calls** inside write flows (`addBookmark`/`updateBookmark` currently reload snapshots around transactions); use targeted queries inside transactions.
4. **Scale-oriented SQL filtering/pagination** with indexed queries if collections grow past tens of thousands; indexes can be added without changing table columns/file format (but ADR 0001 currently promises schema untouched, so treat as a deliberate future change and measure).
5. **Upgrade Bun/SQLite** when convenient for upstream C SQLite fixes; no migration required.

### When to revisit Turso Database

Reconsider only if all of these become true:

- Turso reaches 1.0 (or a clearly stable compatibility tier) and passes the SQL pzz-link uses without differences;
- the JS binding offers a synchronous `bun:sqlite`-like API or the domain layer is deliberately rewritten async;
- a real workload needs concurrent writers, replication/sync, encryption at rest, vector/FTS features, or much higher write throughput;
- a benchmark on the target hardware shows a user-visible improvement, and rollback to SQLite file compatibility is verified.

Until then, **upstream SQLite via `bun:sqlite` is the recommended engine** for pzz-link.

## Sources

- Turso Database repository and README/FAQ: https://github.com/tursodatabase/turso (checked 2026-12-24; latest release `v0.8.4`, 2026-11-20; npm `@tursodatabase/database` `0.8.4`).
- Turso SQLite compatibility matrix: https://github.com/tursodatabase/turso/blob/main/COMPAT.md
- Turso manual / JS binding README: https://github.com/tursodatabase/turso/blob/main/bindings/javascript/README.md
- Turso comparison page: https://turso.tech/comparisons/sqlite (vendor claim; cross-check against `COMPAT.md`).
- libSQL repository README (Turso vs libSQL distinction): https://github.com/tursodatabase/libsql
- SQLite download/version page: https://www.sqlite.org/download.html (`3.55.0` at check).
- Local `bun:sqlite` runtime inspection (`SELECT sqlite_version()` → `3.54.1`) and synthetic benchmark run on 2026-12-24.
