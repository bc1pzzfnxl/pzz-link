import type { Database } from "bun:sqlite";
import { readFileSync } from "node:fs";
import { unzipSync } from "fflate";
import type { AppConfig } from "../config.ts";
import { descendants, loadCollection, resolveTagRef } from "./collection.ts";
import { PzzLinkError } from "./errors.ts";
import { insertItem } from "./items.ts";
import { parseAttributes, stripHtmlText } from "./metadata.ts";
import {
  createTagFromSegments,
  getOrCreateChildTagId,
  resolveTagForWrite,
  resolveTagsForWrite,
} from "./tags.ts";
import { formatSql, nowSql, withTransaction } from "./time.ts";
import type { CompactItem, ItemRecord, TagRef } from "./types.ts";

// ---------------------------------------------------------------- export

export type ExportInput = {
  format?: string;
  scope?: TagRef | null;
  include_metadata?: boolean;
};

function isoUtcNow(): string {
  return `${new Date().toISOString().slice(0, 19)}Z`;
}

function csvEscape(value: string): string {
  if (/[",\r\n]/.test(value)) return `"${value.replaceAll('"', '""')}"`;
  return value;
}

// @lat: [[lat#Import and export]]
export function exportBookmarks(
  db: Database,
  input: ExportInput = {},
): { format: string; content: string; count: number } {
  const format = input.format ?? "json";
  const includeMetadata = input.include_metadata ?? true;
  const collection = loadCollection(db);
  let items: ItemRecord[] = collection.items;
  if (input.scope !== null && input.scope !== undefined && input.scope !== "") {
    const tagId = resolveTagRef(collection, input.scope);
    const subtree = descendants(collection, tagId);
    items = items.filter((item) => item.tags.some((tagIdInItem) => subtree.has(tagIdInItem)));
  }
  const paths = collection.paths;

  if (format === "json") {
    const tags = [...collection.tags.values()]
      .map((tag) => ({
        path: paths.get(tag.id) ?? "",
        title: tag.title,
        description: tag.description,
        color: tag.color || "gray",
        pinned: Boolean(tag.pinned),
      }))
      .sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
    const document = {
      version: 1,
      exported_at: isoUtcNow(),
      tags,
      bookmarks: items.map((item) => ({
        title: item.title,
        url: item.url,
        description: includeMetadata ? item.description : "",
        comments: includeMetadata ? item.comments : "",
        image: includeMetadata ? item.image : "",
        created_at: item.created_at,
        tags: item.tags.map((tagId) => paths.get(tagId) ?? String(tagId)),
      })),
    };
    return { format: "json", content: JSON.stringify(document, null, 2), count: items.length };
  }

  if (format === "csv") {
    const lines: string[] = [
      ["id", "title", "url", "description", "comments", "image", "created_at", "tags"].join(","),
    ];
    for (const item of items) {
      const row = [
        String(item.id),
        item.title,
        item.url,
        includeMetadata ? item.description : "",
        includeMetadata ? item.comments : "",
        includeMetadata ? item.image : "",
        item.created_at ?? "",
        item.tags.map((tagId) => paths.get(tagId) ?? String(tagId)).join(" ; "),
      ];
      lines.push(row.map(csvEscape).join(","));
    }
    return { format: "csv", content: `${lines.join("\r\n")}\r\n`, count: items.length };
  }

  if (format === "markdown") {
    const byFolder = new Map<string, ItemRecord[]>();
    for (const item of items) {
      let root = "Unsorted";
      for (const tagId of item.tags) {
        const path = paths.get(tagId) ?? "";
        if (path) {
          root = path.split("/")[0] ?? "Unsorted";
          break;
        }
      }
      const list = byFolder.get(root);
      if (list) list.push(item);
      else byFolder.set(root, [item]);
    }
    const lines: string[] = ["# pzz-link export", ""];
    for (const folder of [...byFolder.keys()].sort()) {
      lines.push(`## ${folder}`, "");
      const rows = [...(byFolder.get(folder) ?? [])].sort((a, b) => {
        const left = a.title.toLocaleLowerCase();
        const right = b.title.toLocaleLowerCase();
        return left < right ? -1 : left > right ? 1 : 0;
      });
      for (const item of rows) {
        const label = item.title || item.url;
        lines.push(`- [${label}](${item.url})`);
        if (includeMetadata && item.description) lines.push(`  ${item.description}`);
      }
      lines.push("");
    }
    return { format: "markdown", content: lines.join("\n"), count: items.length };
  }

  throw new PzzLinkError("validation", "format must be json, csv or markdown");
}

// ---------------------------------------------------------------- import

export type ImportInput = {
  format: string;
  content_base64?: string | null;
  path?: string | null;
  source_name?: string;
};

export type ImportResult = { imported: number; skipped: number; tags: number };

const MAX_IMPORT_BYTES = 25 * 1024 * 1024;
const MAX_UNZIPPED_BYTES = 60 * 1024 * 1024;

function decodeBase64(value: string): Uint8Array {
  const cleaned = value.replace(/\s+/g, "");
  if (!/^[A-Za-z0-9+/]*={0,2}$/.test(cleaned) || cleaned.length % 4 !== 0) {
    throw new PzzLinkError("validation", "content_base64 is not valid base64");
  }
  const buffer = Buffer.from(cleaned, "base64");
  if (buffer.byteLength > MAX_IMPORT_BYTES) {
    throw new PzzLinkError(
      "validation",
      `Import payload is too large (max ${MAX_IMPORT_BYTES} bytes)`,
    );
  }
  return new Uint8Array(buffer);
}

function readImportBytes(config: AppConfig, input: ImportInput): Uint8Array {
  if (!input.content_base64 && !input.path) {
    throw new PzzLinkError("validation", "Provide content_base64 or path");
  }
  if (input.path && !config.allowLocalPaths) {
    throw new PzzLinkError(
      "validation",
      "Local paths are disabled. Use content_base64, or set PZZ_LINK_MCP_ALLOW_LOCAL_PATHS=true.",
    );
  }
  if (input.content_base64) return decodeBase64(input.content_base64);
  let buffer: Buffer;
  try {
    buffer = readFileSync(input.path as string);
  } catch {
    throw new PzzLinkError("validation", `Could not read file: ${input.path}`);
  }
  if (buffer.byteLength > MAX_IMPORT_BYTES) {
    throw new PzzLinkError(
      "validation",
      `Import file is too large (max ${MAX_IMPORT_BYTES} bytes)`,
    );
  }
  return new Uint8Array(buffer);
}

export function importBookmarks(db: Database, config: AppConfig, input: ImportInput): ImportResult {
  const raw = readImportBytes(config, input);
  return withTransaction(db, () => {
    switch (input.format) {
      case "html":
        return importHtml(db, raw, input.source_name ?? "browser");
      case "pocket_zip":
        return importPocketZip(db, raw);
      case "json":
        return importJson(db, raw);
      default:
        throw new PzzLinkError("validation", "format must be html, pocket_zip or json");
    }
  });
}

type HtmlBookmark = { url: string; title: string; folderPath: string[]; tags: string[] };

function parseNetscapeBookmarks(html: string): { bookmarks: HtmlBookmark[]; skipped: number } {
  const bookmarks: HtmlBookmark[] = [];
  const frames: (string | null)[] = [];
  let pendingHeading: string | null = null;
  let skipped = 0;

  const tokenPattern =
    /<dl\b[^>]*>|<\/dl\s*>|<h3\b[^>]*>([\s\S]*?)<\/h3\s*>|<a\b([^>]*)>([\s\S]*?)<\/a\s*>/gi;
  for (const match of html.matchAll(tokenPattern)) {
    const token = match[0];
    if (/^<dl\b/i.test(token)) {
      frames.push(pendingHeading);
      pendingHeading = null;
      continue;
    }
    if (/^<\/dl\b/i.test(token)) {
      frames.pop();
      continue;
    }
    if (/^<h3\b/i.test(token)) {
      pendingHeading = stripHtmlText(match[1] ?? "");
      continue;
    }
    const attrs = parseAttributes(match[2] ?? "");
    const href = (attrs.get("href") ?? "").trim();
    if (!href || /^javascript:/i.test(href)) {
      skipped += 1;
      continue;
    }
    const tagsAttr = attrs.get("tags") ?? "";
    const tags = tagsAttr
      .split(",")
      .map((tag) => tag.trim())
      .filter((tag) => tag.length > 0);
    const folderPath = frames.filter((folder): folder is string => Boolean(folder));
    bookmarks.push({
      url: href,
      title: stripHtmlText(match[3] ?? ""),
      folderPath,
      tags,
    });
  }
  return { bookmarks, skipped };
}

function importHtml(db: Database, raw: Uint8Array, sourceName: string): ImportResult {
  if (sourceName !== "browser" && sourceName !== "Raindrop.io") {
    throw new PzzLinkError("validation", "Invalid import source");
  }
  const html = new TextDecoder("utf-8").decode(raw);
  const { bookmarks, skipped } = parseNetscapeBookmarks(html);
  if (bookmarks.length === 0) {
    throw new PzzLinkError("validation", "No bookmarks found in the uploaded file");
  }

  const defaultTagName = `Imported from ${sourceName}`;
  const tagDescription = `Tag imported from ${sourceName}`;
  const tagIdsByName = new Map<string, number>();
  const folderTags = new Map<string, number>();
  const defaultTagId = createTagFromSegments(db, [defaultTagName], tagDescription);
  tagIdsByName.set(defaultTagName, defaultTagId);
  let tagCount = 1;

  for (const bookmark of bookmarks) {
    const itemTagIds: number[] = [defaultTagId];
    if (bookmark.folderPath.length > 0) {
      const folderKey = JSON.stringify(bookmark.folderPath);
      let folderTagId = folderTags.get(folderKey);
      if (folderTagId === undefined) {
        folderTagId = createTagFromSegments(db, bookmark.folderPath, tagDescription);
        folderTags.set(folderKey, folderTagId);
        tagCount += 1;
      }
      itemTagIds.push(folderTagId);
    }
    for (const tagName of bookmark.tags) {
      let tagId = tagIdsByName.get(tagName);
      if (tagId === undefined) {
        tagId = createTagFromSegments(db, [tagName], tagDescription);
        tagIdsByName.set(tagName, tagId);
        tagCount += 1;
      }
      itemTagIds.push(tagId);
    }
    insertItem(
      db,
      {
        title: bookmark.title || bookmark.url,
        description: "",
        url: bookmark.url,
        comments: "",
        image: "",
        created_at: nowSql(),
      },
      itemTagIds,
    );
  }
  return { imported: bookmarks.length, skipped, tags: tagCount };
}

function importJson(db: Database, raw: Uint8Array): ImportResult {
  let document: unknown;
  try {
    document = JSON.parse(new TextDecoder("utf-8").decode(raw));
  } catch {
    throw new PzzLinkError("validation", "Invalid JSON import file");
  }
  if (typeof document !== "object" || document === null || Array.isArray(document)) {
    throw new PzzLinkError("validation", "JSON import must be an object");
  }
  const root = document as { tags?: unknown; bookmarks?: unknown };
  const tags = Array.isArray(root.tags) ? root.tags : [];
  const bookmarks = Array.isArray(root.bookmarks) ? root.bookmarks : [];

  let createdTags = 0;
  for (const entry of tags) {
    try {
      if (typeof entry !== "object" || entry === null) continue;
      const tag = entry as { path?: unknown; title?: unknown };
      const path = String(tag.path ?? tag.title ?? "");
      if (!path) continue;
      resolveTagForWrite(db, path, true);
      createdTags += 1;
    } catch (error) {
      if (!(error instanceof PzzLinkError)) throw error;
    }
  }

  let created = 0;
  let skipped = 0;
  for (const entry of bookmarks) {
    try {
      if (typeof entry !== "object" || entry === null)
        throw new PzzLinkError("validation", "bad entry");
      const bookmark = entry as Record<string, unknown>;
      const url = String(bookmark.url ?? "");
      if (!/^https?:\/\//i.test(url)) throw new PzzLinkError("validation", "bad url");
      const title = String(bookmark.title ?? bookmark.url ?? "");
      const rawTags = Array.isArray(bookmark.tags) ? (bookmark.tags as TagRef[]) : [];
      const tagIds = resolveTagsForWrite(db, rawTags, true);
      insertItem(
        db,
        {
          title,
          url,
          description: String(bookmark.description ?? ""),
          comments: String(bookmark.comments ?? ""),
          image: String(bookmark.image ?? ""),
          created_at: typeof bookmark.created_at === "string" ? bookmark.created_at : nowSql(),
        },
        tagIds,
      );
      created += 1;
    } catch (error) {
      if (!(error instanceof PzzLinkError)) throw error;
      skipped += 1;
    }
  }
  return { imported: created, skipped, tags: createdTags };
}

function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = "";
  let inQuotes = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index];
    if (inQuotes) {
      if (char === '"') {
        if (text[index + 1] === '"') {
          field += '"';
          index += 1;
        } else {
          inQuotes = false;
        }
      } else if (char !== undefined) {
        field += char;
      }
      continue;
    }
    if (char === '"' && field === "") {
      inQuotes = true;
    } else if (char === ",") {
      row.push(field);
      field = "";
    } else if (char === "\r" || char === "\n") {
      if (char === "\r" && text[index + 1] === "\n") index += 1;
      row.push(field);
      field = "";
      if (row.length > 1 || (row[0] ?? "") !== "") rows.push(row);
      row = [];
    } else if (char !== undefined) {
      field += char;
    }
  }
  if (field.length > 0 || row.length > 0) {
    row.push(field);
    rows.push(row);
  }
  return rows;
}

type PocketCollectionBookmark = {
  title: string;
  excerpt: string;
  notes: Record<string, string>;
  collections: string[];
};

function importPocketZip(db: Database, raw: Uint8Array): ImportResult {
  let unzipped: Record<string, Uint8Array>;
  let totalUnzipped = 0;
  try {
    unzipped = unzipSync(raw, {
      filter: (file) => {
        if (file.originalSize > MAX_IMPORT_BYTES) {
          throw new PzzLinkError("validation", "ZIP entry is too large");
        }
        totalUnzipped += file.originalSize;
        if (totalUnzipped > MAX_UNZIPPED_BYTES) {
          throw new PzzLinkError("validation", "ZIP archive expands beyond the size limit");
        }
        return true;
      },
    });
  } catch (error) {
    if (error instanceof PzzLinkError) throw error;
    throw new PzzLinkError("validation", "Invalid ZIP archive");
  }

  const csvNames = Object.keys(unzipped)
    .filter((name) => /^part_[^/]*\.csv$/.test(name))
    .sort();
  if (csvNames.length === 0) {
    throw new PzzLinkError("validation", "No CSV files found in the archive");
  }

  const collectionBookmarks = new Map<string, PocketCollectionBookmark>();
  const collectionTitles = new Set<string>();
  for (const name of Object.keys(unzipped)
    .filter((entry) => /^collections\/[^/]+\.json$/.test(entry))
    .sort()) {
    let data: unknown;
    try {
      data = JSON.parse(new TextDecoder("utf-8").decode(unzipped[name]));
    } catch {
      throw new PzzLinkError("validation", `Invalid collection data in file: ${name}`);
    }
    if (typeof data !== "object" || data === null) {
      throw new PzzLinkError("validation", `Invalid collection data in file: ${name}`);
    }
    const collection = data as { title?: unknown; items?: unknown };
    if (typeof collection.title !== "string" || !Array.isArray(collection.items)) {
      throw new PzzLinkError("validation", `Invalid collection data in file: ${name}`);
    }
    const collectionTitle = collection.title;
    collectionTitles.add(collectionTitle);
    for (const entry of collection.items) {
      if (typeof entry !== "object" || entry === null) {
        throw new PzzLinkError("validation", "Invalid item data in collection");
      }
      const item = entry as { url?: unknown; title?: unknown; excerpt?: unknown; note?: unknown };
      if (typeof item.url !== "string" || typeof item.title !== "string") {
        throw new PzzLinkError("validation", "Invalid item data in collection");
      }
      const current = collectionBookmarks.get(item.url) ?? {
        title: item.title,
        excerpt: String(item.excerpt ?? ""),
        notes: {},
        collections: [],
      };
      current.title = item.title;
      current.excerpt = String(item.excerpt ?? current.excerpt);
      current.notes[collectionTitle] = String(item.note ?? "");
      current.collections.push(collectionTitle);
      collectionBookmarks.set(item.url, current);
    }
  }

  type PocketRow = {
    title: string;
    url: string;
    timeAdded: number;
    tags: string[];
    status: string;
    excerpt: string;
    notes: string;
    collections: string[];
  };
  const rows: PocketRow[] = [];
  const topLevelTags = new Map<string, string>();
  const statuses = new Set<string>();

  for (const name of csvNames) {
    const text = new TextDecoder("utf-8").decode(unzipped[name]).replace(/^\uFEFF/, "");
    const parsed = parseCsv(text);
    const header = parsed[0];
    if (
      header?.length !== 5 ||
      header[0] !== "title" ||
      header[1] !== "url" ||
      header[2] !== "time_added" ||
      header[3] !== "tags" ||
      header[4] !== "status"
    ) {
      throw new PzzLinkError("validation", `Invalid CSV format in file: ${name}`);
    }
    for (const data of parsed.slice(1)) {
      if (data.length !== 5) {
        throw new PzzLinkError("validation", `Invalid CSV row format: ${name}`);
      }
      const [titleRaw = "", url = "", timeRaw = "", tagsRaw = "", status = ""] = data;
      const timeAdded = Number(timeRaw);
      if (!Number.isFinite(timeAdded)) {
        throw new PzzLinkError("validation", `Invalid CSV row format: ${name}`);
      }
      const tags = tagsRaw.split("|").filter((tag) => tag !== "");
      tags.push("Imported from Pocket");
      const collection = collectionBookmarks.get(url);
      const noteEntries = Object.entries(collection?.notes ?? {}).filter(([, note]) => note !== "");
      let notes = "";
      if (noteEntries.length === 1) {
        notes = noteEntries[0]?.[1] ?? "";
      } else if (noteEntries.length > 1) {
        notes = noteEntries
          .map(
            ([collectionTitle, note]) =>
              `Note from Pocket collection "${collectionTitle}":\n${note}`,
          )
          .join("\n\n");
      }
      let title = titleRaw;
      if (collection?.title && collection.title !== url) title = collection.title;
      rows.push({
        title,
        url,
        timeAdded,
        tags,
        status,
        excerpt: collection?.excerpt ?? "",
        notes,
        collections: collection?.collections ?? [],
      });
      for (const tag of tags) topLevelTags.set(tag, "Tag imported from Pocket");
      statuses.add(status);
    }
  }

  let tagCount = 0;
  const collectionTagIds = new Map<string, number>();
  if (collectionTitles.size > 0) {
    const parentId = getOrCreateChildTagId(db, 0, "Collections", "Pocket collections");
    tagCount += 1;
    for (const title of [...collectionTitles].sort()) {
      collectionTagIds.set(title, getOrCreateChildTagId(db, parentId, title, ""));
      tagCount += 1;
    }
  }
  const tagIds = new Map<string, number>();
  for (const [title, description] of topLevelTags) {
    tagIds.set(title, getOrCreateChildTagId(db, 0, title, description));
    tagCount += 1;
  }
  const statusParentId = getOrCreateChildTagId(
    db,
    0,
    "Status",
    "Pocket read status: unread or archive",
  );
  tagCount += 1;
  const statusTagIds = new Map<string, number>();
  for (const status of [...statuses].sort()) {
    statusTagIds.set(status, getOrCreateChildTagId(db, statusParentId, status, ""));
    tagCount += 1;
  }

  for (const row of rows) {
    const itemTags = new Set<number>();
    for (const title of row.tags) {
      const id = tagIds.get(title);
      if (id !== undefined) itemTags.add(id);
    }
    for (const collection of row.collections) {
      const id = collectionTagIds.get(collection);
      if (id !== undefined) itemTags.add(id);
    }
    const statusId = statusTagIds.get(row.status);
    if (statusId !== undefined) itemTags.add(statusId);
    insertItem(
      db,
      {
        title: row.title,
        url: row.url,
        description: row.excerpt,
        comments: row.notes,
        image: "",
        created_at: formatSql(new Date(row.timeAdded * 1000)),
      },
      [...itemTags],
    );
  }

  return { imported: rows.length, skipped: 0, tags: tagCount };
}

/** Re-export CompactItem for callers that render import previews. */
export type { CompactItem };
