import { createWebApp } from "./app.tsx";
import type { Env } from "./env.ts";
import type { ExecutionContextLike } from "./types.ts";

/**
 * Workers entry point. Static assets are served by the Workers Assets layer
 * before this Worker runs; every other path is the read-only viewer app.
 */
const app = createWebApp();

export default {
  fetch(request: Request, env: Env, ctx: ExecutionContextLike): Promise<Response> {
    return app.fetch(
      request,
      env,
      ctx as unknown as Parameters<typeof app.fetch>[2],
    ) as Promise<Response>;
  },
};
