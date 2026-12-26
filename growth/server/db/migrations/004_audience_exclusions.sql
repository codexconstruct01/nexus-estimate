-- Records removed by hand from a dynamic audience stay out even while they still match its filter.
CREATE TABLE audience_exclusions (
  audience_id TEXT NOT NULL REFERENCES audiences(id) ON DELETE CASCADE,
  entity_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  PRIMARY KEY (audience_id, entity_id)
);
