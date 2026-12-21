'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const Agency = require('../src/models/Agency');
const DocumentAgencyAssignment = require('../src/models/DocumentAgencyAssignment');
const googleDrive = require('../src/config/googleDrive');
const {
  ensureRpBitacoraMonth,
  getAnnualFileName,
  saveRpBitacoraMonth,
} = require('../src/formatosGeneradores/bitacoras/rpBitacoraService');

test('uses the full branch name instead of the agency filename code', () => {
  assert.equal(
    getAnnualFileName(2026, {
      nombre: 'ZEEKR Geely Vasconcelos SAN PEDRO',
      fileNameCode: 'GLY-ZKR-VAS-NL',
    }),
    'Bitácora de RP 2026_ZEEKR Geely Vasconcelos SAN PEDRO.xlsx',
  );
});

test('creates a replacement annual workbook when the assigned Drive file was deleted', async (t) => {
  const agency = { _id: 'agency-1', nombre: 'ZEEKR Geely Vasconcelos SAN PEDRO' };
  const assignment = {
    documents: {
      rp: {
        annualWorkbooks: [{
          year: 2026,
          fileId: 'rp-deleted',
          fileName: 'Bitácora de RP 2026_ZEEKR Geely Vasconcelos SAN PEDRO.xlsx',
          parentFolderId: 'rp-folder',
          status: 'available',
        }],
      },
    },
  };
  const updateCalls = [];
  const createRequest = {};
  const drive = {
    files: {
      get: async ({ fileId }) => {
        if (fileId === 'rp-deleted') {
          const error = new Error('File not found');
          error.response = { status: 404 };
          throw error;
        }
        return {
          data: {
            id: fileId,
            name: 'RP folder',
            mimeType: 'application/vnd.google-apps.folder',
            trashed: false,
          },
        };
      },
      list: async () => ({ data: { files: [] } }),
      create: async (request) => {
        Object.assign(createRequest, request.requestBody);
        return {
          data: {
            id: 'rp-recreated',
            name: request.requestBody.name,
            mimeType: request.requestBody.mimeType,
            parents: request.requestBody.parents,
            version: '1',
          },
        };
      },
    },
  };

  t.mock.method(Agency, 'findById', () => ({
    select: () => ({ lean: async () => agency }),
  }));
  t.mock.method(DocumentAgencyAssignment, 'findOne', () => ({
    lean: async () => assignment,
  }));
  t.mock.method(DocumentAgencyAssignment, 'updateOne', async (...args) => {
    updateCalls.push(args);
  });
  t.mock.method(googleDrive, 'createGoogleDriveClient', () => drive);

  const result = await ensureRpBitacoraMonth({
    agencyId: 'agency-1',
    year: 2026,
    month: 4,
  });

  assert.equal(result.createdFile, true);
  assert.equal(result.createdMonth, true);
  assert.equal(result.file.fileId, 'rp-recreated');
  assert.equal(
    createRequest.name,
    'Bitácora de RP 2026_ZEEKR Geely Vasconcelos SAN PEDRO.xlsx',
  );
  const missingWorkbookUpdate = updateCalls.find(([filter]) => (
    filter['documents.rp.annualWorkbooks.fileId'] === 'rp-deleted'
  ));
  assert.equal(
    missingWorkbookUpdate[1].$set['documents.rp.annualWorkbooks.$.status'],
    'missing',
  );
});

test('recreates a deleted annual workbook before saving the submitted month', async (t) => {
  const agency = { _id: 'agency-1', nombre: 'ZEEKR Geely Vasconcelos SAN PEDRO' };
  const assignment = {
    documents: {
      rp: {
        annualWorkbooks: [{
          year: 2026,
          fileId: 'rp-deleted',
          fileName: 'Bitácora de RP 2026_ZEEKR Geely Vasconcelos SAN PEDRO.xlsx',
          parentFolderId: 'rp-folder',
          status: 'available',
        }],
      },
    },
  };
  const updateCalls = [];
  const drive = {
    files: {
      get: async ({ fileId }) => {
        if (fileId === 'rp-deleted') {
          const error = new Error('File not found');
          error.response = { status: 404 };
          throw error;
        }
        return {
          data: {
            id: fileId,
            name: fileId === 'rp-folder' ? 'RP folder' : 'Replacement workbook',
            mimeType: fileId === 'rp-folder'
              ? 'application/vnd.google-apps.folder'
              : 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
            version: '1',
            parents: fileId === 'rp-folder' ? [] : ['rp-folder'],
            trashed: false,
          },
        };
      },
      list: async () => ({ data: { files: [] } }),
      create: async (request) => ({
        data: {
          id: 'rp-recreated-save',
          name: request.requestBody.name,
          mimeType: request.requestBody.mimeType,
          parents: request.requestBody.parents,
          version: '1',
        },
      }),
      update: async ({ fileId }) => ({
        data: {
          id: fileId,
          name: 'Bitácora de RP 2026_ZEEKR Geely Vasconcelos SAN PEDRO.xlsx',
          mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
          version: '2',
          parents: ['rp-folder'],
        },
      }),
    },
  };

  t.mock.method(Agency, 'findById', () => ({
    select: () => ({ lean: async () => agency }),
  }));
  t.mock.method(DocumentAgencyAssignment, 'findOne', () => ({
    lean: async () => assignment,
  }));
  t.mock.method(DocumentAgencyAssignment, 'updateOne', async (...args) => {
    updateCalls.push(args);
  });
  t.mock.method(googleDrive, 'createGoogleDriveClient', () => drive);

  const result = await saveRpBitacoraMonth({
    agencyId: 'agency-1',
    year: 2026,
    month: 4,
    expectedDriveVersion: '17',
    responsibleTechnicalName: 'Responsable',
    records: [],
  });

  assert.equal(result.fileRecreated, true);
  assert.equal(result.file.fileId, 'rp-recreated-save');
  assert.equal(result.driveVersion, '2');
  assert.equal(result.recordsSaved, 0);
  const missingWorkbookUpdate = updateCalls.find(([filter]) => (
    filter['documents.rp.annualWorkbooks.fileId'] === 'rp-deleted'
  ));
  assert.equal(
    missingWorkbookUpdate[1].$set['documents.rp.annualWorkbooks.$.status'],
    'missing',
  );
});
