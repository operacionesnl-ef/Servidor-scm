'use strict';

/**
 * Flujos completos del servicio de Bitácora RP contra un Google Drive simulado en memoria:
 * la consulta nunca escribe, el guardado crea el mes faltante, la versión de Drive protege
 * contra sobrescrituras y los guardados simultáneos se serializan.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const Agency = require('../src/models/Agency');
const DocumentAgencyAssignment = require('../src/models/DocumentAgencyAssignment');
const googleDrive = require('../src/config/googleDrive');
const {
  getRpBitacoraMonth,
  saveRpBitacoraMonth,
} = require('../src/formatosGeneradores/bitacoras/rpBitacoraService');
const {
  CPR_CODES,
  addMonthSheet,
  findMonthSheet,
  loadWorkbook,
  readRpMonth,
  writeRpMonth,
  writeWorkbookBuffer,
} = require('../src/formatosGeneradores/bitacoras/rpWorkbookService');

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const templateDirectory = path.join(__dirname, '..', 'src', 'formatosGeneradores', 'bitacoras', 'templates');
const templatePath = path.join(
  templateDirectory,
  fs.readdirSync(templateDirectory).find((name) => /\.xlsx$/i.test(name) && /RP/.test(name) && /plantilla/i.test(name)),
);

function record(name, overrides = {}) {
  return {
    recordKey: `new-${name}`,
    sourceRow: null,
    wasteName: name,
    containerType: 'Tambor',
    quantityKg: 10,
    hazardCodes: Object.fromEntries(CPR_CODES.map((code) => [code, code === 'T'])),
    generationArea: 'Taller',
    entryDate: '2026-03-02',
    exitDate: '2026-03-20',
    nextManagementPhase: 'Transporte',
    serviceProviderName: 'TRISA',
    authorizationNumber: 'A-1',
    manifestNumber: '103981',
    ...overrides,
  };
}

/** Libro anual con los meses indicados ya creados y, opcionalmente, con registros. */
async function buildWorkbookBuffer(year, monthRecords = {}) {
  const workbook = await loadWorkbook(fs.readFileSync(templatePath));
  for (const [month, records] of Object.entries(monthRecords)) {
    const { sheet } = addMonthSheet(workbook, Number(month), year);
    writeRpMonth(sheet, { month: Number(month), year, records, responsibleTechnicalName: `Resp ${month}` });
  }
  return writeWorkbookBuffer(workbook);
}

async function streamToBuffer(stream) {
  const chunks = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
}

/** Drive mínimo: metadatos, descarga, actualización con versión incremental y registro de llamadas. */
function createMemoryDrive(files) {
  const calls = { update: 0, create: 0, downloads: 0 };
  const drive = {
    calls,
    files: {
      get: async ({ fileId, alt }) => {
        const file = files[fileId];
        if (!file) {
          const error = new Error('File not found');
          error.response = { status: 404 };
          throw error;
        }
        if (alt === 'media') {
          calls.downloads += 1;
          const { Readable } = require('node:stream');
          return { data: Readable.from([file.buffer]) };
        }
        return {
          data: {
            id: fileId,
            name: file.name,
            mimeType: file.mimeType || XLSX,
            version: String(file.version),
            modifiedTime: new Date(Date.UTC(2026, 0, 1, 0, 0, file.version)).toISOString(),
            parents: ['folder-1'],
            trashed: Boolean(file.trashed),
          },
        };
      },
      update: async ({ fileId, media }) => {
        calls.update += 1;
        const file = files[fileId];
        file.buffer = await streamToBuffer(media.body);
        file.version += 1;
        return {
          data: { id: fileId, name: file.name, mimeType: XLSX, version: String(file.version), parents: ['folder-1'] },
        };
      },
      create: async () => {
        calls.create += 1;
        throw new Error('create should not be called in these flows');
      },
      list: async () => ({ data: { files: [] } }),
    },
  };
  return drive;
}

function mockBackend(t, { workbooks, drive }) {
  const assignment = {
    documents: {
      rp: {
        annualWorkbooks: workbooks.map((item) => ({ status: 'available', parentFolderId: 'folder-1', ...item })),
      },
    },
  };
  const updates = [];
  t.mock.method(Agency, 'findById', () => ({ select: () => ({ lean: async () => ({ _id: 'agency-1', nombre: 'KIA' }) }) }));
  t.mock.method(DocumentAgencyAssignment, 'findOne', () => ({ lean: async () => assignment }));
  t.mock.method(DocumentAgencyAssignment, 'updateOne', async (...args) => { updates.push(args); });
  t.mock.method(googleDrive, 'createGoogleDriveClient', () => drive);
  return { updates };
}

test('reading a year without workbook is read-only and suggests values from the previous year', async (t) => {
  const files = {
    'rp-2025': { name: 'RP 2025.xlsx', version: 4, buffer: await buildWorkbookBuffer(2025, { 11: [record('Aceite usado', { containerType: 'Pipa' })] }) },
  };
  const drive = createMemoryDrive(files);
  const { updates } = mockBackend(t, { workbooks: [{ year: 2025, fileId: 'rp-2025' }], drive });

  const month = await getRpBitacoraMonth({ agencyId: 'agency-1', year: 2026, month: 1 });
  assert.equal(month.exists, false);
  assert.equal(month.workbookExists, false);
  assert.equal(month.drive, null);
  assert.deepEqual(month.records, []);
  assert.equal(month.months.length, 12);
  assert.equal(month.catalog.templates[0].wasteName, 'Aceite usado');
  assert.equal(month.catalog.templates[0].containerType, 'Pipa');
  assert.equal(drive.calls.update + drive.calls.create, 0);
  assert.equal(updates.length, 0);
});

test('reading a month that has no sheet yet does not write to Drive', async (t) => {
  const files = { 'rp-2026': { name: 'RP 2026.xlsx', version: 7, buffer: await buildWorkbookBuffer(2026, { 1: [record('Estopas')] }) } };
  const drive = createMemoryDrive(files);
  mockBackend(t, { workbooks: [{ year: 2026, fileId: 'rp-2026' }], drive });

  const month = await getRpBitacoraMonth({ agencyId: 'agency-1', year: 2026, month: 3 });
  assert.equal(month.exists, false);
  assert.equal(month.workbookExists, true);
  assert.equal(month.drive.version, '7');
  assert.equal(month.months[0].recordCount, 1);
  assert.equal(month.months[0].responsibleTechnicalName, 'Resp 1');
  assert.equal(month.months[2].exists, false);
  assert.deepEqual(month.manifests.map((item) => item.manifestNumber), ['103981']);
  assert.equal(drive.calls.update, 0);
  assert.equal(files['rp-2026'].version, 7);
});

test('saving a month without sheet creates it and writes the records in a single Drive update', async (t) => {
  const files = { 'rp-2026': { name: 'RP 2026.xlsx', version: 7, buffer: await buildWorkbookBuffer(2026, { 1: [record('Estopas')] }) } };
  const drive = createMemoryDrive(files);
  const { updates } = mockBackend(t, { workbooks: [{ year: 2026, fileId: 'rp-2026' }], drive });

  const result = await saveRpBitacoraMonth({
    agencyId: 'agency-1',
    year: 2026,
    month: 3,
    expectedDriveVersion: '7',
    responsibleTechnicalName: 'Ing. Marzo',
    records: [record('Aceite'), record('Anticongelante', { quantityKg: 5.5 })],
  });
  assert.equal(result.monthCreated, true);
  assert.equal(result.recordsSaved, 2);
  assert.equal(result.driveVersion, '8');
  assert.equal(drive.calls.update, 1);
  assert.equal(result.bitacora.exists, true);
  assert.equal(result.bitacora.months[2].recordCount, 2);
  assert.equal(result.bitacora.months[2].totalKg, 15.5);
  assert.ok(updates.some(([, change]) => change.$push?.history?.action === 'rp_bitacora_month_created'));

  const stored = await loadWorkbook(files['rp-2026'].buffer);
  const march = readRpMonth(stored, { year: 2026, month: 3 });
  assert.deepEqual(march.records.map((item) => item.wasteName), ['Aceite', 'Anticongelante']);
  assert.equal(march.responsibleTechnicalName, 'Ing. Marzo');
  assert.equal(readRpMonth(stored, { year: 2026, month: 1 }).records[0].wasteName, 'Estopas', 'other months stay intact');
  assert.deepEqual(
    stored.worksheets.map((sheet) => sheet.name).filter((name) => /enero|marzo/i.test(name)),
    ['Enero', 'Marzo'],
  );
});

test('a stale version is rejected with a conflict and Drive is not modified', async (t) => {
  const files = { 'rp-2026': { name: 'RP 2026.xlsx', version: 9, buffer: await buildWorkbookBuffer(2026, { 3: [record('Aceite')] }) } };
  const drive = createMemoryDrive(files);
  mockBackend(t, { workbooks: [{ year: 2026, fileId: 'rp-2026' }], drive });
  const before = files['rp-2026'].buffer;

  await assert.rejects(
    saveRpBitacoraMonth({
      agencyId: 'agency-1', year: 2026, month: 3, expectedDriveVersion: '8', records: [],
    }),
    (error) => error.code === 'DRIVE_VERSION_CONFLICT' && error.status === 409 && error.details.currentVersion === '9',
  );
  assert.equal(drive.calls.update, 0);
  assert.equal(files['rp-2026'].buffer, before);
});

test('two simultaneous saves from the same version: the first wins, the second gets a conflict', async (t) => {
  const files = { 'rp-2026': { name: 'RP 2026.xlsx', version: 3, buffer: await buildWorkbookBuffer(2026, { 3: [] }) } };
  const drive = createMemoryDrive(files);
  mockBackend(t, { workbooks: [{ year: 2026, fileId: 'rp-2026' }], drive });

  const [first, second] = await Promise.allSettled([
    saveRpBitacoraMonth({ agencyId: 'agency-1', year: 2026, month: 3, expectedDriveVersion: '3', records: [record('Usuario A')] }),
    saveRpBitacoraMonth({ agencyId: 'agency-1', year: 2026, month: 3, expectedDriveVersion: '3', records: [record('Usuario B')] }),
  ]);
  assert.equal(first.status, 'fulfilled');
  assert.equal(second.status, 'rejected');
  assert.equal(second.reason.code, 'DRIVE_VERSION_CONFLICT');
  assert.equal(drive.calls.update, 1);
  const stored = await loadWorkbook(files['rp-2026'].buffer);
  assert.equal(readRpMonth(stored, { year: 2026, month: 3 }).records[0].wasteName, 'Usuario A');
});

test('saves in sequence keep working with the version returned by each save', async (t) => {
  const files = { 'rp-2026': { name: 'RP 2026.xlsx', version: 1, buffer: await buildWorkbookBuffer(2026, {}) } };
  const drive = createMemoryDrive(files);
  mockBackend(t, { workbooks: [{ year: 2026, fileId: 'rp-2026' }], drive });

  let version = '1';
  for (let count = 1; count <= 3; count += 1) {
    const records = Array.from({ length: count * 6 }, (_, index) => record(`R${index}`));
    // eslint-disable-next-line no-await-in-loop
    const result = await saveRpBitacoraMonth({
      agencyId: 'agency-1', year: 2026, month: 4, expectedDriveVersion: version, records,
    });
    assert.equal(result.recordsSaved, count * 6);
    version = result.driveVersion;
  }
  assert.equal(version, '4');
  const stored = await loadWorkbook(files['rp-2026'].buffer);
  assert.equal(readRpMonth(stored, { year: 2026, month: 4 }).records.length, 18);
  assert.equal(findMonthSheet(stored, 4, 2026).name, 'Abril');
});

test('invalid records never reach Drive', async (t) => {
  const files = { 'rp-2026': { name: 'RP 2026.xlsx', version: 2, buffer: await buildWorkbookBuffer(2026, { 3: [] }) } };
  const drive = createMemoryDrive(files);
  mockBackend(t, { workbooks: [{ year: 2026, fileId: 'rp-2026' }], drive });
  await assert.rejects(
    saveRpBitacoraMonth({
      agencyId: 'agency-1', year: 2026, month: 3, expectedDriveVersion: '2', records: [record('Mal', { quantityKg: -3 })],
    }),
    { code: 'RP_VALIDATION_ERROR' },
  );
  await assert.rejects(
    saveRpBitacoraMonth({ agencyId: 'agency-1', year: 2026, month: 13, expectedDriveVersion: '2', records: [] }),
    { code: 'RP_VALIDATION_ERROR' },
  );
  await assert.rejects(
    saveRpBitacoraMonth({ agencyId: 'agency-1', year: 2026, month: 3, records: [] }),
    { code: 'RP_DRIVE_VERSION_REQUIRED' },
  );
  assert.equal(drive.calls.update, 0);
});

test('saving a year that has no workbook asks to create it first', async (t) => {
  const drive = createMemoryDrive({});
  mockBackend(t, { workbooks: [], drive });
  await assert.rejects(
    saveRpBitacoraMonth({ agencyId: 'agency-1', year: 2026, month: 3, expectedDriveVersion: '1', records: [] }),
    { code: 'RP_WORKBOOK_NOT_FOUND', status: 404 },
  );
});

test('a deleted registered workbook reads as a year without workbook instead of failing', async (t) => {
  const drive = createMemoryDrive({});
  mockBackend(t, { workbooks: [{ year: 2026, fileId: 'rp-gone' }], drive });
  const month = await getRpBitacoraMonth({ agencyId: 'agency-1', year: 2026, month: 5 });
  assert.equal(month.workbookExists, false);
  assert.equal(month.workbookMissing, true);
});

/**
 * Google Drive sube la versión después de procesar una subida sin cambiar modifiedTime: la
 * versión que devuelve files.update ya no es la actual. Un segundo guardado con esa versión
 * no debe tomarse como conflicto; una edición externa real (nuevo modifiedTime) sí.
 */
function createDriftingDrive(file) {
  let modifiedTime = '2026-12-21T15:00:00.000Z';
  const md5 = () => require('node:crypto').createHash('md5').update(file.buffer).digest('hex');
  return {
    bumpVersion(steps = 1) {
      file.version += steps; // ajuste interno de Drive: misma fecha y mismo contenido
    },
    externalEdit(buffer) {
      file.buffer = buffer;
      file.version += 1;
      modifiedTime = new Date(Date.parse(modifiedTime) + 60000).toISOString();
    },
    files: {
      get: async ({ alt }) => {
        if (alt === 'media') {
          const { Readable } = require('node:stream');
          return { data: Readable.from([file.buffer]) };
        }
        return {
          data: {
            id: 'rp-2026', name: file.name, mimeType: XLSX, version: String(file.version), modifiedTime, md5Checksum: md5(), parents: ['folder-1'],
          },
        };
      },
      update: async ({ media }) => {
        file.buffer = await streamToBuffer(media.body);
        file.version += 1;
        modifiedTime = new Date(Date.parse(modifiedTime) + 1000).toISOString();
        const returned = {
          id: 'rp-2026', name: file.name, mimeType: XLSX, version: String(file.version), modifiedTime, md5Checksum: md5(), parents: ['folder-1'],
        };
        file.version += 2; // procesamiento interno de Drive tras la subida
        return { data: returned };
      },
      list: async () => ({ data: { files: [] } }),
    },
  };
}

function mockBackendWithStoredRevision(t, drive, workbook) {
  const assignment = { documents: { rp: { annualWorkbooks: [workbook] } } };
  t.mock.method(Agency, 'findById', () => ({ select: () => ({ lean: async () => ({ _id: 'agency-1', nombre: 'KIA' }) }) }));
  t.mock.method(DocumentAgencyAssignment, 'findOne', () => ({ lean: async () => JSON.parse(JSON.stringify(assignment)) }));
  t.mock.method(DocumentAgencyAssignment, 'updateOne', async (_filter, update) => {
    for (const [key, value] of Object.entries(update?.$set || {})) {
      if (key.endsWith('.driveVersion')) workbook.driveVersion = value;
      if (key.endsWith('.driveModifiedTime')) workbook.driveModifiedTime = value instanceof Date ? value.toISOString() : value;
    }
  });
  t.mock.method(googleDrive, 'createGoogleDriveClient', () => drive);
}

test('consecutive saves survive Drive bumping the version after upload', async (t) => {
  const file = { name: 'RP 2026.xlsx', version: 7, buffer: await buildWorkbookBuffer(2026, { 3: [] }) };
  const drive = createDriftingDrive(file);
  const workbook = {
    year: 2026, fileId: 'rp-2026', fileName: 'RP 2026.xlsx', status: 'available', parentFolderId: 'folder-1', driveVersion: '7',
  };
  mockBackendWithStoredRevision(t, drive, workbook);

  const first = await saveRpBitacoraMonth({
    agencyId: 'agency-1', year: 2026, month: 3, userId: 'u1',
    expectedDriveVersion: '7', records: [record('Primero')], responsibleTechnicalName: null,
  });
  assert.equal(first.driveVersion, '8');
  assert.equal(file.version, 10, 'Drive ya va dos versiones adelante sin cambio de contenido');

  const second = await saveRpBitacoraMonth({
    agencyId: 'agency-1', year: 2026, month: 3, userId: 'u1',
    expectedDriveVersion: first.driveVersion, records: [record('Primero'), record('Segundo')], responsibleTechnicalName: null,
  });
  assert.equal(second.recordsSaved, 2);

  drive.externalEdit(await buildWorkbookBuffer(2026, { 3: [record('Externo')] }));
  await assert.rejects(
    saveRpBitacoraMonth({
      agencyId: 'agency-1', year: 2026, month: 3, userId: 'u1',
      expectedDriveVersion: second.driveVersion, records: [record('Pisaría')], responsibleTechnicalName: null,
    }),
    (error) => error.code === 'DRIVE_VERSION_CONFLICT',
  );
  const month = await getRpBitacoraMonth({ agencyId: 'agency-1', year: 2026, month: 3 });
  assert.deepEqual(month.records.map((item) => item.wasteName), ['Externo']);
});

test('a month read mid-drift saves thanks to the content checksum; real edits still conflict', async (t) => {
  const file = { name: 'RP 2026.xlsx', version: 7, buffer: await buildWorkbookBuffer(2026, { 3: [] }) };
  const drive = createDriftingDrive(file);
  const workbook = {
    year: 2026, fileId: 'rp-2026', fileName: 'RP 2026.xlsx', status: 'available', parentFolderId: 'folder-1', driveVersion: '7',
  };
  mockBackendWithStoredRevision(t, drive, workbook);

  // Se abre el mes cuando Drive va en una versión intermedia (ni la guardada ni la final).
  drive.bumpVersion(1);
  const opened = await getRpBitacoraMonth({ agencyId: 'agency-1', year: 2026, month: 3 });
  assert.equal(opened.drive.version, '8');
  assert.match(opened.drive.md5Checksum, /^[a-f0-9]{32}$/);
  drive.bumpVersion(2); // Drive sigue subiendo el número sin cambiar nada

  // Solo con la versión (comportamiento anterior) era un conflicto falso.
  await assert.rejects(
    saveRpBitacoraMonth({
      agencyId: 'agency-1', year: 2026, month: 3, userId: 'u1',
      expectedDriveVersion: opened.drive.version, records: [record('Uno')], responsibleTechnicalName: null,
    }),
    (error) => error.code === 'DRIVE_VERSION_CONFLICT',
  );
  const saved = await saveRpBitacoraMonth({
    agencyId: 'agency-1', year: 2026, month: 3, userId: 'u1',
    expectedDriveVersion: opened.drive.version,
    expectedDriveChecksum: opened.drive.md5Checksum,
    records: [record('Uno')],
    responsibleTechnicalName: null,
  });
  assert.equal(saved.recordsSaved, 1);
  assert.match(saved.bitacora.drive.md5Checksum, /^[a-f0-9]{32}$/);

  // Varios guardados seguidos con lo que devolvió el anterior, con saltos de versión entre medio.
  let current = saved.bitacora.drive;
  for (const name of ['Dos', 'Tres', 'Cuatro']) {
    drive.bumpVersion(3);
    const next = await saveRpBitacoraMonth({
      agencyId: 'agency-1', year: 2026, month: 3, userId: 'u1',
      expectedDriveVersion: current.version,
      expectedDriveChecksum: current.md5Checksum,
      records: [record('Uno'), record(name)],
      responsibleTechnicalName: null,
    });
    current = next.bitacora.drive;
  }

  // Un cambio real de contenido cambia el md5: se bloquea aunque se envíe el checksum anterior.
  drive.externalEdit(await buildWorkbookBuffer(2026, { 3: [record('Externo')] }));
  await assert.rejects(
    saveRpBitacoraMonth({
      agencyId: 'agency-1', year: 2026, month: 3, userId: 'u1',
      expectedDriveVersion: current.version,
      expectedDriveChecksum: current.md5Checksum,
      records: [record('Pisaría')],
      responsibleTechnicalName: null,
    }),
    (error) => error.code === 'DRIVE_VERSION_CONFLICT',
  );
});

/** Libro con marzo creado y el encabezado D8 (tipo de envase) alterado: ya no es la plantilla rp-v1. */
async function buildForeignLayoutBuffer() {
  const workbook = await loadWorkbook(await buildWorkbookBuffer(2026, { 3: [record('Aceite')] }));
  findMonthSheet(workbook, 3, 2026).getCell('D8').value = 'Presentación';
  return writeWorkbookBuffer(workbook);
}

function isForeignLayoutError(error) {
  assert.equal(error.code, 'RP_LAYOUT_INCOMPATIBLE');
  assert.equal(error.status, 422);
  assert.equal(error.message, 'El formato de esta bitácora no es el del sistema.');
  assert.equal(error.details.cell, 'D8');
  assert.match(error.details.technicalMessage, /D8 no coincide con el perfil rp-v1/);
  assert.equal(error.details.fileId, 'rp-2026');
  assert.equal(error.details.fileName, 'RP 2026.xlsx');
  assert.equal(error.details.parentFolderId, 'folder-1');
  return true;
}

test('a workbook with a foreign layout explains it and points to its Drive folder on read and save', async (t) => {
  const files = { 'rp-2026': { name: 'RP 2026.xlsx', version: 4, buffer: await buildForeignLayoutBuffer() } };
  const drive = createMemoryDrive(files);
  mockBackend(t, { workbooks: [{ year: 2026, fileId: 'rp-2026', fileName: 'RP 2026.xlsx' }], drive });

  await assert.rejects(getRpBitacoraMonth({ agencyId: 'agency-1', year: 2026, month: 3 }), isForeignLayoutError);
  await assert.rejects(
    saveRpBitacoraMonth({
      agencyId: 'agency-1', year: 2026, month: 3, expectedDriveVersion: '4', records: [record('Aceite')],
    }),
    isForeignLayoutError,
  );
  assert.equal(drive.calls.update, 0, 'an incompatible workbook is never rewritten');

  // Otro mes sin hoja del mismo libro se sigue abriendo e informa la carpeta del archivo.
  const april = await getRpBitacoraMonth({ agencyId: 'agency-1', year: 2026, month: 4 });
  assert.equal(april.exists, false);
  assert.equal(april.drive.parentFolderId, 'folder-1');
});

test('isSameContent requires a well-formed checksum identical to the current one', () => {
  const { isSameContent } = require('../src/formatosGeneradores/bitacoras/bitacoraDriveStore');
  const md5 = '0358d76995422b564853451212548d4c';
  assert.equal(isSameContent({ md5Checksum: md5 }, md5), true);
  assert.equal(isSameContent({ md5Checksum: md5 }, md5.toUpperCase()), true);
  assert.equal(isSameContent({ md5Checksum: md5 }, 'f'.repeat(32)), false);
  assert.equal(isSameContent({ md5Checksum: md5 }, ''), false);
  assert.equal(isSameContent({ md5Checksum: '' }, ''), false);
  assert.equal(isSameContent({}, md5), false);
  assert.equal(isSameContent({ md5Checksum: 'abc' }, 'abc'), false);
  assert.equal(isSameContent(null, md5), false);
});

test('isUnchangedSinceLastSave only forgives a version gap with the same modifiedTime', () => {
  const { isUnchangedSinceLastSave } = require('../src/formatosGeneradores/bitacoras/bitacoraDriveStore');
  const lastSave = { version: '8', modifiedTime: '2026-12-21T15:00:01.000Z' };
  assert.equal(isUnchangedSinceLastSave({ version: '10', modifiedTime: '2026-12-21T15:00:01.000Z' }, '8', lastSave), true);
  assert.equal(isUnchangedSinceLastSave({ version: '10', modifiedTime: '2026-12-21T15:00:01Z' }, '8', lastSave), true);
  assert.equal(isUnchangedSinceLastSave({ version: '11', modifiedTime: '2026-12-21T15:05:00.000Z' }, '8', lastSave), false);
  assert.equal(isUnchangedSinceLastSave({ version: '10', modifiedTime: '2026-12-21T15:00:01.000Z' }, '6', lastSave), false);
  assert.equal(isUnchangedSinceLastSave({ version: '10', modifiedTime: '2026-12-21T15:00:01.000Z' }, '8', null), false);
  assert.equal(isUnchangedSinceLastSave({ version: '10' }, '8', lastSave), false);
});
