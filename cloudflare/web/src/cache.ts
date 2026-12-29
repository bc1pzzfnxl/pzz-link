import type { ExecutionContextLike } from "./types.ts";

export interface CacheLike {
  match(request: Request): Promise<Response | undefined>;
  put(request: Request, response: Response): Promise<void>;
  delete(request: Request): Promise<boolean>;
}

/** No-op cache used when the Cache API is unavailable (workers.dev, tests). */
export class NoopCache implements CacheLike {
  async match(_request: Request): Promise<Response | undefined> {
    return undefined;
  }
  async put(_request: Request, _response: Response): Promise<void> {
    // no-op
  }
  async delete(_request: Request): Promise<boolean> {
    return false;
  }
}

/** In-memory cache for tests. Production uses the zone Cache API (`caches.default`). */
export class MemoryCache implements CacheLike {
  hits = 0;
  misses = 0;
  puts = 0;
  private entries = new Map<string, Response>();

  async match(request: Request): Promise<Response | undefined> {
    const hit = this.entries.get(request.url);
    if (!hit) {
      this.misses += 1;
      return undefined;
    }
    this.hits += 1;
    return hit.clone();
  }
  async put(request: Request, response: Response): Promise<void> {
    this.puts += 1;
    this.entries.set(request.url, response.clone());
  }
  async delete(request: Request): Promise<boolean> {
    return this.entries.delete(request.url);
  }
}

export function runtimeCache(): CacheLike | null {
  try {
    const globalCaches = (globalThis as { caches?: { default?: CacheLike } }).caches;
    return globalCaches?.default ?? null;
  } catch {
    return null;
  }
}

export function cacheRequest(origin: string, pathAndQuery: string): Request {
  return new Request(new URL(pathAndQuery, origin).toString(), { method: "GET" });
}

export async function cacheGet(cache: CacheLike | null, key: Request): Promise<Response | null> {
  if (!cache) return null;
  try {
    return (await cache.match(key)) ?? null;
  } catch {
    // Cache API requires a custom domain/zone; degrade to a cache miss.
    return null;
  }
}

export function cacheSet(
  cache: CacheLike | null,
  key: Request,
  response: Response,
  ctx: ExecutionContextLike | undefined,
): void {
  if (!cache) return;
  let copy: Response;
  try {
    copy = response.clone();
  } catch {
    return;
  }
  const write = cache.put(key, copy).catch(() => {
    // A failed cache write must never fail the request.
  });
  if (ctx) {
    try {
      ctx.waitUntil(write);
      return;
    } catch {
      // fall through to the floating promise
    }
  }
  void write;
}

export function cacheStatus(response: Response, status: "HIT" | "MISS"): Response {
  const headers = new Headers(response.headers);
  headers.set("X-Pzz-Cache", status);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}
