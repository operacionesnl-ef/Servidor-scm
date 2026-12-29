'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const {
  resolveAgencyAttachments,
  resolveAgencyMailRecipients,
  getInspectionRecipientUpdates,
} = require('../src/controllers/mailJobController');

test('inspection emails use only the configured addresses and never add CC or CCO', () => {
  const recipients = resolveAgencyMailRecipients({
    correo: 'gerente@example.com',
    correoInspeccion: [' Inspeccion@example.com ', 'auditoria@example.com'],
    cc: ['agencia-cc@example.com'],
    cco: ['agencia-cco@example.com'],
  }, {
    cc: ['plantilla-cc@example.com'],
    cco: ['plantilla-cco@example.com'],
  }, true);

  assert.deepEqual(recipients, {
    correo: 'inspeccion@example.com, auditoria@example.com',
    cc: [],
    cco: [],
    errors: {},
  });
});

test('inspection mail recipient resolution rejects empty and malformed inspection lists', () => {
  assert.deepEqual(
    resolveAgencyMailRecipients({ correo: 'manager@example.com', correoInspeccion: [] }, {}, true),
    {
      correo: '',
      cc: [],
      cco: [],
      errors: { correoInspeccion: 'At least one inspection email address is required' },
    },
  );
  assert.deepEqual(
    resolveAgencyMailRecipients({ correoInspeccion: ['not-an-address'] }, {}, true),
    {
      correo: '',
      cc: [],
      cco: [],
      errors: { 'correoInspeccion.0': 'Must be a valid email address' },
    },
  );
});

test('inspection job resume refreshes only pending recipients from agency configuration', () => {
  const job = {
    recipients: [
      { agencyId: 'sent-agency', inspectionVisitKey: 'visit-sent' },
      { agencyId: 'retry-agency', inspectionVisitKey: 'visit-retry' },
    ],
    results: [
      { status: 'sent' },
      { status: 'failed', retryable: true },
    ],
  };
  const agencies = [{
    _id: 'retry-agency',
    nombre: 'Agencia Centro',
    correoInspeccion: ['inspeccion@example.com', 'auditoria@example.com'],
  }];

  assert.deepEqual(getInspectionRecipientUpdates(job, agencies), {
    updates: [{
      index: 1,
      correo: 'inspeccion@example.com, auditoria@example.com',
      cc: [],
      cco: [],
    }],
    error: '',
  });
});

test('regular mail keeps the existing manager, CC, and CCO recipients', () => {
  assert.deepEqual(
    resolveAgencyMailRecipients({
      correo: 'Manager@example.com',
      cc: ['agency-cc@example.com'],
      cco: [],
    }, {
      cc: ['template-cc@example.com'],
      cco: ['template-cco@example.com'],
    }, false),
    {
      correo: 'manager@example.com',
      cc: ['template-cc@example.com', 'agency-cc@example.com'],
      cco: ['template-cco@example.com'],
      errors: {},
    },
  );
});

test('does not require an optional agency attachment when it is absent', () => {
  const agency = { nombre: 'Agencia Norte', archivos: {} };
  const template = {
    archivosIndividuales: ['ANX'],
    archivosOpcionales: ['ANX'],
  };

  assert.deepEqual(resolveAgencyAttachments(agency, template), []);
});

test('includes available optional files and keeps required files attached', () => {
  const agency = {
    nombre: 'Agencia Norte',
    archivos: {
      archivo1: {
        driveId: 'drive-anx',
        nombre: 'ANX-anexo-2026-10.pptx',
        periodYear: 2026,
        periodMonth: 10,
      },
      archivo2: { driveId: 'drive-for' },
    },
  };
  const template = {
    archivosIndividuales: ['ANX', 'FOR'],
    archivosOpcionales: ['ANX'],
  };

  assert.deepEqual(resolveAgencyAttachments(agency, template, 2026, 10), [
    { code: 'ANX', driveId: 'drive-anx', nombre: 'ANX-anexo-2026-10.pptx', optional: true },
    { code: 'FOR', driveId: 'drive-for', nombre: 'FOR.pdf' },
  ]);
});

test('omits an optional file whose saved period does not match the email period', () => {
  const agency = {
    nombre: 'Agencia Toyota Victoria',
    archivos: {
      archivo1: {
        driveId: 'drive-anx',
        nombre: 'ANX-FOT-TOY-(27-07-26)-(27-08-26).pptx',
        periodYear: 2026,
        periodMonth: 7,
      },
      archivo2: {
        driveId: 'drive-for',
        nombre: 'FOR-AUD-AMB-TOY-(14-09-26)-(14-10-26).xlsx',
        periodYear: 2026,
        periodMonth: 9,
      },
    },
  };
  const template = {
    archivosIndividuales: ['ANX', 'FOR'],
    archivosOpcionales: ['ANX'],
  };

  assert.deepEqual(resolveAgencyAttachments(agency, template, 2026, 9), [
    { code: 'FOR', driveId: 'drive-for', nombre: 'FOR-AUD-AMB-TOY-(14-09-26)-(14-10-26).xlsx' },
  ]);
});

test('omits an optional file when its period cannot be validated', () => {
  const agency = {
    nombre: 'Agencia Norte',
    archivos: {
      archivo1: { driveId: 'drive-anx', nombre: 'ANX-anexo.pdf' },
    },
  };
  const template = {
    archivosIndividuales: ['ANX'],
    archivosOpcionales: ['ANX'],
  };

  assert.deepEqual(resolveAgencyAttachments(agency, template, 2026, 10), []);
});

test('treats ANX as optional even when the template does not mark it', () => {
  const template = { archivosIndividuales: ['REP', 'ANX'], archivosOpcionales: [] };
  const archivo3 = { driveId: 'drive-rep', nombre: 'REP-2026-10.xlsx', periodYear: 2026, periodMonth: 10 };

  assert.deepEqual(
    resolveAgencyAttachments({ nombre: 'Agencia Norte', archivos: { archivo3 } }, template, 2026, 10),
    [{ code: 'REP', driveId: 'drive-rep', nombre: 'REP-2026-10.xlsx' }],
  );
});

test('does not omit a required file just because its period differs', () => {
  const agency = {
    nombre: 'Agencia Norte',
    archivos: {
      archivo3: {
        driveId: 'drive-rep',
        nombre: 'REP-reporte-2026-07.pdf',
        periodYear: 2026,
        periodMonth: 7,
      },
    },
  };
  const template = {
    archivosIndividuales: ['REP'],
    archivosOpcionales: [],
  };

  assert.deepEqual(resolveAgencyAttachments(agency, template, 2026, 10), [
    { code: 'REP', driveId: 'drive-rep', nombre: 'REP-reporte-2026-07.pdf' },
  ]);
});

test('continues to reject an absent required agency attachment', () => {
  const agency = { nombre: 'Agencia Norte', archivos: {} };
  const template = {
    archivosIndividuales: ['REP'],
    archivosOpcionales: [],
  };

  assert.throws(
    () => resolveAgencyAttachments(agency, template),
    /Falta el archivo REP para Agencia Norte/,
  );
});

const bothSourcesAgency = {
  nombre: 'Agencia Norte',
  archivos: {
    archivo2: {
      mode: 'drive',
      driveId: 'drive-for',
      nombre: 'FOR-drive.xlsx',
      systemReportId: 'FOR-1',
      systemDriveId: 'system-for',
      systemNombre: 'FOR-sistema.xlsx',
      generatedExcelStatus: 'ready',
      reportRevision: 1,
      generatedExcelRevision: 1,
    },
  },
};
const forTemplate = { archivosIndividuales: ['FOR'], archivosOpcionales: [] };

test('attaches the system file by default and the Drive file when the user chose it', () => {
  assert.deepEqual(resolveAgencyAttachments(bothSourcesAgency, forTemplate, 2026, 12), [
    { code: 'FOR', driveId: 'system-for', nombre: 'FOR-sistema.xlsx' },
  ]);
  assert.deepEqual(resolveAgencyAttachments({
    ...bothSourcesAgency,
    fuentesPrincipales: { archivo2: 'drive' },
  }, forTemplate, 2026, 12), [
    { code: 'FOR', driveId: 'drive-for', nombre: 'FOR-drive.xlsx' },
  ]);
});

test('does not silently send the Drive file when the chosen system file is not generated', () => {
  const file = { ...bothSourcesAgency.archivos.archivo2, generatedExcelStatus: 'failed' };
  assert.throws(
    () => resolveAgencyAttachments({
      ...bothSourcesAgency,
      archivos: { archivo2: file },
      fuentesPrincipales: { archivo2: 'system' },
    }, forTemplate, 2026, 12),
    /^Error: Falta el archivo FOR para Agencia Norte: el principal es el del Sistema y no está generado/,
  );
});
