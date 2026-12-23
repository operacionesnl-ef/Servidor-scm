'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const mongoose = require('mongoose');
const Agency = require('../src/models/Agency');
const AgencyHistory = require('../src/models/AgencyHistory');
const AgencyMonthlyFiles = require('../src/models/AgencyMonthlyFiles');
const ForReport = require('../src/formatosGeneradores/for/models/ForReport');
const {
  getAgencyMonthlyFiles,
  getAgencyMonthlyFilesHistory,
  preserveSystemGeneratedFiles,
  saveAgencyMonthlyFiles,
  saveAgencyMonthlyFileSource,
  validateMonthlyFiles,
} = require('../src/controllers/agencyMonthlyFilesController');
const agencyRoutes = require('../src/routes/agencyRoutes');
const { migrate } = require('../src/scripts/migrateAgencyMonthlyFiles');
const { validateAgencyInput } = require('../src/controllers/agencyController');
const agencyController = require('../src/controllers/agencyController');
const { TEMPLATE_VERSION } = require('../src/formatosGeneradores/for/services/forReportExcelGenerator');

const sampleFile = {
  nombre: 'Reporte.xlsx',
  ruta: 'folder-1',
  driveId: 'file-1',
  pseudoPath: ['2026', 'Octubre'],
  path: '2026/Octubre/Reporte.xlsx',
  sizeBytes: 1200,
  mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
  modifiedTime: '2026-10-20T15:00:00.000Z',
};

test('validates monthly file metadata and stamps its selected period', () => {
  const { errors, value } = validateMonthlyFiles({
    carpetaPrincipal: 'root-1',
    archivos: {
      archivo1: null,
      archivo2: null,
      archivo3: sampleFile,
      archivo4: null,
    },
  }, '2026-10');

  assert.deepEqual(errors, {});
  assert.equal(value.archivos.archivo3.periodYear, 2026);
  assert.equal(value.archivos.archivo3.periodMonth, 10);
  assert.equal(value.archivos.archivo3.sizeBytes, 1200);
  assert.equal(value.archivos.archivo1, undefined);
});

test('rejects invalid periods, unknown file metadata, and negative sizes', () => {
  const { errors } = validateMonthlyFiles({
    archivos: {
      archivo3: { ...sampleFile, sizeBytes: -1, unexpected: true },
    },
  }, '2041-13');

  assert.ok(errors.period);
  assert.ok(errors['archivos.archivo3.sizeBytes']);
  assert.ok(errors['archivos.archivo3.unexpected']);
});

test('validates a system-generated FOR reference and the developer agency filename code', () => {
  const generatedFile = {
    mode: 'system',
    systemReportId: 'FOR-12345678-1234-1234-1234-123456789012',
    nombre: 'FOR-AUD-AMB-HYN-SAN-NL-(22-10-2026)-(22-11-2026).xlsx',
    generatedExcelStatus: 'queued',
    reportRevision: 2,
    generatedExcelRevision: 0,
  };
  const monthly = validateMonthlyFiles({
    archivos: {
      archivo1: null,
      archivo2: generatedFile,
      archivo3: null,
      archivo4: null,
    },
  }, '2026-10');
  assert.deepEqual(monthly.errors, {});
  assert.equal(monthly.value.archivos.archivo2.mode, 'system');
  assert.equal(monthly.value.archivos.archivo2.systemReportId, generatedFile.systemReportId);

  const validCode = validateAgencyInput({
    nombre: 'Sucursal Norte',
    entidadFederativa: 'Nuevo León',
    fileNameCode: 'hyn-san-nl',
  }, false);
  assert.deepEqual(validCode.errors, {});
  assert.equal(validCode.value.fileNameCode, 'HYN-SAN-NL');

  const invalidCode = validateAgencyInput({
    nombre: 'Sucursal Norte',
    entidadFederativa: 'Nuevo León',
    fileNameCode: 'HYN/SAN',
  }, false);
  assert.ok(invalidCode.errors.fileNameCode);

  const validBrand = validateAgencyInput({
    nombre: 'Sucursal Norte',
    entidadFederativa: 'Nuevo León',
    marca: 'Hyundai Motor',
  }, false);
  assert.equal(validBrand.value.marca, 'HYUNDAI MOTOR');

  const invalidBrand = validateAgencyInput({
    nombre: 'Sucursal Norte',
    entidadFederativa: 'Nuevo León',
    marca: 'HYUNDAI/SONATA',
  }, false);
  assert.ok(invalidBrand.errors.marca);
});

test('validates system-generated ANX and REP references in their associated slots', () => {
  const repFile = {
    mode: 'system',
    systemReportId: 'REP-12345678-1234-1234-1234-123456789012',
    nombre: 'REP-INS-12345678-rev-1-2026-10.xlsx',
    generatedExcelStatus: 'queued',
    reportRevision: 1,
  };
  const valid = validateMonthlyFiles({
    archivos: { archivo1: null, archivo2: null, archivo3: repFile, archivo4: null },
  }, '2026-10');
  assert.deepEqual(valid.errors, {});
  assert.equal(valid.value.archivos.archivo3.systemReportId, repFile.systemReportId);

  const anxFile = {
    mode: 'system',
    systemReportId: repFile.systemReportId,
    nombre: 'ANX-FOT-TEST-(01-10-26)-(01-11-26).pptx',
    generatedAnxStatus: 'ready',
    generatedAnxRevision: 1,
    reportRevision: 1,
    driveId: 'anx-drive-file',
    ruta: 'anx-drive-folder',
  };
  const validAnx = validateMonthlyFiles({
    archivos: { archivo1: anxFile, archivo2: null, archivo3: repFile, archivo4: null },
  }, '2026-10');
  assert.deepEqual(validAnx.errors, {});
  assert.equal(validAnx.value.archivos.archivo1.generatedAnxStatus, 'ready');

  const invalidSlot = validateMonthlyFiles({
    archivos: { archivo1: null, archivo2: repFile, archivo3: null, archivo4: null },
  }, '2026-10');
  assert.ok(invalidSlot.errors['archivos.archivo2.systemReportId']);
});

test('preserves both a Drive REV and its system report reference in the same slot', () => {
  const combinedFile = {
    ...sampleFile,
    mode: 'drive',
    systemReportId: 'REV-12345678-1234-1234-1234-123456789012',
    generatedExcelStatus: 'queued',
    reportRevision: 3,
    generatedExcelRevision: 0,
    systemNombre: 'REV-EXT-SUCURSAL.xlsx',
    systemDriveId: 'generated-rev-file',
    systemRuta: 'generated-rev-folder',
  };
  const validated = validateMonthlyFiles({
    archivos: { archivo1: null, archivo2: null, archivo3: null, archivo4: combinedFile },
  }, '2026-10');
  assert.deepEqual(validated.errors, {});
  assert.equal(validated.value.archivos.archivo4.driveId, sampleFile.driveId);
  assert.equal(validated.value.archivos.archivo4.systemReportId, combinedFile.systemReportId);
  assert.equal(validated.value.archivos.archivo4.systemDriveId, combinedFile.systemDriveId);

  const preserved = preserveSystemGeneratedFiles(
    { archivo4: { ...combinedFile, mode: 'system', driveId: 'generated-rev-file' } },
    { archivo4: { ...sampleFile, mode: 'drive', driveId: 'replacement-drive-file' } },
  );
  assert.equal(preserved.archivo4.mode, 'drive');
  assert.equal(preserved.archivo4.driveId, 'replacement-drive-file');
  assert.equal(preserved.archivo4.systemReportId, combinedFile.systemReportId);
  assert.equal(preserved.archivo4.systemDriveId, 'generated-rev-file');
});

test('persists the developer filename code through the agency debug update route', async () => {
  const originalFindById = Agency.findById;
  const originalHistoryCreate = AgencyHistory.create;
  const originalReportUpdateMany = ForReport.updateMany;
  const originalMonthlyUpdateMany = AgencyMonthlyFiles.updateMany;
  const agencyId = new mongoose.Types.ObjectId();
  const setCalls = [];
  const agency = {
    _id: agencyId,
    fileNameCode: 'OLD-CODE',
    marca: 'OLD-MARK',
    nombre: 'Sucursal Norte',
    updatedAt: new Date(),
    set(field, value) {
      setCalls.push([field, value]);
      this[field] = value;
    },
    async save() {},
  };
  Agency.findById = async () => agency;
  AgencyHistory.create = async () => ({});
  ForReport.updateMany = async () => ({ modifiedCount: 0 });
  AgencyMonthlyFiles.updateMany = async () => ({ modifiedCount: 0 });
  const res = {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };

  try {
    await agencyController.updateAgency({
      method: 'PATCH',
      params: { id: agencyId.toString() },
      body: { fileNameCode: 'HYN-SAN-NL', marca: 'Hyundai' },
      user: { _id: new mongoose.Types.ObjectId(), rol: 'developer' },
    }, res, (error) => { throw error; });

    assert.ok(setCalls.some(([field, value]) => field === 'fileNameCode' && value === 'HYN-SAN-NL'));
    assert.equal(agency.fileNameCode, 'HYN-SAN-NL');
    assert.equal(agency.marca, 'HYUNDAI');
    assert.equal(res.statusCode, 200);
  } finally {
    Agency.findById = originalFindById;
    AgencyHistory.create = originalHistoryCreate;
    ForReport.updateMany = originalReportUpdateMany;
    AgencyMonthlyFiles.updateMany = originalMonthlyUpdateMany;
  }
});

test('preserves a system-generated slot when saving Drive metadata for another slot', () => {
  const generatedFile = {
    mode: 'system',
    systemReportId: 'FOR-12345678-1234-1234-1234-123456789012',
    nombre: 'FOR-AUD-AMB-HYN-SAN-NL.xlsx',
    generatedExcelStatus: 'ready',
    reportRevision: 1,
    generatedExcelRevision: 1,
    periodYear: 2026,
    periodMonth: 10,
  };
  const files = preserveSystemGeneratedFiles(
    { archivo2: generatedFile },
    { archivo2: null, archivo3: { ...sampleFile, mode: 'drive' } },
  );
  assert.equal(files.archivo2.systemReportId, generatedFile.systemReportId);
  assert.equal(files.archivo3.mode, 'drive');
});

test('enforces one monthly file record per agency and period', () => {
  const indexes = AgencyMonthlyFiles.schema.indexes();
  assert.ok(indexes.some(([fields, options]) => (
    fields.agencyId === 1 && fields.period === 1 && options.unique
  )));
  assert.equal(AgencyMonthlyFiles.schema.path('carpetaPrincipal'), undefined);
  assert.equal(AgencyMonthlyFiles.schema.path('carpetaBase'), undefined);
  assert.equal(Agency.schema.path('archivos.archivo1'), undefined);
  assert.equal(Agency.schema.path('archivos.carpetaPrincipal').instance, 'String');
});

test('reads a missing monthly record without creating a database row', async () => {
  const originalFindById = Agency.findById;
  const originalFindOne = AgencyMonthlyFiles.findOne;
  Agency.findById = () => ({
    select() { return this; },
    lean: async () => ({ archivos: { carpetaPrincipal: 'root-1' } }),
  });
  AgencyMonthlyFiles.findOne = () => ({ lean: async () => null });
  const res = {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };

  try {
    await getAgencyMonthlyFiles({
      params: { id: new mongoose.Types.ObjectId().toString(), period: '2026-10' },
    }, res, (error) => { throw error; });
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.data.record, null);
  } finally {
    Agency.findById = originalFindById;
    AgencyMonthlyFiles.findOne = originalFindOne;
  }
});

test('reads historical system file references in one descending range query', async () => {
  const originalFindById = Agency.findById;
  const originalFind = AgencyMonthlyFiles.find;
  const agencyId = new mongoose.Types.ObjectId();
  const records = [{
    period: '2026-11',
    archivos: {
      archivo2: {
        systemReportId: 'FOR-12345678-1234-1234-1234-123456789012',
        generatedExcelStatus: 'ready',
      },
    },
  }];
  let filter;
  let selectedFields;
  let sortOrder;
  Agency.findById = () => ({
    select() { return this; },
    lean: async () => ({ archivos: { carpetaPrincipal: 'root-1' } }),
  });
  AgencyMonthlyFiles.find = (query) => {
    filter = query;
    return {
      select(fields) { selectedFields = fields; return this; },
      sort(order) { sortOrder = order; return this; },
      lean: async () => records,
    };
  };
  const res = {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };

  try {
    await getAgencyMonthlyFilesHistory({
      params: { id: agencyId.toString() },
      query: { before: '2026-12' },
    }, res, (error) => { throw error; });

    assert.deepEqual(filter, {
      agencyId: agencyId.toString(),
      period: { $gte: '2020-01', $lt: '2026-12' },
      $or: ['archivo1', 'archivo2', 'archivo3', 'archivo4'].map((key) => ({
        [`archivos.${key}.systemReportId`]: { $exists: true, $ne: '' },
      })),
    });
    assert.equal(selectedFields, 'period archivos');
    assert.deepEqual(sortOrder, { period: -1 });
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.data.records.length, 1);
    assert.equal(
      res.body.data.records[0].archivos.archivo2.currentGeneratedExcelTemplateVersion,
      TEMPLATE_VERSION,
    );
  } finally {
    Agency.findById = originalFindById;
    AgencyMonthlyFiles.find = originalFind;
  }
});

test('exposes the active Excel template version for existing system files', async () => {
  const originalFindById = Agency.findById;
  const originalFindOne = AgencyMonthlyFiles.findOne;
  const agencyId = new mongoose.Types.ObjectId();
  Agency.findById = () => ({
    select() { return this; },
    lean: async () => ({ archivos: {} }),
  });
  AgencyMonthlyFiles.findOne = () => ({
    lean: async () => ({
      agencyId,
      period: '2026-10',
      archivos: {
        archivo2: {
          mode: 'system',
          systemReportId: 'FOR-12345678-1234-1234-1234-123456789012',
          generatedExcelStatus: 'ready',
          reportRevision: 3,
          generatedExcelRevision: 3,
          generatedExcelTemplateVersion: '1.0',
        },
      },
    }),
  });
  const res = {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };

  try {
    await getAgencyMonthlyFiles({
      params: { id: agencyId.toString(), period: '2026-10' },
    }, res, (error) => { throw error; });

    assert.equal(res.body.data.record.archivos.archivo2.currentGeneratedExcelTemplateVersion, TEMPLATE_VERSION);
    assert.equal(res.body.data.record.archivos.archivo2.generatedExcelTemplateVersion, '1.0');
  } finally {
    Agency.findById = originalFindById;
    AgencyMonthlyFiles.findOne = originalFindOne;
  }
});

test('upserts monthly files and writes folder configuration only to Agency', async () => {
  const originalFindById = Agency.findById;
  const originalAgencyUpdateOne = Agency.updateOne;
  const originalMonthlyFindOne = AgencyMonthlyFiles.findOne;
  const originalFindOneAndUpdate = AgencyMonthlyFiles.findOneAndUpdate;
  const originalMonthlyUpdateMany = AgencyMonthlyFiles.collection.updateMany;
  const agencyId = new mongoose.Types.ObjectId();
  const file = {
    nombre: 'Reporte.xlsx',
    ruta: 'folder-1',
    driveId: 'file-1',
    pseudoPath: ['2026', 'Octubre'],
    path: '2026/Octubre/Reporte.xlsx',
    sizeBytes: 1200,
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    modifiedTime: '2026-10-20T15:00:00.000Z',
    periodYear: 2026,
    periodMonth: 10,
  };
  let agencyUpdate;
  let updateFilter;
  const agency = {
    _id: agencyId,
    archivos: { carpetaPrincipal: '', carpetaBase: '' },
  };
  Agency.findById = async () => agency;
  Agency.updateOne = async (...args) => { agencyUpdate = args; };
  AgencyMonthlyFiles.findOne = () => ({ lean: async () => ({ archivos: { archivo3: file } }) });
  AgencyMonthlyFiles.findOneAndUpdate = async (filter) => {
    updateFilter = filter;
    return {
      agencyId,
      period: '2026-10',
      archivos: { archivo3: file },
      toObject() { return this; },
    };
  };
  const res = {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };

  try {
    await saveAgencyMonthlyFiles({
      params: { id: agencyId.toString(), period: '2026-10' },
      user: { _id: new mongoose.Types.ObjectId() },
      body: {
        carpetaPrincipal: 'root-1',
        archivos: {
          archivo1: null,
          archivo2: null,
          archivo3: sampleFile,
          archivo4: null,
        },
      },
    }, res, (error) => { throw error; });
    assert.deepEqual(updateFilter, { agencyId, period: '2026-10' });
    assert.deepEqual(agencyUpdate[1], { $set: { 'archivos.carpetaPrincipal': 'root-1' } });
    assert.deepEqual(agency.archivos, { carpetaPrincipal: 'root-1', carpetaBase: '' });
    assert.equal(res.body.data.archivos.archivo3.periodYear, 2026);
    assert.equal(res.statusCode, 200);
  } finally {
    Agency.findById = originalFindById;
    Agency.updateOne = originalAgencyUpdateOne;
    AgencyMonthlyFiles.findOne = originalMonthlyFindOne;
    AgencyMonthlyFiles.findOneAndUpdate = originalFindOneAndUpdate;
    AgencyMonthlyFiles.collection.updateMany = originalMonthlyUpdateMany;
  }
});

test('registers period-specific monthly file read and protected write routes', () => {
  const methodsByPath = new Map();
  agencyRoutes.stack.filter((layer) => layer.route).forEach((layer) => {
    methodsByPath.set(layer.route.path, {
      ...methodsByPath.get(layer.route.path),
      ...layer.route.methods,
    });
  });
  assert.equal(methodsByPath.get('/:id/monthly-files/:period').get, true);
  assert.equal(methodsByPath.get('/:id/monthly-files/:period').put, true);
  assert.equal(methodsByPath.get('/:id/monthly-files/history').get, true);
  const writeRoute = agencyRoutes.stack.find((layer) => (
    layer.route?.path === '/:id/monthly-files/:period' && layer.route.methods.put
  ));
  assert.equal(writeRoute.route.stack.length, 2);
});

test('migration is dry-run by default and infers periods from file metadata', async () => {
  const originalFind = Agency.find;
  const originalUpdateOne = AgencyMonthlyFiles.updateOne;
  const originalFindOne = AgencyMonthlyFiles.findOne;
  const originalAgencyCollectionUpdateOne = Agency.collection.updateOne;
  const originalMonthlyCollectionUpdateMany = AgencyMonthlyFiles.collection.updateMany;
  const originalCreateIndexes = AgencyMonthlyFiles.createIndexes;
  const agencyId = new mongoose.Types.ObjectId();
  const calls = [];
  const legacyAgency = {
    _id: agencyId,
    archivos: {
      carpetaPrincipal: 'root-1',
      archivo1: { ...sampleFile, periodYear: 2026, periodMonth: 10 },
      archivo2: { nombre: 'Unknown.pdf', driveId: 'unknown' },
      archivo3: { ...sampleFile },
    },
  };
  const query = {
    select() { return this; },
    lean() { return this; },
    cursor() {
      return {
        async *[Symbol.asyncIterator]() { yield legacyAgency; },
      };
    },
  };
  Agency.find = () => query;
  AgencyMonthlyFiles.findOne = () => ({
    select() { return this; },
    lean: async () => null,
  });
  AgencyMonthlyFiles.createIndexes = async () => [];
  AgencyMonthlyFiles.updateOne = async (...args) => {
    calls.push(args);
    return { upsertedCount: 1 };
  };
  Agency.collection.updateOne = async () => ({ modifiedCount: 1 });
  AgencyMonthlyFiles.collection.updateMany = async () => ({ modifiedCount: 0 });

  try {
    const dryRun = await migrate();
    assert.equal(dryRun.periodsFound, 1);
    assert.equal(dryRun.unresolvedFiles.length, 1);
    assert.equal(dryRun.recordsCreated, 0);
    assert.equal(calls.length, 0);

    const applied = await migrate({ apply: true });
    assert.equal(applied.recordsCreated, 1);
    assert.equal(calls.length, 1);
    assert.equal(calls[0][0].period, '2026-10');
    assert.ok(calls[0][1].$setOnInsert);
    assert.equal(calls[0][2].upsert, true);
  } finally {
    Agency.find = originalFind;
    AgencyMonthlyFiles.updateOne = originalUpdateOne;
    AgencyMonthlyFiles.findOne = originalFindOne;
    Agency.collection.updateOne = originalAgencyCollectionUpdateOne;
    AgencyMonthlyFiles.collection.updateMany = originalMonthlyCollectionUpdateMany;
    AgencyMonthlyFiles.createIndexes = originalCreateIndexes;
  }
});

test('stores the chosen source outside the file slots so that syncs cannot erase it', async () => {
  const originalFindById = Agency.findById;
  const originalUpdate = AgencyMonthlyFiles.findOneAndUpdate;
  const agencyId = new mongoose.Types.ObjectId();
  const userId = new mongoose.Types.ObjectId();
  const calls = [];
  Agency.findById = () => ({
    select() { return this; },
    lean: async () => ({ _id: agencyId, nombre: 'Agencia Norte', archivos: {} }),
  });
  AgencyMonthlyFiles.findOneAndUpdate = (...args) => {
    calls.push(args);
    return { lean: async () => ({ period: '2026-12', fuentesPrincipales: { archivo2: 'drive' } }) };
  };
  const createResponse = () => ({
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  });
  const request = (body, period = '2026-12') => ({
    params: { id: agencyId.toString(), period }, body, user: { _id: userId },
  });

  try {
    const saved = createResponse();
    await saveAgencyMonthlyFileSource(
      request({ file: 'archivo2', source: 'drive' }), saved, (error) => { throw error; },
    );
    assert.equal(saved.statusCode, 200);
    assert.equal(saved.body.data.fuentesPrincipales.archivo2, 'drive');
    assert.deepEqual(calls[0][0], { agencyId, period: '2026-12' });
    assert.deepEqual(calls[0][1], { $set: { 'fuentesPrincipales.archivo2': 'drive', updatedBy: userId } });
    assert.equal(calls[0][2].upsert, true);

    for (const [body, period, field] of [
      [{ file: 'archivo9', source: 'drive' }, '2026-12', 'file'],
      [{ file: 'archivo2', source: 'otro' }, '2026-12', 'source'],
      [{ file: 'archivo2', source: 'drive' }, '2026-13', 'period'],
      [undefined, '2026-12', 'file'],
    ]) {
      const rejected = createResponse();
      await saveAgencyMonthlyFileSource(request(body, period), rejected, (error) => { throw error; });
      assert.equal(rejected.statusCode, 400);
      assert.ok(rejected.body.errors[field]);
    }
    assert.equal(calls.length, 1);
  } finally {
    Agency.findById = originalFindById;
    AgencyMonthlyFiles.findOneAndUpdate = originalUpdate;
  }
});

test('consultants cannot change the principal source', () => {
  const route = agencyRoutes.stack.find((layer) => (
    layer.route?.path === '/:id/monthly-files/:period/source' && layer.route.methods.patch
  )).route;
  const res = {
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
  let allowed = 0;
  route.stack[0].handle({ user: { rol: 'consultor' } }, res, () => { allowed += 1; });
  assert.equal(res.statusCode, 403);
  route.stack[0].handle({ user: { rol: 'admin' } }, res, () => { allowed += 1; });
  assert.equal(allowed, 1);
});
