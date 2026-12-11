import { closeSync, mkdirSync, openSync } from 'node:fs';
import { dirname } from 'node:path';
import { DatabaseSync } from 'node:sqlite';

export function openAttendanceOutbox(file, sourceProject, destinationProject) {
  mkdirSync(dirname(file), { recursive: true, mode: 0o700 });
  closeSync(openSync(file, 'a', 0o600));
  const db = new DatabaseSync(file);
  db.exec(`
    PRAGMA busy_timeout = 5000;
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = FULL;
    CREATE TABLE IF NOT EXISTS pending_attendance (
      source_project TEXT NOT NULL,
      destination_project TEXT NOT NULL,
      log_id TEXT NOT NULL,
      payload TEXT NOT NULL,
      revision INTEGER NOT NULL DEFAULT 1,
      synced_revision INTEGER NOT NULL DEFAULT 0,
      PRIMARY KEY (source_project, destination_project, log_id)
    )
  `);

  const save = db.prepare(`
    INSERT INTO pending_attendance (source_project, destination_project, log_id, payload)
    VALUES (?, ?, ?, ?)
    ON CONFLICT (source_project, destination_project, log_id) DO UPDATE
      SET payload = excluded.payload, revision = revision + 1
    WHERE pending_attendance.payload <> excluded.payload
  `);
  const pending = db.prepare(`
    SELECT log_id AS id, payload, revision FROM pending_attendance
    WHERE source_project = ? AND destination_project = ? AND synced_revision < revision
    ORDER BY log_id
  `);
  const mark = db.prepare(`
    UPDATE pending_attendance SET synced_revision = ?
    WHERE source_project = ? AND destination_project = ? AND log_id = ? AND revision = ?
  `);
  const status = db.prepare(`
    SELECT COUNT(*) AS saved, COALESCE(SUM(synced_revision < revision), 0) AS pending
    FROM pending_attendance WHERE source_project = ? AND destination_project = ?
  `);
  const list = db.prepare(`
    SELECT payload, synced_revision >= revision AS synced
    FROM pending_attendance
    WHERE source_project = ? AND destination_project = ?
      AND json_extract(payload, '$.dayKey') BETWEEN ? AND ?
    ORDER BY json_extract(payload, '$.dayKey') DESC, log_id
  `);
  const scope = [sourceProject, destinationProject];

  return {
    save(id, log) {
      const event = (value) => value && {
        at: value.at,
        verifiedBy: value.verifiedBy,
        capturedOffline: value.capturedOffline === true,
        locationBypass: Boolean(value.locationBypass),
      };
      save.run(...scope, id, JSON.stringify({
        staffId: log.staffId,
        staffName: log.staffName,
        branchId: log.branchId,
        dayKey: log.dayKey,
        checkIn: event(log.checkIn),
        checkOut: event(log.checkOut),
        minutes: { late: log.minutes?.late, overtime: log.minutes?.overtime },
      }));
    },
    *pending() {
      for (const row of pending.all(...scope)) {
        yield { id: row.id, log: JSON.parse(row.payload), revision: row.revision };
      }
    },
    markSynced(id, revision) {
      mark.run(revision, ...scope, id, revision);
    },
    status: () => status.get(...scope),
    list(from, to) {
      return list.all(...scope, from, to).map(({ payload, synced }) => ({
        ...JSON.parse(payload), processed: Boolean(synced),
      }));
    },
    close: () => db.close(),
  };
}
