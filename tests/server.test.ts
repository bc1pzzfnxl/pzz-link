import { describe, expect, test } from "bun:test";
import { openDatabases } from "../src/server.ts";
import { createFixture } from "./helpers.ts";

describe("SQLite connection modes", () => {
  test("viewer-only mode opens no writer, leaves journal mode untouched and blocks writes", () => {
    const fixture = createFixture();
    try {
      const dbs = openDatabases({
        ...fixture.config,
        mcpPort: 0,
        uiPort: 8080,
        writeEnabled: true,
      });
      try {
        expect(dbs.writer).toBeNull();
        expect(
          (dbs.reader.query("PRAGMA query_only").get() as { query_only: number }).query_only,
        ).toBe(1);
        expect(
          (dbs.reader.query("PRAGMA journal_mode").get() as { journal_mode: string }).journal_mode,
        ).toBe("delete");
        expect(() => dbs.reader.exec("DELETE FROM items")).toThrow();
        expect(
          (dbs.reader.query("SELECT COUNT(*) AS count FROM items").get() as { count: number })
            .count,
        ).toBe(5);
      } finally {
        dbs.reader.close();
      }
    } finally {
      fixture.cleanup();
    }
  });

  test("private MCP disabled opens no writer even when writeEnabled is true", () => {
    const fixture = createFixture();
    try {
      const dbs = openDatabases({
        ...fixture.config,
        mcpEnabled: false,
        mcpPort: 8090,
        uiPort: 8080,
        writeEnabled: true,
      });
      try {
        expect(dbs.writer).toBeNull();
        expect(
          (dbs.reader.query("PRAGMA journal_mode").get() as { journal_mode: string }).journal_mode,
        ).toBe("delete");
      } finally {
        dbs.reader.close();
      }
    } finally {
      fixture.cleanup();
    }
  });

  test("public MCP only opens a readonly reader, never a writer", () => {
    const fixture = createFixture();
    try {
      const dbs = openDatabases({
        ...fixture.config,
        mcpEnabled: false,
        mcpPort: 0,
        mcpPublicEnabled: true,
        mcpPublicPort: 8091,
        uiPort: 0,
        writeEnabled: true,
      });
      try {
        expect(dbs.writer).toBeNull();
        expect(
          (dbs.reader.query("PRAGMA query_only").get() as { query_only: number }).query_only,
        ).toBe(1);
        expect(() =>
          dbs.reader.exec(
            "INSERT INTO tags (title, description, color, parent, pinned) VALUES ('x', '', 'gray', 0, 0)",
          ),
        ).toThrow();
      } finally {
        dbs.reader.close();
      }
    } finally {
      fixture.cleanup();
    }
  });

  test("MCP read-only mode uses the readonly reader and opens no writer", () => {
    const fixture = createFixture();
    try {
      const dbs = openDatabases({
        ...fixture.config,
        mcpPort: 8090,
        uiPort: 0,
        writeEnabled: false,
      });
      try {
        expect(dbs.writer).toBeNull();
        expect(
          (dbs.reader.query("PRAGMA query_only").get() as { query_only: number }).query_only,
        ).toBe(1);
        expect(() => dbs.reader.exec("UPDATE items SET title = 'x'")).toThrow();
      } finally {
        dbs.reader.close();
      }
    } finally {
      fixture.cleanup();
    }
  });

  test("MCP write mode opens a WAL writer and a readonly reader", () => {
    const fixture = createFixture();
    try {
      const dbs = openDatabases({
        ...fixture.config,
        mcpPort: 8090,
        uiPort: 8080,
        writeEnabled: true,
      });
      try {
        const writer = dbs.writer;
        expect(writer).not.toBeNull();
        if (!writer) throw new Error("Expected a writer connection");
        expect(
          (writer.query("PRAGMA journal_mode").get() as { journal_mode: string }).journal_mode,
        ).toBe("wal");
        expect(
          (dbs.reader.query("PRAGMA query_only").get() as { query_only: number }).query_only,
        ).toBe(1);
        expect(() => dbs.reader.exec("DELETE FROM items")).toThrow();
        dbs.writer?.exec(
          "INSERT INTO tags (title, description, color, parent, pinned) VALUES ('Probe', '', 'gray', 0, 0)",
        );
        expect(
          (
            dbs.reader.query("SELECT COUNT(*) AS count FROM tags WHERE title = 'Probe'").get() as {
              count: number;
            }
          ).count,
        ).toBe(1);
      } finally {
        dbs.reader.close();
        dbs.writer?.close();
      }
    } finally {
      fixture.cleanup();
    }
  });
});
