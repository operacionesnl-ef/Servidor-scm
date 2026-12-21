'use strict';

const assert = require('node:assert/strict');
const { PassThrough } = require('node:stream');
const { test } = require('node:test');
const driveConfig = require('../src/config/googleDrive');
const DocumentDiscoveryJob = require('../src/models/DocumentDiscoveryJob');
const DocumentLocatorConfig = require('../src/models/DocumentLocatorConfig');

test('streams a text probe without creating Mongo jobs or storing report items', async () => {
  const originalCreateDriveClient = driveConfig.createGoogleDriveClient;
  const originalConfigFindOne = DocumentLocatorConfig.findOne;
  const originalConfigUpdateOne = DocumentLocatorConfig.updateOne;
  const originalConfigFindOneAndUpdate = DocumentLocatorConfig.findOneAndUpdate;
  const originalJobCreate = DocumentDiscoveryJob.create;
  const config = {
    roots: {
      excelBitacoras: { folderId: 'excel-root' },
      pdfSoporte: { folderId: 'pdf-root' },
    },
  };
  const drive = {
    files: {
      async get({ fileId }) {
        return {
          data: {
            id: fileId,
            name: fileId === 'excel-root' ? 'BITACORAS RP Y RME' : 'SOPORTE (REMISION)',
            mimeType: 'application/vnd.google-apps.folder',
            trashed: false,
          },
        };
      },
      async list({ q }) {
        const rootId = q.match(/^'([^']+)'/)[1];
        return {
          data: {
            files: [{
              id: `${rootId}-file`,
              name: rootId === 'excel-root' ? 'Bitacora.xlsx' : 'Manifiesto.pdf',
              mimeType: rootId === 'excel-root'
                ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
                : 'application/pdf',
              parents: [rootId],
              modifiedTime: '2026-12-09T12:00:00.000Z',
            }],
          },
        };
      },
    },
  };
  driveConfig.createGoogleDriveClient = () => drive;
  DocumentLocatorConfig.findOne = () => ({ lean: async () => config });
  DocumentLocatorConfig.updateOne = async () => {
    throw new Error('El sondeo no debe escribir configuración.');
  };
  DocumentLocatorConfig.findOneAndUpdate = async () => {
    throw new Error('El sondeo no debe crear configuración.');
  };
  DocumentDiscoveryJob.create = async () => {
    throw new Error('El sondeo no debe crear un trabajo persistido.');
  };

  try {
    const { downloadProbeReport } = require('../src/controllers/documentLocatorController');
    const response = new PassThrough();
    const headers = {};
    response.setHeader = (name, value) => { headers[name.toLowerCase()] = value; };
    const chunks = [];
    const responseEnded = new Promise((resolve, reject) => {
      response.on('data', (chunk) => chunks.push(chunk));
      response.once('end', resolve);
      response.once('error', reject);
    });

    await downloadProbeReport({}, response, (error) => { throw error; });
    await responseEnded;

    const body = Buffer.concat(chunks).toString('utf8');
    assert.match(headers['content-type'], /^text\/plain; charset=utf-8$/);
    assert.match(headers['content-disposition'], /\.txt"/);
    assert.match(body, /SONDEO DOCUMENTAL EFCORE/);
    assert.match(body, /excel-root-file/);
    assert.match(body, /pdf-root-file/);
    assert.match(body, /"folders":2/);
  } finally {
    driveConfig.createGoogleDriveClient = originalCreateDriveClient;
    DocumentLocatorConfig.findOne = originalConfigFindOne;
    DocumentLocatorConfig.updateOne = originalConfigUpdateOne;
    DocumentLocatorConfig.findOneAndUpdate = originalConfigFindOneAndUpdate;
    DocumentDiscoveryJob.create = originalJobCreate;
  }
});
