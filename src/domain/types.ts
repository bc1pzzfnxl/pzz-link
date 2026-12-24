/** Row shapes mirroring the Faved SQLite schema. */
export type TagRow = {
  id: number;
  title: string;
  description: string;
  color: string;
  parent: number;
  pinned: number;
  created_at: string | null;
  updated_at: string | null;
};

export type ItemRow = {
  id: number;
  title: string;
  description: string;
  url: string;
  comments: string;
  image: string;
  created_at: string | null;
  updated_at: string | null;
};

/** A bookmark with the numeric ids of its tags. */
export type ItemRecord = ItemRow & { tags: number[] };

/** An immutable read snapshot of the collection. */
export type Collection = {
  items: ItemRecord[];
  tags: Map<number, TagRow>;
  /** tag id -> full path (`Dev/Databases`). */
  paths: Map<number, string>;
  /** parent id (0 for roots) -> child ids sorted by title. */
  children: Map<number, number[]>;
};

/** Compact bookmark shape returned by list/search tools and imports. */
export type CompactItem = {
  id: number;
  title: string;
  url: string;
  description: string;
  created_at: string | null;
  updated_at: string | null;
  tag_ids: number[];
  tag_paths: string[];
};

export type FullItem = CompactItem & {
  comments: string;
  image: string;
};

export type TagRef = string | number;

/** Result of a paginated query. */
export type Page<T> = {
  items: T[];
  total: number;
  limit: number;
  offset: number;
  has_more: boolean;
};
