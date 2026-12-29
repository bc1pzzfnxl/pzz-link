/**
 * Structured failure surfaced to MCP clients as `{ok:false, code, message, details?}`.
 *
 * Re-exported from the shared domain module so the MCP layer and the D1
 * repository (`cloudflare/d1/src/repository.ts`) throw the exact same class:
 * `instanceof PzzLinkError` in `server.ts` keeps matching errors raised by
 * repository writes.
 */
export { PzzLinkError } from "../../src/domain/errors.ts";
