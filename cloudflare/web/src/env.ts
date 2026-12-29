import type { D1DatabaseLike, ExecutionContextLike, R2BucketLike } from "./types.ts";

/**
 * Bindings and plain vars for the pzz-link viewer Worker.
 * No secret is used by the public read-only viewer: D1 and R2 are reached
 * through bindings only. Never put tokens or account ids in this file.
 */
export type Env = {
  DB: D1DatabaseLike;
  IMAGES: R2BucketLike;
  /** Workers Assets binding (static files are served by the platform before the Worker). */
  ASSETS?: { fetch(request: Request): Promise<Response> };
  SITE_NAME?: string;
  SITE_URL?: string;
  VERSION?: string;
  INSTANT_UI?: string;
  INSTANT_UI_MAX_ITEMS?: string;
  IMAGE_FETCH?: string;
  IMAGE_MAX_BYTES?: string;
  IMAGE_TIMEOUT_MS?: string;
  PAGE_CACHE_TTL?: string;
  SIDEBAR_CACHE_TTL?: string;
  IMAGE_CACHE_TTL?: string;
  SEARCH_MAX_QUERY?: string;
  MAX_PAGE?: string;
  MCP_PUBLIC_ENABLED?: string;
};

export type { ExecutionContextLike };
