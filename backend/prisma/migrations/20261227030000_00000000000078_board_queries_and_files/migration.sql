BEGIN;

CREATE INDEX board_items_search_trgm ON board_items USING gin (search_text gin_trgm_ops);
CREATE INDEX board_items_active_position ON board_items (tenant_id, board_id, position, id)
  WHERE deleted_at IS NULL;

INSERT INTO board_views (tenant_id, board_id, name, is_default)
SELECT b.tenant_id, b.id, 'Vista general', true
FROM boards b
WHERE NOT EXISTS (SELECT 1 FROM board_views v WHERE v.tenant_id = b.tenant_id AND v.board_id = b.id);

CREATE UNIQUE INDEX board_columns_tenant_id_board_id_id_key ON board_columns (tenant_id, board_id, id);

CREATE TABLE board_files (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  tenant_id UUID NOT NULL,
  board_id UUID NOT NULL,
  item_id UUID NOT NULL,
  column_id UUID NOT NULL,
  name TEXT NOT NULL,
  mime TEXT NOT NULL,
  size INTEGER NOT NULL CHECK (size BETWEEN 1 AND 31457280),
  bytes BYTEA NOT NULL CHECK (octet_length(bytes) = size),
  detached_at TIMESTAMPTZ,
  created_at TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  FOREIGN KEY (tenant_id, board_id, item_id)
    REFERENCES board_items (tenant_id, board_id, id) ON DELETE CASCADE ON UPDATE CASCADE,
  FOREIGN KEY (tenant_id, board_id, column_id)
    REFERENCES board_columns (tenant_id, board_id, id) ON DELETE CASCADE ON UPDATE CASCADE
);

CREATE INDEX board_files_item_column ON board_files (tenant_id, board_id, item_id, column_id);
CREATE INDEX board_files_column ON board_files (tenant_id, board_id, column_id);
COMMIT;
