'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const DocumentAgencyAssignment = require('../src/models/DocumentAgencyAssignment');
const { persistAgencyDocuments } = require('../src/services/documentSearchWorker');

test('persists new RP files idempotently while preserving other years and periods', async () => {
  const originalFind = DocumentAgencyAssignment.find;
  const originalFindOneAndUpdate = DocumentAgencyAssignment.findOneAndUpdate;
  const updates = [];
  DocumentAgencyAssignment.find = () => ({
    lean: async () => [{
      agencyId: 'agency-1',
      documents: {
        rp: {
          annualWorkbooks: [{
            year: 2025,
            fileId: 'old-workbook',
            fileName: 'Bitacora 2025.xlsx',
          }],
          manifestsByPeriod: [{
            period: '2025-12',
            folderId: 'old-period-folder',
            files: [{
              fileId: 'old-pdf',
              fileName: 'Soporte anterior.pdf',
            }],
          }],
        },
      },
    }],
  });
  DocumentAgencyAssignment.findOneAndUpdate = async (...args) => {
    updates.push(args);
  };

  try {
    const result = await persistAgencyDocuments(
      { _id: 'run-1', owner: 'developer-1', mode: 'execute' },
      [
        {
          status: 'matched',
          agencyId: 'agency-1',
          agencyName: 'Agencia Norte',
          fileType: 'excelBitacoras',
          driveId: 'new-workbook',
          name: 'Bitacora 2026.xlsx',
          path: 'BITACORAS RP Y RME/Agencia Norte/Bitacora 2026.xlsx',
          parentFolderId: 'agency-folder',
          year: 2026,
          mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          driveModifiedTime: '2026-12-10T10:00:00.000Z',
        },
        {
          status: 'matched',
          agencyId: 'agency-1',
          agencyName: 'Agencia Norte',
          fileType: 'pdfSoporte',
          driveId: 'new-pdf',
          name: 'Soporte 88472 6-10-26.pdf',
          path: 'SOPORTE (REMISION)/Razon Social/Octubre 2026/Soporte 88472 6-10-26.pdf',
          parentFolderId: 'month-folder',
          period: '2026-10',
          folio: '88472',
          date: '2026-10-06',
          mimeType: 'application/pdf',
          sizeBytes: 1200,
          driveModifiedTime: '2026-12-10T10:00:00.000Z',
        },
      ],
    );

    assert.deepEqual(result, { updated: 1, errors: 0 });
    const update = updates[0][1].$set;
    assert.deepEqual(update['documents.rp.annualWorkbooks'].map((workbook) => workbook.fileId), [
      'old-workbook',
      'new-workbook',
    ]);
    assert.equal(
      update['documents.rp.manifestsByPeriod'].find((period) => period.period === '2025-12').files[0].fileId,
      'old-pdf',
    );
    assert.equal(
      update['documents.rp.manifestsByPeriod'].find((period) => period.period === '2026-10').files[0].fileId,
      'new-pdf',
    );
    assert.equal(update['documents.rp.lastEngineRunId'], 'run-1');
  } finally {
    DocumentAgencyAssignment.find = originalFind;
    DocumentAgencyAssignment.findOneAndUpdate = originalFindOneAndUpdate;
  }
});

test('persists scanned RME workbooks under documents.rme without touching RP', async () => {
  const originalFind = DocumentAgencyAssignment.find;
  const originalFindOneAndUpdate = DocumentAgencyAssignment.findOneAndUpdate;
  const updates = [];
  DocumentAgencyAssignment.find = () => ({
    lean: async () => [{
      agencyId: 'agency-1',
      documents: {
        rp: { annualWorkbooks: [{ year: 2026, fileId: 'rp-2026' }] },
        rme: { annualWorkbooks: [{ year: 2025, fileId: 'rme-2025' }] },
      },
    }],
  });
  DocumentAgencyAssignment.findOneAndUpdate = async (...args) => {
    updates.push(args);
  };

  try {
    const result = await persistAgencyDocuments(
      { _id: 'run-2', owner: 'developer-1', mode: 'execute' },
      [{
        status: 'matched',
        agencyId: 'agency-1',
        fileType: 'excelBitacoras',
        documentModule: 'rme',
        driveId: 'rme-2026',
        name: 'Bitacora de RME (Basura comun) 2026 - Agencia Norte.xlsx',
        path: 'BITACORAS/Agencia Norte/rme.xlsx',
        year: 2026,
      }],
    );

    assert.deepEqual(result, { updated: 1, errors: 0 });
    const update = updates[0][1].$set;
    assert.deepEqual(update['documents.rme.annualWorkbooks'].map((workbook) => workbook.fileId), [
      'rme-2025',
      'rme-2026',
    ]);
    assert.deepEqual(update['documents.rp.annualWorkbooks'].map((workbook) => workbook.fileId), ['rp-2026']);
  } finally {
    DocumentAgencyAssignment.find = originalFind;
    DocumentAgencyAssignment.findOneAndUpdate = originalFindOneAndUpdate;
  }
});
