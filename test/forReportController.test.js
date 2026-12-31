'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const { afterEach, test } = require('node:test');
const Agency = require('../src/models/Agency');
const AgencyMonthlyFiles = require('../src/models/AgencyMonthlyFiles');
const ForReport = require('../src/formatosGeneradores/for/models/ForReport');
const controller = require('../src/formatosGeneradores/for/controllers/forReportController');

const originalAgencyFindOne = Agency.findOne;
const originalReportFind = ForReport.find;
const originalReportFindOne = ForReport.findOne;
const originalReportFindOneAndUpdate = ForReport.findOneAndUpdate;
const originalReportSave = ForReport.prototype.save;
const originalMonthlyFindOne = AgencyMonthlyFiles.findOne;
const originalMonthlyFindOneAndUpdate = AgencyMonthlyFiles.findOneAndUpdate;

afterEach(() => {
  Agency.findOne = originalAgencyFindOne;
  ForReport.find = originalReportFind;
  ForReport.findOne = originalReportFindOne;
  ForReport.findOneAndUpdate = originalReportFindOneAndUpdate;
  ForReport.prototype.save = originalReportSave;
  AgencyMonthlyFiles.findOne = originalMonthlyFindOne;
  AgencyMonthlyFiles.findOneAndUpdate = originalMonthlyFindOneAndUpdate;
});

test('allows reportRevision zero while Excel generation has not been requested', () => {
  const revisionPath = ForReport.schema.path('generatedExcel.reportRevision');
  assert.equal(revisionPath.options.min, 0);
  assert.equal(revisionPath.options.default, 0);
});

function makeResponse() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(body) {
      this.body = body;
      return this;
    },
  };
}

test('allows a consultant to load a report for an assigned agency', async () => {
  const userId = '507f1f77bcf86cd799439011';
  const agencyId = '507f1f77bcf86cd799439012';
  const report = { reportId: 'FOR-12345678-1234-1234-1234-123456789012', agencyId };
  let agencyFilter;
  ForReport.findOne = async () => report;
  Agency.findOne = (filter) => {
    agencyFilter = filter;
    return { select: () => ({ lean: async () => ({ _id: agencyId, nombre: 'Agencia Norte' }) }) };
  };

  const req = { user: { _id: userId, rol: 'consultor' } };
  const res = makeResponse();
  let nextCalled = false;
  await controller.loadReport(
    req,
    res,
    () => { nextCalled = true; },
    report.reportId,
  );

  assert.equal(nextCalled, true);
  assert.equal(req.forReport, report);
  assert.deepEqual(agencyFilter, {
    _id: agencyId,
    $or: [
      { consultantId: userId },
      { auxiliaryConsultantId: userId },
    ],
  });
});

test('does not load a report when the consultant is not assigned to its agency', async () => {
  const userId = '507f1f77bcf86cd799439011';
  const agencyId = '507f1f77bcf86cd799439012';
  const report = { reportId: 'FOR-12345678-1234-1234-1234-123456789012', agencyId };
  ForReport.findOne = async () => report;
  Agency.findOne = () => ({ select: () => ({ lean: async () => null }) });

  const res = makeResponse();
  let nextCalled = false;
  await controller.loadReport(
    { user: { _id: userId, rol: 'consultor' } },
    res,
    () => { nextCalled = true; },
    report.reportId,
  );

  assert.equal(nextCalled, false);
  assert.equal(res.statusCode, 404);
  assert.match(res.body.message, /no tienes acceso asignado/i);
});

test('returns the latest prior report to calculate the next visit number', async () => {
  const agencyId = '507f1f77bcf86cd799439012';
  const previousReport = {
    reportId: 'FOR-previous',
    generalData: { inspectionDate: '2026-09-22', visitNumber: 8 },
  };
  let previousReportFilter;
  const listQuery = {
    select: () => listQuery,
    sort: () => listQuery,
    limit: () => listQuery,
    lean: async () => [],
  };
  const previousReportQuery = {
    select: () => previousReportQuery,
    sort: () => previousReportQuery,
    lean: async () => previousReport,
  };
  ForReport.find = () => listQuery;
  ForReport.findOne = (filter) => {
    previousReportFilter = filter;
    return previousReportQuery;
  };
  Agency.findOne = () => ({
    select: () => ({
      lean: async () => ({ _id: agencyId, nombre: 'Agencia Norte' }),
    }),
  });

  const res = makeResponse();
  await controller.listForReports({
    query: { agencyId, inspectionDate: '2026-10-23', period: '2026-10' },
    user: { _id: '507f1f77bcf86cd799439011', rol: 'admin' },
  }, res, (error) => { throw error; });

  assert.equal(res.body.data.previousReport, previousReport);
  assert.deepEqual(previousReportFilter['generalData.inspectionDate'], { $lt: '2026-10-23' });
});

test('allows every role to reach current-period FOR updates', async () => {
  const currentPeriod = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Mexico_City',
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(new Date());
  const inspectionDate = `${currentPeriod.find(({ type }) => type === 'year')?.value}-${currentPeriod.find(({ type }) => type === 'month')?.value}-01`;
  for (const rol of ['user', 'organizador', 'consultor']) {
    const res = makeResponse();
    await controller.updateForReport({
      body: {},
      forReport: { revision: 1, generalData: { inspectionDate } },
      user: { _id: '507f1f77bcf86cd799439011', rol },
    }, res, (error) => { throw error; });
    assert.equal(res.statusCode, 422, `${rol} should pass report edit authorization`);
  }
});

test('persists the visit number submitted for a new report', async () => {
  const agencyId = '507f1f77bcf86cd799439012';
  const userId = '507f1f77bcf86cd799439011';
  const idempotencyKey = 'request-key-0001';
  let savedReport;
  ForReport.findOne = (filter) => ({
    select: (fields) => (filter.idempotencyKey
      ? Promise.resolve(null)
      : { lean: async () => null }),
  });
  ForReport.prototype.save = async function save() {
    savedReport = this;
    return this;
  };
  Agency.findOne = () => ({
    select: () => ({
      lean: async () => ({
        _id: agencyId,
        nombre: 'Agencia Norte',
        razonSocial: 'Empresa Norte',
        marca: 'Marca',
        fileNameCode: 'AG-NOR',
      }),
    }),
  });
  AgencyMonthlyFiles.findOne = () => ({
    select: () => ({ lean: async () => null }),
  });
  AgencyMonthlyFiles.findOneAndUpdate = async () => ({});

  const res = makeResponse();
  await controller.saveReportContent({
    body: {
      agencyId,
      agencyPeriod: '2026-10',
      generalData: {
        inspectionDate: '2026-10-23',
        observations: '',
        visitNumber: 2,
      },
      environmentalAspects: [],
      evidence: [],
    },
    get: (name) => (name === 'Idempotency-Key' ? idempotencyKey : undefined),
    user: { _id: userId, rol: 'admin' },
  }, res, (error) => { throw error; });

  assert.equal(res.statusCode, 201);
  assert.equal(savedReport.generalData.visitNumber, 2);
  assert.equal(res.body.data.report.generalData.visitNumber, 2);
});

test('defaults the first visit to the month and increments the previous report', async () => {
  const agencyId = '507f1f77bcf86cd799439012';
  const userId = '507f1f77bcf86cd799439011';
  const savedReports = [];
  let previousReport = null;
  ForReport.findOne = (filter) => {
    if (filter.idempotencyKey) return { select: async () => null };
    const query = {
      select: () => query,
      sort: () => query,
      lean: async () => (filter.agencyPeriod ? null : previousReport),
    };
    return query;
  };
  ForReport.prototype.save = async function save() {
    savedReports.push(this);
    return this;
  };
  Agency.findOne = () => ({
    select: () => ({
      lean: async () => ({
        _id: agencyId,
        nombre: 'Agencia Norte',
        razonSocial: 'Empresa Norte',
        marca: 'Marca',
        fileNameCode: 'AG-NOR',
      }),
    }),
  });
  AgencyMonthlyFiles.findOne = () => ({
    select: () => ({ lean: async () => null }),
  });
  AgencyMonthlyFiles.findOneAndUpdate = async () => ({});

  const createReport = async (inspectionDate, idempotencyKey) => {
    const res = makeResponse();
    await controller.saveReportContent({
      body: {
        agencyId,
        generalData: { inspectionDate, observations: '' },
        environmentalAspects: [],
        evidence: [],
      },
      get: (name) => (name === 'Idempotency-Key' ? idempotencyKey : undefined),
      user: { _id: userId, rol: 'admin' },
    }, res, (error) => { throw error; });
    assert.equal(res.statusCode, 201);
  };

  await createReport('2026-10-23', 'request-key-0001');
  assert.equal(savedReports[0].generalData.visitNumber, 10);

  previousReport = { generalData: { inspectionDate: '2026-10-23', visitNumber: 10 } };
  await createReport('2026-11-23', 'request-key-0002');
  assert.equal(savedReports[1].generalData.visitNumber, 11);

  previousReport = { generalData: { inspectionDate: '2026-12-23', visitNumber: 12 } };
  await createReport('2027-01-23', 'request-key-0003');
  assert.equal(savedReports[2].generalData.visitNumber, 1);

  previousReport = { generalData: { inspectionDate: '2027-01-23', visitNumber: 1 } };
  await createReport('2027-02-23', 'request-key-0004');
  assert.equal(savedReports[3].generalData.visitNumber, 2);
});

test('rejects an update with a stale revision without saving', async () => {
  let saveCalled = false;
  const report = {
    revision: 3,
    status: 'draft',
    generalData: { inspectionDate: '2026-10-23', observations: '' },
    environmentalAspects: [],
    evidence: [],
    save: async () => { saveCalled = true; },
  };
  const res = makeResponse();

  await controller.updateForReport({
    body: {
      expectedRevision: 2,
      generalData: { inspectionDate: '2026-10-23', observations: '' },
      environmentalAspects: [],
      evidence: [],
    },
    forReport: report,
    user: { _id: '507f1f77bcf86cd799439011', rol: 'admin' },
  }, res, (error) => { throw error; });

  assert.equal(res.statusCode, 409);
  assert.match(res.body.message, /cambió desde que lo abriste/i);
  assert.equal(saveCalled, false);
});

test('persists an edited visit number when updating a FOR report', async () => {
  const agencyId = '507f1f77bcf86cd799439012';
  const userId = '507f1f77bcf86cd799439011';
  const report = {
    reportId: 'FOR-12345678-1234-1234-1234-123456789012',
    agencyId,
    agencyPeriod: '2026-10',
    agencyNameSnapshot: 'Agencia Norte',
    agencyFileNameCodeSnapshot: 'AG-NOR',
    revision: 1,
    status: 'draft',
    generalData: {
      companyName: 'Agencia Norte',
      legalName: 'Empresa Norte',
      visitNumber: 4,
      inspectionDate: '2026-10-23',
      observations: '',
    },
    environmentalAspects: [],
    notApplicableCategories: [],
    evidence: [],
    generatedExcel: { status: 'not_requested' },
    drive: {},
    updatedBy: userId,
    save: async () => {},
  };
  Agency.findOne = () => ({
    select: () => ({
      lean: async () => ({
        _id: agencyId,
        nombre: 'Agencia Norte',
        razonSocial: 'Empresa Norte',
        marca: 'Marca',
        fileNameCode: 'AG-NOR',
      }),
    }),
  });
  AgencyMonthlyFiles.findOne = () => ({
    select: () => ({ lean: async () => null }),
  });
  AgencyMonthlyFiles.findOneAndUpdate = async () => ({});

  const res = makeResponse();
  await controller.updateForReport({
    body: {
      expectedRevision: 1,
      generalData: {
        inspectionDate: '2026-10-23',
        observations: '',
        visitNumber: 9,
      },
      environmentalAspects: [],
      evidence: [],
    },
    forReport: report,
    user: { _id: userId, rol: 'admin' },
  }, res, (error) => { throw error; });

  assert.equal(res.statusCode, 200);
  assert.equal(report.generalData.visitNumber, 9);
  assert.equal(res.body.data.report.generalData.visitNumber, 9);
});

test('allows every report-access role to inspect and download an existing FOR Excel', async () => {
  for (const rol of ['user', 'organizador', 'consultor']) {
    const report = {
      revision: 3,
      generatedExcel: {
        status: 'ready',
        reportRevision: 3,
        templateVersion: '1.1',
      },
    };
    const statusResponse = makeResponse();
    await controller.getForReportExcelStatus({
      forReport: report,
      user: { rol },
    }, statusResponse, (error) => { throw error; });
    assert.equal(statusResponse.statusCode, 200, `${rol} should see the file status`);

    const downloadResponse = makeResponse();
    await controller.downloadForReportExcel({
      forReport: report,
      user: { rol },
    }, downloadResponse, (error) => { throw error; });
    assert.equal(downloadResponse.statusCode, 404, `${rol} should reach file availability checks`);
  }
});

test('denies users from editing a previous-period FOR report', async () => {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Mexico_City',
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(new Date());
  const previousMonth = new Date(Date.UTC(
    Number(parts.find(({ type }) => type === 'year')?.value),
    Number(parts.find(({ type }) => type === 'month')?.value) - 2,
    1,
  ));
  const inspectionDate = previousMonth.toISOString().slice(0, 10);
  const res = makeResponse();
  await controller.updateForReport({
    body: {},
    forReport: { revision: 1, generalData: { inspectionDate } },
    user: { _id: '507f1f77bcf86cd799439011', rol: 'user' },
  }, res, (error) => { throw error; });

  assert.equal(res.statusCode, 403);
});

test('requeues a ready report when its generated Excel file is missing', async () => {
  const reportId = `FOR-${crypto.randomUUID()}`;
  const report = {
    _id: '507f1f77bcf86cd799439099',
    reportId,
    agencyId: '507f1f77bcf86cd799439012',
    agencyPeriod: '2026-10',
    agencyNameSnapshot: 'Agencia Norte',
    agencyFileNameCodeSnapshot: 'HYN-SAN-NL',
    revision: 6,
    createdBy: '507f1f77bcf86cd799439011',
    updatedBy: '507f1f77bcf86cd799439011',
    generalData: { inspectionDate: '2026-10-01' },
    generatedExcel: {
      status: 'ready',
      reportRevision: 6,
      templateVersion: '1.1',
      storageProvider: 'local',
      localFileName: `${reportId}-rev-6.xlsx`,
    },
    save: async () => {},
  };
  const monthlyUpdates = [];
  AgencyMonthlyFiles.findOneAndUpdate = async (...args) => {
    monthlyUpdates.push(args);
    return {};
  };
  ForReport.findOneAndUpdate = async () => null;
  const res = makeResponse();

  await controller.queueForReportExcel({
    body: { expectedRevision: 6 },
    forReport: report,
    user: { _id: report.createdBy, rol: 'admin' },
  }, res, (error) => { throw error; });

  assert.equal(res.statusCode, 202);
  assert.equal(report.generatedExcel.status, 'queued');
  assert.equal(report.generatedExcel.storageProvider, 'drive');
  assert.equal(report.generatedExcel.localFileName, '');
  assert.equal(monthlyUpdates.length, 1);
  assert.equal(monthlyUpdates[0][1].$set['archivos.archivo2'].generatedExcelStatus, 'queued');
});

test('requeues a ready report generated with an older template version', async () => {
  const reportId = `FOR-${crypto.randomUUID()}`;
  const report = {
    _id: '507f1f77bcf86cd799439098',
    reportId,
    agencyId: '507f1f77bcf86cd799439012',
    agencyPeriod: '2026-10',
    agencyNameSnapshot: 'Agencia Norte',
    agencyFileNameCodeSnapshot: 'HYN-SAN-NL',
    revision: 6,
    createdBy: '507f1f77bcf86cd799439011',
    updatedBy: '507f1f77bcf86cd799439011',
    generalData: { inspectionDate: '2026-10-01' },
    generatedExcel: {
      status: 'ready',
      reportRevision: 6,
      templateVersion: '1.0',
      storageProvider: 'drive',
      driveFileId: 'old-drive-file',
    },
    save: async () => {},
  };
  const monthlyUpdates = [];
  AgencyMonthlyFiles.findOneAndUpdate = async (...args) => {
    monthlyUpdates.push(args);
    return {};
  };
  ForReport.findOneAndUpdate = async () => null;
  const res = makeResponse();

  await controller.queueForReportExcel({
    body: { expectedRevision: 6 },
    forReport: report,
    user: { _id: report.createdBy, rol: 'admin' },
  }, res, (error) => { throw error; });

  assert.equal(res.statusCode, 202);
  assert.equal(report.generatedExcel.status, 'queued');
  assert.equal(report.generatedExcel.templateVersion, '1.1');
  assert.equal(monthlyUpdates[0][1].$set['archivos.archivo2'].generatedExcelStatus, 'queued');
});
test('requeues a ready report created with an older generator version', async () => {
  const reportId = `FOR-${crypto.randomUUID()}`;
  const report = {
    _id: '507f1f77bcf86cd799439098',
    reportId,
    agencyId: '507f1f77bcf86cd799439012',
    agencyPeriod: '2026-10',
    agencyNameSnapshot: 'Agencia Norte',
    agencyFileNameCodeSnapshot: 'HYN-SAN-NL',
    revision: 6,
    createdBy: '507f1f77bcf86cd799439011',
    updatedBy: '507f1f77bcf86cd799439011',
    generalData: { inspectionDate: '2026-10-01' },
    generatedExcel: {
      status: 'ready',
      reportRevision: 6,
      templateVersion: '1.0',
      storageProvider: 'drive',
      driveFileId: 'old-drive-file',
    },
    save: async () => {},
  };
  const monthlyUpdates = [];
  AgencyMonthlyFiles.findOneAndUpdate = async (...args) => {
    monthlyUpdates.push(args);
    return {};
  };
  ForReport.findOneAndUpdate = async () => null;
  const res = makeResponse();

  await controller.queueForReportExcel({
    body: { expectedRevision: 6 },
    forReport: report,
    user: { _id: report.createdBy, rol: 'admin' },
  }, res, (error) => { throw error; });

  assert.equal(res.statusCode, 202);
  assert.equal(report.generatedExcel.status, 'queued');
  assert.equal(report.generatedExcel.templateVersion, '1.1');
  assert.equal(monthlyUpdates[0][1].$set['archivos.archivo2'].generatedExcelStatus, 'queued');
});
