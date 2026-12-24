import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { PzzLinkError } from "./errors.ts";

function isPublicIpv4(ip: string): boolean {
  const parts = ip.split(".");
  if (parts.length !== 4) return false;
  const octets = parts.map(Number);
  if (octets.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) return false;
  const [a, b, c] = octets as [number, number, number, number];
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

function embeddedIpv4FromMapped(ip: string): string | null {
  // ::ffff:a.b.c.d
  const dotted = ip.match(/^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i);
  if (dotted?.[1] && isIP(dotted[1]) === 4) return dotted[1];
  // ::ffff:xxxx:xxxx
  const hex = ip.match(/^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/i);
  if (hex?.[1] && hex[2]) {
    const high = Number.parseInt(hex[1], 16);
    const low = Number.parseInt(hex[2], 16);
    return `${high >> 8}.${high & 0xff}.${low >> 8}.${low & 0xff}`;
  }
  return null;
}

function isPublicIpv6(ip: string): boolean {
  const lower = ip.toLowerCase().split("%")[0] ?? "";
  if (lower === "::" || lower === "::1") return false;
  const mapped = embeddedIpv4FromMapped(lower);
  if (mapped) return isPublicIpv4(mapped);
  // Only global unicast (2000::/3) is accepted. This excludes ULA (fc00::/7),
  // link-local (fe80::/10), multicast (ff00::/8), NAT64 (64:ff9b::/96),
  // discard (100::/64), Teredo (2001::/32) and 6to4 (2002::/16).
  if (!/^[23][0-9a-f]{0,3}:/.test(lower)) return false;
  if (lower.startsWith("2001:db8:") || lower === "2001:db8::") return false;
  if (lower.startsWith("2001:0:") || lower.startsWith("2001::")) return false;
  if (lower.startsWith("2002:")) return false;
  return true;
}

/** Whether an IP literal is a routable public address (SSRF guard). */
// @lat: [[lat#Security boundaries]]
export function isPublicIp(ip: string): boolean {
  const family = isIP(ip);
  if (family === 4) return isPublicIpv4(ip);
  if (family === 6) return isPublicIpv6(ip);
  return false;
}

/**
 * Ensure the URL is http(s) and every resolved address is public. Returns the
 * validated URL and addresses. Note: the subsequent fetch may re-resolve DNS;
 * redirects are validated hop by hop, but a determined DNS-rebinding attacker
 * controlling their own hostname still has a narrow window. pzz-link never
 * fetches admin-supplied URLs that could point at infrastructure secrets, and
 * documents this residual limitation in SECURITY.md.
 */
export async function assertPublicHttpUrl(
  rawUrl: string,
): Promise<{ url: URL; addresses: string[] }> {
  let url: URL;
  try {
    url = new URL(rawUrl);
  } catch {
    throw new PzzLinkError("validation", "Invalid URL", undefined, 400);
  }
  if (url.protocol !== "http:" && url.protocol !== "https:") {
    throw new PzzLinkError("validation", "Only http and https URLs are allowed", undefined, 400);
  }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!host) throw new PzzLinkError("validation", "Invalid URL", undefined, 400);

  let addresses: string[];
  if (isIP(host)) {
    addresses = [host];
  } else {
    try {
      addresses = (await lookup(host, { all: true, verbatim: true })).map((entry) => entry.address);
    } catch {
      addresses = [];
    }
  }
  if (addresses.length === 0) {
    throw new PzzLinkError("validation", "Could not resolve host", undefined, 400);
  }
  for (const address of addresses) {
    if (!isPublicIp(address)) {
      throw new PzzLinkError(
        "validation",
        "Requests to internal addresses are not allowed",
        undefined,
        400,
      );
    }
  }
  return { url, addresses };
}

export type PublicFetchOptions = {
  timeoutMs: number;
  maxRedirects?: number;
  headers?: Record<string, string>;
  userAgent?: string;
};

/**
 * GET a public http(s) URL, validating SSRF constraints on the initial hop and
 * every redirect. The caller owns status handling and bounded body reading.
 */
export async function fetchPublic(
  rawUrl: string,
  options: PublicFetchOptions,
): Promise<{ response: Response; finalUrl: string }> {
  const maxRedirects = options.maxRedirects ?? 5;
  const signal = AbortSignal.timeout(options.timeoutMs);
  let current = rawUrl;

  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    const { url } = await assertPublicHttpUrl(current);
    let response: Response;
    try {
      response = await fetch(url, {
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
      throw new PzzLinkError("upstream", `Failed to fetch URL: ${message}`, undefined, 502);
    }

    if ([301, 302, 303, 307, 308].includes(response.status)) {
      const location = response.headers.get("location");
      if (!location) {
        throw new PzzLinkError("upstream", "Redirect without a Location header", undefined, 502);
      }
      if (hop === maxRedirects) {
        throw new PzzLinkError("upstream", "Too many redirects", undefined, 502);
      }
      try {
        current = new URL(location, url).toString();
      } catch {
        throw new PzzLinkError("upstream", "Invalid redirect location", undefined, 502);
      }
      continue;
    }
    return { response, finalUrl: url.toString() };
  }
  throw new PzzLinkError("upstream", "Too many redirects", undefined, 502);
}

/** Read at most `maxBytes` from a response body; error if it is larger. */
export async function readLimitedBytes(response: Response, maxBytes: number): Promise<Uint8Array> {
  const declared = Number(response.headers.get("content-length") ?? "0");
  if (Number.isFinite(declared) && declared > maxBytes) {
    throw new PzzLinkError(
      "upstream",
      `Response is too large (max ${maxBytes} bytes)`,
      undefined,
      413,
    );
  }
  const buffer = new Uint8Array(await response.arrayBuffer());
  if (buffer.byteLength > maxBytes) {
    throw new PzzLinkError(
      "upstream",
      `Response is too large (max ${maxBytes} bytes)`,
      undefined,
      413,
    );
  }
  return buffer;
}
