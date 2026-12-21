'use strict';

const assert = require('node:assert/strict');
const { Readable } = require('node:stream');
const test = require('node:test');
const Agency = require('../src/models/Agency');
const DocumentAgencyAssignment = require('../src/models/DocumentAgencyAssignment');
const googleDrive = require('../src/config/googleDrive');
const {
  generateRmeYear,
  getRmeAnnualFileName,
  getRmeBitacoraMonth,
  previewRmePlan,
} = require('../src/formatosGeneradores/bitacoras/rmeBitacoraService');
const { enqueueRmeGeneration } = require('../src/formatosGeneradores/bitacoras/rmeBitacoraWorker');
const GenerationJob = require('../src/formatosGeneradores/models/GenerationJob');

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const AGENCY = { _id: 'agency-1', nombre: 'HONDA Nuevo Laredo', razonSocial: 'Plaza Automotores, S.A. de C.V.' };

async function readStream(stream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(chunk);
  return Buffer.concat(chunks);
}

function createDriveMock(state) {
  return {
    files: {
      get: async ({ fileId, alt }) => {
        if (alt === 'media') return { data: Readable.from([state.buffer]) };
        if (fileId === 'rme-folder') {
          return { data: { id: fileId, mimeType: 'application/vnd.google-apps.folder', trashed: false } };
        }
        return {
          data: {
            id: fileId,
            name: state.name,
            mimeType: XLSX,
            version: String(state.version),
            parents: ['rme-folder'],
            modifiedTime: '2026-03-01T00:00:00.000Z',
            trashed: false,
          },
        };
      },
      list: async () => ({ data: { files: [] } }),
      create: async (request) => {
        state.buffer = await readStream(request.media.body);
        state.name = request.requestBody.name;
        state.version = 1;
        state.creates += 1;
        return {
          data: {
            id: 'rme-file',
            name: state.name,
            mimeType: XLSX,
            parents: request.requestBody.parents,
            version: '1',
          },
        };
      },
      update: async (request) => {
        state.buffer = await readStream(request.media.body);
        state.version += 1;
        state.updates += 1;
        return {
          data: {
            id: 'rme-file',
            name: state.name,
            mimeType: XLSX,
            parents: ['rme-folder'],
            version: String(state.version),
          },
        };
      },
    },
  };
}

function mockModels(t, assignment) {
  const updateCalls = [];
  t.mock.method(Agency, 'findById', () => ({ select: () => ({ lean: async () => AGENCY }) }));
  t.mock.method(DocumentAgencyAssignment, 'findOne', () => ({ lean: async () => assignment.current }));
  t.mock.method(DocumentAgencyAssignment, 'updateOne', async (...args) => { updateCalls.push(args); });
  return updateCalls;
}

test('names the annual file after the template convention', () => {
  assert.equal(
    getRmeAnnualFileName(2026, { nombre: 'HONDA / Nuevo: Laredo' }),
    'Bitacora de RME (Basura comun) 2026 - HONDA Nuevo Laredo.xlsx',
  );
});

test('previews the calendar without touching Drive', () => {
  const plan = previewRmePlan({ agencyId: 'agency-1', year: 2026, input: { fechaInicio: '2026-01-06' } });
  assert.equal(plan.weeks, 49);
  assert.deepEqual(plan.skipped.map((item) => item.date), ['2026-02-03', '2026-03-17', '2026-11-17']);
  assert.equal(plan.months.length, 12);
});

test('creates the annual workbook in Drive, then continues it month by month', async (t) => {
  const assignment = { current: null };
  const state = { buffer: null, name: '', version: 1, creates: 0, updates: 0 };
  const updateCalls = mockModels(t, assignment);
  t.mock.method(googleDrive, 'createGoogleDriveClient', () => createDriveMock(state));
  const steps = [];

  const created = await generateRmeYear({
    agencyId: 'agency-1',
    year: 2026,
    input: { fechaInicio: '2026-01-06', throughMonth: 2, folderId: 'rme-folder' },
    logStep: async (step) => steps.push(step),
  });
  assert.equal(created.status, 'created');
  assert.equal(created.file.fileId, 'rme-file');
  assert.deepEqual(created.createdMonths, [1, 2]);
  assert.equal(state.name, 'Bitacora de RME (Basura comun) 2026 - HONDA Nuevo Laredo.xlsx');
  assert.deepEqual(steps, ['resolving_folder', 'building_workbook', 'building_workbook', 'uploading']);
  assert.equal(created.status, 'created');
  const registration = updateCalls.find(([, update]) => update.$push?.['documents.rme.annualWorkbooks']);
  assert.ok(registration, 'registers the workbook under documents.rme');
  assert.equal(registration[1].$push['documents.rme.annualWorkbooks'].year, 2026);

  assignment.current = {
    documents: { rme: { annualWorkbooks: [{
      year: 2026, fileId: 'rme-file', fileName: state.name, parentFolderId: 'rme-folder', status: 'available',
    }] } },
  };
  const extended = await generateRmeYear({
    agencyId: 'agency-1', year: 2026, input: { throughMonth: 4 },
  });
  assert.equal(extended.status, 'extended');
  assert.deepEqual(extended.createdMonths, [3, 4]);
  assert.ok(extended.appendedRows > 0);
  assert.equal(state.updates, 1);
  assert.ok(updateCalls.some(([filter, update]) => (
    filter['documents.rme.annualWorkbooks.fileId'] === 'rme-file'
    && update.$set['documents.rme.annualWorkbooks.$.driveVersion'] === '2'
  )));

  const repeated = await generateRmeYear({
    agencyId: 'agency-1', year: 2026, input: { throughMonth: 4 },
  });
  assert.equal(repeated.status, 'unchanged');
  assert.equal(state.updates, 1, 'an unchanged workbook is not uploaded again');

  const april = await getRmeBitacoraMonth({ agencyId: 'agency-1', year: 2026, month: 4 });
  assert.equal(april.records.length, 4);
  assert.equal(april.drive.fileId, 'rme-file');
  assert.equal(april.totalKg, april.records.reduce((sum, record) => sum + record.quantityKg, 0));
  await assert.rejects(
    () => getRmeBitacoraMonth({ agencyId: 'agency-1', year: 2026, month: 9 }),
    (error) => error.status === 404 && error.code === 'RME_MONTH_NOT_FOUND',
  );
});

test('rejects an invalid year and falls back to the first Tuesday when no start date is given', async (t) => {
  const state = { buffer: null, name: '', version: 1, creates: 0, updates: 0 };
  mockModels(t, { current: null });
  t.mock.method(googleDrive, 'createGoogleDriveClient', () => createDriveMock(state));
  const result = await generateRmeYear({
    agencyId: 'agency-1', year: 2026, input: { folderId: 'rme-folder', fechaCorte: '2026-01-31' },
  });
  assert.equal(result.status, 'created');
  assert.equal(result.plan.months[0].firstDate, '2026-01-06');
  await assert.rejects(
    () => generateRmeYear({ agencyId: 'agency-1', year: 1999, input: {} }),
    (error) => error.status === 400,
  );
});

test('adopts the existing year workbook when the registered file no longer exists in Drive', async (t) => {
  const state = { buffer: null, name: '', version: 1, creates: 0, updates: 0 };
  const assignment = { current: null };
  const updateCalls = mockModels(t, assignment);
  const drive = createDriveMock(state);
  t.mock.method(googleDrive, 'createGoogleDriveClient', () => drive);
  await generateRmeYear({
    agencyId: 'agency-1', year: 2026, input: { fechaInicio: '2026-01-06', fechaCorte: '2026-01-20', folderId: 'rme-folder' },
  });
  const created = { name: state.name, buffer: state.buffer };

  // El registro apunta a un archivo borrado; en la carpeta hay otro libro con otro nombre.
  assignment.current = {
    documents: { rme: { annualWorkbooks: [{
      year: 2026, fileId: 'deleted-file', fileName: 'viejo.xlsx', parentFolderId: 'rme-folder', status: 'available',
    }] } },
  };
  const originalGet = drive.files.get;
  drive.files.get = async (request, options) => {
    if (request.fileId === 'deleted-file') throw Object.assign(new Error('not found'), { response: { status: 404 } });
    return originalGet(request, options);
  };
  state.name = 'Bitacora RME 2026 - HONDA Nuevo Laredo.xlsx';
  state.buffer = created.buffer;
  drive.files.list = async ({ q }) => ({
    data: { files: q.includes('name =') ? [] : [{
      id: 'rme-file', name: state.name, mimeType: XLSX, parents: ['rme-folder'], version: '1',
    }] },
  });

  const result = await generateRmeYear({
    agencyId: 'agency-1', year: 2026, input: { fechaCorte: '2026-02-28' },
  });
  assert.equal(result.status, 'extended');
  assert.equal(state.creates, 1, 'no second workbook is created');
  assert.ok(updateCalls.some(([, update]) => update.$push?.['documents.rme.annualWorkbooks']?.fileId === 'rme-file'));
});

test('queues a generation job with a sanitized payload and the agency as entity', async (t) => {
  mockModels(t, { current: null });
  let enqueued;
  t.mock.method(GenerationJob, 'findOne', async () => null);
  t.mock.method(GenerationJob, 'findOneAndUpdate', async (filter, update) => {
    // El worker también reclama trabajos con findOneAndUpdate; aquí solo interesa el alta.
    if (!filter.key) return null;
    enqueued = { filter, update };
    return { _id: 'job-1', revision: 2026, status: 'queued', step: 'queued', attempts: 0, events: [] };
  });
  const job = await enqueueRmeGeneration({
    agencyId: '64b000000000000000000001',
    year: 2026,
    input: { fechaInicio: '2026-01-06', throughMonth: 3, hackerField: 'x' },
    userId: null,
  });
  assert.equal(job.status, 'queued');
  assert.equal(enqueued.filter.key, 'RME:64b000000000000000000001:2026:1');
  assert.deepEqual(enqueued.update.$set.payload, { fechaInicio: '2026-01-06', throughMonth: 3 });
  await assert.rejects(
    () => enqueueRmeGeneration({ agencyId: '64b000000000000000000001', year: 2026, input: {} }),
    (error) => error.status === 400,
  );
});

test('generates only up to the cutoff date and continues from it the next month', async (t) => {
  const assignment = { current: null };
  const state = { buffer: null, name: '', version: 1, creates: 0, updates: 0 };
  mockModels(t, assignment);
  t.mock.method(googleDrive, 'createGoogleDriveClient', () => createDriveMock(state));

  // Corte 15-ene: semanas 6 y 13; las del 20 y 27 todavía no existen.
  const january = await generateRmeYear({
    agencyId: 'agency-1',
    year: 2026,
    input: { fechaInicio: '2026-01-06', fechaCorte: '2026-01-15', folderId: 'rme-folder' },
  });
  assert.equal(january.status, 'created');
  assert.equal(january.appendedRows, 2);
  assert.deepEqual(january.createdMonths, [1]);
  assert.equal(january.plan.months.at(-1).lastDate, '2026-01-13');

  assignment.current = {
    documents: { rme: { annualWorkbooks: [{
      year: 2026, fileId: 'rme-file', fileName: state.name, parentFolderId: 'rme-folder', status: 'available',
    }] } },
  };
  // Mismo corte otra vez: no hay nada nuevo.
  const repeated = await generateRmeYear({ agencyId: 'agency-1', year: 2026, input: { fechaCorte: '2026-01-15' } });
  assert.equal(repeated.status, 'unchanged');

  // Corte 15-feb: completa enero (20 y 27) y agrega febrero hasta el 10 (el 3 es lunes festivo).
  const february = await generateRmeYear({ agencyId: 'agency-1', year: 2026, input: { fechaCorte: '2026-02-15' } });
  assert.equal(february.status, 'extended');
  assert.deepEqual(february.updatedMonths, [1]);
  assert.deepEqual(february.createdMonths, [2]);
  assert.equal(february.appendedRows, 3);

  const janSheet = await getRmeBitacoraMonth({ agencyId: 'agency-1', year: 2026, month: 1 });
  assert.deepEqual(janSheet.records.map((record) => record.exitDate), [
    '2026-01-06', '2026-01-13', '2026-01-20', '2026-01-27',
  ]);
  const febSheet = await getRmeBitacoraMonth({ agencyId: 'agency-1', year: 2026, month: 2 });
  assert.deepEqual(febSheet.records.map((record) => record.exitDate), ['2026-02-10']);
});
