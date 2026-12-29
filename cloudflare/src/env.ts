import type { McpEnv } from "../mcp/types.ts";
import type { Env as WebEnv } from "../web/src/env.ts";

/**
 * Bindings and vars of the single `pzz-link` Worker.
 *
 * The viewer (D1, R2, Assets) and the MCP endpoints (private bearer secrets,
 * write gate, public switch) share the same Worker, the same D1 database and
 * the same R2 bucket. Secrets are only ever read from the Worker environment.
 */
export type WorkerEnv = WebEnv & McpEnv;
