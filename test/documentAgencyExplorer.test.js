'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const mongoose = require('mongoose');
const driveConfig = require('../src/config/googleDrive');
const DocumentAgencyAssignment = require('../src/models/DocumentAgencyAssignment');
const DocumentLocatorConfig = require('../src/models/DocumentLocatorConfig');

test('returns one agency workspace with a cached global Drive manifest and supports refresh', async () => {
  const originals = {
    createGoogleDriveClient: driveConfig.createGoogleDriveClient,
    assignmentFindOne: DocumentAgencyAssignment.findOne,
    configFindOne: DocumentLocatorConfig.findOne,
  };
  let driveRequests = 0;
  const rootId = `explorer-root-${new mongoose.Types.ObjectId()}`;
  const assignment = { agencyId: { nombre: 'Agencia Norte' }, documents: { rp: {} } };
  const drive = {
    files: {
      async get({ fileId }) {
        driveRequests += 1;
        return {
          data: {
            id: fileId,
            name: 'SOPORTE (REMISION)',
            mimeType: 'application/vnd.google-apps.folder',
            modifiedTime: '2026-10-12T12:00:00.000Z',
          },
        };
      },
      async list({ q }) {
        driveRequests += 1;
        const folderId = q.match(/^'([^']+)'/)[1];
        if (folderId === rootId) {
          return {
            data: {
              files: [{
                id: 'explorer-manifest',
                name: 'Manifiesto.pdf',
                mimeType: 'application/pdf',
                size: '64',
                parents: [rootId],
              }],
            },
          };
        }
        return { data: { files: [] } };
      },
    },
  };
  driveConfig.createGoogleDriveClient = () => drive;
  DocumentAgencyAssignment.findOne = () => ({
    populate() { return this; },
    lean: async () => assignment,
  });
  DocumentLocatorConfig.findOne = () => ({
    lean: async () => ({ roots: { pdfSoporte: { folderId: rootId } } }),
  });

  try {
    const { getAgencyExplorerWorkspace } = require('../src/controllers/documentLocatorController');
    const requestWorkspace = async (agencyId, refresh = false) => {
      const response = {
        headers: {},
        setHeader(name, value) {
          this.headers[name] = value;
        },
        json(body) {
          this.body = body;
          return this;
        },
        status(statusCode) {
          this.statusCode = statusCode;
          return this;
        },
      };
      await getAgencyExplorerWorkspace({
        params: { agencyId },
        query: refresh ? { refresh: '1' } : {},
      }, response, (error) => { throw error; });
      return response;
    };

    const firstResponse = await requestWorkspace(new mongoose.Types.ObjectId().toString());
    const first = firstResponse.body;
    const callsAfterInitialLoad = driveRequests;
    const reopened = await requestWorkspace(new mongoose.Types.ObjectId().toString());

    assert.equal(first.data.assignment, assignment);
    assert.equal(first.data.explorer.root.name, 'SOPORTE (REMISION)');
    assert.equal(first.data.explorer.items.find((item) => item.kind === 'file').name, 'Manifiesto.pdf');
    assert.equal(firstResponse.headers['Cache-Control'], 'no-store');
    assert.equal(reopened.body.data.explorer, first.data.explorer);
    assert.equal(driveRequests, callsAfterInitialLoad);

    await requestWorkspace(new mongoose.Types.ObjectId().toString(), true);
    assert.ok(driveRequests > callsAfterInitialLoad);
  } finally {
    driveConfig.createGoogleDriveClient = originals.createGoogleDriveClient;
    DocumentAgencyAssignment.findOne = originals.assignmentFindOne;
    DocumentLocatorConfig.findOne = originals.configFindOne;
  }
});
