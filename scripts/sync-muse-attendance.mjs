import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { applicationDefault, initializeApp } from 'firebase-admin/app';
import { getFirestore, Timestamp } from 'firebase-admin/firestore';

const SOURCE = 'optical_attendance';
const BRANCHES = new Set(['win', 'pwint', 'yangon']);
const DATE = /^\d{4}-\d{2}-\d{2}$/;
const validDate = (date) => {
  if (!DATE.test(date)) return false;
  const value = new Date(date + 'T00:00:00Z');
  return Number.isFinite(value.getTime()) && value.toISOString().slice(0, 10) === date;
};
const validId = (id) => typeof id === 'string' && id.length > 0 && !id.includes('/') && id !== '.' && id !== '..';

export function toMusePunches(log, sourceId, staff, sourceProject, { allowUnverified = false } = {}) {
  if (!BRANCHES.has(log.branchId) || !validDate(log.dayKey) || !validId(staff.id)) return [];
  return [['clock_in', log.checkIn], ['clock_out', log.checkOut]].flatMap(([action, event]) => {
    if (!event || event.locationBypass) return [];
    const verified = typeof event.verifiedBy === 'string' && event.verifiedBy.startsWith('fn:');
    if (!verified && !(allowUnverified && event.verifiedBy === 'client-unverified')) return [];
    const millis = Date.parse(event.at);
    if (!Number.isFinite(millis)) throw new Error(`Invalid event time in ${sourceId}`);
    const isCheckIn = action === 'clock_in';
    const overtimeMinutes = isCheckIn ? 0 : Math.max(0, Number(log.minutes?.overtime) || 0);
    const lateMinutes = isCheckIn ? Math.max(0, Number(log.minutes?.late) || 0) : 0;
    const id = createHash('sha256').update(JSON.stringify([sourceProject, sourceId, action])).digest('hex');
    return [{
      id: `optical_${id}`,
      data: {
        staffId: staff.id,
        staffName: String(log.staffName || staff.name || ''),
        staffEmail: String(staff.email || ''),
        store: log.branchId,
        action,
        status: isCheckIn ? (lateMinutes > 0 ? 'late' : 'on_time') : (overtimeMinutes > 0 ? 'overtime' : 'clocked_out'),
        lateMinutes,
        overtimeMinutes,
        dateKey: log.dayKey,
        monthKey: log.dayKey.slice(0, 7),
        source: SOURCE,
        sourceLogId: sourceId,
        sourceProject,
        verifiedBy: event.verifiedBy,
        ...(event.capturedOffline === true ? { capturedOffline: true } : {}),
        createdAt: Timestamp.fromMillis(millis),
        clientAt: Timestamp.fromMillis(millis),
      },
    }];
  });
}

async function main() {
  const [sourceProject, destProject, from, to, mappingFile, ...flags] = process.argv.slice(2);
  const outboxPath = process.env.ATTENDANCE_OUTBOX_PATH;
  const retryOnly = flags.includes('--retry-local');
  if (from === '--local-status' && process.argv.length === 5 && sourceProject && destProject && outboxPath) {
    const { openAttendanceOutbox } = await import('./attendance-outbox.mjs');
    const local = openAttendanceOutbox(outboxPath, sourceProject, destProject);
    try {
      console.log(JSON.stringify(local.status()));
    } finally {
      local.close();
    }
    return;
  }
  if (from === '--check-access' && process.argv.length === 5 && sourceProject && destProject &&
      sourceProject !== destProject) {
    const results = await Promise.allSettled([
      [sourceProject, 'attendance'],
      [destProject, 'staff'],
      [destProject, 'attendance_logs'],
    ].map(async ([projectId, collection]) => {
      const db = getFirestore(initializeApp({ credential: applicationDefault(), projectId }, collection));
      try {
        await db.collection(collection).select().limit(1).get();
        console.log(JSON.stringify({ projectId, collection, readable: true }));
      } catch (error) {
        console.error(JSON.stringify({ projectId, collection, readable: false, code: error?.code ?? 'unknown' }));
        throw error;
      } finally {
        await db.terminate();
      }
    }));
    if (results.some(({ status }) => status === 'rejected')) process.exitCode = 1;
    return;
  }
  if (!sourceProject || !destProject || sourceProject === destProject || !validDate(from) ||
      !validDate(to) || from > to || !mappingFile || flags.some((flag) => !['--write', '--watch', '--include-unverified', '--retry-local'].includes(flag))) {
    throw new Error('Usage: node scripts/sync-muse-attendance.mjs SOURCE_PROJECT POS_PROJECT FROM_DATE TO_DATE STAFF_MAPPING.json [--write] [--watch] [--include-unverified] [--retry-local]');
  }
  const write = flags.includes('--write');
  const watch = flags.includes('--watch');
  if (watch && !write) throw new Error('Run a dry run first. --watch requires --write.');
  if (retryOnly && (!write || !outboxPath || watch)) {
    throw new Error('--retry-local requires --write and ATTENDANCE_OUTBOX_PATH and cannot be combined with --watch.');
  }
  const map = JSON.parse(await readFile(mappingFile, 'utf8'));
  if (!map || Array.isArray(map) || typeof map !== 'object' ||
      Object.keys(map).length === 0 ||
      !Object.entries(map).every(([fromId, toId]) => validId(fromId) && validId(toId)) ||
      new Set(Object.values(map)).size !== Object.keys(map).length) {
    throw new Error('Staff mapping must contain one-to-one Optical staff IDs and Muse POS staff IDs.');
  }
  const outbox = write && outboxPath
    ? (await import('./attendance-outbox.mjs')).openAttendanceOutbox(outboxPath, sourceProject, destProject)
    : null;
  const source = retryOnly ? null
    : getFirestore(initializeApp({ credential: applicationDefault(), projectId: sourceProject }, 'optical'));
  const target = getFirestore(initializeApp({ credential: applicationDefault(), projectId: destProject }, 'muse'));
  const staffById = new Map();
  let unmapped = 0;
  let eligible = 0;
  let excluded = 0;
  let written = 0;
  const logs = source?.collection('attendance').where('dayKey', '>=', from).where('dayKey', '<=', to);
  async function syncLog(id, log) {
    const posId = Object.hasOwn(map, log.staffId) ? map[log.staffId] : null;
    if (!posId) {
      unmapped++;
      return false;
    }
    if (!staffById.has(posId)) {
      const match = await target.collection('staff').doc(posId).get();
      if (!match.exists) throw new Error(`Mapped POS staff record does not exist: ${posId}`);
      staffById.set(posId, { ...match.data(), id: posId });
    }
    const punches = toMusePunches(log, id, staffById.get(posId), sourceProject, {
      allowUnverified: flags.includes('--include-unverified'),
    });
    eligible += punches.length;
    excluded += Number(Boolean(log.checkIn)) + Number(Boolean(log.checkOut)) - punches.length;
    if (!write || !punches.length) return true;
    written += await target.runTransaction(async (transaction) => {
      const refs = punches.map(({ id }) => target.collection('attendance_logs').doc(id));
      const existing = await transaction.getAll(...refs);
      let count = 0;
      for (const [index, current] of existing.entries()) {
        if (current.exists) continue;
        transaction.create(refs[index], punches[index].data);
        count++;
      }
      return count;
    });
    return true;
  }

  async function drain() {
    if (!outbox) return;
    for (const entry of outbox.pending()) {
      if (entry.log.dayKey < from || entry.log.dayKey > to) continue;
      if (await syncLog(entry.id, entry.log)) outbox.markSynced(entry.id, entry.revision);
    }
  }

  async function capture(snapshot) {
    const log = snapshot.data();
    if (outbox) {
      outbox.save(snapshot.id, log);
    } else {
      await syncLog(snapshot.id, log);
    }
  }
  const report = () => console.log(JSON.stringify({
    mode: watch ? 'watch' : retryOnly ? 'retry-local' : write ? 'write' : 'dry-run',
    eligible, written, excluded, unmapped, ...(outbox?.status() ?? {}),
  }));

  try {
    if (!watch) {
      let sourceError;
      if (!retryOnly) {
        try {
          for await (const snapshot of logs.stream()) await capture(snapshot);
        } catch (error) {
          sourceError = error;
        }
      }
      await drain();
      report();
      if (sourceError) throw sourceError;
      if (unmapped) process.exitCode = 1;
      return;
    }

    await new Promise((resolve, reject) => {
      let work = Promise.resolve();
      let running = true;
      let retry;
      const detach = () => {
        if (!running) return;
        running = false;
        clearInterval(retry);
        unsubscribe();
        process.off('SIGTERM', stop);
        process.off('SIGINT', stop);
      };
      const stop = () => {
        detach();
        work.then(resolve, reject);
      };
      const fail = (error) => {
        detach();
        // Wait for any saves already handed to the outbox before closing SQLite.
        work.then(() => reject(error), reject);
      };
      const flush = async () => {
        try {
          await drain();
        } catch (error) {
          if (!outbox) throw error;
          console.warn(JSON.stringify({ pending: outbox.status().pending, retryCode: error?.code ?? 'unknown' }));
        }
        report();
      };
      const enqueue = (task) => {
        work = work.then(task);
        work.catch(fail);
      };
      const unsubscribe = logs.onSnapshot((batch) => {
        const changes = batch.docChanges().filter(({ type }) => type !== 'removed');
        enqueue(async () => {
          for (const { doc } of changes) await capture(doc);
          await flush();
        });
      }, fail);
      if (outbox) retry = setInterval(() => enqueue(flush), 5 * 60 * 1000);
      process.on('SIGTERM', stop);
      process.on('SIGINT', stop);
    });
  } finally {
    outbox?.close();
    await Promise.all([source?.terminate(), target.terminate()]);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
