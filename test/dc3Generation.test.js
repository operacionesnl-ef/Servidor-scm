'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const { PDFPage } = require('pdf-lib');
const ExcelJS = require('exceljs');
const { generarConstancia, nombreArchivo } = require('../src/formatosGeneradores/dc3/services/generardc3');
const { getDc3FolderSegments } = require('../src/formatosGeneradores/dc3/services/dc3Worker');
const {
  generateDc3FromSpreadsheet,
  parseDc3Spreadsheet,
} = require('../src/formatosGeneradores/dc3/services/dc3ExcelImport');
const Dc3Job = require('../src/models/Dc3Job');
const Formulario = require('../src/models/Formulario');
const RegistroFormulario = require('../src/models/RegistroFormulario');
const {
  createDc3Snapshot,
  cancelDc3ExcelBatch,
  enqueueAutomaticDc3Job,
  getDc3Courses,
  getDc3Stats,
  persistVersion,
  prioritizePendingExcelJobs,
  validateDc3Snapshot,
} = require('../src/formatosGeneradores/dc3/services/dc3Service');

const validSnapshot = {
  NOMBRE: 'JUAN PÉREZ LÓPEZ',
  PUESTO: 'SUPERVISOR',
  RAZON_SOCIAL: 'EMPRESA DE EJEMPLO SA DE CV',
  NOMBRE_CURSO: 'SEGURIDAD INDUSTRIAL',
  DURACION_HORAS: '4',
  AREA_TEMATICA: 'HIGIENE Y SEGURIDAD',
  AGENTE_CAPACITADOR: 'ANA GARCÍA',
  CURP: 'GODE561231HDFRRN00',
  RFC: 'ABC010203XYZ',
  FECHA_INICIO: '2026-12-01',
  FECHA_FIN: '2027-12-01',
};

test('parses the participant-list Excel headers and participant rows', async () => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Participantes');
  sheet.addRow([
    'Nombre',
    'CURP',
    'Puesto',
    'Ocupación',
    'Marca',
    'Agencia',
    'Razón social',
    'RFC',
    'Curso',
    'Área temática',
    'Agente capacitador',
    'Fecha inicio',
    'Fecha fin',
    'Duración',
  ]);
  sheet.addRow([
    'Juan Pérez López',
    'GODE561231HDFRRN00',
    'Supervisor',
    'Supervisor',
    'Marca Uno',
    'Agencia Centro',
    'Empresa de ejemplo',
    'ABC010203XYZ',
    'Seguridad industrial',
    'Higiene y Seguridad',
    'Ana García',
    '12/01/2026',
    '12/01/2027',
    '8 horas',
  ]);
  const buffer = Buffer.from(await workbook.xlsx.writeBuffer());

  const rows = await parseDc3Spreadsheet(buffer);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].row, 2);
  assert.equal(rows[0].curp, 'GODE561231HDFRRN00');
  assert.equal(rows[0].puesto, 'Supervisor');
  assert.equal(rows[0].nombreCurso, 'Seguridad industrial');
});

test('accepts a legacy participant-name column without treating it as the course', async () => {
  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Participantes');
  sheet.addRow(['Nombre', 'CURP', 'Puesto', 'Nombre DC3 completo']);
  sheet.addRow(['Persona de prueba', 'XEXX010101MNEXXXA4', 'Supervisor', 'Persona de prueba']);

  const rows = await parseDc3Spreadsheet(Buffer.from(await workbook.xlsx.writeBuffer()));
  assert.equal(rows[0].nombre, 'Persona de prueba');
  assert.equal(rows[0].nombreCurso, '');
});

test('rejects participant Excel files without the required matching columns', async () => {
  const workbook = new ExcelJS.Workbook();
  workbook.addWorksheet('Participantes').addRow(['Nombre', 'Puesto']);
  const buffer = Buffer.from(await workbook.xlsx.writeBuffer());

  await assert.rejects(() => parseDc3Spreadsheet(buffer), /Faltan columnas requeridas/);
});

test('creates a standalone DC3 job from Excel data without a registration', async (context) => {
  const originalCreate = Dc3Job.create;
  const createdJobs = [];
  context.after(() => { Dc3Job.create = originalCreate; });
  Dc3Job.create = async (job) => {
    createdJobs.push(job);
    return { ...job, _id: `job-${createdJobs.length}` };
  };

  const workbook = new ExcelJS.Workbook();
  const sheet = workbook.addWorksheet('Participantes');
  sheet.addRow([
    'Nombre', 'CURP', 'Puesto', 'Ocupación', 'Marca', 'Agencia',
    'Razón social', 'RFC', 'Curso', 'Área temática', 'Agente capacitador',
    'Fecha inicio', 'Fecha fin', 'Duración',
  ]);
  sheet.addRow([
    'Juan Pérez López', 'GODE561231HDFRRN00', 'Supervisor', 'Supervisor',
    'Marca Uno', 'Agencia Centro', 'Empresa de ejemplo', 'ABC010203XYZ',
    'NOM-018-STPS-2015 - Hojas de datos de seguridad y señalización de sustancias químicas peligrosas - (Seguridad e Higiene para el Manejo, Transporte y Almacenamiento de Sustancias Químicas Peligrosas)',
    'Higiene y Seguridad', 'Valor ignorado',
    '12/01/2026', '12/01/2027', '40 horas',
  ]);

  const result = await generateDc3FromSpreadsheet(Buffer.from(await workbook.xlsx.writeBuffer()), {
    requestedBy: 'user-1',
  });

  assert.equal(result.queued, 1);
  assert.equal(result.failed, 0);
  assert.equal(result.data[0].jobId, 'job-1');
  assert.equal(createdJobs[0].source, 'excel');
  assert.equal(createdJobs[0].priority, 100);
  assert.equal(createdJobs[0].registroId, null);
  assert.equal(createdJobs[0].formularioId, null);
  assert.equal(createdJobs[0].batchPosition, 1);
  assert.equal(createdJobs[0].batchTotal, 1);
  assert.equal(createdJobs[0].snapshot.NOMBRE, 'JUAN PÉREZ LÓPEZ');
  assert.equal(createdJobs[0].snapshot.PUESTO, 'SUPERVISOR');
  assert.equal(createdJobs[0].snapshot.OCUPACION, 'SUPERVISOR');
  assert.equal(
    createdJobs[0].snapshot.NOMBRE_CURSO,
    'NOM-018-STPS-2015 - Hojas de datos de seguridad y señalización de sustancias químicas peligrosas - (Seguridad e Higiene para el Manejo, Transporte y Almacenamiento de Sustancias Químicas Peligrosas)',
  );
  assert.equal(createdJobs[0].snapshot.DURACION_HORAS, '8 horas');
  assert.equal(createdJobs[0].snapshot.AGENTE_CAPACITADOR, 'Héctor Arturo Moreno Chapa STPS: MOCH581215NP4');
  assert.equal(createdJobs[0].snapshot.FECHA_INICIO, '2026-12-01');
  assert.equal(createdJobs[0].snapshot.FECHA_FIN, '2027-12-01');
  assert.equal(createdJobs[0].folder.agency, 'AGENCIA CENTRO');
  const template = fs.readFileSync(path.join(
    __dirname,
    '../src/formatosGeneradores/dc3/templates/DC3_Plantilla.pdf',
  ));
  await assert.doesNotReject(() => generarConstancia(createdJobs[0].snapshot, template));
});

test('allows standalone Excel jobs without registration or form references', () => {
  const job = new Dc3Job({
    source: 'excel',
    version: 1,
    idempotencyKey: 'excel:test:2',
    snapshot: validSnapshot,
  });
  assert.equal(job.validateSync(), undefined);
  assert.equal(job.registroId, null);
  assert.equal(job.formularioId, null);
});

test('does not persist Excel job versions as registration documents', async () => {
  await assert.doesNotReject(() => persistVersion({ source: 'excel' }));
});

test('prioritizes and cancels Excel batches without affecting other job sources', async (context) => {
  const originalCountDocuments = Dc3Job.countDocuments;
  const originalUpdateMany = Dc3Job.updateMany;
  context.after(() => {
    Dc3Job.countDocuments = originalCountDocuments;
    Dc3Job.updateMany = originalUpdateMany;
  });

  Dc3Job.countDocuments = async (filter) => (filter.status === 'uploading' ? 1 : 4);
  Dc3Job.updateMany = async (filter) => {
    if (filter.$or) return { modifiedCount: 2 };
    if (filter.status === 'processing') return { modifiedCount: 1 };
    return { modifiedCount: 3 };
  };

  assert.deepEqual(await prioritizePendingExcelJobs(), { pending: 4, prioritized: 2 });
  assert.deepEqual(await cancelDc3ExcelBatch('batch-1'), {
    cancelled: 3,
    cancellationRequested: 1,
    uploading: 1,
  });
});

test('exports the automatic registration queue function', () => {
  assert.equal(typeof enqueueAutomaticDc3Job, 'function');
});

test('returns participant totals from DC3 statistics', async () => {
  const originalCountDocuments = Dc3Job.countDocuments;
  const originalFindOne = Dc3Job.findOne;
  const originalRegistrationCount = RegistroFormulario.countDocuments;
  const originalFormCount = Formulario.countDocuments;

  Dc3Job.countDocuments = async () => 0;
  Dc3Job.findOne = () => ({
    sort() { return this; },
    select() { return this; },
    lean: async () => null,
  });
  RegistroFormulario.countDocuments = async () => 17;
  Formulario.countDocuments = async () => 3;

  try {
    const stats = await getDc3Stats();
    assert.equal(stats.totalParticipantes, 17);
    assert.equal(stats.totalCursos, 3);
  } finally {
    Dc3Job.countDocuments = originalCountDocuments;
    Dc3Job.findOne = originalFindOne;
    RegistroFormulario.countDocuments = originalRegistrationCount;
    Formulario.countDocuments = originalFormCount;
  }
});

test('returns participant counts for DC3 courses', async () => {
  const originalFormFind = Formulario.find;
  const originalRegistrationAggregate = RegistroFormulario.aggregate;
  const originalJobAggregate = Dc3Job.aggregate;

  Formulario.find = () => ({
    select() { return this; },
    sort() { return this; },
    lean: async () => [{ _id: 'form-1', tituloCurso: 'Curso de prueba' }],
  });
  RegistroFormulario.aggregate = async () => [{ _id: 'form-1', participants: 2 }];
  Dc3Job.aggregate = async () => [{
    _id: { formularioId: 'form-1', status: 'completed' },
    count: 1,
  }];

  try {
    const [course] = await getDc3Courses();
    assert.equal(course.participantes, 2);
    assert.equal(course.generados, 1);
    assert.equal(course.avance, 50);
  } finally {
    Formulario.find = originalFormFind;
    RegistroFormulario.aggregate = originalRegistrationAggregate;
    Dc3Job.aggregate = originalJobAggregate;
  }
});

test('normalizes a registration snapshot to DC3 fields and retains Drive grouping values', () => {
  const registration = {
    _id: 'registro-1',
    formularioId: 'formulario-1',
    fechaRegistro: new Date('2026-12-01T14:00:00Z'),
    trabajador: {
      nombreCompleto: 'Juan Pérez López',
      curp: 'GODE561231HDFRRN00',
      puesto: 'Supervisor',
      agenteCapacitador: 'Ana García',
    },
    datosAgencia: {
      nombreAgencia: 'Agencia Centro',
      razonSocial: 'Empresa de ejemplo',
      rfc: 'ABC010203XYZ',
    },
    marcaId: 'Marca Uno',
    datosConstancia: {
      nombreCurso: 'Seguridad industrial',
      areaTematica: 'Higiene y Seguridad',
      fechaInicioVigencia: new Date('2026-12-01T06:00:00Z'),
      fechaFinVigencia: new Date('2027-12-01T06:00:00Z'),
      duracionHoras: 4,
    },
  };
  const snapshot = createDc3Snapshot(registration, { entidadFederativa: 'Nuevo León', ciudad: 'Monterrey' });

  assert.equal(snapshot.NOMBRE, 'JUAN PÉREZ LÓPEZ');
  assert.equal(snapshot.PUESTO, 'SUPERVISOR');
  assert.equal(snapshot.OCUPACION, snapshot.PUESTO);
  assert.equal(snapshot.DURACION_HORAS, '8 horas');
  assert.equal(snapshot.AGENTE_CAPACITADOR, 'Héctor Arturo Moreno Chapa STPS: MOCH581215NP4');
  assert.equal(snapshot.CURP, 'GODE561231HDFRRN00');
  assert.equal(snapshot.RFC, 'ABC010203XYZ');
  assert.equal(snapshot.FECHA_INICIO, '2026-12-01');
  assert.equal(snapshot.MARCA, 'Marca Uno');
  assert.equal(snapshot.ESTADO, 'Nuevo León');
  assert.deepEqual(validateDc3Snapshot(snapshot), {});
});

test('rejects invalid CURP, RFC, missing fields, and impossible dates before PDF generation', () => {
  const invalid = {
    ...validSnapshot,
    CURP: 'INVALIDA',
    RFC: '123',
    FECHA_INICIO: '2026-02-31',
    NOMBRE_CURSO: '',
  };

  const errors = validateDc3Snapshot(invalid);
  assert.match(errors.CURP, /CURP/);
  assert.match(errors.RFC, /RFC/);
  assert.match(errors.FECHA_INICIO, /válida/);
  assert.match(errors.NOMBRE_CURSO, /obligatorio/);
});

test('generates a PDF from the versioned template and refuses incomplete or overflowing data', async () => {
  const template = fs.readFileSync(path.join(
    __dirname,
    '../src/formatosGeneradores/dc3/templates/DC3_Plantilla.pdf',
  ));
  const generated = await generarConstancia(validSnapshot, template);
  assert.equal(Buffer.from(generated).subarray(0, 4).toString(), '%PDF');
  await assert.rejects(() => generarConstancia({}, template), /NOMBRE es obligatorio/);
  await assert.rejects(
    () => generarConstancia({ ...validSnapshot, NOMBRE: 'N'.repeat(200) }, template),
    /NOMBRE excede el espacio/,
  );
});

test('draws the puesto value in both occupation and position fields', async () => {
  const template = fs.readFileSync(path.join(
    __dirname,
    '../src/formatosGeneradores/dc3/templates/DC3_Plantilla.pdf',
  ));
  const originalDrawText = PDFPage.prototype.drawText;
  const renderedValues = [];
  PDFPage.prototype.drawText = function drawText(text, options) {
    if (text === 'SUPERVISOR') renderedValues.push(text);
    return originalDrawText.call(this, text, options);
  };

  try {
    await generarConstancia({
      ...validSnapshot,
      OCUPACION: 'VALOR DIFERENTE',
    }, template);
    assert.deepEqual(renderedValues, ['SUPERVISOR', 'SUPERVISOR']);
  } finally {
    PDFPage.prototype.drawText = originalDrawText;
  }
});

test('wraps long course titles in two lines and rejects titles requiring more', async () => {
  const template = fs.readFileSync(path.join(
    __dirname,
    '../src/formatosGeneradores/dc3/templates/DC3_Plantilla.pdf',
  ));
  const twoLineTitle = 'NOM-018-STPS-2015 - HOJAS DE DATOS DE SEGURIDAD Y SEÑALIZACIÓN DE SUSTANCIAS QUÍMICAS PELIGROSAS - (SEGURIDAD E HIGIENE PARA EL MANEJO, TRANSPORTE Y ALMACENAMIENTO DE SUSTANCIAS QUÍMICAS PELIGROSAS)';
  const threeLineTitle = Array(60).fill('SEGURIDAD').join(' ');

  await assert.doesNotReject(() => generarConstancia({
    ...validSnapshot,
    NOMBRE_CURSO: twoLineTitle,
  }, template));
  await assert.rejects(() => generarConstancia({
    ...validSnapshot,
    NOMBRE_CURSO: threeLineTitle,
  }, template), /NOMBRE_CURSO excede el máximo de 2 renglones/);
});

test('uses 11-point text for one-line course names and 9-point text when wrapped', async () => {
  const template = fs.readFileSync(path.join(
    __dirname,
    '../src/formatosGeneradores/dc3/templates/DC3_Plantilla.pdf',
  ));
  const originalDrawText = PDFPage.prototype.drawText;
  const courseDraws = [];
  PDFPage.prototype.drawText = function drawText(text, options) {
    if (String(text).startsWith('CURSO PRUEBA') || String(text).startsWith('SEGURIDAD')) {
      courseDraws.push({ text, size: options.size });
    }
    return originalDrawText.call(this, text, options);
  };

  try {
    await generarConstancia({ ...validSnapshot, NOMBRE_CURSO: 'CURSO PRUEBA' }, template);
    assert.deepEqual(courseDraws, [{ text: 'CURSO PRUEBA', size: 11 }]);

    courseDraws.length = 0;
    await generarConstancia({
      ...validSnapshot,
      NOMBRE_CURSO: Array(18).fill('SEGURIDAD').join(' '),
    }, template);
    assert.equal(courseDraws.length, 2);
    assert.ok(courseDraws.every(({ size }) => size === 9));
  } finally {
    PDFPage.prototype.drawText = originalDrawText;
  }
});

test('uses fixed duration and instructor values when generating a DC3', async () => {
  const template = fs.readFileSync(path.join(
    __dirname,
    '../src/formatosGeneradores/dc3/templates/DC3_Plantilla.pdf',
  ));
  const generated = await generarConstancia({
    ...validSnapshot,
    DURACION_HORAS: '',
    AGENTE_CAPACITADOR: '',
  }, template);

  assert.equal(Buffer.from(generated).subarray(0, 4).toString(), '%PDF');
});

test('normalizes DC3 file names and rejects an empty participant name', () => {
  assert.equal(nombreArchivo('Roberto Carlos Molina'), 'DC3_ROBERTO_CARLOS_MOLINA.pdf');
  assert.equal(nombreArchivo('José de la Cruz'), 'DC3_JOSE_DE_LA_CRUZ.pdf');
  assert.throws(() => nombreArchivo('  '), /nombre del participante es obligatorio/);
});

test('builds the DC3 Drive path from year, month, course, state, brand, and city', () => {
  assert.deepEqual(getDc3FolderSegments({
    folder: {
      year: '2026',
      month: '12',
      course: 'Seguridad industrial',
      state: 'Nuevo León',
      brand: 'Marca Uno',
      agency: 'Agencia Centro',
      city: 'Monterrey',
    },
  }), ['DC3', '2026', '12', 'Seguridad industrial', 'Nuevo Leon', 'Marca Uno', 'Monterrey']);
});
