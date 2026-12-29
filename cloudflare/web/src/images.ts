import type { WebConfig } from "./config.ts";
import {
  detectImageType,
  fetchPublic,
  type HostResolver,
  type ImageExtension,
  readLimitedBytes,
  SsrfError,
} from "./ssrf.ts";
import type { R2BucketLike, R2ObjectLike } from "./types.ts";

export const CONTENT_TYPES: Record<ImageExtension, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  bmp: "image/bmp",
  tiff: "image/tiff",
};

const ALLOWED_CONTENT_TYPES: Record<string, string> = {
  "image/png": "image/png",
  "image/jpeg": "image/jpeg",
  "image/jpg": "image/jpeg",
  "image/gif": "image/gif",
  "image/webp": "image/webp",
  "image/avif": "image/avif",
  "image/bmp": "image/bmp",
  "image/x-ms-bmp": "image/bmp",
  "image/tiff": "image/tiff",
};

/**
 * Accept only raster image content types. SVG/HTML/JS from an imported or
 * fetched object must never be served from the viewer origin.
 */
export function normalizeImageContentType(value: string | null | undefined): string | null {
  if (!value) return null;
  const base = value.split(";")[0]?.trim().toLowerCase() ?? "";
  return ALLOWED_CONTENT_TYPES[base] ?? null;
}

export function contentTypeForExtension(extension: ImageExtension): string {
  return CONTENT_TYPES[extension] ?? "application/octet-stream";
}

function toHex(buffer: ArrayBuffer): string {
  return [...new Uint8Array(buffer)].map((byte) => byte.toString(16).padStart(2, "0")).join("");
}

/**
 * Private R2 object key for an item image. R2 has no public URL: the only
 * reader is this Worker through the IMAGES binding. The URL is hashed with
 * SHA-256 (WebCrypto) instead of the Faved MD5 file name so the key never
 * contains user text or an extension that could be attacker-chosen.
 */
export async function imageObjectKey(itemId: number, imageUrl: string): Promise<string> {
  const bytes = new TextEncoder().encode(imageUrl);
  const digest = await crypto.subtle.digest("SHA-256", bytes);
  return `img/${itemId}/${toHex(digest)}`;
}

/**
 * Delete the private R2 object for an item image. Exposed for the MCP write
 * track (delete_bookmarks, update_bookmark clearing the image, delete_tag with
 * delete_items): it must call this before/after the D1 delete with the item id
 * and its previous image URL. The viewer itself never deletes objects.
 */
export async function deleteImageObject(
  bucket: R2BucketLike,
  itemId: number,
  imageUrl: string,
): Promise<void> {
  if (!imageUrl) return;
  const key = await imageObjectKey(itemId, imageUrl);
  await bucket.delete(key);
}

export type StoredImage = {
  object: R2ObjectLike;
  contentType: string;
};

/** Read an image object from R2 after checking size and content type. */
export async function getStoredImage(
  bucket: R2BucketLike,
  key: string,
  maxBytes: number,
): Promise<StoredImage | null> {
  const object = await bucket.get(key);
  if (!object) return null;
  if (object.size > maxBytes) return null;
  const contentType = normalizeImageContentType(object.httpMetadata?.contentType);
  if (!contentType) return null;
  return { object, contentType };
}

export type FetchAndStoreOptions = {
  bucket: R2BucketLike;
  key: string;
  imageUrl: string;
  config: WebConfig;
  fetchImpl?: typeof fetch;
  resolveHost: HostResolver;
};

/**
 * Optional on-demand fetch (`IMAGE_FETCH=on`): SSRF-guarded GET, bounded
 * body, magic-byte type check, then a single R2 put. Disabled by default;
 * the normal path is an offline import into R2 or the MCP write track.
 */
export async function fetchAndStoreImage(
  options: FetchAndStoreOptions,
): Promise<{ bytes: Uint8Array; contentType: string; bytesHash: string }> {
  const { response } = await fetchPublic(options.imageUrl, {
    timeoutMs: options.config.imageTimeoutMs,
    resolveHost: options.resolveHost,
    fetchImpl: options.fetchImpl,
    headers: { accept: "image/avif,image/webp,image/png,image/jpeg,image/gif,*/*;q=0.5" },
    userAgent: options.config.userAgent,
  });
  if (response.status < 200 || response.status >= 300) {
    throw new SsrfError(`Image returned HTTP error: ${response.status}`, 404);
  }
  const bytes = await readLimitedBytes(response, options.config.imageMaxBytes);
  if (bytes.byteLength === 0) {
    throw new SsrfError("Empty image response", 404);
  }
  const extension = detectImageType(bytes);
  if (!extension) {
    throw new SsrfError("Unsupported or invalid image", 415);
  }
  const contentType = contentTypeForExtension(extension);
  await options.bucket.put(options.key, bytes, { httpMetadata: { contentType } });
  const bytesHash = toHex(await crypto.subtle.digest("SHA-256", bytes.buffer as ArrayBuffer));
  return { bytes, contentType, bytesHash };
}

/** Weak ETag compare for If-None-Match (handles lists, W/, and `*`). */
export function ifNoneMatchMatches(header: string | null, etag: string | null): boolean {
  if (!header || !etag) return false;
  if (header.trim() === "*") return true;
  const normalize = (value: string) => value.trim().replace(/^W\//, "");
  const wanted = normalize(etag);
  return header.split(",").some((candidate) => normalize(candidate) === wanted);
}

export const IMAGE_HEADERS_BASE: Record<string, string> = {
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy": "default-src 'none'; sandbox",
};

export function imageResponseFromObject(
  object: R2ObjectLike,
  contentType: string,
  cacheControl: string,
  request: Request,
): Response {
  const etag = object.httpEtag || object.etag || null;
  if (ifNoneMatchMatches(request.headers.get("if-none-match"), etag)) {
    return new Response(null, {
      status: 304,
      headers: {
        ETag: etag ?? "",
        "Cache-Control": cacheControl,
        ...IMAGE_HEADERS_BASE,
      },
    });
  }
  const headers = new Headers({
    "Content-Type": contentType,
    "Content-Length": String(object.size),
    "Cache-Control": cacheControl,
    ...IMAGE_HEADERS_BASE,
  });
  if (etag) headers.set("ETag", etag);
  if (request.method === "HEAD" || !object.body) {
    return new Response(null, { status: 200, headers });
  }
  return new Response(object.body, { status: 200, headers });
}

export function imageResponseFromBytes(
  bytes: Uint8Array,
  contentType: string,
  etag: string,
  cacheControl: string,
  request: Request,
): Response {
  if (ifNoneMatchMatches(request.headers.get("if-none-match"), etag)) {
    return new Response(null, {
      status: 304,
      headers: {
        ETag: etag,
        "Cache-Control": cacheControl,
        ...IMAGE_HEADERS_BASE,
      },
    });
  }
  const headers = new Headers({
    "Content-Type": contentType,
    "Content-Length": String(bytes.byteLength),
    "Cache-Control": cacheControl,
    ETag: etag,
    ...IMAGE_HEADERS_BASE,
  });
  if (request.method === "HEAD") return new Response(null, { status: 200, headers });
  return new Response(bytes as unknown as BodyInit, { status: 200, headers });
}

export function imageNotFoundResponse(): Response {
  return new Response(null, {
    status: 404,
    headers: {
      "Cache-Control": "public, max-age=60",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
