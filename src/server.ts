import { Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import { type AppConfig, loadConfig } from "./config.ts";
import { assertBookmarkSchema } from "./domain/collection.ts";
import { createMcpHttpApp } from "./mcp/http.ts";
import { createWebApp } from "./web/app.tsx";

export type OpenDatabases = { writer: Database | null; reader: Database };

/**
 * Open the shared bookmark SQLite database (Faved schema). The viewer always
 * gets a readonly + query_only connection. A read-write connection is opened
 * only when the MCP server is enabled AND writes are enabled; viewer-only and
 * write-disabled deployments never open a writer and never change journal mode.
 */
export function openDatabases(config: AppConfig): OpenDatabases {
  if (!existsSync(config.dbPath)) {
    throw new Error(
      `Database not found at ${config.dbPath}. Set PZZ_LINK_DB_PATH to an existing bookmark database.`,
    );
  }
  const needsWriter = config.mcpEnabled && config.mcpPort > 0 && config.writeEnabled;
  let writer: Database | null = null;
  if (needsWriter) {
    writer = new Database(config.dbPath);
    writer.exec("PRAGMA busy_timeout = 5000;");
    writer.exec("PRAGMA journal_mode = WAL;");
    writer.exec("PRAGMA synchronous = NORMAL;");
    writer.exec("PRAGMA foreign_keys = ON;");
    assertBookmarkSchema(writer);
  }

  const reader = new Database(config.dbPath, { readonly: true });
  reader.exec("PRAGMA busy_timeout = 5000;");
  reader.exec("PRAGMA query_only = ON;");
  if (!writer) assertBookmarkSchema(reader);
  return { writer, reader };
}

export type RunningServers = {
  ui?: ReturnType<typeof Bun.serve>;
  mcp?: ReturnType<typeof Bun.serve>;
  mcpPublic?: ReturnType<typeof Bun.serve>;
  stop: () => void;
};

/** Start the public viewer and/or the MCP server according to config ports. */
// @lat: [[lat#Composition]]
export function startServers(config: AppConfig): RunningServers {
  const privateMcpActive = config.mcpEnabled && config.mcpPort > 0;
  const publicMcpActive = config.mcpPublicEnabled && config.mcpPublicPort > 0;
  if (privateMcpActive && publicMcpActive && config.mcpPort === config.mcpPublicPort) {
    throw new Error(
      "PZZ_LINK_MCP_PUBLIC_PORT must differ from PZZ_LINK_MCP_PORT when both MCP servers are enabled",
    );
  }
  if (privateMcpActive && !config.mcpToken) {
    throw new Error(
      "PZZ_LINK_MCP_TOKEN is required when the private MCP server is enabled (PZZ_LINK_MCP_ENABLED=true and PZZ_LINK_MCP_PORT > 0).",
    );
  }
  const databases = openDatabases(config);
  const running: RunningServers = {
    stop: () => {
      running.ui?.stop(true);
      running.mcp?.stop(true);
      running.mcpPublic?.stop(true);
      databases.reader.close();
      databases.writer?.close();
    },
  };

  if (config.uiPort > 0) {
    const webApp = createWebApp({ db: databases.reader, config });
    running.ui = Bun.serve({
      hostname: config.uiHost,
      port: config.uiPort,
      fetch: webApp.fetch,
      idleTimeout: 60,
    });
    const url = `http://${config.uiHost}:${running.ui.port}`;
    console.log(`viewer (read-only, public): ${url}`);
  }

  if (privateMcpActive) {
    // When writes are disabled the private MCP server also gets the readonly
    // reader: the write gate has a database-level backstop, not just handler checks.
    const mcpDb = config.writeEnabled ? databases.writer : databases.reader;
    if (!mcpDb) throw new Error("MCP write connection was not opened.");
    const mcpApp = createMcpHttpApp({ db: mcpDb, config, access: "private" });
    running.mcp = Bun.serve({
      hostname: config.mcpHost,
      port: config.mcpPort,
      fetch: mcpApp.fetch,
      idleTimeout: 255,
    });
    const url = `http://${config.mcpHost}:${running.mcp.port}/mcp`;
    const mode = config.writeEnabled ? "read/write" : "read-only";
    console.log(`mcp private (${mode}, bearer token): ${url}`);
  }

  if (publicMcpActive) {
    // Public read-only surface: reader connection + read-only tool allowlist.
    const mcpPublicApp = createMcpHttpApp({
      db: databases.reader,
      config,
      access: "public",
    });
    running.mcpPublic = Bun.serve({
      hostname: config.mcpPublicHost,
      port: config.mcpPublicPort,
      fetch: mcpPublicApp.fetch,
      idleTimeout: 255,
    });
    const url = `http://${config.mcpPublicHost}:${running.mcpPublic.port}/mcp`;
    console.log(`mcp public (read-only, no token): ${url}`);
  }

  return running;
}

if (import.meta.main) {
  let config: AppConfig;
  try {
    config = loadConfig();
  } catch (error) {
    console.error(`pzz-link: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
  if (
    config.uiPort === 0 &&
    !(config.mcpEnabled && config.mcpPort > 0) &&
    !(config.mcpPublicEnabled && config.mcpPublicPort > 0)
  ) {
    console.error(
      "pzz-link: the viewer, private MCP and public MCP are all disabled; nothing to start.",
    );
    process.exit(1);
  }
  try {
    const running = startServers(config);
    console.log(`pzz-link v${config.version} · db ${config.dbPath}`);
    const shutdown = () => {
      running.stop();
      process.exit(0);
    };
    process.on("SIGINT", shutdown);
    process.on("SIGTERM", shutdown);
  } catch (error) {
    console.error(`pzz-link: ${error instanceof Error ? error.message : String(error)}`);
    process.exit(1);
  }
}
