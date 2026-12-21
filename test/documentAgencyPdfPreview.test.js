'use strict';

const assert = require('node:assert/strict');
const { PassThrough, Readable } = require('node:stream');
const { test } = require('node:test');
const mongoose = require('mongoose');
const driveConfig = require('../src/config/googleDrive');
const DocumentLocatorConfig = require('../src/models/DocumentLocatorConfig');

test('streams only PDFs in the cached support manifest from Drive', async () => {
  const originals = {
    createGoogleDriveClient: driveConfig.createGoogleDriveClient,
    configFindOne: DocumentLocatorConfig.findOne,
  };
  const rootId = `preview-root-${new mongoose.Types.ObjectId()}`;
  const fileId = 'preview-pdf';
  const pdfContents = Buffer.from('%PDF-1.7\npreview');
  let mediaRequests = 0;
  let listRequests = 0;
  let mediaError = null;
  const drive = {
    files: {
      async get({ fileId: requestedFileId, alt }) {
        if (alt === 'media') {
          mediaRequests += 1;
          assert.equal(requestedFileId, fileId);
          if (mediaError) throw mediaError;
          return { data: Readable.from([pdfContents]) };
        }
        return {
          data: {
            id: requestedFileId,
            name: 'SOPORTE (REMISION)',
            mimeType: 'application/vnd.google-apps.folder',
            modifiedTime: '2026-10-12T12:00:00.000Z',
          },
        };
      },
      async list({ q }) {
        listRequests += 1;
        const parentId = q.match(/^'([^']+)'/)[1];
        return {
          data: {
            files: parentId === rootId
              ? [{
                id: fileId,
                name: 'Manifiesto 88472.pdf',
                mimeType: 'application/pdf',
                size: String(pdfContents.length),
                parents: [rootId],
              }]
              : [],
          },
        };
      },
    },
  };
  driveConfig.createGoogleDriveClient = () => drive;
  DocumentLocatorConfig.findOne = () => ({
    lean: async () => ({ roots: { pdfSoporte: { folderId: rootId } } }),
  });

  try {
    delete require.cache[require.resolve('../src/controllers/documentLocatorController')];
    const { getAgencyDocumentPdfPreview } = require('../src/controllers/documentLocatorController');
    const agencyId = new mongoose.Types.ObjectId().toString();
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
    await getAgencyDocumentPdfPreview({
      params: { agencyId, fileId },
    }, response, (error) => { throw error; });
    const body = await bodyPromise;

    assert.deepEqual(body, pdfContents);
    assert.equal(response.headers['Content-Type'], 'application/pdf');
    assert.equal(response.headers['Cache-Control'], 'private, no-store');
    assert.equal(response.headers['Content-Length'], String(pdfContents.length));
    assert.equal(mediaRequests, 1);
    assert.equal(listRequests, 1);

    const missingResponse = createResponse();
    await getAgencyDocumentPdfPreview({
      params: { agencyId, fileId: 'not-in-support-root' },
    }, missingResponse, (error) => { throw error; });
    assert.equal(missingResponse.statusCode, 404);
    assert.equal(mediaRequests, 1);
    assert.equal(listRequests, 1);

    mediaError = {
      response: {
        data: {
          error: {
            errors: [{ reason: 'appNotAuthorizedToFile' }],
          },
        },
      },
    };
    const deniedResponse = createResponse();
    await getAgencyDocumentPdfPreview({
      params: { agencyId, fileId },
    }, deniedResponse, (error) => { throw error; });
    assert.equal(deniedResponse.statusCode, 403);
    assert.match(deniedResponse.body.message, /drive\.readonly/);
    assert.equal(mediaRequests, 2);
  } finally {
    driveConfig.createGoogleDriveClient = originals.createGoogleDriveClient;
    DocumentLocatorConfig.findOne = originals.configFindOne;
  }
});
