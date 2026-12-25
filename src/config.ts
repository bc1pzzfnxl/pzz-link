import { readFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";

/** Runtime configuration, built from environment variables. */
export type AppConfig = {
  /** SQLite database in the Faved schema (existing `faved.db`). */
  dbPath: string;
  /** Image cache directory. Layout: `<imageDir>/<item_id>/<md5(url)>.<ext>`. */
  imageDir: string;
  /** Static assets (CSS, JS, fonts, favicon). */
  publicDir: string;
  /** Public, read-only viewer bind address and port. Port 0 disables the viewer. */
  uiHost: string;
  uiPort: number;
  /** Private read/write MCP (Streamable HTTP) switch, bind address and port. */
  mcpEnabled: boolean;
  mcpHost: string;
  mcpPort: number;
  /** Bearer token protecting the private `/mcp` endpoint. Required when enabled. */
  mcpToken: string;
  /** Public read-only MCP switch, bind address and port (no bearer token). */
  mcpPublicEnabled: boolean;
  mcpPublicHost: string;
  mcpPublicPort: number;
  /** When false, every write tool answers `{ok:false, code:"write_disabled"}`. */
  writeEnabled: boolean;
  /** When false, `import_bookmarks` refuses server-side `path` inputs. */
  allowLocalPaths: boolean;
  /** Outbound metadata and image fetch timeout. */
  timeoutMs: number;
  /** Upper bound for a single remote image download. */
  maxImageBytes: number;
  /** Upper bound for a fetched HTML page. */
  maxPageBytes: number;
  /** Display name shown in the viewer header and page titles. */
  siteName: string;
  /** Public base URL reported by `pzz_link_status`. */
  siteUrl: string;
  version: string;
};

/**
 * Legacy environment variable names kept as read-only fallbacks for existing
 * deployments migrating from faved-mcp. New installations use the `PZZ_LINK_*`
 * names everywhere.
 */
const LEGACY_ENV: Record<string, string> = {
  PZZ_LINK_DB_PATH: "FAVED_DB_PATH",
  PZZ_LINK_IMAGE_DIR: "FAVED_IMAGE_DIR",
  PZZ_LINK_MCP_HOST: "FAVED_MCP_HOST",
  PZZ_LINK_MCP_PORT: "FAVED_MCP_PORT",
  PZZ_LINK_MCP_TOKEN: "FAVED_MCP_TOKEN",
  PZZ_LINK_MCP_ENABLE_WRITE: "FAVED_MCP_ENABLE_WRITE",
  PZZ_LINK_MCP_ALLOW_LOCAL_PATHS: "FAVED_MCP_ALLOW_LOCAL_PATHS",
  PZZ_LINK_MCP_TIMEOUT: "FAVED_MCP_TIMEOUT",
  PZZ_LINK_IMAGE_MAX_BYTES: "FAVED_IMAGE_MAX_BYTES",
  PZZ_LINK_PAGE_MAX_BYTES: "FAVED_PAGE_MAX_BYTES",
};

type Env = Record<string, string | undefined>;

/** Read a variable, preferring its PZZ_LINK_* name over the legacy alias. */
function envRaw(env: Env, key: string): string | undefined {
  const primary = env[key];
  if (primary !== undefined && primary.trim() !== "") return primary;
  const legacy = LEGACY_ENV[key];
  if (legacy) {
    const fallback = env[legacy];
    if (fallback !== undefined && fallback.trim() !== "") return fallback;
  }
  return primary;
}

function boolEnv(env: Env, key: string, fallback: boolean): boolean {
  const raw = envRaw(env, key);
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = raw.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(value)) return true;
  if (["0", "false", "no", "off"].includes(value)) return false;
  throw new Error(`${key} must be a boolean (true/false/1/0), got "${raw}"`);
}

function intEnv(env: Env, key: string, fallback: number, min: number, max: number): number {
  const raw = envRaw(env, key);
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(`${key} must be an integer between ${min} and ${max}, got "${raw}"`);
  }
  return value;
}

function readVersion(): string {
  try {
    const raw = readFileSync(new URL("../package.json", import.meta.url), "utf8");
    const pkg = JSON.parse(raw) as { version?: unknown };
    return typeof pkg.version === "string" ? pkg.version : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

export function loadConfig(env: Env = process.env): AppConfig {
  const dbPath = resolve(envRaw(env, "PZZ_LINK_DB_PATH")?.trim() || "./data/faved.db");
  const imageDir = resolve(
    envRaw(env, "PZZ_LINK_IMAGE_DIR")?.trim() || join(dirname(dbPath), "img"),
  );
  const publicDir = resolve(env.PUBLIC_DIR?.trim() || join(process.cwd(), "public"));
  const uiHost = env.UI_HOST?.trim() || "127.0.0.1";
  const uiPort = intEnv(env, "UI_PORT", 8080, 0, 65535);
  const mcpEnabled = boolEnv(env, "PZZ_LINK_MCP_ENABLED", true);
  const mcpHost = envRaw(env, "PZZ_LINK_MCP_HOST")?.trim() || env.MCP_HOST?.trim() || "127.0.0.1";
  const mcpPort = envRaw(env, "PZZ_LINK_MCP_PORT")?.trim()
    ? intEnv(env, "PZZ_LINK_MCP_PORT", 8090, 0, 65535)
    : intEnv(env, "MCP_PORT", 8090, 0, 65535);
  const mcpToken = envRaw(env, "PZZ_LINK_MCP_TOKEN")?.trim() ?? "";
  const mcpPublicEnabled = boolEnv(env, "PZZ_LINK_MCP_PUBLIC_ENABLED", false);
  const mcpPublicHost = env.PZZ_LINK_MCP_PUBLIC_HOST?.trim() || "127.0.0.1";
  const mcpPublicPort = intEnv(env, "PZZ_LINK_MCP_PUBLIC_PORT", 8091, 0, 65535);
  if (
    mcpEnabled &&
    mcpPublicEnabled &&
    mcpPort > 0 &&
    mcpPublicPort > 0 &&
    mcpPort === mcpPublicPort
  ) {
    throw new Error(
      "PZZ_LINK_MCP_PUBLIC_PORT must differ from PZZ_LINK_MCP_PORT when both MCP servers are enabled",
    );
  }
  const timeoutSeconds = intEnv(env, "PZZ_LINK_MCP_TIMEOUT", 15, 1, 120);
  const siteUrl = env.SITE_URL?.trim() || `http://localhost:${uiPort || 8080}`;

  return {
    dbPath,
    imageDir,
    publicDir,
    uiHost,
    uiPort,
    mcpEnabled,
    mcpHost,
    mcpPort,
    mcpToken,
    mcpPublicEnabled,
    mcpPublicHost,
    mcpPublicPort,
    writeEnabled: boolEnv(env, "PZZ_LINK_MCP_ENABLE_WRITE", false),
    allowLocalPaths: boolEnv(env, "PZZ_LINK_MCP_ALLOW_LOCAL_PATHS", false),
    timeoutMs: timeoutSeconds * 1000,
    maxImageBytes: intEnv(
      env,
      "PZZ_LINK_IMAGE_MAX_BYTES",
      8 * 1024 * 1024,
      1024,
      100 * 1024 * 1024,
    ),
    maxPageBytes: intEnv(env, "PZZ_LINK_PAGE_MAX_BYTES", 2 * 1024 * 1024, 1024, 20 * 1024 * 1024),
    siteName: env.SITE_NAME?.trim() || "pzz-link",
    siteUrl,
    version: readVersion(),
  };
}
