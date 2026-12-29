-- 0002_indexes.sql — indexes for D1 query patterns.
--
-- items_tags' primary key covers item_id lookups. Tag deletion, tag filters,
-- tag pages and per-tag counts look up by tag_id; the composite index also
-- covers tag_id + item_id lookups used by the viewer's tag pages.
CREATE INDEX idx_items_tags_tag_item ON items_tags(tag_id, item_id);

-- Tag tree / parent lookups (viewer sidebar and tag pages).
CREATE INDEX idx_tags_parent ON tags(parent);

-- Refresh planner statistics after the schema change (supported by D1).
PRAGMA optimize;
