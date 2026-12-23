'use strict';

const assert = require('node:assert/strict');
const { afterEach, test } = require('node:test');
const ForReport = require('../src/formatosGeneradores/for/models/ForReport');
const AgencyMonthlyFiles = require('../src/models/AgencyMonthlyFiles');
const { TEMPLATE_VERSION } = require('../src/formatosGeneradores/for/services/forReportExcelGenerator');
const { invalidateStaleGeneratedExcels } = require('../src/formatosGeneradores/for/services/forReportExcelWorker');

const originalReportFind = ForReport.find;
const originalReportUpdateMany = ForReport.updateMany;
const originalMonthlyUpdateMany = AgencyMonthlyFiles.updateMany;

afterEach(() => {
  ForReport.find = originalReportFind;
  ForReport.updateMany = originalReportUpdateMany;
  AgencyMonthlyFiles.updateMany = originalMonthlyUpdateMany;
});

test('invalidates ready Excel files made with an older generator version', async () => {
  const report = {
    _id: '507f1f77bcf86cd799439099',
    reportId: 'FOR-12345678-1234-1234-1234-123456789012',
  };
  let reportFilter;
  let reportUpdate;
  const monthlyUpdates = [];
  ForReport.find = (filter) => {
    reportFilter = filter;
    return {
      select: () => ({ lean: async () => [report] }),
    };
  };
  ForReport.updateMany = async (filter, update) => {
    reportUpdate = { filter, update };
    return { modifiedCount: 1 };
  };
  AgencyMonthlyFiles.updateMany = async (filter, update) => {
    monthlyUpdates.push([filter, update]);
    return { modifiedCount: 1 };
  };

  const invalidatedCount = await invalidateStaleGeneratedExcels();

  assert.equal(invalidatedCount, 1);
  assert.deepEqual(reportFilter['generatedExcel.templateVersion'], { $ne: TEMPLATE_VERSION });
  assert.equal(reportUpdate.update.$set['generatedExcel.status'], 'not_requested');
  assert.equal(reportUpdate.update.$set['generatedExcel.templateVersion'], TEMPLATE_VERSION);
  assert.equal(reportUpdate.update.$set['generatedExcel.driveFileId'], '');
  const [[systemOnlyFilter, systemOnlyUpdate], [monthlyFilter, monthlyUpdate]] = monthlyUpdates;
  assert.equal(systemOnlyFilter['archivos.archivo2.mode'], 'system');
  assert.equal(systemOnlyUpdate.$set['archivos.archivo2.driveId'], '');
  assert.deepEqual(monthlyFilter['archivos.archivo2.systemReportId'], { $in: [report.reportId] });
  // El archivo de Drive vinculado al mismo formato no caduca con el generador.
  assert.equal(monthlyUpdate.$set['archivos.archivo2.driveId'], undefined);
  assert.equal(monthlyUpdate.$set['archivos.archivo2.systemDriveId'], '');
  assert.equal(monthlyUpdate.$set['archivos.archivo2.generatedExcelStatus'], 'not_requested');
  assert.equal(monthlyUpdate.$set['archivos.archivo2.generatedExcelTemplateVersion'], '');
});
