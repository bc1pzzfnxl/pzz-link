import { createHash, randomUUID } from "node:crypto";
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { PzzLinkError } from "./errors.ts";
import { fetchPublic, readLimitedBytes } from "./ssrf.ts";

export type ImageExtension = "png" | "jpg" | "gif" | "webp" | "avif" | "bmp" | "tiff";

const CONTENT_TYPES: Record<ImageExtension, string> = {
  png: "image/png",
  jpg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  avif: "image/avif",
  bmp: "image/bmp",
  tiff: "image/tiff",
};

/** Hash used by Faved for cached item image file names. */
export function imageCacheHash(imageUrl: string): string {
  return createHash("md5").update(imageUrl).digest("hex");
}

export function contentTypeForExtension(extension: string): string {
  return CONTENT_TYPES[extension as ImageExtension] ?? "application/octet-stream";
}

export function extensionFromContentType(contentType: string): ImageExtension | null {
  const type = contentType.split(";")[0]?.trim().toLowerCase();
  switch (type) {
    case "image/png":
      return "png";
    case "image/jpeg":
    case "image/jpg":
      return "jpg";
    case "image/gif":
      return "gif";
    case "image/webp":
      return "webp";
    case "image/avif":
      return "avif";
    case "image/bmp":
    case "image/x-ms-bmp":
      return "bmp";
    case "image/tiff":
      return "tiff";
    default:
      return null;
  }
}

/** Detect the image type from magic bytes, never from the URL. */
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

export function itemImageDir(imageDir: string, itemId: number): string {
  return join(imageDir, String(Math.trunc(itemId)));
}

/** Delete the cached image directory for an item (safe/no-op when missing). */
export function removeItemImageDir(imageDir: string, itemId: number): void {
  if (!Number.isInteger(itemId) || itemId < 0) return;
  try {
    rmSync(itemImageDir(imageDir, itemId), { recursive: true, force: true });
  } catch {
    // Cache cleanup must never fail a bookmark write.
  }
}

export type CachedImage = { bytes: Uint8Array; extension: ImageExtension };

/** Read a cached image for `itemId`+`imageUrl`, whatever extension it was saved under. */
export function readCachedImage(
  imageDir: string,
  itemId: number,
  imageUrl: string,
): CachedImage | null {
  const dir = itemImageDir(imageDir, itemId);
  const prefix = `${imageCacheHash(imageUrl)}.`;
  try {
    for (const name of readdirSync(dir)) {
      if (!name.startsWith(prefix)) continue;
      const extension = name.slice(prefix.length).toLowerCase();
      if (!(extension in CONTENT_TYPES)) continue;
      const file = join(dir, name);
      if (!statSync(file).isFile()) continue;
      return { bytes: new Uint8Array(readFileSync(file)), extension: extension as ImageExtension };
    }
  } catch {
    return null;
  }
  return null;
}

function writeCachedImage(
  imageDir: string,
  itemId: number,
  imageUrl: string,
  bytes: Uint8Array,
  extension: ImageExtension,
): void {
  const dir = itemImageDir(imageDir, itemId);
  mkdirSync(dir, { recursive: true });
  const target = join(dir, `${imageCacheHash(imageUrl)}.${extension}`);
  const temporary = `${target}.tmp-${randomUUID()}`;
  writeFileSync(temporary, bytes);
  renameSync(temporary, target);
}

export type FetchImageOptions = {
  timeoutMs: number;
  maxBytes: number;
  userAgent?: string;
};

/** Fetch a remote image with SSRF guard, size limit and magic-byte type check. */
export async function fetchRemoteImage(
  imageUrl: string,
  options: FetchImageOptions,
): Promise<CachedImage> {
  const { response } = await fetchPublic(imageUrl, {
    timeoutMs: options.timeoutMs,
    headers: { accept: "image/avif,image/webp,image/png,image/jpeg,image/gif,*/*;q=0.5" },
    userAgent: options.userAgent,
  });
  if (response.status < 200 || response.status >= 300) {
    throw new PzzLinkError(
      "upstream",
      `Image returned HTTP error: ${response.status}`,
      undefined,
      404,
    );
  }
  const bytes = await readLimitedBytes(response, options.maxBytes);
  if (bytes.byteLength === 0) {
    throw new PzzLinkError("upstream", "Empty image response", undefined, 404);
  }
  const extension = detectImageType(bytes);
  if (!extension) {
    throw new PzzLinkError("upstream", "Unsupported or invalid image", undefined, 415);
  }
  return { bytes, extension };
}

/**
 * Return the cached image for an item, fetching and caching it on first use.
 * Cache layout matches Faved: `<imageDir>/<item_id>/<md5(image_url)>.<ext>`.
 */
// @lat: [[lat#Security boundaries]]
export async function getOrFetchImage(
  imageDir: string,
  itemId: number,
  imageUrl: string,
  options: FetchImageOptions,
): Promise<CachedImage> {
  const cached = readCachedImage(imageDir, itemId, imageUrl);
  if (cached) return cached;
  const fetched = await fetchRemoteImage(imageUrl, options);
  writeCachedImage(imageDir, itemId, imageUrl, fetched.bytes, fetched.extension);
  return fetched;
}
