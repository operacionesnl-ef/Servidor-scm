'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const mongoose = require('mongoose');
const driveConfig = require('../src/config/googleDrive');
const DocumentAgencyAssignment = require('../src/models/DocumentAgencyAssignment');
const DocumentLocatorConfig = require('../src/models/DocumentLocatorConfig');
const {
  findMissingSupports,
  findMissingWorkbooks,
  isCompleteScan,
  markWorkbooksMissing,
  pruneMissingSupports,
  withoutSupports,
  withoutWorkbooks,
} = require('../src/services/documentSupportReconciler');

const file = (id, extra = {}) => ({ key: id, kind: 'file', name: `${id}.pdf`, metadata: { driveId: id }, ...extra });
const explorer = (items, summary = { truncated: false, errors: 0 }) => ({
  root: { id: 'root' }, items, summary, issues: [], error: undefined,
});
const assignmentWith = (periods) => ({
  agencyId: 'agency',
  documents: { rp: { annualWorkbooks: [{ year: 2026 }], supportCaptures: [{ fileId: 'gone' }], manifestsByPeriod: periods } },
});

test('only a complete scan can prove a support is gone', () => {
  assert.equal(isCompleteScan(explorer([file('a')])), true);
  assert.equal(isCompleteScan(explorer([file('a')], { truncated: true, errors: 0 })), false);
  assert.equal(isCompleteScan(explorer([file('a')], { truncated: false, errors: 2 })), false);
  assert.equal(isCompleteScan({ ...explorer([]), error: 'No se pudo leer' }), false);
  assert.equal(isCompleteScan({ ...explorer([]), root: null }), false);
  assert.equal(isCompleteScan({ ...explorer([]), summary: null }), false);
  assert.equal(isCompleteScan(null), false);
});

test('finds registered supports missing from the scan, by Drive id and not by name', () => {
  const assignment = assignmentWith([
    { period: '2026-10', files: [{ fileId: 'kept', fileName: 'A.pdf' }, { fileId: 'gone', fileName: 'B.pdf' }] },
    { period: '2026-11', files: [{ fileId: 'renamed', fileName: 'Viejo.pdf' }] },
  ]);
  const scan = explorer([file('kept'), file('renamed', { name: 'Nuevo nombre.pdf' }), { key: 'gone', kind: 'folder', metadata: { driveId: 'gone' } }]);
  assert.deepEqual(findMissingSupports(assignment, scan), [{ fileId: 'gone', period: '2026-10', fileName: 'B.pdf' }]);
  assert.deepEqual(findMissingSupports(assignment, explorer([], { truncated: true })), [], 'incomplete scans remove nothing');
  assert.deepEqual(findMissingSupports({ documents: {} }, scan), []);
  assert.deepEqual(findMissingSupports(null, scan), []);
});

test('withoutSupports drops the files and empty periods and keeps the rest untouched', () => {
  const assignment = assignmentWith([
    { period: '2026-10', folderId: 'f10', files: [{ fileId: 'kept' }, { fileId: 'gone' }] },
    { period: '2026-11', folderId: 'f11', files: [{ fileId: 'gone-too' }] },
  ]);
  const pruned = withoutSupports(assignment, ['gone', 'gone-too']);
  assert.deepEqual(pruned.documents.rp.manifestsByPeriod, [{ period: '2026-10', folderId: 'f10', files: [{ fileId: 'kept' }] }]);
  assert.deepEqual(pruned.documents.rp.annualWorkbooks, [{ year: 2026 }]);
  assert.deepEqual(pruned.documents.rp.supportCaptures, [{ fileId: 'gone' }], 'manual marks are kept');
  assert.equal(assignment.documents.rp.manifestsByPeriod[0].files.length, 2, 'the original is not mutated');
  assert.equal(withoutSupports(assignment, []), assignment);
});

test('pruneMissingSupports pulls the files, removes empty periods and records it in history', async () => {
  const calls = [];
  const Model = { updateOne: async (...args) => { calls.push(args); } };
  const now = new Date('2026-12-21T18:00:00Z');
  const count = await pruneMissingSupports(Model, 'agency', [
    { fileId: 'gone', fileName: 'B.pdf' }, { fileId: 'gone', fileName: 'B.pdf' },
  ], { actor: 'user-1', now });
  assert.equal(count, 1);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[0][0], { agencyId: 'agency' });
  assert.deepEqual(calls[0][1].$pull, { 'documents.rp.manifestsByPeriod.$[].files': { fileId: { $in: ['gone'] } } });
  assert.equal(calls[0][1].$push.history.$each[0].action, 'rp_supports_pruned');
  assert.equal(calls[0][1].$push.history.$each[0].actor, 'user-1');
  assert.deepEqual(calls[1][1], { $pull: { 'documents.rp.manifestsByPeriod': { files: { $size: 0 } } } });
  assert.equal(await pruneMissingSupports(Model, 'agency', []), 0);
  assert.equal(calls.length, 2, 'nothing to prune means no writes');
});

// El controlador toma createGoogleDriveClient al cargarse: se instala una sola vez un cliente que
// delega en el Drive simulado de cada prueba.
let currentDrive = null;
driveConfig.createGoogleDriveClient = () => currentDrive;

function mockExplorerBackend(t, { rootId, files, assignment, failFolder = false }) {
  const updates = [];
  const drive = {
    files: {
      async get({ fileId }) {
        return { data: { id: fileId, name: 'SOPORTE (REMISION)', mimeType: 'application/vnd.google-apps.folder' } };
      },
      async list({ q }) {
        const folderId = q.match(/^'([^']+)'/)[1];
        if (folderId !== rootId) return { data: { files: [] } };
        if (failFolder) throw new Error('Drive falló');
        return {
          data: {
            files: files.map((id) => ({ id, name: `${id}.pdf`, mimeType: 'application/pdf', size: '10', parents: [rootId] })),
          },
        };
      },
    },
  };
  currentDrive = drive;
  t.mock.method(DocumentAgencyAssignment, 'findOne', () => ({ populate() { return this; }, lean: async () => assignment }));
  t.mock.method(DocumentAgencyAssignment, 'updateOne', async (...args) => { updates.push(args); });
  t.mock.method(DocumentLocatorConfig, 'findOne', () => ({ lean: async () => ({ roots: { pdfSoporte: { folderId: rootId } } }) }));
  return { updates };
}

async function requestWorkspace(refresh = true) {
  const { getAgencyExplorerWorkspace } = require('../src/controllers/documentLocatorController');
  const response = {
    setHeader() {},
    json(body) { this.body = body; return this; },
    status(code) { this.statusCode = code; return this; },
  };
  await getAgencyExplorerWorkspace({
    params: { agencyId: new mongoose.Types.ObjectId().toString() },
    query: refresh ? { refresh: '1' } : {},
    user: { _id: 'user-1' },
  }, response, (error) => { throw error; });
  return response.body.data;
}

test('reloading from Drive stops listing a deleted support and removes it from Mongo', async (t) => {
  const rootId = `root-${new mongoose.Types.ObjectId()}`;
  const assignment = assignmentWith([
    { period: '2026-10', files: [{ fileId: 'pdf-kept', fileName: 'Folio 1.pdf' }, { fileId: 'pdf-deleted', fileName: 'Folio 2.pdf' }] },
  ]);
  const { updates } = mockExplorerBackend(t, { rootId, files: ['pdf-kept'], assignment });

  const data = await requestWorkspace();
  assert.deepEqual(
    data.assignment.documents.rp.manifestsByPeriod[0].files.map((item) => item.fileId),
    ['pdf-kept'],
  );
  assert.equal(updates.length, 2);
  assert.deepEqual(updates[0][1].$pull['documents.rp.manifestsByPeriod.$[].files'].fileId.$in, ['pdf-deleted']);
});

test('an incomplete Drive scan never removes detected supports', async (t) => {
  const rootId = `root-${new mongoose.Types.ObjectId()}`;
  const assignment = assignmentWith([{ period: '2026-10', files: [{ fileId: 'pdf-1' }] }]);
  const { updates } = mockExplorerBackend(t, { rootId, files: [], assignment, failFolder: true });

  const data = await requestWorkspace();
  assert.equal(data.explorer.summary.errors, 1);
  assert.deepEqual(data.assignment.documents.rp.manifestsByPeriod, [{ period: '2026-10', files: [{ fileId: 'pdf-1' }] }]);
  assert.equal(updates.length, 0);
});

const workbookAssignment = () => ({
  documents: {
    rp: { annualWorkbooks: [{ year: 2026, fileId: 'rp-ok', status: 'available' }], manifestsByPeriod: [] },
    rme: {
      annualWorkbooks: [
        { year: 2025, fileId: 'rme-ok', status: 'available' },
        { year: 2026, fileId: 'rme-trashed', fileName: 'RME 2026.xlsx', status: 'available' },
        { year: 2024, fileId: 'rme-deleted', fileName: 'RME 2024.xlsx' },
        { year: 2023, fileId: 'rme-forbidden' },
        { year: 2022, fileId: 'rme-old-missing', status: 'missing' },
      ],
    },
  },
});

function workbookDrive() {
  const asked = [];
  return {
    asked,
    files: {
      async get({ fileId }) {
        asked.push(fileId);
        if (fileId === 'rme-trashed') return { data: { id: fileId, trashed: true } };
        if (fileId === 'rme-deleted') throw Object.assign(new Error('File not found'), { response: { status: 404 } });
        if (fileId === 'rme-forbidden') throw Object.assign(new Error('Forbidden'), { response: { status: 403 } });
        return { data: { id: fileId, trashed: false } };
      },
    },
  };
}

test('finds annual workbooks in the trash or deleted, but not on permission or network errors', async () => {
  const drive = workbookDrive();
  const missing = await findMissingWorkbooks(drive, workbookAssignment());
  assert.deepEqual(missing, [
    { module: 'rme', fileId: 'rme-trashed', year: 2026, fileName: 'RME 2026.xlsx' },
    { module: 'rme', fileId: 'rme-deleted', year: 2024, fileName: 'RME 2024.xlsx' },
  ]);
  assert.ok(!drive.asked.includes('rme-old-missing'), 'workbooks already marked missing are not re-checked');
  assert.deepEqual(await findMissingWorkbooks(drive, { documents: {} }), []);
  assert.deepEqual(await findMissingWorkbooks(null, workbookAssignment()), []);
});

test('withoutWorkbooks hides missing workbooks (new and old) and keeps the rest', () => {
  const assignment = workbookAssignment();
  const visible = withoutWorkbooks(assignment, [{ module: 'rme', fileId: 'rme-trashed' }]);
  assert.deepEqual(visible.documents.rme.annualWorkbooks.map((item) => item.fileId), ['rme-ok', 'rme-deleted', 'rme-forbidden']);
  assert.deepEqual(visible.documents.rp.annualWorkbooks.map((item) => item.fileId), ['rp-ok']);
  assert.equal(assignment.documents.rme.annualWorkbooks.length, 5, 'the original is not mutated');
  const clean = { documents: { rp: { annualWorkbooks: [{ fileId: 'a', status: 'available' }] } } };
  assert.equal(withoutWorkbooks(clean, []), clean);
});

test('markWorkbooksMissing flags each module with array filters and leaves a history entry', async () => {
  const calls = [];
  const Model = { updateOne: async (...args) => { calls.push(args); } };
  const marked = await markWorkbooksMissing(Model, 'agency', [
    { module: 'rme', fileId: 'rme-trashed', fileName: 'RME 2026.xlsx' },
    { module: 'rp', fileId: 'rp-gone', fileName: 'RP 2025.xlsx' },
  ], { actor: 'user-1' });
  assert.equal(marked, 2);
  assert.equal(calls.length, 2);
  const rme = calls.find((call) => call[1].$set['documents.rme.annualWorkbooks.$[workbook].status']);
  assert.equal(rme[1].$set['documents.rme.annualWorkbooks.$[workbook].status'], 'missing');
  assert.deepEqual(rme[2], { arrayFilters: [{ 'workbook.fileId': { $in: ['rme-trashed'] } }] });
  assert.equal(rme[1].$push.history.$each[0].action, 'rme_bitacora_workbook_missing');
  assert.equal(await markWorkbooksMissing(Model, 'agency', []), 0);
});

test('reloading from Drive stops listing an annual workbook sent to the trash', async (t) => {
  const rootId = `root-${new mongoose.Types.ObjectId()}`;
  const assignment = workbookAssignment();
  const { updates } = mockExplorerBackend(t, { rootId, files: [], assignment });
  const base = currentDrive.files.get;
  const wbDrive = workbookDrive();
  currentDrive.files.get = (params) => (params.fields === 'id,trashed' ? wbDrive.files.get(params) : base(params));

  const data = await requestWorkspace();
  assert.deepEqual(
    data.assignment.documents.rme.annualWorkbooks.map((item) => item.fileId),
    ['rme-ok', 'rme-forbidden'],
  );
  const mark = updates.find((call) => call[1].$set);
  assert.deepEqual(mark[2].arrayFilters[0]['workbook.fileId'].$in, ['rme-trashed', 'rme-deleted']);
});
