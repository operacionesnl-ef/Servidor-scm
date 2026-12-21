'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  buildAgencyFolderMatches,
  getDriveRootManifest,
  getDriveFolderPathWithinRoot,
  normalizeAgencyName,
  scanDriveRoot,
} = require('../src/services/documentLocatorService');

test('normalizes accented names and legal entity punctuation before exact folder matching', () => {
  assert.equal(normalizeAgencyName('Razón Social S.A. de C.V.'), 'razon social sa de cv');

  const [match] = buildAgencyFolderMatches(
    [{ _id: 'agency-1', nombre: 'Agencia Norte', razonSocial: 'Razón Social S.A. de C.V.' }],
    {
      excelBitacoras: [{
        driveId: 'excel-agency',
        name: 'Agencia Norte',
        path: 'BITACORAS RP Y RME/Agencia Norte',
      }],
      pdfSoporte: [{
        driveId: 'pdf-agency',
        name: 'Razon Social SA de CV',
        path: 'SOPORTE (REMISION)/Razon Social SA de CV',
      }],
    },
  );

  assert.equal(match.excelBitacorasStatus, 'matched');
  assert.equal(match.pdfSoporteStatus, 'matched');
});

test('marks duplicate exact folder names as ambiguous instead of choosing one', () => {
  const [match] = buildAgencyFolderMatches(
    [{ _id: 'agency-1', nombre: 'Agencia Norte' }],
    {
      excelBitacoras: [
        { driveId: 'excel-a', name: 'Agencia Norte', path: 'Marca A/Agencia Norte' },
        { driveId: 'excel-b', name: 'Agencia Norte', path: 'Marca B/Agencia Norte' },
      ],
      pdfSoporte: [],
    },
  );

  assert.equal(match.excelBitacorasStatus, 'ambiguous');
  assert.equal(match.pdfSoporteStatus, 'missing');
});

test('scans a paginated Drive tree and reports relative paths and complete metadata', async () => {
  const requests = [];
  const drive = {
    files: {
      async get(options) {
        assert.equal(options.fileId, 'root');
        return {
          data: {
            id: 'root',
            name: 'BITACORAS RP Y RME',
            mimeType: 'application/vnd.google-apps.folder',
            modifiedTime: '2026-01-02T00:00:00Z',
          },
        };
      },
      async list(options) {
        requests.push(options);
        if (options.q.includes("'root'")) {
          if (!options.pageToken) {
            return {
              data: {
                nextPageToken: 'next',
                files: [
                  { id: 'agency-folder', name: 'Agencia Norte', mimeType: 'application/vnd.google-apps.folder', parents: ['root'] },
                  { id: 'workbook', name: 'Bitacora RP 2026.xlsx', mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', parents: ['root'], size: '120', modifiedTime: '2026-02-01T00:00:00Z' },
                ],
              },
            };
          }
          return {
            data: {
              files: [{ id: 'root-pdf', name: 'manual.pdf', mimeType: 'application/pdf', parents: ['root'] }],
            },
          };
        }
        return {
          data: {
            files: [{ id: 'nested-pdf', name: 'S_001.pdf', mimeType: 'application/pdf', parents: ['agency-folder'] }],
          },
        };
      },
    },
  };
  const entries = [];
  const progress = [];
  const counts = await scanDriveRoot(drive, {
    rootType: 'excelBitacoras',
    rootFolderId: 'root',
    onEntry: async (entry) => entries.push(entry),
    onProgress: async (value) => progress.push({ ...value }),
  });

  assert.equal(counts.folders, 2);
  assert.equal(counts.files, 3);
  assert.equal(counts.scannedItems, 5);
  assert.equal(counts.errors, 0);
  assert.equal(entries.find((entry) => entry.driveId === 'nested-pdf').path, 'BITACORAS RP Y RME/Agencia Norte/S_001.pdf');
  assert.deepEqual(
    entries.find((entry) => entry.driveId === 'nested-pdf').ancestorFolderIds,
    ['root', 'agency-folder'],
  );
  assert.equal(entries.find((entry) => entry.driveId === 'workbook').sizeBytes, 120);
  assert.equal(requests[0].supportsAllDrives, true);
  assert.equal(requests[0].includeItemsFromAllDrives, true);
  assert.equal(requests.some((request) => request.pageToken === 'next'), true);
  assert.equal(progress[progress.length - 1].scannedItems, 5);
});

test('builds a flat Drive manifest and reuses it until an explicit refresh', async () => {
  let driveRequests = 0;
  const createDrive = () => ({
    files: {
      async get({ fileId }) {
        driveRequests += 1;
        return {
          data: {
            id: fileId,
            name: 'SOPORTE (REMISION)',
            mimeType: 'application/vnd.google-apps.folder',
          },
        };
      },
      async list({ q }) {
        driveRequests += 1;
        if (q.includes("'manifest-root'")) {
          return {
            data: {
              files: [{
                id: 'manifest-year',
                name: '2026',
                mimeType: 'application/vnd.google-apps.folder',
                parents: ['manifest-root'],
              }],
            },
          };
        }
        return {
          data: {
            files: [{
              id: 'manifest-pdf',
              name: 'manifiesto.pdf',
              mimeType: 'application/pdf',
              size: '128',
              modifiedTime: '2026-10-12T12:00:00Z',
              webViewLink: 'https://drive.google.com/file/d/manifest-pdf/view',
              parents: ['manifest-year'],
            }],
          },
        };
      },
    },
  });

  const first = await getDriveRootManifest(createDrive(), 'manifest-root');
  const callsAfterFirstScan = driveRequests;
  const cached = await getDriveRootManifest(createDrive(), 'manifest-root');

  assert.equal(first, cached);
  assert.equal(driveRequests, callsAfterFirstScan);
  assert.deepEqual(first.root, {
    id: 'manifest-root',
    name: 'SOPORTE (REMISION)',
    path: 'SOPORTE (REMISION)/',
    updatedAt: null,
  });
  assert.deepEqual(first.items.map(({ kind, path, parentPath }) => ({ kind, path, parentPath })), [
    { kind: 'folder', path: 'SOPORTE (REMISION)/', parentPath: '' },
    { kind: 'folder', path: 'SOPORTE (REMISION)/2026/', parentPath: 'SOPORTE (REMISION)/' },
    { kind: 'file', path: 'SOPORTE (REMISION)/2026/manifiesto.pdf', parentPath: 'SOPORTE (REMISION)/2026/' },
  ]);
  assert.equal(first.items[1].hasChildren, true);
  assert.equal(first.items[2].size, 128);
  assert.equal(first.items[2].url, 'https://drive.google.com/file/d/manifest-pdf/view');

  const refreshed = await getDriveRootManifest(createDrive(), 'manifest-root', { forceRefresh: true });
  assert.notEqual(refreshed, first);
  assert.ok(driveRequests > callsAfterFirstScan);
});

test('validates manually assigned folders against their configured Drive root', async () => {
  const files = {
    root: { id: 'root', name: 'SOPORTE (REMISION)', mimeType: 'application/vnd.google-apps.folder', parents: [] },
    year: { id: 'year', name: '2026', mimeType: 'application/vnd.google-apps.folder', parents: ['root'] },
    agency: { id: 'agency', name: 'Agencia Norte', mimeType: 'application/vnd.google-apps.folder', parents: ['year'] },
    outside: { id: 'outside', name: 'Otra carpeta', mimeType: 'application/vnd.google-apps.folder', parents: ['different-root'] },
    'different-root': { id: 'different-root', name: 'Otra raíz', mimeType: 'application/vnd.google-apps.folder', parents: [] },
  };
  const drive = {
    files: {
      async get({ fileId }) {
        return { data: files[fileId] };
      },
    },
  };

  assert.deepEqual(await getDriveFolderPathWithinRoot(drive, 'agency', 'root'), {
    folderId: 'agency',
    folderName: 'Agencia Norte',
    path: 'SOPORTE (REMISION)/2026/Agencia Norte',
  });
  assert.equal(await getDriveFolderPathWithinRoot(drive, 'outside', 'root'), null);
  assert.equal(await getDriveFolderPathWithinRoot(drive, 'root', 'root'), null);
});
