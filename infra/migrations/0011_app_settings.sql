-- Settings the setup wizard saves from the browser. Values are encrypted by the
-- Worker before they are stored.
CREATE TABLE app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at INTEGER NOT NULL
);
