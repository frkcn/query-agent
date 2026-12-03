-- Server-side chat search: trigram index on titles (ILIKE) next to the existing tsvector GIN
-- index on message text. pg_trgm is a trusted extension, so the database owner can create it.
CREATE EXTENSION IF NOT EXISTS pg_trgm;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS conversations_title_trgm_idx ON conversations USING gin (title gin_trgm_ops);
