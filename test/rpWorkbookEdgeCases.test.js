'use strict';

/**
 * Casos límite del interpretador/escritor de la Bitácora RP: crecimiento y compactación de la
 * tabla, conservación de fórmulas, formatos y valores históricos, validaciones y resumen anual.
 */
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const test = require('node:test');
const {
  CPR_CODES,
  MAX_RECORDS,
  MAX_RESPONSIBLE_LENGTH,
  MAX_TEXT_LENGTH,
  addMonthSheet,
  cloneWorksheet,
  findMonthSheet,
  isBlankRecord,
  loadWorkbook,
  readRpMonth,
  summarizeRpWorkbook,
  writeRpMonth,
  writeWorkbookBuffer,
} = require('../src/formatosGeneradores/bitacoras/rpWorkbookService');

const templateDirectory = path.join(__dirname, '..', 'src', 'formatosGeneradores', 'bitacoras', 'templates');
const templatePath = path.join(
  templateDirectory,
  fs.readdirSync(templateDirectory).find((name) => /\.xlsx$/i.test(name) && /RP/.test(name) && /plantilla/i.test(name)),
);

async function templateWorkbook() {
  return loadWorkbook(fs.readFileSync(templatePath));
}

async function workbookWithMonths(year, months) {
  const workbook = await templateWorkbook();
  for (const month of months) addMonthSheet(workbook, month, year);
  return workbook;
}

async function roundTrip(workbook) {
  return loadWorkbook(await writeWorkbookBuffer(workbook));
}

function codes(selected = []) {
  return Object.fromEntries(CPR_CODES.map((code) => [code, selected.includes(code)]));
}

function rec(index, overrides = {}) {
  return {
    recordKey: `new-${index}`,
    sourceRow: null,
    wasteName: `Residuo ${index}`,
    containerType: 'Tambor',
    quantityKg: index,
    hazardCodes: codes(index % 2 ? ['T'] : ['I']),
    generationArea: 'Taller',
    entryDate: '2026-01-05',
    exitDate: '2026-01-20',
    nextManagementPhase: 'Transporte',
    serviceProviderName: 'Prestador SA',
    authorizationNumber: '05-30-PS-1',
    manifestNumber: `M-${String(index).padStart(5, '0')}`,
    warnings: [],
    ...overrides,
  };
}

function write(workbook, month, records, extra = {}) {
  const sheet = findMonthSheet(workbook, month, 2026);
  return writeRpMonth(sheet, { month, year: 2026, records, ...extra });
}

function rowValues(sheet, row) {
  return Array.from({ length: 20 }, (_, index) => sheet.getCell(row, index + 3).value);
}

function mergesFrom(sheet, fromRow) {
  return Object.values(sheet._merges)
    .map((merge) => merge.range)
    .filter((range) => Number(range.match(/\d+/)[0]) >= fromRow)
    .sort();
}

test('grows past the template capacity, keeps the footer merged and readable after a Drive round trip', async () => {
  const workbook = await workbookWithMonths(2026, [1]);
  const records = Array.from({ length: 25 }, (_, index) => rec(index + 1));
  const saved = write(workbook, 1, records, { responsibleTechnicalName: 'Ing. Pérez' });
  assert.equal(saved.recordsSaved, 25);
  assert.equal(saved.layout.footerRow, 13 + 25);

  const reopened = await roundTrip(workbook);
  const data = readRpMonth(reopened, { year: 2026, month: 1 });
  assert.equal(data.records.length, 25);
  assert.equal(data.responsibleTechnicalName, 'Ing. Pérez');
  assert.deepEqual(data.records.map((record) => record.wasteName), records.map((record) => record.wasteName));
  assert.equal(data.records[24].manifestNumber, 'M-00025');
  const footer = data.layout.footerRow;
  assert.deepEqual(
    mergesFrom(findMonthSheet(reopened, 1, 2026), footer),
    [`C${footer}:C${footer + 1}`, `E${footer}:E${footer + 1}`, `F${footer + 1}:U${footer + 1}`, `F${footer}:U${footer}`, `V${footer}:V${footer + 1}`].sort(),
  );
});

test('shrinks without leaving residual data, then reuses the hidden rows before inserting new ones', async () => {
  const workbook = await workbookWithMonths(2026, [2]);
  const big = write(workbook, 2, Array.from({ length: 15 }, (_, index) => rec(index + 1)));
  const footerAfterGrowth = big.layout.footerRow;

  const small = write(workbook, 2, [rec(1)]);
  const sheet = findMonthSheet(workbook, 2, 2026);
  assert.equal(small.layout.footerRow, footerAfterGrowth, 'shrinking keeps the footer where it is');
  for (let row = 14; row < footerAfterGrowth; row += 1) {
    assert.ok(rowValues(sheet, row).every((value) => value === null), `row ${row} must be empty`);
    assert.equal(sheet.getRow(row).hidden, true, `row ${row} must be hidden`);
  }
  assert.equal(sheet.getRow(13).hidden, false);

  const regrown = write(workbook, 2, Array.from({ length: 15 }, (_, index) => rec(index + 1)));
  assert.equal(regrown.layout.footerRow, footerAfterGrowth, 'hidden rows are reused instead of inserting');
  const onceMore = write(workbook, 2, Array.from({ length: 16 }, (_, index) => rec(index + 1)));
  assert.equal(onceMore.layout.footerRow, footerAfterGrowth + 1);
  assert.equal(readRpMonth(workbook, { year: 2026, month: 2 }).records.length, 16);
});

test('deleting a middle record compacts the rest in order', async () => {
  const workbook = await workbookWithMonths(2026, [3]);
  const records = [rec(1), rec(2), rec(3), rec(4)];
  write(workbook, 3, records);
  write(workbook, 3, [records[0], records[2], records[3]]);
  const data = readRpMonth(workbook, { year: 2026, month: 3 });
  assert.deepEqual(data.records.map((record) => record.wasteName), ['Residuo 1', 'Residuo 3', 'Residuo 4']);
  assert.deepEqual(data.records.map((record) => record.sourceRow), [13, 14, 15]);
  assert.ok(rowValues(findMonthSheet(workbook, 3, 2026), 16).every((value) => value === null));
});

test('reads gaps, partial rows and every CPR combination; writes all ten codes back', async () => {
  const workbook = await workbookWithMonths(2026, [4]);
  const sheet = findMonthSheet(workbook, 4, 2026);
  sheet.getCell('C13').value = 'Aceite';
  sheet.getCell('V15').value = '777';
  CPR_CODES.forEach((code, index) => { sheet.getCell(17, index + 6).value = index % 2 ? 'x' : 'X'; });
  const data = readRpMonth(workbook, { year: 2026, month: 4 });
  assert.deepEqual(data.records.map((record) => record.sourceRow), [13, 15, 17]);
  assert.equal(data.records[1].wasteName, null);
  assert.equal(data.records[1].manifestNumber, '777');
  assert.ok(CPR_CODES.every((code) => data.records[2].hazardCodes[code] === true));

  const allOn = rec(1, { hazardCodes: codes(CPR_CODES) });
  // Al compactar, el registro de la fila 17 pasa a la 13 y se escribe con "X" normalizada.
  write(workbook, 4, [data.records[2], allOn]);
  CPR_CODES.forEach((code, index) => {
    assert.equal(sheet.getCell(13, index + 6).value, 'X');
    assert.equal(sheet.getCell(14, index + 6).value, 'X');
  });
  // Si el registro se queda en su fila, la "x" minúscula histórica no se reescribe.
  CPR_CODES.forEach((code, index) => { sheet.getCell(13, index + 6).value = 'x'; });
  write(workbook, 4, readRpMonth(workbook, { year: 2026, month: 4 }).records);
  CPR_CODES.forEach((code, index) => assert.equal(sheet.getCell(13, index + 6).value, 'x'));
  write(workbook, 4, [rec(1, { hazardCodes: codes() })]);
  CPR_CODES.forEach((code, index) => assert.equal(sheet.getCell(13, index + 6).value, null));
});

test('keeps historical invalid dates, quantities and CPR marks until the user edits them', async () => {
  const workbook = await workbookWithMonths(2026, [5]);
  const sheet = findMonthSheet(workbook, 5, 2026);
  sheet.getCell('C13').value = 'Filtros';
  sheet.getCell('E13').value = 'aprox 30';
  sheet.getCell('Q13').value = 'pendiente';
  sheet.getCell('G13').value = '✓';
  const [historical] = readRpMonth(workbook, { year: 2026, month: 5 }).records;
  assert.equal(historical.quantityKg, null);
  assert.equal(historical.rawQuantityKg, 'aprox 30');
  assert.equal(historical.rawEntryDate, 'pendiente');
  assert.equal(historical.rawHazardCodes.R, '✓');
  assert.equal(historical.warnings.length, 3);

  write(workbook, 5, [historical]);
  assert.equal(sheet.getCell('E13').value, 'aprox 30');
  assert.equal(sheet.getCell('Q13').value, 'pendiente');
  assert.equal(sheet.getCell('G13').value, '✓');

  write(workbook, 5, [{
    ...historical,
    quantityKg: 30,
    rawQuantityKg: null,
    entryDate: '2026-05-02',
    rawEntryDate: null,
    rawHazardCodes: {},
    hazardCodes: { ...historical.hazardCodes, R: true },
  }]);
  const [edited] = readRpMonth(workbook, { year: 2026, month: 5 }).records;
  assert.equal(edited.quantityKg, 30);
  assert.equal(edited.entryDate, '2026-05-02');
  assert.equal(edited.hazardCodes.R, true);
  assert.deepEqual(edited.warnings, []);
});

test('preserves a formula when its value is unchanged and replaces it when the user edits it', async () => {
  const workbook = await workbookWithMonths(2026, [6]);
  const sheet = findMonthSheet(workbook, 6, 2026);
  sheet.getCell('C13').value = 'Aceite';
  sheet.getCell('E13').value = { formula: '100+20', result: 120 };
  const [record] = readRpMonth(workbook, { year: 2026, month: 6 }).records;
  assert.equal(record.quantityKg, 120);
  write(workbook, 6, [record]);
  assert.deepEqual(sheet.getCell('E13').value, { formula: '100+20', result: 120 });
  write(workbook, 6, [{ ...record, quantityKg: 125 }]);
  assert.equal(sheet.getCell('E13').value, 125);
});

test('interprets non-text cells in text columns safely', async () => {
  const workbook = await workbookWithMonths(2026, [7]);
  const sheet = findMonthSheet(workbook, 7, 2026);
  sheet.getCell('C13').value = 'Aceite';
  sheet.getCell('D13').value = '   ';
  sheet.getCell('U13').value = 4488;
  sheet.getCell('V13').value = new Date(Date.UTC(2026, 6, 4));
  sheet.getCell('S13').value = { formula: 'A1' };
  sheet.getCell('T13').value = { richText: [{ text: 'TRISA ' }, { text: 'COMERCIAL' }] };
  const [record] = readRpMonth(workbook, { year: 2026, month: 7 }).records;
  assert.equal(record.containerType, null);
  assert.equal(record.authorizationNumber, '4488');
  assert.equal(record.manifestNumber, '2026-07-04');
  assert.equal(record.nextManagementPhase, null);
  assert.equal(record.serviceProviderName, 'TRISA COMERCIAL');
});

test('writes real Excel dates with a visible date format, including in inserted rows', async () => {
  const workbook = await workbookWithMonths(2026, [8]);
  write(workbook, 8, Array.from({ length: 12 }, (_, index) => rec(index + 1, { entryDate: '2026-08-31' })));
  const sheet = findMonthSheet(workbook, 8, 2026);
  for (const row of [13, 22, 23, 24]) {
    const cell = sheet.getCell(row, 17);
    assert.ok(cell.value instanceof Date, `Q${row} is a Date`);
    assert.equal(cell.value.toISOString().slice(0, 10), '2026-08-31');
    assert.ok(cell.numFmt && cell.numFmt !== 'General', `Q${row} has a date format`);
  }
});

test('reads serial dates with the 1904 date system', async () => {
  const workbook = await workbookWithMonths(2026, [9]);
  workbook.properties.date1904 = true;
  const sheet = findMonthSheet(workbook, 9, 2026);
  sheet.getCell('C13').value = 'Aceite';
  sheet.getCell('Q13').value = 44439; // 2025-09-01 en el sistema 1904
  const [record] = readRpMonth(workbook, { year: 2026, month: 9 }).records;
  assert.equal(record.entryDate, '2025-09-01');
});

test('drops records with no data at all and reports only the saved ones', async () => {
  const workbook = await workbookWithMonths(2026, [10]);
  const blank = rec(0, {
    wasteName: '  ', containerType: null, quantityKg: null, hazardCodes: codes(), generationArea: '',
    entryDate: null, exitDate: null, nextManagementPhase: null, serviceProviderName: null,
    authorizationNumber: null, manifestNumber: '',
  });
  assert.equal(isBlankRecord(blank), true);
  assert.equal(isBlankRecord({ ...blank, hazardCodes: codes(['C']) }), false);
  assert.equal(isBlankRecord({ ...blank, rawEntryDate: 'pendiente' }), false);
  const saved = write(workbook, 10, [blank, rec(1), blank]);
  assert.equal(saved.recordsSaved, 1);
  assert.equal(readRpMonth(workbook, { year: 2026, month: 10 }).records.length, 1);
});

test('rejects invalid payloads before touching the sheet', async () => {
  const workbook = await workbookWithMonths(2026, [11]);
  write(workbook, 11, [rec(1)], { responsibleTechnicalName: 'Original' });
  const invalid = [
    [rec(1, { quantityKg: -1 })],
    [rec(1, { quantityKg: Number.NaN })],
    [rec(1, { quantityKg: '12' })],
    [rec(1, { entryDate: '2026-02-30' })],
    [rec(1, { exitDate: '20/01/2026' })],
    [rec(1, { wasteName: 'x'.repeat(MAX_TEXT_LENGTH + 1) })],
    [rec(1, { manifestNumber: 42 })],
    [rec(1, { hazardCodes: { ...codes(), M: 'X' } })],
    [rec(1, { hazardCodes: undefined })],
    [null],
    [[]],
    'not-an-array',
    Array.from({ length: MAX_RECORDS + 1 }, (_, index) => rec(index)),
  ];
  for (const records of invalid) {
    assert.throws(() => write(workbook, 11, records), { code: 'RP_VALIDATION_ERROR', status: 400 });
  }
  assert.throws(
    () => write(workbook, 11, [rec(2)], { responsibleTechnicalName: 'x'.repeat(MAX_RESPONSIBLE_LENGTH + 1) }),
    { code: 'RP_VALIDATION_ERROR' },
  );
  assert.throws(() => write(workbook, 11, [rec(2)], { responsibleTechnicalName: 42 }), { code: 'RP_VALIDATION_ERROR' });
  const data = readRpMonth(workbook, { year: 2026, month: 11 });
  assert.equal(data.records[0].wasteName, 'Residuo 1');
  assert.equal(data.responsibleTechnicalName, 'Original');
});

test('keeps unicode, leading zeros and long-but-valid text exactly as typed', async () => {
  const workbook = await workbookWithMonths(2026, [12]);
  const text = `Ácido sulfúrico ñ — “acumuladores” 🔋 ${'z'.repeat(400)}`;
  write(workbook, 12, [rec(1, { wasteName: text, authorizationNumber: '0005-(A) 12', manifestNumber: '000123' })]);
  const reopened = await roundTrip(workbook);
  const [record] = readRpMonth(reopened, { year: 2026, month: 12 }).records;
  assert.equal(record.wasteName, text);
  assert.equal(record.authorizationNumber, '0005-(A) 12');
  assert.equal(record.manifestNumber, '000123');
});

test('clears the responsible name when it is blank or whitespace', async () => {
  const workbook = await workbookWithMonths(2026, [1]);
  write(workbook, 1, [], { responsibleTechnicalName: 'Ing. A' });
  assert.equal(readRpMonth(workbook, { year: 2026, month: 1 }).responsibleTechnicalName, 'Ing. A');
  write(workbook, 1, [], { responsibleTechnicalName: '   ' });
  assert.equal(readRpMonth(workbook, { year: 2026, month: 1 }).responsibleTechnicalName, null);
});

test('prefers the sheet that names the year and never reads another year sheet', async () => {
  const workbook = await workbookWithMonths(2026, [1]);
  const plain = findMonthSheet(workbook, 1, 2026);
  write(workbook, 1, [rec(1)]);
  const explicit = cloneWorksheet(workbook, plain, 'Enero 2026');
  explicit.getCell('C13').value = 'De la hoja explícita';
  const otherYear = cloneWorksheet(workbook, plain, 'Enero 2025');
  otherYear.getCell('C13').value = 'Otro año';
  assert.equal(findMonthSheet(workbook, 1, 2026).name, 'Enero 2026');
  assert.equal(readRpMonth(workbook, { year: 2026, month: 1 }).records[0].wasteName, 'De la hoja explícita');
  assert.equal(findMonthSheet(workbook, 2, 2026), null);
});

test('creating a month twice is idempotent and never copies records from other months', async () => {
  const workbook = await workbookWithMonths(2026, [1]);
  write(workbook, 1, [rec(1), rec(2)]);
  const second = addMonthSheet(workbook, 1, 2026);
  assert.equal(second.created, false);
  const february = addMonthSheet(workbook, 2, 2026);
  assert.equal(february.created, true);
  assert.equal(readRpMonth(workbook, { year: 2026, month: 2 }).records.length, 0);
  assert.equal(workbook.worksheets.filter((sheet) => /enero/i.test(sheet.name)).length, 1);
});

test('summarizes the year: months, totals, catalog, templates, providers and captured manifests', async () => {
  const workbook = await workbookWithMonths(2026, [1, 3]);
  write(workbook, 1, [
    rec(1, { wasteName: 'aceite usado', containerType: 'Tambor', quantityKg: 10.5, serviceProviderName: 'TRISA', authorizationNumber: 'A-1' }),
    rec(2, { wasteName: 'Estopas', quantityKg: 4, manifestNumber: '' }),
  ], { responsibleTechnicalName: 'Ing. Enero' });
  write(workbook, 3, [
    rec(3, { wasteName: 'Aceite usado', containerType: 'Pipa', quantityKg: 100, hazardCodes: codes(['T', 'I']), serviceProviderName: 'trisa', authorizationNumber: 'A-2' }),
  ]);
  // Una hoja corrupta no impide resumir las demás.
  const broken = cloneWorksheet(workbook, findMonthSheet(workbook, 1, 2026), 'Junio');
  broken.getCell('C1').value = 'Otra cosa';

  const summary = summarizeRpWorkbook(workbook, 2026);
  const byMonth = Object.fromEntries(summary.months.map((month) => [month.month, month]));
  assert.equal(summary.months.length, 12);
  assert.deepEqual(
    [byMonth[1].exists, byMonth[1].recordCount, byMonth[1].totalKg, byMonth[1].responsibleTechnicalName],
    [true, 2, 14.5, 'Ing. Enero'],
  );
  assert.equal(byMonth[2].exists, false);
  assert.equal(byMonth[3].totalKg, 100);
  assert.equal(byMonth[6].exists, true);
  assert.match(byMonth[6].error, /título esperado/);

  assert.deepEqual(summary.catalog.values.wasteName.slice(0, 1), ['Aceite usado'], 'case-insensitive, latest spelling, most frequent first');
  const oil = summary.catalog.templates.find((template) => /aceite/i.test(template.wasteName));
  assert.equal(oil.containerType, 'Pipa', 'the most recent capture is the template');
  assert.equal(oil.hazardCodes.T && oil.hazardCodes.I, true);
  assert.deepEqual(
    summary.catalog.providers.map((provider) => [provider.serviceProviderName, provider.authorizationNumber]),
    [['trisa', 'A-2'], ['Prestador SA', '05-30-PS-1']],
    'one entry per provider (case-insensitive) with its latest authorization',
  );
  assert.deepEqual(summary.manifests.map((item) => [item.month, item.manifestNumber]), [[1, 'M-00001'], [3, 'M-00003']]);
});
