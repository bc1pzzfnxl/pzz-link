/**
 * Workers-compatible SSRF guard for the optional outbound image fetch.
 *
 * Differences from src/domain/ssrf.ts (Bun, node:dns):
 *  - no node:dns: hostnames are resolved through DNS-over-HTTPS (A + AAAA)
 *    when a resolver is available, then every address is classified;
 *  - only http/https on ports 80/443, no URL credentials;
 *  - redirects are followed manually, revalidated hop by hop;
 *  - response bodies are streamed with a hard byte cap.
 *
 * The default Worker mode is `IMAGE_FETCH=off` (R2 only), so this module is
 * only exercised when an operator explicitly enables on-demand fetching.
 */

export class SsrfError extends Error {
  status: number;
  constructor(message: string, status = 400) {
    super(message);
    this.name = "SsrfError";
    this.status = status;
  }
}

function parseIpv4(ip: string): [number, number, number, number] | null {
  const parts = ip.split(".");
  if (parts.length !== 4) return null;
  const octets: number[] = [];
  for (const part of parts) {
    if (!/^(0|[1-9]\d{0,2})$/.test(part)) return null;
    const value = Number(part);
    if (value > 255) return null;
    octets.push(value);
  }
  return octets as [number, number, number, number];
}

function isPublicIpv4(ip: string): boolean {
  const octets = parseIpv4(ip);
  if (!octets) return false;
  const [a, b, c] = octets;
  if (a === 0 || a === 10 || a === 127) return false; // this network, private, loopback
  if (a === 100 && b >= 64 && b <= 127) return false; // carrier-grade NAT
  if (a === 169 && b === 254) return false; // link-local / cloud metadata
  if (a === 172 && b >= 16 && b <= 31) return false; // private
  if (a === 192 && b === 0 && c === 0) return false; // IETF protocol assignments
  if (a === 192 && b === 0 && c === 2) return false; // TEST-NET-1
  if (a === 192 && b === 88 && c === 99) return false; // 6to4 relay anycast
  if (a === 192 && b === 168) return false; // private
  if (a === 198 && (b === 18 || b === 19)) return false; // benchmarking
  if (a === 198 && b === 51 && c === 100) return false; // TEST-NET-2
  if (a === 203 && b === 0 && c === 113) return false; // TEST-NET-3
  if (a >= 224) return false; // multicast, reserved, broadcast
  return true;
}

function parseIpv6(input: string): number[] | null {
  let addr = input.toLowerCase();
  if (addr.startsWith("[") && addr.endsWith("]")) addr = addr.slice(1, -1);
  if (addr === "" || addr.includes("%")) return null;
  const lastColon = addr.lastIndexOf(":");
  if (lastColon >= 0 && addr.slice(lastColon + 1).includes(".")) {
    const v4 = parseIpv4(addr.slice(lastColon + 1));
    if (!v4) return null;
    const high = ((v4[0] << 8) | v4[1]).toString(16);
    const low = ((v4[2] << 8) | v4[3]).toString(16);
    addr = `${addr.slice(0, lastColon + 1)}${high}:${low}`;
  }
  const halves = addr.split("::");
  if (halves.length > 2) return null;
  const parse = (part: string): number[] | null => {
    if (part === "") return [];
    const out: number[] = [];
    for (const group of part.split(":")) {
      if (!/^[0-9a-f]{1,4}$/.test(group)) return null;
      out.push(Number.parseInt(group, 16));
    }
    return out;
  };
  const left = parse(halves[0] ?? "");
  const right = halves.length === 2 ? parse(halves[1] ?? "") : [];
  if (!left || !right) return null;
  if (halves.length === 2) {
    const missing = 8 - left.length - right.length;
    if (missing < 1) return null;
    return [...left, ...new Array<number>(missing).fill(0), ...right];
  }
  return left.length === 8 ? left : null;
}

function isPublicIpv6(ip: string): boolean {
  const groups = parseIpv6(ip);
  if (!groups) return false;
  const [g0, g1, g2, g3, g4, g5, g6, g7] = groups as [
    number,
    number,
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  // IPv4-mapped ::ffff:a.b.c.d -> classify the embedded IPv4 address.
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
    return isPublicIpv4(`${g6 >> 8}.${g6 & 0xff}.${g7 >> 8}.${g7 & 0xff}`);
  }
  // IPv4-compatible (::/96) and other ::/64 forms are never public targets.
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0) return false;
  // NAT64 64:ff9b::/96 and 64:ff9b:1::/48.
  if (g0 === 0x0064 && g1 === 0xff9b && (g2 === 0 || g2 === 1)) return false;
  // Only global unicast (2000::/3) is accepted. ULA, link-local, multicast,
  // discard, Teredo, 6to4 and documentation ranges fall outside or are listed below.
  if ((g0 & 0xe000) !== 0x2000) return false;
  if (g0 === 0x2001 && [0x0000, 0x0002, 0x0010, 0x0020, 0x0db8].includes(g1)) return false;
  if (g0 === 0x2002) return false;
  if (g0 === 0x3fff && (g1 & 0xf000) === 0) return false;
  return true;
}

function isIpLiteral(host: string): boolean {
  if (host.includes(":")) return parseIpv6(host) !== null;
  return parseIpv4(host) !== null;
}

/** Whether an IP literal is a routable public address (SSRF guard). */
export function isPublicIp(ip: string): boolean {
  if (ip.includes(":")) return isPublicIpv6(ip);
  return isPublicIpv4(ip);
}

const BLOCKED_SUFFIXES = [
  ".localhost",
  ".local",
  ".localdomain",
  ".internal",
  ".home.arpa",
  ".lan",
  ".home",
  ".corp",
  ".intranet",
  ".private",
  ".test",
  ".invalid",
];

/** Reject loopback names, single-label hosts and private-use suffixes. */
export function isBlockedHostname(host: string): boolean {
  const normalized = host.toLowerCase().replace(/\.$/, "");
  if (!normalized) return true;
  if (normalized === "localhost" || normalized === "localhost.localdomain") return true;
  if (normalized === "metadata.google.internal" || normalized === "instance-data") return true;
  if (BLOCKED_SUFFIXES.some((suffix) => normalized.endsWith(suffix))) return true;
  // Single-label names (no dot) resolve through internal search domains; never fetch them.
  if (!normalized.includes(".") && !normalized.includes(":")) return true;
  return false;
}

export type HostResolver = (hostname: string) => Promise<string[]>;

export type AssertOptions = {
  /** Ports allowed for outbound fetches; defaults to 80/443. */
  allowedPorts?: number[];
};

/** Ensure the URL is http(s), credential-free, on an allowed port, and every resolved address is public. */
export async function assertPublicHttpUrl(
  rawUrl: string,
  resolveHost: HostResolver,
  options: AssertOptions = {},
): Promise<{ url: URL; addresses: string[] }> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new SsrfError("Invalid URL", 400);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new SsrfError("Only http and https URLs are allowed", 400);
  }
  if (url.username !== "" || url.password !== "") {
    throw new SsrfError("URL credentials are not allowed", 400);
  }
  const allowedPorts = options.allowedPorts ?? [80, 443];
  const port = url.port === "" ? (url.protocol === "https:" ? 443 : 80) : Number(url.port);
  if (!allowedPorts.includes(port)) {
    throw new SsrfError("URL port is not allowed", 400);
  }
  const host = url.hostname.replace(/^\[|\]$/g, "").toLowerCase();
  if (!host) throw new SsrfError("Invalid URL", 400);

  let addresses: string[];
  if (isIpLiteral(host)) {
    addresses = [host];
  } else {
    if (isBlockedHostname(host)) {
      throw new SsrfError("Requests to internal addresses are not allowed", 400);
    }
    try {
      addresses = await resolveHost(host);
    } catch {
      addresses = [];
    }
  }
  if (addresses.length === 0) {
    throw new SsrfError("Could not resolve host", 400);
  }
  for (const address of addresses) {
    if (!isPublicIp(address)) {
      throw new SsrfError("Requests to internal addresses are not allowed", 400);
    }
  }
  return { url, addresses };
}

/** DNS-over-HTTPS resolver (A + AAAA). Returns no addresses on transport errors. */
export function createDohResolver(fetchImpl: typeof fetch = fetch, timeoutMs = 3000): HostResolver {
  return async (hostname: string): Promise<string[]> => {
    const query = async (type: "A" | "AAAA"): Promise<string[]> => {
      const endpoint = `https://cloudflare-dns.com/dns-query?name=${encodeURIComponent(hostname)}&type=${type}`;
      let response: Response;
      try {
        response = await fetchImpl(endpoint, {
          headers: { accept: "application/dns-json" },
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch {
        return [];
      }
      if (!response.ok) return [];
      try {
        const payload = (await response.json()) as {
          Answer?: Array<{ type?: number; data?: string }>;
        };
        const expected = type === "A" ? 1 : 28;
        return (payload.Answer ?? [])
          .filter((answer) => answer.type === expected && typeof answer.data === "string")
          .map((answer) => answer.data as string);
      } catch {
        return [];
      }
    };
    const [a, aaaa] = await Promise.all([query("A"), query("AAAA")]);
    return [...a, ...aaaa];
  };
}

export type PublicFetchOptions = {
  timeoutMs: number;
  resolveHost: HostResolver;
  fetchImpl?: typeof fetch;
  maxRedirects?: number;
  headers?: Record<string, string>;
  userAgent?: string;
  allowedPorts?: number[];
};

/**
 * GET a public http(s) URL, validating SSRF constraints on the initial hop and
 * every redirect. The caller owns status handling and bounded body reading.
 */
export async function fetchPublic(
  rawUrl: string,
  options: PublicFetchOptions,
): Promise<{ response: Response; finalUrl: string }> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const maxRedirects = options.maxRedirects ?? 3;
  const signal = AbortSignal.timeout(options.timeoutMs);
  let current = rawUrl;

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const { url } = await assertPublicHttpUrl(current, options.resolveHost, {
      allowedPorts: options.allowedPorts,
    });
    let response: Response;
    try {
      response = await fetchImpl(url.toString(), {
        method: "GET",
        redirect: "manual",
        signal,
        headers: {
          "user-agent": options.userAgent ?? "pzz-link",
          accept: "*/*",
          ...options.headers,
        },
      });
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      throw new SsrfError(`Failed to fetch URL: ${message}`, 502);
    }

    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("location");
      if (!location) throw new SsrfError("Redirect without a Location header", 502);
      if (hop === maxRedirects) throw new SsrfError("Too many redirects", 502);
      try {
        current = new URL(location, url).toString();
      } catch {
        throw new SsrfError("Invalid redirect location", 502);
      }
      continue;
    }
    return { response, finalUrl: url.toString() };
  }
  throw new SsrfError("Too many redirects", 502);
}

/** Read at most `maxBytes` from a response body; abort as soon as the cap is exceeded. */
export async function readLimitedBytes(response: Response, maxBytes: number): Promise<Uint8Array> {
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new SsrfError(`Response is too large (max ${maxBytes} bytes)`, 413);
  }
  if (!response.body) return new Uint8Array();
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        try {
          await reader.cancel();
        } catch {
          // ignore cancel failures
        }
        throw new SsrfError(`Response is too large (max ${maxBytes} bytes)`, 413);
      }
      chunks.push(value);
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // ignore
    }
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

export type ImageExtension = "png" | "jpg" | "gif" | "webp" | "avif" | "bmp" | "tiff";

/** Detect the image type from magic bytes, never from the URL or a header. */
export function detectImageType(bytes: Uint8Array): ImageExtension | null {
  const startsWith = (signature: number[], offset = 0) =>
    signature.every((byte, index) => bytes[offset + index] === byte);
  const ascii = (offset: number, length: number) =>
    String.fromCharCode(...bytes.subarray(offset, offset + length));
  if (startsWith([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])) return "png";
  if (startsWith([0xff, 0xd8, 0xff])) return "jpg";
  if (startsWith([0x47, 0x49, 0x46, 0x38])) return "gif";
  if (ascii(0, 4) === "RIFF" && ascii(8, 4) === "WEBP") return "webp";
  if (ascii(4, 4) === "ftyp") {
    const brand = ascii(8, 4);
    if (brand === "avif" || brand === "avis") return "avif";
  }
  if (ascii(0, 2) === "BM") return "bmp";
  if (startsWith([0x49, 0x49, 0x2a, 0x00]) || startsWith([0x4d, 0x4d, 0x00, 0x2a])) return "tiff";
  return null;
}
