/**
 * Tear model test for the MCP/domain database layer.
 *
 * Runs a real in-memory SQLite database through the same bookmark write
 * function the MCP tool `add_bookmark` calls. Two concurrent `add` actions can
 * land in one round; because metadata fetching is an `await` boundary, the
 * same URL may be checked before either transaction inserts it. The invariant
 * is simple: with dedupe="error", two concurrent adds of one URL must leave at
 * most one row in `items`.
 */
import { Database } from "bun:sqlite";
import { assert, type Choice, choice, host, test } from "@anomaly/tear/mbt";
import { loadConfig } from "../src/config.ts";
import { PzzLinkError } from "../src/domain/errors.ts";
import { addBookmark } from "../src/domain/items.ts";

type Act = { op: "add"; title: string };
type App = { db: Database };
type Snap = { items: { id: number; title: string; url: string }[] };
interface State {
  added: number;
}

const RACE_URL = "http://127.0.0.1:9/tear-race";
const config = loadConfig({});

const bookmarks = host<App, Act, unknown, Snap>({
  open: () => {
    const db = new Database(":memory:");
    db.exec(`
      CREATE TABLE items (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        description TEXT NOT NULL,
        url TEXT NOT NULL,
        comments TEXT NOT NULL,
        image TEXT NOT NULL,
        created_at TEXT DEFAULT(NULL),
        updated_at TEXT DEFAULT(NULL)
      );
      CREATE TABLE tags (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        description TEXT NOT NULL,
        color TEXT NOT NULL,
        parent INTEGER NOT NULL DEFAULT(0),
        pinned INTEGER NOT NULL DEFAULT(0),
        created_at TEXT DEFAULT(NULL),
        updated_at TEXT DEFAULT(NULL)
      );
      CREATE TABLE items_tags (
        item_id INTEGER NOT NULL,
        tag_id INTEGER NOT NULL,
        PRIMARY KEY(item_id, tag_id)
      );
    `);
    db.exec("PRAGMA foreign_keys = ON;");
    return { db };
  },
  act: async (app, action) => {
    // Mirror the MCP guarded wrapper: domain errors become normal replies, so
    // only DB invariants fail the test. addBookmark catches the SSRF rejection
    // from fetchMetadata (loopback URL) after awaiting it, then opens its
    // insert transaction. The await is the interleaving point that lets a
    // second concurrent call pass the same pre-insert dedupe check.
    try {
      const data = await addBookmark(app.db, config, {
        url: RACE_URL,
        title: action.title,
        fetch_metadata: true,
        dedupe: "error",
        create_missing_tags: false,
      });
      return { ok: true, data };
    } catch (error) {
      if (error instanceof PzzLinkError) return error.asDict();
      throw error;
    }
  },
  observe: (app): Snap => ({
    items: app.db.query("SELECT id, title, url FROM items ORDER BY id").all() as Snap["items"],
  }),
  close: (app) => app.db.close(),
});

export default test<Act, State, { bookmarks: typeof bookmarks }>({
  id: "mcp-db-add-bookmark-dedupe-race",
  description:
    "Concurrent add_bookmark calls for one URL with dedupe=error must not persist duplicate rows",
  maxSteps: 4,
  concurrency: 2,
  hosts: { bookmarks },
  state: () => ({ added: 0 }),
  choices(w): Choice<Act>[] {
    return [
      choice<Act>({ op: "add", title: `A${w.state.added}` }),
      choice<Act>({ op: "add", title: `B${w.state.added}` }),
    ];
  },
  act(w, action) {
    w.state.added += 1;
    w.hosts.bookmarks.send(action);
  },
  check(w) {
    const rows = w.snapshots.bookmarks.items;
    const sameUrl = rows.filter((row) => row.url === RACE_URL);
    // Named assertion: Tear reports this as assert:at-most-one-row-for-same-url.
    assert(
      sameUrl.length <= 1,
      "at-most-one-row-for-same-url",
      `${sameUrl.length} rows persisted for ${RACE_URL}: ${JSON.stringify(sameUrl)}`,
    );
  },
});
