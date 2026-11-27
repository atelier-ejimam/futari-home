CREATE TABLE households (
 id TEXT PRIMARY KEY CHECK(id = 'futari'),
 version INTEGER NOT NULL DEFAULT 0,
 plan_version INTEGER NOT NULL DEFAULT 0,
 write_token TEXT NOT NULL DEFAULT '',
 metadata TEXT NOT NULL CHECK(json_valid(metadata)),
 updated_at TEXT NOT NULL
);
INSERT INTO households(id,metadata,updated_at) VALUES('futari','{}',strftime('%Y-%m-%dT%H:%M:%fZ','now'));
CREATE TABLE records (
 household_id TEXT NOT NULL REFERENCES households(id),
 kind TEXT NOT NULL CHECK(kind IN ('members','templates','chores','shopping','products','checks','events','notices','activity')),
 id TEXT NOT NULL,
 status TEXT,
 local_date TEXT,
 member_id TEXT CHECK(member_id IN ('a','b') OR member_id IS NULL),
 version INTEGER NOT NULL DEFAULT 1,
 payload TEXT NOT NULL CHECK(json_valid(payload)),
 PRIMARY KEY(household_id,kind,id)
);
CREATE INDEX records_status_date ON records(household_id,kind,status,local_date);
CREATE INDEX records_member_date ON records(household_id,kind,member_id,local_date);
