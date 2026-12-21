'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const Agency = require('../src/models/Agency');
const DocumentAgencyAssignment = require('../src/models/DocumentAgencyAssignment');
const RmeAutoRun = require('../src/formatosGeneradores/models/RmeAutoRun');
const RmeAutoSettings = require('../src/formatosGeneradores/models/RmeAutoSettings');
const GenerationJob = require('../src/formatosGeneradores/models/GenerationJob');
const {
  cutoffFor,
  dueRun,
  nextRunInfo,
  runDueRmeAutoRuns,
  runRmeAutoNow,
} = require('../src/formatosGeneradores/bitacoras/rmeAutoScheduler');
const { firstWeekdayOfYear } = require('../src/formatosGeneradores/bitacoras/rmeSchedule');

const SETTINGS = {
  enabled: true, dayOfMonth: 15, time: '08:00', timeZone: 'America/Mexico_City', weekday: 2, startsOn: '',
};

test('first Tuesday of 2026 matches the Honda sample start', () => {
  assert.equal(firstWeekdayOfYear(2026, 2), '2026-01-06');
});

test('the cutoff is the configured day and falls back to the last day of short months', () => {
  assert.equal(cutoffFor(2026, 1, 15), '2026-01-15');
  assert.equal(cutoffFor(2026, 2, 31), '2026-02-28');
  assert.equal(cutoffFor(2028, 2, 30), '2028-02-29');
});

test('is only due from the configured day and time, in the local zone', () => {
  assert.equal(dueRun(SETTINGS, new Date('2027-01-15T07:59:00-06:00')), null);
  const run = dueRun(SETTINGS, new Date('2027-01-15T08:00:00-06:00'));
  assert.equal(run.cutoffDate, '2027-01-15');
  assert.equal(run.runKey, 'monthly:2027-01-15T08:00');
  assert.equal(dueRun(SETTINGS, new Date('2027-01-20T09:00:00-06:00')).cutoffDate, '2027-01-15');
  assert.equal(dueRun({ ...SETTINGS, enabled: false }, new Date('2027-01-20T09:00:00-06:00')), null);
  assert.equal(dueRun({ ...SETTINGS, startsOn: '2027-02-15' }, new Date('2027-01-20T09:00:00-06:00')), null);
  // 31-dic 23:00 en México ya es 1-ene en UTC, pero aún pertenece a diciembre.
  assert.equal(dueRun(SETTINGS, new Date('2026-12-31T23:00:00-06:00')).cutoffDate, '2026-12-15');
});

test('reports the next cutoff date', () => {
  assert.deepEqual(nextRunInfo(SETTINGS, new Date('2027-01-10T10:00:00-06:00'), false),
    { cutoffDate: '2027-01-15', time: '08:00', pending: false });
  assert.deepEqual(nextRunInfo(SETTINGS, new Date('2027-01-20T10:00:00-06:00'), true),
    { cutoffDate: '2027-02-15', time: '08:00', pending: false });
  assert.equal(nextRunInfo(SETTINGS, new Date('2027-01-20T10:00:00-06:00'), false).pending, true);
  assert.equal(nextRunInfo({ ...SETTINGS, enabled: false }, new Date(), false), null);
});

test('enqueues every active agency once for the whole period and records skipped ones', async (t) => {
  const agencies = [
    { _id: 'a1', nombre: 'Honda Norte' },
    { _id: 'a2', nombre: 'Sin carpeta' },
    { _id: 'a3', nombre: 'Deshabilitada' },
    { _id: 'a4', nombre: 'Ya tiene libro' },
  ];
  const assignments = [
    { agencyId: 'a1', folders: { excelBitacoras: { folderId: 'folder-1' } }, documents: {} },
    { agencyId: 'a3', documentModules: { rme: 'disable' }, folders: { excelBitacoras: { folderId: 'f3' } } },
    {
      agencyId: 'a4',
      folders: {},
      documents: { rme: { annualWorkbooks: [{ year: 2027, fileId: 'x', status: 'available' }] } },
    },
  ];
  const chain = (rows) => ({ select: () => ({ sort: () => ({ lean: async () => rows }), lean: async () => rows }) });
  t.mock.method(Agency, 'find', () => chain(agencies));
  t.mock.method(DocumentAgencyAssignment, 'find', () => chain(assignments));

  const claimed = new Set();
  t.mock.method(RmeAutoRun, 'create', async (doc) => {
    if (claimed.has(doc.runKey)) throw Object.assign(new Error('dup'), { code: 11000 });
    claimed.add(doc.runKey);
    return { ...doc, save: async function save() {} };
  });
  const rmeStoreModule = require('../src/formatosGeneradores/bitacoras/rmeBitacoraService');
  t.mock.method(rmeStoreModule.rmeStore, 'getAssignment', async (agencyId) => assignments.find((item) => item.agencyId === agencyId) || null);
  t.mock.method(GenerationJob, 'findOne', async () => null);
  const enqueued = [];
  t.mock.method(GenerationJob, 'findOneAndUpdate', async (filter, update) => {
    if (!filter.key) return null;
    enqueued.push({ key: filter.key, payload: update.$set.payload });
    return { _id: `job-${enqueued.length}`, revision: 2027, status: 'queued', events: [] };
  });

  const now = new Date('2027-01-15T08:00:05-06:00');
  const [run] = await runDueRmeAutoRuns({ settings: SETTINGS, now });
  assert.equal(run.status, 'completed');
  assert.deepEqual(run.totals, { agencies: 4, queued: 2, skipped: 2, errors: 0 });
  const first = enqueued.find((item) => item.key.includes('a1'));
  assert.equal(first.payload.fechaInicio, '2027-01-05');
  assert.equal(first.payload.fechaCorte, undefined);
  assert.equal(first.payload.throughMonth, 1);
  assert.equal(first.payload.folderId, 'folder-1');
  const existing = enqueued.find((item) => item.key.includes('a4'));
  assert.equal(existing.payload.fechaInicio, undefined);
  assert.equal(existing.payload.throughMonth, 1);

  assert.deepEqual(await runDueRmeAutoRuns({ settings: SETTINGS, now }), []);
  assert.equal(enqueued.length, 2);
});

test('changing the scheduled time claims a new run, and a manual run always starts', async (t) => {
  const claimed = new Set();
  t.mock.method(Agency, 'find', () => ({ select: () => ({ sort: () => ({ lean: async () => [] }) }) }));
  t.mock.method(DocumentAgencyAssignment, 'find', () => ({ select: () => ({ lean: async () => [] }) }));
  t.mock.method(RmeAutoRun, 'create', async (doc) => {
    if (claimed.has(doc.runKey)) throw Object.assign(new Error('dup'), { code: 11000 });
    claimed.add(doc.runKey);
    return { ...doc, save: async function save() {} };
  });
  const now = new Date('2027-01-15T10:50:00-06:00');
  assert.equal((await runDueRmeAutoRuns({ settings: { ...SETTINGS, time: '10:40' }, now })).length, 1);
  assert.equal((await runDueRmeAutoRuns({ settings: { ...SETTINGS, time: '10:40' }, now })).length, 0);
  assert.equal((await runDueRmeAutoRuns({ settings: { ...SETTINGS, time: '10:45' }, now })).length, 1);

  t.mock.method(RmeAutoSettings, 'findById', () => ({ lean: async () => SETTINGS }));
  const manual = await runRmeAutoNow({ now });
  assert.equal(manual.cutoffDate, '2027-01-15');
  assert.equal((await runRmeAutoNow({ cutoffDate: '2027-01-20', now: new Date(now.getTime() + 1000) })).cutoffDate, '2027-01-20');
  await assert.rejects(() => runRmeAutoNow({ cutoffDate: 'mañana', now }), /AAAA-MM-DD/);
});
