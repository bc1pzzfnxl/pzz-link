import { Database } from "bun:sqlite";
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { planR2Import } from "../scripts/plan-r2-import.ts";
import { imageObjectKey } from "../src/images.ts";
import { PNG_BYTES } from "./helpers.ts";

function md5(value: string): string {
  return createHash("md5").update(value).digest("hex");
}

describe("R2 import planner", () => {
  test("maps cached Faved files to private R2 keys and reports gaps", async () => {
    const dir = mkdtempSync(join(tmpdir(), "pzz-link-r2-plan-"));
    try {
      const dbPath = join(dir, "faved.db");
      const imageDir = join(dir, "img");
      const db = new Database(dbPath);
      db.exec(`
        CREATE TABLE items (
          id INTEGER PRIMARY KEY,
          title TEXT NOT NULL,
          description TEXT NOT NULL,
          url TEXT NOT NULL,
          comments TEXT NOT NULL,
          image TEXT NOT NULL,
          created_at TEXT,
          updated_at TEXT
        );
      `);
      const insert = db.query(
        "INSERT INTO items (id, title, description, url, comments, image) VALUES (?, ?, '', ?, '', ?)",
      );
      insert.run(101, "a", "https://a.example/", "https://example.com/a.png");
      insert.run(102, "no image", "https://b.example/", "");
      insert.run(103, "missing file", "https://c.example/", "https://example.com/b.png");
      insert.run(104, "svg", "https://d.example/", "https://example.com/c.svg");
      db.close();

      mkdirSync(join(imageDir, "101"), { recursive: true });
      writeFileSync(join(imageDir, "101", `${md5("https://example.com/a.png")}.png`), PNG_BYTES);
      mkdirSync(join(imageDir, "104"), { recursive: true });
      writeFileSync(
        join(imageDir, "104", `${md5("https://example.com/c.svg")}.png`),
        '<svg xmlns="http://www.w3.org/2000/svg"></svg>',
      );

      const plan = await planR2Import({ dbPath, imageDir, maxBytes: 1024 });
      expect(plan.entries.length).toBe(1);
      expect(plan.entries[0]?.key).toBe(await imageObjectKey(101, "https://example.com/a.png"));
      expect(plan.entries[0]?.contentType).toBe("image/png");
      expect(plan.entries[0]?.size).toBe(PNG_BYTES.byteLength);
      expect(plan.missing).toEqual([103]);
      expect(plan.unsupported).toEqual([104]);
      expect(plan.oversized).toEqual([]);
      expect(plan.totalBytes).toBe(PNG_BYTES.byteLength);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
