'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  getPrincipalSource,
  hasIndependentDriveFile,
  resolvePrincipalFile,
} = require('../src/utils/monthlyFileSources');

test('recognizes legacy Drive files and distinguishes the system-generated Drive output', () => {
  assert.equal(hasIndependentDriveFile({ driveId: 'legacy-drive-file' }), true);
  assert.equal(hasIndependentDriveFile({ mode: 'drive', driveId: 'manual-drive-file' }), true);
  assert.equal(hasIndependentDriveFile({
    mode: 'system',
    systemReportId: 'REV-report',
    driveId: 'generated-drive-file',
    systemDriveId: 'generated-drive-file',
  }), false);
  assert.equal(hasIndependentDriveFile({
    systemReportId: 'REV-report',
    driveId: 'generated-drive-file',
    systemDriveId: 'generated-drive-file',
  }), false);
  assert.equal(hasIndependentDriveFile({
    mode: 'system',
    systemReportId: 'REV-report',
    driveId: 'manual-drive-file',
    systemDriveId: 'generated-drive-file',
  }), true);
});

const driveOnly = { mode: 'drive', driveId: 'drive-file', nombre: 'FOR-drive.xlsx', systemReportId: '' };
const systemOnly = {
  mode: 'system', systemReportId: 'FOR-1', driveId: 'system-file', nombre: 'FOR-sistema.xlsx',
  generatedExcelStatus: 'ready', reportRevision: 2, generatedExcelRevision: 2,
};
const both = {
  ...driveOnly, systemReportId: 'FOR-1', systemDriveId: 'system-file', systemNombre: 'FOR-sistema.xlsx',
  generatedExcelStatus: 'ready', reportRevision: 2, generatedExcelRevision: 2,
};

test('the only existing source is the principal one, whatever was chosen before', () => {
  assert.equal(getPrincipalSource('archivo2', driveOnly), 'drive');
  assert.equal(getPrincipalSource('archivo2', driveOnly, 'system'), 'drive');
  assert.equal(getPrincipalSource('archivo2', systemOnly), 'system');
  assert.equal(getPrincipalSource('archivo2', systemOnly, 'drive'), 'system');
});

test('with both sources the system file goes first unless the user chose Drive', () => {
  assert.equal(getPrincipalSource('archivo2', both), 'system');
  assert.equal(getPrincipalSource('archivo2', both, 'drive'), 'drive');
  assert.equal(getPrincipalSource('archivo2', both, 'system'), 'system');
  assert.equal(getPrincipalSource('archivo2', { ...both, generatedExcelStatus: 'processing' }), 'system');
});

test('a system report without its generated file does not displace the Drive file by itself', () => {
  const draft = { ...both, generatedExcelStatus: 'not_requested', generatedExcelRevision: 0, systemDriveId: '' };
  assert.equal(getPrincipalSource('archivo2', draft), 'drive');
  assert.equal(getPrincipalSource('archivo2', { ...both, reportRevision: 3 }), 'drive');
  assert.equal(getPrincipalSource('archivo2', draft, 'system'), 'system');
  assert.deepEqual(resolvePrincipalFile('archivo2', draft, 'system'), { source: 'system', file: null });
});

test('without files the system goes first and the saved choice is respected', () => {
  assert.equal(getPrincipalSource('archivo2', null), 'system');
  assert.equal(getPrincipalSource('archivo2', undefined, 'drive'), 'drive');
  assert.deepEqual(resolvePrincipalFile('archivo2', null), { source: 'system', file: null });
});

test('resolves the ANX state from its own generation fields', () => {
  const anx = {
    ...both, generatedExcelStatus: 'not_requested', generatedAnxStatus: 'ready', generatedAnxRevision: 2,
  };
  assert.equal(getPrincipalSource('archivo1', anx), 'system');
  assert.equal(resolvePrincipalFile('archivo1', anx).file.driveId, 'system-file');
  assert.equal(resolvePrincipalFile('archivo1', anx, 'drive').file.driveId, 'drive-file');
});
