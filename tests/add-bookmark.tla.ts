/**
 * TLA-ts model of the check-then-act interleaving in addBookmark
 * (`src/domain/items.ts`): the duplicate check happens before the metadata
 * await, and the insert transaction currently does not re-check.
 *
 * Each action is one atomic step of the implementation:
 *   check(client)  -> loadCollection + findItemByUrl before await
 *   fetch(client)  -> await fetchMetadata
 *   insert(client) -> withTransaction insert
 *
 * `existing` counts rows stored for the shared URL (0..2). With two clients
 * and dedupe="error", `existing` must never exceed 1.
 */
type Client = "a" | "b";

let existing: 0 | 1 | 2 = 0;
const checked: { a: boolean; b: boolean } = { a: false, b: false };
const fetched: { a: boolean; b: boolean } = { a: false, b: false };
const finished: { a: boolean; b: boolean } = { a: false, b: false };

export const check = (client: Client) => {
  if (checked[client] || finished[client]) return;
  if (existing > 0) {
    // dedupe="error": reject before the metadata fetch.
    finished[client] = true;
    return;
  }
  checked[client] = true;
};

export const fetch = (client: Client) => {
  if (!checked[client] || fetched[client] || finished[client]) return;
  fetched[client] = true;
};

export const insert = (client: Client) => {
  if (!fetched[client] || finished[client]) return;
  // Fixed implementation: re-check dedupe inside the transaction.
  if (existing > 0) {
    finished[client] = true;
    return;
  }
  existing = (existing + 1) as 0 | 1 | 2;
  finished[client] = true;
};

export const oneRowForDuplicateUrl = () => existing <= 1;
