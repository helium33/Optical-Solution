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
        staffName: String(staff.name || log.staffName || ''),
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
      !validDate(to) || from > to || !mappingFile || flags.some((flag) => !['--write', '--watch', '--include-unverified'].includes(flag))) {
    throw new Error('Usage: node scripts/sync-muse-attendance.mjs SOURCE_PROJECT POS_PROJECT FROM_DATE TO_DATE STAFF_MAPPING.json [--write] [--watch] [--include-unverified]');
  }
  const write = flags.includes('--write');
  const watch = flags.includes('--watch');
  if (watch && !write) throw new Error('Run a dry run first. --watch requires --write.');
  const map = JSON.parse(await readFile(mappingFile, 'utf8'));
  if (!map || Array.isArray(map) || typeof map !== 'object' ||
      Object.keys(map).length === 0 ||
      !Object.entries(map).every(([fromId, toId]) => validId(fromId) && validId(toId)) ||
      new Set(Object.values(map)).size !== Object.keys(map).length) {
    throw new Error('Staff mapping must contain one-to-one Optical staff IDs and Muse POS staff IDs.');
  }
  const source = getFirestore(initializeApp({ credential: applicationDefault(), projectId: sourceProject }, 'optical'));
  const target = getFirestore(initializeApp({ credential: applicationDefault(), projectId: destProject }, 'muse'));
  const staffById = new Map();
  let unmapped = 0;
  let eligible = 0;
  let excluded = 0;
  let written = 0;
  const logs = source.collection('attendance').where('dayKey', '>=', from).where('dayKey', '<=', to);
  async function syncLog(snapshot) {
    const log = snapshot.data();
    const posId = Object.hasOwn(map, log.staffId) ? map[log.staffId] : null;
    if (!posId) {
      unmapped++;
      return;
    }
    if (!staffById.has(posId)) {
      const match = await target.collection('staff').doc(posId).get();
      if (!match.exists) throw new Error(`Mapped POS staff record does not exist: ${posId}`);
      staffById.set(posId, { ...match.data(), id: posId });
    }
    const punches = toMusePunches(log, snapshot.id, staffById.get(posId), sourceProject, {
      allowUnverified: flags.includes('--include-unverified'),
    });
    eligible += punches.length;
    excluded += Number(Boolean(log.checkIn)) + Number(Boolean(log.checkOut)) - punches.length;
    if (!write || !punches.length) return;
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
  }
  const report = () => console.log(JSON.stringify({
    mode: watch ? 'watch' : write ? 'write' : 'dry-run',
    eligible, written, excluded, unmapped,
  }));
  if (!watch) {
    for await (const snapshot of logs.stream()) await syncLog(snapshot);
    report();
    if (unmapped) process.exitCode = 1;
    return;
  }

  await new Promise((resolve, reject) => {
    let work = Promise.resolve();
    let running = true;
    const detach = () => {
      if (!running) return;
      running = false;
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
      reject(error);
    };
    const unsubscribe = logs.onSnapshot((batch) => {
      const changes = batch.docChanges().filter(({ type }) => type !== 'removed');
      work = work.then(async () => {
        for (const { doc } of changes) await syncLog(doc);
        report();
      });
      work.catch(fail);
    }, fail);
    process.on('SIGTERM', stop);
    process.on('SIGINT', stop);
  });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
