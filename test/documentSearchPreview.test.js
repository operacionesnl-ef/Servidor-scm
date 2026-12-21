'use strict';

const assert = require('node:assert/strict');
const { PassThrough } = require('node:stream');
const { test } = require('node:test');
const Agency = require('../src/models/Agency');
const driveConfig = require('../src/config/googleDrive');
const DocumentAgencyAssignment = require('../src/models/DocumentAgencyAssignment');
const DocumentFileReview = require('../src/models/DocumentFileReview');
const DocumentLocatorConfig = require('../src/models/DocumentLocatorConfig');
const DocumentSearchResult = require('../src/models/DocumentSearchResult');
const DocumentSearchRun = require('../src/models/DocumentSearchRun');

test('streams a read-only CSV preview without creating Mongo search or assignment records', async () => {
  const originals = {
    createGoogleDriveClient: driveConfig.createGoogleDriveClient,
    agencyFind: Agency.find,
    configFindOne: DocumentLocatorConfig.findOne,
    searchRunCreate: DocumentSearchRun.create,
    searchResultInsertMany: DocumentSearchResult.insertMany,
    searchResultDeleteMany: DocumentSearchResult.deleteMany,
    assignmentUpdate: DocumentAgencyAssignment.findOneAndUpdate,
    reviewUpdate: DocumentFileReview.findOneAndUpdate,
  };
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
        const excel = rootId === 'excel-root';
        return {
          data: {
            files: [{
              id: `${rootId}-file`,
              name: excel ? 'Reporte general.xlsx' : 'manual.pdf',
              mimeType: excel
                ? 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'
                : 'application/pdf',
              parents: [rootId],
              modifiedTime: '2026-12-10T12:00:00.000Z',
            }],
          },
        };
      },
    },
  };
  driveConfig.createGoogleDriveClient = () => drive;
  Agency.find = () => ({ select: () => ({ lean: async () => [] }) });
  DocumentLocatorConfig.findOne = () => ({ lean: async () => config });
  DocumentSearchRun.create = async () => { throw new Error('La vista previa no debe crear ejecuciones.'); };
  DocumentSearchResult.insertMany = async () => { throw new Error('La vista previa no debe guardar resultados.'); };
  DocumentSearchResult.deleteMany = async () => { throw new Error('La vista previa no debe borrar resultados.'); };
  DocumentAgencyAssignment.findOneAndUpdate = async () => { throw new Error('La vista previa no debe guardar relaciones.'); };
  DocumentFileReview.findOneAndUpdate = async () => { throw new Error('La vista previa no debe guardar revisiones.'); };

  try {
    const { downloadSearchPreviewReport } = require('../src/controllers/documentLocatorController');
    const response = new PassThrough();
    const headers = {};
    response.setHeader = (name, value) => { headers[name.toLowerCase()] = value; };
    const chunks = [];
    const responseEnded = new Promise((resolve, reject) => {
      response.on('data', (chunk) => chunks.push(chunk));
      response.once('end', resolve);
      response.once('error', reject);
    });

    await downloadSearchPreviewReport({}, response, (error) => { throw error; });
    await responseEnded;

    const body = Buffer.concat(chunks).toString('utf8');
    assert.match(headers['content-type'], /^text\/csv; charset=utf-8$/);
    assert.match(headers['content-disposition'], /motor-busqueda-preview-RP.*\.csv"/);
    assert.match(body, /Reporte general\.xlsx/);
    assert.match(body, /manual\.pdf/);
    assert.match(body, /"RESUMEN"/);
    assert.match(body, /""scannedFiles"":2/);
  } finally {
    driveConfig.createGoogleDriveClient = originals.createGoogleDriveClient;
    Agency.find = originals.agencyFind;
    DocumentLocatorConfig.findOne = originals.configFindOne;
    DocumentSearchRun.create = originals.searchRunCreate;
    DocumentSearchResult.insertMany = originals.searchResultInsertMany;
    DocumentSearchResult.deleteMany = originals.searchResultDeleteMany;
    DocumentAgencyAssignment.findOneAndUpdate = originals.assignmentUpdate;
    DocumentFileReview.findOneAndUpdate = originals.reviewUpdate;
  }
});

test('streams persisted search results and summary in the downloadable CSV', async () => {
  const originalRunFindById = DocumentSearchRun.findById;
  const originalResultFind = DocumentSearchResult.find;
  const runId = '64b000000000000000000001';
  const run = {
    _id: runId,
    status: 'completed_with_issues',
    summary: { scannedFiles: 1, assigned: 1, pendingReview: 0 },
    error: '',
  };
  const row = {
    driveId: 'drive-xlsx',
    fileType: 'excelBitacoras',
    status: 'matched',
    name: 'Bitacora 2026.xlsx',
    path: 'BITACORAS RP Y RME/Agencia Norte/Bitacora 2026.xlsx',
    agencyName: '=FORMULA("external")',
    agencyId: 'agency-1',
    agencySimilarityPercent: 91.25,
    period: '2026',
    folio: '',
    date: null,
    reasons: [],
    candidates: [{ nombre: 'Agencia Norte', similarityPercent: 91.25 }],
  };
  DocumentSearchRun.findById = () => ({ lean: async () => run });
  DocumentSearchResult.find = () => ({
    sort() { return this; },
    lean() { return this; },
    cursor() {
      return {
        async *[Symbol.asyncIterator]() { yield row; },
        async close() {},
      };
    },
  });

  try {
    const { downloadSearchReport } = require('../src/controllers/documentLocatorController');
    const response = new PassThrough();
    const headers = {};
    response.setHeader = (name, value) => { headers[name.toLowerCase()] = value; };
    const chunks = [];
    const responseEnded = new Promise((resolve, reject) => {
      response.on('data', (chunk) => chunks.push(chunk));
      response.once('end', resolve);
      response.once('error', reject);
    });

    await downloadSearchReport({ params: { runId } }, response, (error) => { throw error; });
    await responseEnded;

    const body = Buffer.concat(chunks).toString('utf8');
    assert.match(headers['content-type'], /^text\/csv; charset=utf-8$/);
    assert.match(body, /drive-xlsx/);
    assert.match(body, /Bitacora 2026\.xlsx/);
    assert.match(body, /"'=FORMULA/);
    assert.match(body, /91\.25/);
    assert.match(body, /Agencia Norte \(91\.25%\)/);
    assert.match(body, /""scannedFiles"":1/);
  } finally {
    DocumentSearchRun.findById = originalRunFindById;
    DocumentSearchResult.find = originalResultFind;
  }
});
