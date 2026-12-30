CREATE TABLE reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,
  room TEXT NOT NULL,
  reporter_id INTEGER NOT NULL,
  reporter_name TEXT NOT NULL,
  target_id INTEGER NOT NULL,
  target_name TEXT NOT NULL,
  reason TEXT NOT NULL,
  chat TEXT NOT NULL DEFAULT '[]',
  reviewed_at TEXT
);
CREATE INDEX reports_open ON reports (reviewed_at, created_at);
