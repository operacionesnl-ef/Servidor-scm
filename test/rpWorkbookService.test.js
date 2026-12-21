'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const ExcelJS = require('exceljs');
const JSZip = require('jszip');
const {
  addMonthSheet,
  detectLayout,
  excelSerialToDate,
  loadWorkbook,
  monthDetails,
  readRpMonth,
  writeRpMonth,
  writeWorkbookBuffer,
} = require('../src/formatosGeneradores/bitacoras/rpWorkbookService');

const templateDirectory = path.join(
  __dirname,
  '..',
  'src',
  'formatosGeneradores',
  'bitacoras',
  'templates',
);
const templateName = fs.readdirSync(templateDirectory)
  .find((name) => /\.xlsx$/i.test(name) && name.toLocaleLowerCase('es-MX').includes('plantilla'));
const templatePath = templateName ? path.join(templateDirectory, templateName) : '';

async function openTemplate() {
  assert.ok(templatePath, 'RP template workbook should be available');
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.readFile(templatePath);
  return workbook;
}

function record(index) {
  return {
    recordKey: `new-${index}`,
    sourceRow: null,
    wasteName: `Residuo ${index}`,
    containerType: 'Tambor',
    quantityKg: index,
    hazardCodes: {
      C: false,
      R: false,
      E: false,
      T: index % 2 === 0,
      Te: false,
      Th: false,
      Tt: false,
      I: true,
      B: false,
      M: false,
    },
    generationArea: 'Taller',
    entryDate: '2026-01-07',
    exitDate: null,
    nextManagementPhase: 'Transporte',
    serviceProviderName: 'Prestador',
    authorizationNumber: '001-02',
    manifestNumber: '00042',
    warnings: [],
  };
}

test('recognizes Spanish month names with accents and optional years', () => {
  assert.deepEqual(monthDetails('  SEPTIÉMBRE 2026 '), { month: 9, year: 2026 });
  assert.deepEqual(monthDetails('Enero'), { month: 1, year: null });
  assert.equal(monthDetails('COPIA'), null);
});

test('converts Excel serial dates using the workbook date system', () => {
  assert.equal(excelSerialToDate(1).toISOString().slice(0, 10), '1900-01-01');
  assert.equal(excelSerialToDate(60).toISOString().slice(0, 10), '1900-02-28');
  assert.equal(excelSerialToDate(61).toISOString().slice(0, 10), '1900-03-01');
  assert.equal(excelSerialToDate(0, true).toISOString().slice(0, 10), '1904-01-01');
});

test('interprets partial rows, preserves unknown CPR values, and skips empty gaps', async () => {
  const workbook = await openTemplate();
  const sheet = workbook.getWorksheet('Plantilla');
  sheet.name = 'Enero';
  sheet.getCell('C1').value = 'BITÁCORA DE RESIDUOS PELIGROSOS - Enero 2026';
  sheet.getCell('C13').value = 'Aceite usado';
  sheet.getCell('E13').value = 12.5;
  sheet.getCell('F13').value = 'x';
  sheet.getCell('Q13').value = new Date(Date.UTC(2026, 0, 7));
  sheet.getCell('U13').value = '0005-A';
  sheet.getCell('V13').value = '00042';
  sheet.getCell('C15').value = 'Residuo parcial';
  sheet.getCell('H15').value = '?';

  const result = readRpMonth(workbook, { agencyId: 'agency-1', year: 2026, month: 1 });
  assert.equal(result.records.length, 2);
  assert.equal(result.records[0].entryDate, '2026-01-07');
  assert.equal(result.records[0].hazardCodes.C, true);
  assert.equal(result.records[0].authorizationNumber, '0005-A');
  assert.equal(result.records[0].manifestNumber, '00042');
  assert.deepEqual(result.records[1].rawHazardCodes, { E: '?' });
  assert.equal(result.records[1].quantityKg, null);
  assert.equal(result.records[1].sourceRow, 15);
  assert.equal(result.warnings[0].code, 'UNKNOWN_CPR_VALUE');
});

test('accepts historical uppercase month sheets when their RP title omits a period', async () => {
  const workbook = await openTemplate();
  const january = workbook.getWorksheet('Plantilla');
  january.name = 'ENERO';
  january.getCell('C1').value = 'BITÁCORA DE RESIDUOS PELIGROSOS';
  january.getCell('C13').value = 'Aceite usado';

  const result = readRpMonth(workbook, { agencyId: 'agency-1', year: 2026, month: 1 });
  assert.equal(result.sheetName, 'ENERO');
  assert.equal(result.records[0].wasteName, 'Aceite usado');
});

test('rejects a historical sheet whose title explicitly identifies another period', async () => {
  const workbook = await openTemplate();
  const january = workbook.getWorksheet('Plantilla');
  january.name = 'ENERO';
  january.getCell('C1').value = 'BITÁCORA DE RESIDUOS PELIGROSOS - Enero 2025';

  assert.throws(
    () => readRpMonth(workbook, { year: 2026, month: 1 }),
    { code: 'RP_LAYOUT_INCOMPATIBLE' },
  );
});

test('creates a monthly sheet from the template and grows rows before the dynamic footer', async () => {
  const workbook = await openTemplate();
  const added = addMonthSheet(workbook, 2, 2026);
  assert.equal(added.created, true);
  assert.equal(added.sheet.name, 'Febrero');
  assert.match(String(added.sheet.getCell('C1').value), /Febrero 2026/);
  assert.ok(Object.values(added.sheet._merges).some((merge) => merge.range === 'F24:U24'));

  const records = Array.from({ length: 11 }, (_, index) => record(index + 1));
  const result = writeRpMonth(added.sheet, {
    month: 2,
    year: 2026,
    responsibleTechnicalName: 'Responsable RP',
    records,
  });
  assert.equal(result.layout.footerRow, 24);
  assert.equal(result.layout.responsibleCell, 'F25');
  assert.equal(added.sheet.getCell('C23').value, 'Residuo 11');
  assert.equal(added.sheet.getCell('M23').value, 'X');
  assert.equal(added.sheet.getCell('Q23').value.toISOString().slice(0, 10), '2026-01-07');
  assert.equal(added.sheet.getCell('U23').value, '001-02');
  assert.equal(added.sheet.getCell('V23').value, '00042');
  assert.equal(added.sheet.getCell('C24').value, 'Total');
  assert.equal(added.sheet.getCell('F24').value, 'Nombre del responsable técnico de la bitácora ');
  assert.equal(added.sheet.getCell('F25').value, 'Responsable RP');

  const roundTrip = await loadWorkbook(Buffer.from(await workbook.xlsx.writeBuffer()));
  const reloadedSheet = roundTrip.getWorksheet('Febrero');
  assert.equal(detectLayout(reloadedSheet, { month: 2, year: 2026 }).footerRow, 24);
  assert.ok(Object.values(reloadedSheet._merges)
    .some((merge) => merge.range === 'F25:U25'));
  assert.equal(readRpMonth(roundTrip, { year: 2026, month: 2 }).records.length, 11);
});

test('adds months chronologically from the server template and preserves auxiliary sheets', async () => {
  const templateWorkbook = await openTemplate();
  const annualWorkbook = new ExcelJS.Workbook();
  annualWorkbook.addWorksheet('Notas');

  const december = addMonthSheet(annualWorkbook, 12, 2026, templateWorkbook);
  const march = addMonthSheet(annualWorkbook, 3, 2026, templateWorkbook);
  const january = addMonthSheet(annualWorkbook, 1, 2026, templateWorkbook);

  assert.equal(december.created, true);
  assert.equal(march.created, true);
  assert.equal(january.created, true);
  assert.equal(march.sheet.name, 'Marzo');
  assert.match(String(march.sheet.getCell('C1').value), /Marzo 2026/);
  assert.doesNotThrow(() => detectLayout(march.sheet, { month: 3, year: 2026 }));
  assert.ok(Object.values(march.sheet._merges)
    .some((merge) => merge.range === 'F24:U24'));
  assert.equal(annualWorkbook.getWorksheet('Plantilla'), undefined);
  assert.deepEqual(
    annualWorkbook.worksheets.map((sheet) => sheet.name),
    ['Enero', 'Marzo', 'Diciembre', 'Notas'],
  );
  const savedWorkbook = await loadWorkbook(await writeWorkbookBuffer(annualWorkbook));
  assert.deepEqual(
    savedWorkbook.worksheets.map((sheet) => sheet.name),
    ['Enero', 'Marzo', 'Diciembre', 'Notas'],
  );
});

test('hides unused template rows and reveals rows as records are added', async () => {
  const workbook = await openTemplate();
  const { sheet } = addMonthSheet(workbook, 3, 2026);
  assert.equal(sheet.getRow(13).hidden, true);
  assert.equal(sheet.getRow(22).hidden, true);

  writeRpMonth(sheet, {
    month: 3,
    year: 2026,
    responsibleTechnicalName: null,
    records: [record(1), record(2)],
  });
  assert.equal(sheet.getRow(13).hidden, false);
  assert.equal(sheet.getRow(14).hidden, false);
  assert.equal(sheet.getRow(15).hidden, true);
  assert.equal(sheet.getRow(22).hidden, true);

  writeRpMonth(sheet, {
    month: 3,
    year: 2026,
    responsibleTechnicalName: null,
    records: [record(1), record(2), record(3), record(4)],
  });
  assert.equal(sheet.getRow(16).hidden, false);
  assert.equal(sheet.getRow(17).hidden, true);

  const roundTrip = await loadWorkbook(Buffer.from(await workbook.xlsx.writeBuffer()));
  const reloadedSheet = roundTrip.getWorksheet('Marzo');
  assert.equal(reloadedSheet.getRow(16).hidden, false);
  assert.equal(reloadedSheet.getRow(17).hidden, true);
});

test('writes hidden row flags in the boolean format recognized by the Excel preview', async () => {
  const workbook = await openTemplate();
  const sheet = workbook.getWorksheet('Plantilla');
  sheet.name = 'Abril';
  sheet.getCell('C1').value = 'BITÁCORA DE RESIDUOS PELIGROSOS - Abril 2026';
  sheet.getCell('C13').value = 'Residuo anterior 1';
  sheet.getCell('C14').value = 'Residuo anterior 2';
  sheet.getCell('C15').value = 'Residuo anterior 3';
  writeRpMonth(sheet, {
    month: 4,
    year: 2026,
    responsibleTechnicalName: null,
    records: [record(1)],
  });

  const zip = await JSZip.loadAsync(await writeWorkbookBuffer(workbook));
  const worksheetFiles = Object.values(zip.files).filter((file) => (
    !file.dir && /^xl\/worksheets\/[^/]+\.xml$/i.test(file.name)
  ));
  const worksheetXml = await Promise.all(worksheetFiles.map((file) => file.async('string')));
  assert.ok(worksheetXml.some((xml) => (
    /<row\b(?=[^>]*\br="14")(?=[^>]*\bhidden="true")[^>]*>/.test(xml)
  )));

  const roundTrip = await loadWorkbook(await writeWorkbookBuffer(workbook));
  assert.equal(roundTrip.getWorksheet('Abril').getRow(14).hidden, true);
});

test('keeps unrecognized CPR cell values when writing an otherwise edited record', async () => {
  const workbook = await openTemplate();
  const sheet = workbook.getWorksheet('Plantilla');
  sheet.name = 'Enero';
  sheet.getCell('C1').value = 'BITÁCORA DE RESIDUOS PELIGROSOS - Enero 2026';
  sheet.getCell('C13').value = 'Residuo';
  sheet.getCell('H13').value = 'no reconocido';
  const interpreted = readRpMonth(workbook, { year: 2026, month: 1 });
  const [recordToSave] = interpreted.records;
  recordToSave.wasteName = 'Residuo actualizado';
  writeRpMonth(sheet, {
    month: 1,
    year: 2026,
    responsibleTechnicalName: null,
    records: [recordToSave],
  });
  assert.equal(sheet.getCell('H13').value, 'no reconocido');
  assert.equal(sheet.getCell('C13').value, 'Residuo actualizado');
});

test('writes the month total in column E of the closing block and keeps it right as rows grow and shrink', async () => {
  const workbook = await openTemplate();
  const { sheet } = addMonthSheet(workbook, 3, 2026);
  const write = (records) => writeRpMonth(sheet, {
    month: 3, year: 2026, responsibleTechnicalName: 'Responsable RP', records,
  });

  let result = write([record(1), record(2), { ...record(3), quantityKg: 3.25 }]);
  assert.equal(result.layout.footerRow, 23);
  assert.equal(result.layout.totalCell, 'E23');
  assert.ok(Object.values(sheet._merges).some((merge) => merge.range === 'E23:E24'),
    'the total cell stays merged with the responsible-name row (E23:E24)');
  assert.deepEqual(sheet.getCell('E23').value, { formula: 'SUM(E13:E22)', result: 6.25 });
  assert.equal(sheet.getCell('C23').value, 'Total');

  // Al crecer, el cierre baja una fila y la suma abarca la fila nueva.
  result = write(Array.from({ length: 11 }, (_, index) => record(index + 1)));
  assert.equal(result.layout.totalCell, 'E24');
  assert.deepEqual(sheet.getCell('E24').value, { formula: 'SUM(E13:E23)', result: 66 });
  assert.equal(sheet.getCell('F25').value, 'Responsable RP');

  // Al reducir registros, la suma refleja solo los que quedan; un valor de texto histórico no suma.
  result = write([record(4), { ...record(5), rawQuantityKg: 'N/A' }]);
  assert.deepEqual(sheet.getCell(result.layout.totalCell).value, { formula: 'SUM(E13:E23)', result: 4 });

  // Sin registros la fórmula sigue ahí (ExcelJS no guarda un resultado 0 en caché; Excel y el
  // visor la calculan al abrir y muestran 0).
  result = write([]);
  assert.equal(sheet.getCell(result.layout.totalCell).value.formula, 'SUM(E13:E23)');
  assert.equal(sheet.getCell(result.layout.totalCell).value.result ?? 0, 0);

  // Sobrevive al guardado real (buffer de Drive) y no altera la lectura de registros.
  write([record(7), record(8)]);
  const reloaded = await loadWorkbook(await writeWorkbookBuffer(workbook));
  const reloadedSheet = reloaded.getWorksheet('Marzo');
  const layout = detectLayout(reloadedSheet, { month: 3, year: 2026 });
  assert.equal(reloadedSheet.getCell(layout.totalCell).value.formula, 'SUM(E13:E23)');
  assert.equal(reloadedSheet.getCell(layout.totalCell).value.result, 15);
  const month = readRpMonth(reloaded, { year: 2026, month: 3 });
  assert.equal(month.records.length, 2);
  assert.equal(month.responsibleTechnicalName, 'Responsable RP');
});
