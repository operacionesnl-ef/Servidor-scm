'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');

// Se sustituyen antes de cargar los generadores, que toman estas funciones al importarse.
const queue = require('../src/formatosGeneradores/services/generationQueue');
const fileHistory = require('../src/services/agencyFileHistory');
const rmeService = require('../src/formatosGeneradores/bitacoras/rmeBitacoraService');
const rpService = require('../src/formatosGeneradores/bitacoras/rpBitacoraService');

const processors = new Map();
const recorded = [];
let rmeResult;
let rpResult;
queue.registerGenerationProcessor = (type, processor) => processors.set(type, processor);
queue.enqueueGeneration = async () => null;
queue.kickGenerationQueue = () => {};
fileHistory.recordAgencyFileCreated = async (file) => { recorded.push(file); };
rmeService.generateRmeYear = async () => rmeResult;
rpService.ensureRpBitacoraMonth = async () => rpResult;
rpService.saveRpBitacoraMonth = async () => rpResult;

const ANX = require('../src/formatosGeneradores/rep/models/ANX');
const models = {
  FOR: require('../src/formatosGeneradores/for/models/ForReport'),
  REP: require('../src/formatosGeneradores/rep/models/RepReport'),
  REV: require('../src/formatosGeneradores/rev/models/RevReport'),
};
const starters = {
  FOR: require('../src/formatosGeneradores/for/services/forReportExcelWorker').startForReportExcelWorker,
  REP: require('../src/formatosGeneradores/rep/services/repExcelWorker').startRepExcelWorker,
  REV: require('../src/formatosGeneradores/rev/services/revExcelWorker').startRevExcelWorker,
  ANX: require('../src/formatosGeneradores/rep/services/repAnxWorker').startRepAnxWorker,
  RME: require('../src/formatosGeneradores/bitacoras/rmeBitacoraWorker').startRmeBitacoraWorker,
};
const rpController = require('../src/formatosGeneradores/bitacoras/rpBitacoraController');

const job = (extra) => ({ entityId: 'entity-1', revision: 2, attempts: 1, userId: 'consultant-1', ...extra });
const logStep = async () => {};

function mockModel(t, model, { document, ready }) {
  t.mock.method(model, 'updateOne', async () => ({ modifiedCount: 0 }));
  t.mock.method(model, 'updateMany', async () => ({ modifiedCount: 0 }));
  t.mock.method(model, 'find', () => ({ select: () => ({ lean: async () => [] }) }));
  // Primera lectura: el documento. La segunda pide solo el estado final.
  t.mock.method(model, 'findById', () => Object.assign(Promise.resolve(document), {
    select: () => ({ lean: async () => ready }),
  }));
}

for (const type of ['FOR', 'REP', 'REV']) {
  test(`${type} records the file only when the generation is confirmed`, async (t) => {
    recorded.length = 0;
    const document = {
      _id: 'entity-1',
      reportId: `${type}-1`,
      revision: 2,
      agencyId: 'agency-1',
      createdBy: 'creator-1',
      generalData: { inspectionDate: '2026-12-03' },
      generatedExcel: { reportRevision: 1 }, // Otra revisión: la generación real no se ejecuta.
    };
    t.mock.method(ANX, 'findOne', async () => null);
    mockModel(t, models[type], {
      document, ready: { generatedExcel: { status: 'ready', downloadFileName: `${type}.xlsx` } },
    });
    await starters[type]();
    await processors.get(type)(job(), logStep);
    assert.deepEqual(recorded, [{
      agencyId: 'agency-1',
      userId: 'consultant-1',
      fileCode: type,
      fileKey: `${type}-1`,
      fileName: `${type}.xlsx`,
      period: '2026-12',
    }]);

    mockModel(t, models[type], { document, ready: { generatedExcel: { status: 'failed', error: 'falló' } } });
    await assert.rejects(processors.get(type)(job(), logStep), /falló/);
    assert.equal(recorded.length, 1);
  });
}

test('ANX records the presentation with the agency and period of its REP', async (t) => {
  recorded.length = 0;
  mockModel(t, ANX, {
    document: { _id: 'entity-1', reporteId: 'REP-1', archivoGenerado: { revision: 2 } },
    ready: { archivoGenerado: { estado: 'ready', nombre: 'ANX.pptx' } },
  });
  const report = { agencyId: 'agency-1', createdBy: 'creator-1', generalData: { inspectionDate: '2026-12-03' } };
  t.mock.method(models.REP, 'findOne', () => Object.assign(Promise.resolve(null), {
    select: () => ({ lean: async () => report }),
  }));
  await starters.ANX();
  await processors.get('ANX')(job({ userId: null }), logStep);
  assert.deepEqual(recorded, [{
    agencyId: 'agency-1',
    userId: 'creator-1',
    fileCode: 'ANX',
    fileKey: 'REP-1',
    fileName: 'ANX.pptx',
    period: '2026-12',
  }]);
});

test('RME records a new workbook, not the weeks added to an existing one', async () => {
  recorded.length = 0;
  await starters.RME();
  const rmeJob = job({ entityId: 'agency-1', revision: 2026 });
  rmeResult = { status: 'extended', file: { fileId: 'rme-1', fileName: 'RME.xlsx' } };
  assert.equal(await processors.get('RME')(rmeJob, logStep), rmeResult);
  assert.equal(recorded.length, 0);
  rmeResult = { ...rmeResult, status: 'created' };
  await processors.get('RME')(rmeJob, logStep);
  assert.deepEqual(recorded.map(({ fileCode, fileKey, period }) => [fileCode, fileKey, period]), [['RME', 'rme-1', '2026']]);
});

test('RP records the yearly workbook when it is created or recreated', async () => {
  recorded.length = 0;
  const req = {
    params: { agencyId: '64b000000000000000000001', year: '2026', month: '12' },
    body: {},
    user: { _id: 'consultant-1', nombre: 'Ana' },
  };
  const res = { json: (body) => body };
  const fail = (error) => { throw error; };
  rpResult = { createdFile: false, file: { fileId: 'rp-1', fileName: 'RP.xlsx' } };
  await rpController.ensureAgencyRpBitacoraMonth(req, res, fail);
  assert.equal(recorded.length, 0);
  rpResult = { ...rpResult, createdFile: true };
  await rpController.ensureAgencyRpBitacoraMonth(req, res, fail);
  rpResult = { createdFile: true, fileId: 'rp-2', bitacora: { fileName: 'RP nuevo.xlsx' } };
  await rpController.saveAgencyRpBitacoraMonth(req, res, fail);
  assert.deepEqual(recorded.map(({ fileKey, fileName, period }) => [fileKey, fileName, period]), [
    ['rp-1', 'RP.xlsx', '2026'],
    ['rp-2', 'RP nuevo.xlsx', '2026'],
  ]);
});
