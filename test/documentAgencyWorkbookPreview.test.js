'use strict';

const assert = require('node:assert/strict');
const { PassThrough, Readable } = require('node:stream');
const { test } = require('node:test');
const mongoose = require('mongoose');
const driveConfig = require('../src/config/googleDrive');
const DocumentAgencyAssignment = require('../src/models/DocumentAgencyAssignment');

test('exports an assigned Google Sheets workbook as XLSX and rejects unassigned files', async () => {
  const originals = {
    createGoogleDriveClient: driveConfig.createGoogleDriveClient,
    assignmentFindOne: DocumentAgencyAssignment.findOne,
  };
  const agencyId = new mongoose.Types.ObjectId().toString();
  const fileId = 'assigned-google-sheet';
  const contents = Buffer.from('PK\x03\x04workbook');
  let assignment = {
    documents: {
      rp: {
        annualWorkbooks: [{
          fileId,
          fileName: 'Bitácora de RP 2026.xlsx',
          mimeType: 'application/vnd.google-apps.spreadsheet',
          status: 'available',
          year: 2026,
        }],
      },
    },
  };
  let exportRequests = 0;
  let metadataRequests = 0;
  const drive = {
    files: {
      async get(options) {
        metadataRequests += 1;
        assert.deepEqual(options, {
          fileId,
          fields: 'id,version,modifiedTime,mimeType,md5Checksum,trashed',
          supportsAllDrives: true,
        });
        return {
          data: {
            version: '17',
            modifiedTime: '2026-10-12T12:00:00.000Z',
            mimeType: 'application/vnd.google-apps.spreadsheet',
          },
        };
      },
      async export(options, requestOptions) {
        exportRequests += 1;
        assert.deepEqual(options, {
          fileId,
          mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        });
        assert.deepEqual(requestOptions, { responseType: 'stream' });
        return { data: Readable.from([contents]) };
      },
    },
  };
  driveConfig.createGoogleDriveClient = () => drive;
  DocumentAgencyAssignment.findOne = (filter) => {
    assert.deepEqual(filter, { agencyId });
    return { lean: async () => assignment };
  };

  try {
    delete require.cache[require.resolve('../src/controllers/documentLocatorController')];
    const { getAgencyDocumentWorkbookPreview } = require('../src/controllers/documentLocatorController');
    const createResponse = () => {
      const response = new PassThrough();
      response.headers = {};
      response.setHeader = (name, value) => { response.headers[name] = value; };
      response.status = (statusCode) => {
        response.statusCode = statusCode;
        return response;
      };
      response.json = (body) => {
        response.body = body;
        return response;
      };
      return response;
    };

    const response = createResponse();
    const chunks = [];
    const bodyPromise = new Promise((resolve, reject) => {
      response.on('data', (chunk) => chunks.push(chunk));
      response.once('end', () => resolve(Buffer.concat(chunks)));
      response.once('error', reject);
    });
    await getAgencyDocumentWorkbookPreview({
      params: { agencyId, fileId },
    }, response, (error) => { throw error; });
    assert.deepEqual(await bodyPromise, contents);
    assert.equal(
      response.headers['Content-Type'],
      'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    );
    assert.equal(
      response.headers['Content-Disposition'],
      `inline; filename="Bit_cora de RP 2026.xlsx"; filename*=UTF-8''Bit%C3%A1cora%20de%20RP%202026.xlsx`,
    );
    assert.equal(response.headers['Cache-Control'], 'private, no-store');
    assert.equal(response.headers['X-Content-Type-Options'], 'nosniff');
    assert.equal(response.headers['X-Drive-Version'], '17');
    assert.equal(exportRequests, 1);
    assert.equal(metadataRequests, 1);

    assignment = null;
    const missingResponse = createResponse();
    await getAgencyDocumentWorkbookPreview({
      params: { agencyId, fileId: 'not-assigned' },
    }, missingResponse, (error) => { throw error; });
    assert.equal(missingResponse.statusCode, 404);
    assert.equal(exportRequests, 1);
  } finally {
    driveConfig.createGoogleDriveClient = originals.createGoogleDriveClient;
    DocumentAgencyAssignment.findOne = originals.assignmentFindOne;
  }
});

test('updates the assigned XLSX in place and rejects stale Drive versions', async () => {
  const originals = {
    createGoogleDriveClient: driveConfig.createGoogleDriveClient,
    assignmentFindOne: DocumentAgencyAssignment.findOne,
    assignmentUpdateOne: DocumentAgencyAssignment.updateOne,
  };
  const agencyId = new mongoose.Types.ObjectId().toString();
  const fileId = 'assigned-xlsx';
  const contents = Buffer.from('PK\x03\x04updated-workbook');
  let currentVersion = '17';
  let currentMimeType = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
  let updateRequests = 0;
  let assignmentUpdates = 0;
  const drive = {
    files: {
      async get(options) {
        assert.deepEqual(options, {
          fileId,
          fields: 'id,name,mimeType,version,modifiedTime,md5Checksum,trashed',
          supportsAllDrives: true,
        });
        return {
          data: {
            id: fileId,
            name: 'Bitácora 2026.xlsx',
            mimeType: currentMimeType,
            version: currentVersion,
            md5Checksum: 'different-content',
          },
        };
      },
      async update(options) {
        updateRequests += 1;
        assert.equal(options.fileId, fileId);
        assert.equal(options.supportsAllDrives, true);
        assert.equal(options.media.mimeType, 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
        const chunks = [];
        for await (const chunk of options.media.body) chunks.push(chunk);
        assert.deepEqual(Buffer.concat(chunks), contents);
        currentVersion = '18';
        return {
          data: {
            id: fileId,
            name: 'Bitácora 2026.xlsx',
            version: currentVersion,
            modifiedTime: '2026-10-14T12:00:00.000Z',
            size: contents.length,
          },
        };
      },
    },
  };
  driveConfig.createGoogleDriveClient = () => drive;
  DocumentAgencyAssignment.findOne = (filter) => {
    assert.deepEqual(filter, { agencyId });
    return {
      lean: async () => ({
        documents: {
          rp: {
            annualWorkbooks: [{
              fileId,
              fileName: 'Bitácora 2026.xlsx',
              mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
              status: 'available',
            }],
          },
        },
      }),
    };
  };
  DocumentAgencyAssignment.updateOne = async (filter, update) => {
    assignmentUpdates += 1;
    assert.deepEqual(filter, {
      agencyId,
      'documents.rp.annualWorkbooks.fileId': fileId,
    });
    assert.equal(update.$set['documents.rp.annualWorkbooks.$.driveVersion'], '18');
    return { matchedCount: 1 };
  };

  try {
    delete require.cache[require.resolve('../src/controllers/documentLocatorController')];
    const { saveAgencyDocumentWorkbook } = require('../src/controllers/documentLocatorController');
    const createResponse = () => ({
      statusCode: 200,
      status(statusCode) {
        this.statusCode = statusCode;
        return this;
      },
      json(body) {
        this.body = body;
        return this;
      },
    });
    const request = {
      params: { agencyId, fileId },
      headers: {
        'content-type': 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
        'x-drive-version': '17',
      },
      body: contents,
      get(name) {
        return this.headers[name.toLowerCase()];
      },
    };

    const response = createResponse();
    await saveAgencyDocumentWorkbook(request, response, (error) => { throw error; });
    assert.equal(response.statusCode, 200);
    assert.deepEqual(response.body.data, {
      fileId,
      fileName: 'Bitácora 2026.xlsx',
      version: '18',
      modifiedTime: '2026-10-14T12:00:00.000Z',
      md5Checksum: require('node:crypto').createHash('md5').update(contents).digest('hex'),
      size: contents.length,
    });
    assert.equal(updateRequests, 1);
    assert.equal(assignmentUpdates, 1);

    const staleResponse = createResponse();
    request.headers['x-drive-version'] = '17';
    await saveAgencyDocumentWorkbook(request, staleResponse, (error) => { throw error; });
    assert.equal(staleResponse.statusCode, 409);
    assert.equal(staleResponse.body.code, 'DRIVE_VERSION_CONFLICT');
    assert.equal(updateRequests, 1);

    // Un checksum que no coincide con el contenido actual sigue siendo conflicto.
    request.headers['x-drive-checksum'] = 'f'.repeat(32);
    const wrongChecksumResponse = createResponse();
    await saveAgencyDocumentWorkbook(request, wrongChecksumResponse, (error) => { throw error; });
    assert.equal(wrongChecksumResponse.statusCode, 409);
    delete request.headers['x-drive-checksum'];

    currentMimeType = 'application/vnd.google-apps.spreadsheet';
    request.headers['x-drive-version'] = '18';
    const nativeSheetResponse = createResponse();
    await saveAgencyDocumentWorkbook(request, nativeSheetResponse, (error) => { throw error; });
    assert.equal(nativeSheetResponse.statusCode, 415);
    assert.equal(updateRequests, 1);
  } finally {
    driveConfig.createGoogleDriveClient = originals.createGoogleDriveClient;
    DocumentAgencyAssignment.findOne = originals.assignmentFindOne;
    DocumentAgencyAssignment.updateOne = originals.assignmentUpdateOne;
  }
});
