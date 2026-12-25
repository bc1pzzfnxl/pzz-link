# Agent-driven bookmark triage

pzz-link is a read-only bookmark viewer with a private, write-capable MCP server. That split makes it a good fit for a personal "IT watch" workflow: you drop links into a chat with an agent, the agent deduplicates, enriches and files them over MCP, and you read the result in a fast, quiet viewer.

This guide describes the reference setup used with Hermes Agent (Nous Research), but the workflow is agent-agnostic: any MCP client that can call the private tools can do the same steps.

```mermaid
sequenceDiagram
    actor You
    participant Agent as Agent (e.g. Hermes Agent)
    participant Helper as Offline triage helper
    participant MCP as pzz-link private MCP
    participant DB as SQLite + image cache
    participant Viewer as Read-only viewer

    You->>Agent: Message containing one or more URLs
    Agent->>Helper: extract / suggest / validate (optional, offline)
    Helper-->>Agent: Candidate tag paths and warnings
    Agent->>MCP: get_bookmark, search_bookmarks, fetch_url_metadata
    MCP-->>Agent: Existing record, metadata, candidates
    Agent->>MCP: add_bookmark / update_bookmark / tag_bookmarks
    MCP->>DB: Transactional write (bearer token + write gate)
    You->>Viewer: Open or refresh the page
    Viewer->>DB: Read-only query
    DB-->>Viewer: Bookmarks, tags, thumbnails
```

The viewer never exposes `/mcp`, never writes to SQLite and has no mutation routes. The private MCP is the only write path, requires `PZZ_LINK_MCP_TOKEN`, and writes are disabled unless `PZZ_LINK_MCP_ENABLE_WRITE=true` is set. An optional public MCP endpoint (`PZZ_LINK_MCP_PUBLIC_ENABLED=false` by default) is read-only, token-free, and never receives write tools or `fetch_url_metadata`.

## Why this architecture

- **Chat-first capture.** You already send links to colleagues, friends or your own notes. Sending them to an agent is the same gesture; the agent does the mechanical work of deduplicating, naming and filing.
- **Safe reading surface.** The website has no authentication, no admin panel and no write endpoints. It can be shared or exposed without giving anyone a write path into the collection.
- **One write path.** Every mutation goes through the MCP tools backed by the domain modules and their transactions. The agent never opens SQLite directly.
- **Schema stays compatible.** The Faved-compatible `items`, `tags`, `items_tags` and `users` tables are untouched, so an existing bookmark database can be adopted in place.
- **Progressive taxonomy.** Agents are good at matching an existing structure when given explicit rules and live tag lookups. The reference workflow keeps the taxonomy hierarchical, documented in tag descriptions, and validated by the user before new branches are created.

## Prerequisites

1. A running pzz-link instance with the private MCP enabled, for example:
   - `PZZ_LINK_MCP_ENABLED=true`
   - `PZZ_LINK_MCP_ENABLE_WRITE=true`
   - `PZZ_LINK_MCP_PORT=8090`
   - `PZZ_LINK_MCP_TOKEN=<long random token>`
2. An MCP client that can reach the private endpoint over TLS or a private network. Keep the private endpoint out of public networks unless it is protected by your reverse proxy/TLS setup.
3. An agent runtime that supports MCP tools and local skills/instructions.
4. A small **system prompt** that defines the agent's scope and forbids direct database writes, plus a **triage skill** with the workflow and current taxonomy.

Example MCP client configuration (YAML is only illustrative; use your client's format):

```yaml
mcp_servers:
  pzz_link:
    url: https://mcp-private.example.com/mcp
    headers:
      Authorization: Bearer ${PZZ_LINK_MCP_TOKEN}
    enabled: true
```

Never commit `.env` files, tokens or real bookmark databases. Keep the private MCP token in the agent host's secret configuration and give the read-only viewer/public MCP only what they need.

## Agent system prompt

Keep the system prompt short; put detailed procedures in the skill. The system prompt should make four things unambiguous:

- The agent's scope is pzz-link and its bookmarks.
- Every URL in the monitored channel/message should be filed through the triage skill using the `mcp__pzz_link__*` tools.
- Direct SQLite writes and ad-hoc Python/SQLite scripts are forbidden. If MCP is unavailable, say so instead of working around it.
- Audits are read-only; taxonomy changes are proposed and applied only after user validation.

Example skeleton:

```text
You are the bookmark triage assistant for pzz-link.
When a message contains an http(s) URL, use the pzz-link-triage skill and the
mcp__pzz_link__* tools to deduplicate, enrich and classify it.
Never create or run a SQLite script and never write to the bookmark database
directly. Use MCP for every bookmark read and write.
In an audit, propose changes and wait for explicit validation before applying any.
```

If the agent runtime caches system prompts per session, refresh or start a new session after changing the prompt or skill; old conversation history can otherwise make the model imitate outdated tool usage.

## Triage skill

A good triage skill is procedural, not just a taxonomy dump. The reference skill contains:

1. **Trigger.** As soon as a link arrives in the watched channel or a triage is requested.
2. **MCP tool list.** The `mcp__pzz_link__*` tools available to the agent.
3. **Workflow.**
   1. Deduplicate with `get_bookmark(url=...)` and, if needed, `search_bookmarks` / `find_duplicates` for alternate URLs.
   2. Fetch metadata with `fetch_url_metadata` (or your agent's web/browser tool) and never invent a title or image. Be curious: inspect README/docs/DOM and collect as many real keywords as possible before suggesting a path.
   3. Classify using the helper suggestions (`suggest --keywords ...`), the taxonomy rules and live `get_tag` lookups; verify the target is a leaf and exists before writing.
   4. Insert with `add_bookmark(..., create_missing_tags=false, dedupe="error")`.
   5. Add the image with a separate `update_bookmark(id=..., image=...)`: `add_bookmark` has no `image` field and ignores one passed at insert time.
   6. Verify with `get_bookmark(id=...)` and check `tag_paths` before replying.
   7. Reply with a concise one-line result (for example `OK <title> -> <Folder/Subfolder>` or `DEJA <title> in <Folder>`).
4. **Classification rules and pitfalls.** Concrete examples for ambiguous boundaries (framework vs library, local app vs self-hosted service, design library vs design tool, AI agent vs AI-assisted tool).
5. **Missing-folder policy.** Use the closest existing leaf and propose a new tag path in one line; do not create tags without validation.
6. **Multi-tag policy.** One primary tag is required; add at most one or two secondary tags only when an item genuinely spans domains. Never tag-soup.
7. **Safety reminders.** Never bypass MCP for writes; never use `refetch_metadata=true` on curated records unless you accept replacing existing prose with fresh scraped metadata; verify image URLs with a real request before saving.
8. **Taxonomy snapshot.** The current paths and tag descriptions, with a note that the live database is the source of truth and `get_tag` must be used before filing into an uncertain branch.

### Offline triage helper

A small optional helper can live next to the skill and give the agent cheap, deterministic hints without giving it any more power. A Python 3 standard-library helper is a good fit: no dependencies, no network, no database driver, no MCP calls.

Recommended subcommands:

| Command | Purpose |
|---|---|
| `extract <message>` | Pull out URLs, strip tracking parameters, sort query strings, report hostname. |
| `suggest --url --title --description --text --keywords` | Score existing leaf paths using curated keyword rules plus tag/title/description token overlap; `--keywords` accepts terms harvested from docs/README/DOM; returns reasons, confidence and warnings. |
| `validate --path <path>` | Check the path exists, is a leaf, is not a legacy/deprecated path, and show its description. |
| `lint-taxonomy` | Check the bundled snapshot for duplicate paths, missing descriptions, broken parents/children and deprecated paths. |
| `self-test` | Run deterministic checks on URL normalization, suggestions, validation and lint. |

Rules for using the helper:

- It is a hint engine, not an authority: the agent still calls `get_bookmark`, `get_tag` and the write tools through MCP.
- It never writes bookmarks, creates tags or touches SQLite.
- **Be curious:** after fetching metadata, read the page, README/docs and package/DOM text and harvest as many real keywords as possible (category noun, stack/runtime, formats, protocols, CLI/package names, deployment model, license). Pass them with `--keywords` (and `--text`) to `suggest`; never invent keywords.
- If `suggest` returns no strong candidate, propose a new path in one line instead of creating it.
- Refresh its taxonomy snapshot whenever the database taxonomy changes.

## Classifying links: a multi-stage funnel

A flat list of categories decays into catch-all folders. A useful taxonomy is a funnel: first decide **what the thing is**, then **where it belongs**.

### 1. Decide the delivery/role

1. **Self-hosted service** — you deploy and operate a server process/API/daemon that other clients or agents use (CMS, wiki, analytics, secret manager, Git forge, database engine, inference server) → `SelfHosted/*`.
2. **Local/desktop/mobile app** — a finished program you run on your own device, local-first/offline; its daemon only syncs its own clients → `Apps/Desktop` or a domain leaf (`Design/Tools/...`, `Security/Tools`, `AI/...`).
3. **Developer code** — a library, SDK, framework, runtime, language or developer tool imported or run while building software → `Dev/*`.
4. **AI product** — an agent, agent infrastructure, model, framework, memory layer, benchmark or AI IDE → `AI/*`.
5. **Design asset/tool** — an installable UI library, a design tool, a reference or an inspiration showcase → `Design/Libraries`, `Design/Tools`, `Design/Reference` or `Design/Inspiration`.
6. **Agent skill bundle** — an installable skill/plugin/registry → `Skills/<Domain>`.
7. **Reference/data** — directories, indexes, datasets or finance/market references → `List/*`, `Data/*`, `Finance`, etc.

When a product is both self-hostable and a framework/library, classify by its primary promise and primary consumer. A full-stack framework with an optional deploy target stays in `Dev/Framework/*`; an OSS alternatives directory stays in `List/OpenSource`; the actual OSS product goes to `SelfHosted`.

### 2. Add intermediate levels where the data needs them

The migrated taxonomy used in this setup looks like this (abridged):

```text
Dev/
  Framework/{Backend, Frontend, Fullstack, Docs}
  Libraries/{Backend, Frontend/Graphics}
  Language
  Runtime
  UI
  Tooling/{Build, Contracts, DB, Editor, Lint, Local Dev, Terminal, Testing, Visualize}
AI/
  Agents/{Coding Agents, Infrastructure, Orchestrators}
  Benchmark
  Frameworks
  IDE
  Memory
  Models
Design/
  Color
  Icons & Branding
  Inspiration/{Galleries, Portfolios}
  Libraries/{Mobile, Web/{Avatars, Charts, Diagrams, Feedback, Layout, Loading, Media, Motion, Sound, UI Kits}}
  Reference/{Design Systems, Directories, Guidelines}
  Tools/{Audit, Design Workflow, Generative & Creative Tools, Mockup}
  Typography
SelfHosted/
  AI
  Apps/{CMS, Commerce, Feedback, Finance, Productivity, Social}
  Datastores
  Observability
  Platform
  Security
Apps/
  Desktop
  Marketing & SEO
Skills/
  Agent, Creative, Design, Dev, SEO
```

Keep these properties when you evolve it:

- **Depth follows real variety.** Add a sublayer when a leaf has many items of distinct types (for example `Design/Libraries/Web` gained `Charts`, `Avatars`, `Motion`, ...), not just to move items around.
- **Containers are not filing targets.** A tag with children exists for grouping; `validate` and `get_tag` make that explicit before a write.
- **English tag descriptions are part of the schema in practice.** Put scope and edge cases in the tag's `description` field (for example `SelfHosted`: deployable services you operate yourself; `Design/Libraries/Web/UI Kits`: reusable web UI kits and copy-paste component libraries). Agents can then resolve boundaries from the live data.
- **Keep names unique enough at the leaf, and always use full paths.** A bare title such as `Tools` or `DB` can appear under different parents; full path resolution avoids ambiguity.
- **Propose before creating.** Agents should never silently invent a new branch; a one-line proposal lets the owner keep the taxonomy coherent.

### 3. Multi-tagging rules

- One **primary** path is mandatory: the folder a human would browse first.
- Add at most **1–2 secondary** tags only when an item genuinely has two natures (for example a self-hosted AI inference server: primary `SelfHosted/AI`, secondary `AI/Models`; a self-hosted pentest platform: primary `SelfHosted/Security`, secondary `Hacking`).
- Use `tag_bookmarks(ids=[...], add=[...])` for secondary tags so the primary survives. Never add a tag just because a keyword appears in the description.

## Working around metadata problems

- **Image cascade:** `og:image` → `twitter:image` → `<link rel="icon">` → `/favicon.ico`; resolve relative URLs against the page URL and verify HTTP 200 with an image content type before saving. If `fetch_url_metadata` returns a dead or stale image URL, verify it and fall back to a live browser/DOM check.
- **Curated descriptions:** metadata fetches can overwrite carefully written descriptions when `refetch_metadata=true` is passed to `update_bookmark`. Prefer explicit title/description/image fields for existing curated records and use metadata fetches as previews.
- **Duplicate URLs:** normalize for comparison only (lowercase host, strip tracking parameters and fragments, sort query parameters); store the raw URL the user provided unless it contains tracking noise.
- **Missing images:** they are normal at small scale; a later read-only audit can find items without images, call `fetch_url_metadata`, validate candidates, and batch `update_bookmark(id=..., image=...)` updates without touching titles, descriptions or tags.

## Running read-only audits

A weekly scheduled audit is useful once the taxonomy is stable:

- Run read-only MCP queries only (`pzz_link_status`, `list_bookmarks`, `collection_stats`, `find_duplicates`, `get_tag`, `list_tags`).
- Summarize recent additions, oversized or empty tags, duplicate candidates, missing metadata and failing links.
- Propose restructuring (splitting oversized leaves, promoting repeated subtypes) and wait for explicit validation.
- Never write to SQLite directly; when the owner validates a migration, apply it in small batches through the private MCP and verify counts/paths after each batch.

## Testing a new agent setup without writing

1. Ask the agent to call `pzz_link_status` and report version, item count and write capability.
2. Give it the URL of an existing bookmark and ask it to use the triage skill; it should reply with a duplicate/already-filed message and perform no write.
3. Check the tool trace: it should call `skill_view` and read tools (`get_bookmark`, `search_bookmarks`, `get_tag`) and no `write_file`/SQLite/direct DB commands.
4. Only then test adding a fresh link you actually want in the collection.

## Related documentation

- [README](../README.md) — viewer, MCP endpoints, configuration and quick start.
- [Workflow diagram](diagrams/agent-workflow.json) — the simple "link reaches the viewer" flow in pzz-glyph-kit spec form.
- [ADR 0007](adr/0007-public-and-private-mcp.md) — public/private MCP split and write gate.
- [ADR 0008](adr/0008-client-side-instant-ui.md) — instant search/category switching in the viewer.
- [Project skill `.agents/skills/pzz-link/SKILL.md`](../.agents/skills/pzz-link/SKILL.md) — MCP tool usage reference for coding agents.
- [Self-host setup skill `.agents/skills/pzz-link-setup/SKILL.md`](../.agents/skills/pzz-link-setup/SKILL.md) — installing and configuring pzz-link.
