/**
 * Structured failure, surfaced to MCP clients as `{ok:false, code, message, details?}`.
 * Mirrors the error contract of the historical `faved-mcp` server so existing
 * agents and skills can keep checking `ok` and `code`.
 */
export class PzzLinkError extends Error {
  readonly code: string;
  readonly details: unknown;
  readonly status: number | undefined;

  constructor(code: string, message: string, details?: unknown, status?: number) {
    super(message);
    this.name = "PzzLinkError";
    this.code = code;
    this.details = details;
    this.status = status;
  }

  asDict(): Record<string, unknown> {
    const out: Record<string, unknown> = { ok: false, code: this.code, message: this.message };
    if (this.details !== undefined) out.details = this.details;
    return out;
  }
}
