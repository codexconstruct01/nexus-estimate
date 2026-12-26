import { DatabaseSync } from 'node:sqlite';
import fs from 'node:fs';
import path from 'node:path';

export const DATA_DIR = path.resolve(process.cwd(), 'data');
export const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

export const db = new DatabaseSync(path.join(DATA_DIR, 'nexus.db'));
db.exec('PRAGMA journal_mode = WAL; PRAGMA foreign_keys = ON;');

db.exec(`
CREATE TABLE IF NOT EXISTS projects (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  client TEXT DEFAULT '',
  location TEXT DEFAULT '',
  bid_due TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'bidding',
  notes TEXT DEFAULT '',
  overhead_pct REAL NOT NULL DEFAULT 10,
  profit_pct REAL NOT NULL DEFAULT 8,
  contingency_pct REAL NOT NULL DEFAULT 3,
  bond_pct REAL NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS drawings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  filename TEXT NOT NULL,
  stored_name TEXT NOT NULL,
  mime TEXT NOT NULL,
  uploaded_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS scales (
  drawing_id INTEGER NOT NULL REFERENCES drawings(id) ON DELETE CASCADE,
  page INTEGER NOT NULL,
  ft_per_unit REAL NOT NULL,
  label TEXT DEFAULT '',
  PRIMARY KEY (drawing_id, page)
);
CREATE TABLE IF NOT EXISTS conditions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  trade TEXT NOT NULL DEFAULT 'General',
  kind TEXT NOT NULL CHECK (kind IN ('area','linear','count')),
  color TEXT NOT NULL DEFAULT '#2563eb',
  height_ft REAL DEFAULT 0,
  waste_pct REAL NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS measurements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  drawing_id INTEGER NOT NULL REFERENCES drawings(id) ON DELETE CASCADE,
  page INTEGER NOT NULL,
  condition_id INTEGER NOT NULL REFERENCES conditions(id) ON DELETE CASCADE,
  points TEXT NOT NULL,
  value REAL NOT NULL,
  deduct INTEGER NOT NULL DEFAULT 0,
  author TEXT DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS estimate_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  division TEXT NOT NULL DEFAULT '01',
  description TEXT NOT NULL DEFAULT '',
  condition_id INTEGER REFERENCES conditions(id) ON DELETE SET NULL,
  qty REAL NOT NULL DEFAULT 0,
  unit TEXT NOT NULL DEFAULT 'EA',
  material_rate REAL NOT NULL DEFAULT 0,
  labor_rate REAL NOT NULL DEFAULT 0,
  equipment_rate REAL NOT NULL DEFAULT 0,
  sub_amount REAL NOT NULL DEFAULT 0,
  markup_pct REAL NOT NULL DEFAULT 0,
  price_source TEXT DEFAULT 'manual',
  sort INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS pricing_items (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  division TEXT NOT NULL,
  description TEXT NOT NULL,
  unit TEXT NOT NULL,
  material_rate REAL NOT NULL DEFAULT 0,
  labor_rate REAL NOT NULL DEFAULT 0,
  region TEXT NOT NULL DEFAULT 'Default',
  source TEXT NOT NULL DEFAULT 'history',
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS subs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  company TEXT NOT NULL,
  trade TEXT NOT NULL,
  contact TEXT DEFAULT '',
  email TEXT DEFAULT '',
  phone TEXT DEFAULT '',
  city TEXT DEFAULT '',
  state TEXT DEFAULT '',
  license_no TEXT DEFAULT '',
  rating INTEGER NOT NULL DEFAULT 3,
  notes TEXT DEFAULT ''
);
CREATE TABLE IF NOT EXISTS invitations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  sub_id INTEGER NOT NULL REFERENCES subs(id) ON DELETE CASCADE,
  trade TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'draft',
  followups INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (project_id, sub_id, trade)
);
CREATE TABLE IF NOT EXISTS bids (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  sub_id INTEGER NOT NULL REFERENCES subs(id) ON DELETE CASCADE,
  trade TEXT NOT NULL,
  items TEXT NOT NULL DEFAULT '[]',
  exclusions TEXT DEFAULT '',
  awarded INTEGER NOT NULL DEFAULT 0,
  received_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS proposals (
  project_id INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
  intro TEXT DEFAULT '',
  inclusions TEXT DEFAULT '',
  exclusions TEXT DEFAULT '',
  alternates TEXT NOT NULL DEFAULT '[]',
  valid_days INTEGER NOT NULL DEFAULT 30
);
`);

db.exec(`
CREATE TABLE IF NOT EXISTS tags (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  color TEXT NOT NULL DEFAULT '#64748b',
  sort INTEGER NOT NULL DEFAULT 0
);
`);

/** Adds columns introduced after the first release to existing databases. */
function addColumn(table: string, column: string, ddl: string) {
  const cols = db.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[];
  if (!cols.some((c) => c.name === column)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
}
// Cutouts (holes) inside an area mark, and a repeat multiplier for typical units / floors.
addColumn('measurements', 'holes', "TEXT NOT NULL DEFAULT '[]'");
addColumn('measurements', 'multiplier', 'REAL NOT NULL DEFAULT 1');
// Deleted marks go to a trash and can always be restored.
addColumn('measurements', 'deleted_at', 'TEXT');
addColumn('measurements', 'deleted_by', "TEXT NOT NULL DEFAULT ''");
// Tag (floor / area / phase), a name, notes and space (room) per mark; perimeter of area marks in LF.
addColumn('measurements', 'tag_id', 'INTEGER REFERENCES tags(id) ON DELETE SET NULL');
addColumn('measurements', 'name', "TEXT NOT NULL DEFAULT ''");
addColumn('measurements', 'notes', "TEXT NOT NULL DEFAULT ''");
addColumn('measurements', 'space', "TEXT NOT NULL DEFAULT ''");
// QC review state of a mark ('' = not reviewed, checked, question, fix) and who set it when.
addColumn('measurements', 'status', "TEXT NOT NULL DEFAULT ''");
addColumn('measurements', 'status_by', "TEXT NOT NULL DEFAULT ''");
addColumn('measurements', 'status_at', "TEXT NOT NULL DEFAULT ''");
// Values of the project's custom fields on this mark: { [fieldId]: value }.
addColumn('measurements', 'fields', "TEXT NOT NULL DEFAULT '{}'");
addColumn('measurements', 'perimeter', 'REAL NOT NULL DEFAULT 0');
addColumn('drawings', 'page_count', 'INTEGER NOT NULL DEFAULT 0');
// Subject → label tree and per-label quantity settings.
addColumn('conditions', 'subject', "TEXT NOT NULL DEFAULT ''");
addColumn('conditions', 'marker', "TEXT NOT NULL DEFAULT 'circle'");
addColumn('conditions', 'marker_size', 'REAL NOT NULL DEFAULT 1');
addColumn('conditions', 'depth_in', 'REAL NOT NULL DEFAULT 0');
addColumn('conditions', 'pitch_rise', 'REAL NOT NULL DEFAULT 0');
addColumn('conditions', 'measure_by', "TEXT NOT NULL DEFAULT ''");
addColumn('conditions', 'material_rate', 'REAL NOT NULL DEFAULT 0');
addColumn('conditions', 'labor_rate', 'REAL NOT NULL DEFAULT 0');
addColumn('conditions', 'freight_rate', 'REAL NOT NULL DEFAULT 0');
addColumn('conditions', 'notes', "TEXT NOT NULL DEFAULT ''");
addColumn('conditions', 'include_export', 'INTEGER NOT NULL DEFAULT 1');
addColumn('conditions', 'sort', 'INTEGER NOT NULL DEFAULT 0');
// Line look per label: width in screen px, solid / dashed / dotted, area fill opacity.
addColumn('conditions', 'line_width', 'REAL NOT NULL DEFAULT 3');
addColumn('conditions', 'line_style', "TEXT NOT NULL DEFAULT 'solid'");
addColumn('conditions', 'fill_opacity', 'REAL NOT NULL DEFAULT 0.3');
// A locked label's marks cannot be drawn, moved, reshaped or deleted (finished / checked takeoff).
addColumn('conditions', 'locked', 'INTEGER NOT NULL DEFAULT 0');
// marker_size is a multiplier (1 = normal); early builds stored pixel sizes.
db.exec('UPDATE conditions SET marker_size = 1 WHERE marker_size > 4 OR marker_size <= 0');
// Optional separate vertical scale (sheets plotted with unequal X / Y scales).
addColumn('scales', 'ft_per_unit_y', 'REAL');

db.exec(`
CREATE TABLE IF NOT EXISTS annotations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  drawing_id INTEGER NOT NULL REFERENCES drawings(id) ON DELETE CASCADE,
  page INTEGER NOT NULL,
  kind TEXT NOT NULL,
  points TEXT NOT NULL,
  text TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT '#dc2626',
  style TEXT NOT NULL DEFAULT '{}',
  author TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  deleted_at TEXT,
  deleted_by TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS viewports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  drawing_id INTEGER NOT NULL REFERENCES drawings(id) ON DELETE CASCADE,
  page INTEGER NOT NULL,
  rect TEXT NOT NULL,
  ft_per_unit REAL NOT NULL,
  ft_per_unit_y REAL,
  label TEXT NOT NULL DEFAULT ''
);
CREATE TABLE IF NOT EXISTS page_names (
  drawing_id INTEGER NOT NULL REFERENCES drawings(id) ON DELETE CASCADE,
  page INTEGER NOT NULL,
  sheet_number TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL DEFAULT '',
  flag TEXT NOT NULL DEFAULT '',
  bookmarked INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (drawing_id, page)
);
CREATE TABLE IF NOT EXISTS activity (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  drawing_id INTEGER,
  page INTEGER,
  action TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  payload TEXT NOT NULL DEFAULT '{}',
  author TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  undone INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS mark_fields (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  type TEXT NOT NULL DEFAULT 'text',
  options TEXT NOT NULL DEFAULT '{}',
  sort INTEGER NOT NULL DEFAULT 0
);
CREATE TABLE IF NOT EXISTS spaces (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  drawing_id INTEGER NOT NULL REFERENCES drawings(id) ON DELETE CASCADE,
  page INTEGER NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT '#6366f1',
  points TEXT NOT NULL,
  author TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  deleted_at TEXT,
  deleted_by TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_spaces_page ON spaces (drawing_id, page);
CREATE INDEX IF NOT EXISTS idx_measurements_page ON measurements (drawing_id, page);
CREATE INDEX IF NOT EXISTS idx_annotations_page ON annotations (drawing_id, page);
CREATE INDEX IF NOT EXISTS idx_activity_project ON activity (project_id, id);
`);

// Early builds limited annotation kinds with a CHECK constraint; the API validates kinds now (clouds, arrows, boxes, ellipses…).
{
  const t = db.prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'annotations'").get() as { sql: string } | undefined;
  if (t && /CHECK\s*\(\s*kind\s+IN/i.test(t.sql)) {
    const cols = 'id, project_id, drawing_id, page, kind, points, text, color, style, author, created_at, deleted_at, deleted_by';
    db.exec('PRAGMA foreign_keys = OFF');
    try {
      db.exec(`BEGIN;
CREATE TABLE annotations_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
  drawing_id INTEGER NOT NULL REFERENCES drawings(id) ON DELETE CASCADE,
  page INTEGER NOT NULL,
  kind TEXT NOT NULL,
  points TEXT NOT NULL,
  text TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT '#dc2626',
  style TEXT NOT NULL DEFAULT '{}',
  author TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  deleted_at TEXT,
  deleted_by TEXT NOT NULL DEFAULT ''
);
INSERT INTO annotations_new (${cols}) SELECT ${cols} FROM annotations;
DROP TABLE annotations;
ALTER TABLE annotations_new RENAME TO annotations;
CREATE INDEX IF NOT EXISTS idx_annotations_page ON annotations (drawing_id, page);
COMMIT;`);
    } catch (e) { db.exec('ROLLBACK'); throw e; } finally { db.exec('PRAGMA foreign_keys = ON'); }
  }
}


export function all<T = Record<string, unknown>>(sql: string, ...params: unknown[]): T[] {
  return db.prepare(sql).all(...(params as never[])) as T[];
}
export function get<T = Record<string, unknown>>(sql: string, ...params: unknown[]): T | undefined {
  return db.prepare(sql).get(...(params as never[])) as T | undefined;
}
export function run(sql: string, ...params: unknown[]) {
  return db.prepare(sql).run(...(params as never[]));
}
