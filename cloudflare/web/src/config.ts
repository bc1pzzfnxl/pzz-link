import type { Env } from "./env.ts";

export const DEFAULT_USER_AGENT = "pzz-link (+https://github.com/bc1pzzfnxl/pzz-link)";
export const PAGE_SIZE = 50;

export type InstantUiMode = "off" | "inline";

/** Runtime configuration for the Worker, built from wrangler `[vars]`. */
export type WebConfig = {
  siteName: string;
  siteUrl: string;
  version: string;
  instantUi: InstantUiMode;
  instantUiMaxItems: number;
  imageFetch: boolean;
  imageMaxBytes: number;
  imageTimeoutMs: number;
  pageCacheTtlSeconds: number;
  sidebarCacheTtlSeconds: number;
  imageCacheTtlSeconds: number;
  searchMaxQuery: number;
  maxPage: number;
  publicMcpEnabled: boolean;
  userAgent: string;
};

function intVar(raw: string | undefined, fallback: number, min: number, max: number): number {
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < min || value > max) return fallback;
  return value;
}

function boolVar(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined || raw.trim() === "") return fallback;
  const value = raw.trim().toLowerCase();
  if (["1", "true", "yes", "on"].includes(value)) return true;
  if (["0", "false", "no", "off"].includes(value)) return false;
  return fallback;
}

export function loadWebConfig(env: Env): WebConfig {
  const instantUi: InstantUiMode =
    env.INSTANT_UI?.trim().toLowerCase() === "inline" ? "inline" : "off";
  return {
    siteName: env.SITE_NAME?.trim() || "pzz-link",
    siteUrl: env.SITE_URL?.trim() || "",
    version: env.VERSION?.trim() || "1.0.0",
    instantUi,
    instantUiMaxItems: intVar(env.INSTANT_UI_MAX_ITEMS, 300, 0, 5000),
    imageFetch: boolVar(env.IMAGE_FETCH, false),
    imageMaxBytes: intVar(env.IMAGE_MAX_BYTES, 8 * 1024 * 1024, 1024, 20 * 1024 * 1024),
    imageTimeoutMs: intVar(env.IMAGE_TIMEOUT_MS, 10_000, 500, 30_000),
    pageCacheTtlSeconds: intVar(env.PAGE_CACHE_TTL, 300, 0, 86_400),
    sidebarCacheTtlSeconds: intVar(env.SIDEBAR_CACHE_TTL, 300, 0, 86_400),
    imageCacheTtlSeconds: intVar(env.IMAGE_CACHE_TTL, 86_400, 0, 31_536_000),
    searchMaxQuery: intVar(env.SEARCH_MAX_QUERY, 100, 1, 500),
    maxPage: intVar(env.MAX_PAGE, 2000, 1, 100_000),
    publicMcpEnabled: boolVar(env.MCP_PUBLIC_ENABLED, true),
    userAgent: `${DEFAULT_USER_AGENT} ${env.VERSION?.trim() || "1.0.0"}`,
  };
}
