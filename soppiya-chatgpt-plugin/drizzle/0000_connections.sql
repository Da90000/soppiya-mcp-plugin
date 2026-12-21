CREATE TABLE IF NOT EXISTS store_links (
 subject TEXT PRIMARY KEY,
 revision TEXT NOT NULL,
 envelope TEXT NOT NULL,
 expires INTEGER NOT NULL
);
