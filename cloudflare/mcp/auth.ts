import type { McpEnv } from "./types.ts";

/**
 * Bearer authentication for `/mcp-private`.
 *
 * - Constant-time comparison: both sides are hashed with SHA-256 (Web Crypto,
 *   available on Workers and Bun) and the equal-length digests are compared
 *   with an XOR accumulator, so neither token length nor prefix leaks.
 * - Rotation: `MCP_PRIVATE_TOKEN` is the current token and the optional
 *   `MCP_PRIVATE_TOKEN_PREVIOUS` is accepted during an overlap window. Both
 *   are always compared (no short-circuit) to keep timing flat.
 * - Fail closed: if no token is configured the endpoint refuses every request
 *   (`not_configured`), instead of falling back to anonymous access.
 */

export type AuthResult = "ok" | "unauthorized" | "not_configured";

const encoder = new TextEncoder();

async function sha256(value: string): Promise<Uint8Array> {
  const digest = await crypto.subtle.digest("SHA-256", encoder.encode(value));
  return new Uint8Array(digest);
}

/** Constant-time comparison for two byte arrays of equal digest length. */
export function timingSafeEqualBytes(left: Uint8Array, right: Uint8Array): boolean {
  let diff = left.length ^ right.length;
  const length = Math.max(left.length, right.length);
  for (let index = 0; index < length; index += 1) {
    diff |= (left[index] ?? 0) ^ (right[index] ?? 0);
  }
  return diff === 0;
}

/** Extract the token from an `Authorization: Bearer <token>` header. */
export function extractBearerToken(header: string | null): string | null {
  if (!header) return null;
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  const token = match?.[1]?.trim();
  return token ? token : null;
}

export function configuredPrivateTokens(env: McpEnv): string[] {
  const tokens: string[] = [];
  const current = env.MCP_PRIVATE_TOKEN?.trim();
  if (current) tokens.push(current);
  const previous = env.MCP_PRIVATE_TOKEN_PREVIOUS?.trim();
  if (previous && previous !== current) tokens.push(previous);
  return tokens;
}

export async function verifyPrivateBearer(
  authorizationHeader: string | null,
  env: McpEnv,
): Promise<AuthResult> {
  const tokens = configuredPrivateTokens(env);
  if (tokens.length === 0) return "not_configured";

  const provided = extractBearerToken(authorizationHeader);
  if (!provided) return "unauthorized";

  const providedDigest = await sha256(provided);
  const expectedDigests = await Promise.all(tokens.map((token) => sha256(token)));
  let matched = false;
  for (const expected of expectedDigests) {
    if (timingSafeEqualBytes(providedDigest, expected)) matched = true;
  }
  return matched ? "ok" : "unauthorized";
}

/** Write gate: only an explicit truthy value enables write tools (default off). */
export function writeGateEnabled(env: McpEnv): boolean {
  const raw = (env.MCP_WRITE_ENABLED ?? "").trim().toLowerCase();
  return ["1", "true", "yes", "on"].includes(raw);
}

/** Public endpoint is on by default (per ADR/decision) and can be disabled explicitly. */
export function publicEndpointEnabled(env: McpEnv): boolean {
  const raw = (env.MCP_PUBLIC_ENABLED ?? "").trim().toLowerCase();
  return !["0", "false", "no", "off"].includes(raw);
}
