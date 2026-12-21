'use strict';

const assert = require('node:assert/strict');
const sharp = require('sharp');
const test = require('node:test');
const {
  buildRmeRows,
  buildWeeklySchedule,
  groupRowsByMonth,
  normalizeGenerationOptions,
} = require('../src/formatosGeneradores/bitacoras/rmeSchedule');
const {
  createRmeWorkbook,
  extendRmeWorkbook,
  readRmeAnnual,
  readRmeExisting,
  readRmeMonth,
} = require('../src/formatosGeneradores/bitacoras/rmeWorkbookService');
const { loadWorkbook, writeWorkbookBuffer } = require('../src/formatosGeneradores/bitacoras/rpWorkbookService');

const YEAR = 2026;
const HEADER = { razonSocial: 'Plaza Automotores, S.A. de C.V.', sucursal: 'Sucursal HONDA Nuevo Laredo' };

function plan(startDate, throughMonth, knownKg) {
  const options = normalizeGenerationOptions({ fechaInicio: startDate, throughMonth }, { year: YEAR });
  const schedule = buildWeeklySchedule({ startDate, year: YEAR, throughMonth });
  const rows = buildRmeRows({ schedule, seed: 'agency:2026', kgMin: 250, kgMax: 350, knownKg });
  return { options, rows, rowsByMonth: groupRowsByMonth(rows, YEAR) };
}

async function createThroughMarch() {
  const { options, rows, rowsByMonth } = plan('2026-01-06', 3);
  const { workbook, createdMonths } = await createRmeWorkbook({
    header: HEADER, year: YEAR, rows, rowsByMonth, throughMonth: 3, options, fixed: options.fijos,
  });
  return { buffer: await writeWorkbookBuffer(workbook), createdMonths, rows };
}

test('creates the annual sheet and one sheet per month from the RME template', async () => {
  const { buffer, createdMonths, rows } = await createThroughMarch();
  assert.deepEqual(createdMonths, [1, 2, 3]);
  const workbook = await loadWorkbook(buffer);
  assert.deepEqual(workbook.worksheets.map((sheet) => sheet.name), ['2026', 'enero', 'febrero', 'marzo']);

  const annual = workbook.getWorksheet('2026');
  assert.equal(annual.getCell('D3').value, HEADER.razonSocial);
  assert.equal(annual.getCell('D4').value, HEADER.sucursal);
  assert.equal(annual.getCell('G7').value, '2026');
  assert.equal(workbook.getWorksheet('enero').getCell('G7').value, 'enero 2026');
  for (const sheet of workbook.worksheets) {
    assert.equal(sheet.getImages().length, 1, `${sheet.name} keeps the logo`);
  }

  const read = readRmeAnnual(workbook, YEAR);
  assert.equal(read.rows.length, rows.length);
  assert.equal(read.startDate, '2026-01-06');
  assert.equal(read.fixed.empresa, 'TRISA COMERCIAL S.A DE C.V');
  assert.equal(annual.getCell('C10').value.toISOString(), '2026-01-06T06:00:00.000Z');
  assert.equal(annual.getCell('C10').numFmt, 'mm/dd/yyyy');
});

test('moves the signature below the rows, like the Honda example', async () => {
  const { buffer } = await createThroughMarch();
  const workbook = await loadWorkbook(buffer);
  const january = workbook.getWorksheet('enero');
  assert.equal(readRmeMonth(workbook, { year: YEAR, month: 1 }).records.length, 4);
  assert.match(String(january.getCell('F18').value), /responsable técnico/);
  assert.ok(january.model.merges.includes('F17:H17'));
  assert.ok(january.model.merges.includes('F18:H18'));
  assert.equal(january.pageSetup.printArea, 'B2:I18');
  assert.equal(january.getCell('F14').value ?? null, null, 'the template signature position is cleared');
});

test('month sheets repeat the quantities of the annual sheet', async () => {
  const { buffer } = await createThroughMarch();
  const workbook = await loadWorkbook(buffer);
  const annual = new Map(readRmeAnnual(workbook, YEAR).rows.map((row) => [row.exitDate, row.quantityKg]));
  for (let month = 1; month <= 3; month += 1) {
    for (const record of readRmeMonth(workbook, { year: YEAR, month }).records) {
      assert.equal(record.quantityKg, annual.get(record.exitDate));
    }
  }
});

test('extends an existing workbook with the missing weeks and month sheets only', async () => {
  const { buffer } = await createThroughMarch();
  const workbook = await loadWorkbook(buffer);
  const annual = readRmeAnnual(workbook, YEAR);
  const { options, rows, rowsByMonth } = plan(annual.startDate, 5, annual.knownKg);
  const newRows = rows.filter((row) => row.date > annual.lastDate);
  const result = await extendRmeWorkbook(workbook, {
    year: YEAR, annual, newRows, rowsByMonth, throughMonth: 5, options, fixed: annual.fixed,
  });
  assert.deepEqual(result.createdMonths, [4, 5]);
  assert.equal(result.appendedRows, newRows.length);

  const reloaded = await loadWorkbook(await writeWorkbookBuffer(workbook));
  assert.deepEqual(reloaded.worksheets.map((sheet) => sheet.name), [
    '2026', 'enero', 'febrero', 'marzo', 'abril', 'mayo',
  ]);
  const after = readRmeAnnual(reloaded, YEAR);
  assert.equal(after.rows.length, rows.length);
  assert.equal(after.lastDate, rows.at(-1).date);
  const footerRow = 9 + rows.length + 5;
  assert.match(String(reloaded.getWorksheet('2026').getCell(`F${footerRow}`).value), /responsable técnico/);
  assert.equal(reloaded.getWorksheet('abril').getImages().length, 1);
  assert.equal(reloaded.getWorksheet('2026').getImages().length, 1);

  const again = await extendRmeWorkbook(reloaded, {
    year: YEAR,
    annual: after,
    newRows: rows.filter((row) => row.date > after.lastDate),
    rowsByMonth,
    throughMonth: 5,
    options,
    fixed: after.fixed,
  });
  assert.deepEqual(again, {
    createdMonths: [], updatedMonths: [], logoUpdatedSheets: [], dateFormatSheets: [], appendedRows: 0, annualSheetCreated: false,
  }, 'a second run changes nothing');
});

async function makeLogo(color) {
  return {
    buffer: await sharp({ create: { width: 60, height: 20, channels: 4, background: color } }).png().toBuffer(),
    mimeType: 'image/png',
  };
}

test('replaces the template logo with the agency logo on every sheet', async () => {
  const { options, rows, rowsByMonth } = plan('2026-01-06', 2);
  const logo = await makeLogo('#ff0000');
  const { workbook } = await createRmeWorkbook({
    header: HEADER, year: YEAR, rows, rowsByMonth, throughMonth: 2, options, fixed: options.fijos, logo,
  });
  const reloaded = await loadWorkbook(await writeWorkbookBuffer(workbook));
  for (const sheet of reloaded.worksheets) {
    const [image] = sheet.getImages();
    const media = reloaded.getImage(image.imageId);
    const { channels, width } = await sharp(media.buffer).metadata();
    const { data } = await sharp(media.buffer).raw().toBuffer({ resolveWithObject: true });
    assert.ok(width > 0 && channels >= 3);
    // El logo de la agencia es rojo sólido: debe haber píxeles rojos y no el logo original.
    let red = 0;
    for (let index = 0; index < data.length; index += channels) {
      if (data[index] > 200 && data[index + 1] < 60 && data[index + 2] < 60) red += 1;
    }
    assert.ok(red > 100, `${sheet.name} uses the agency logo`);
  }
});

test('recovers the start date from the first month sheet and rebuilds a missing annual sheet', async () => {
  const { options, rows, rowsByMonth } = plan('2026-01-06', 3);
  const { workbook } = await createRmeWorkbook({
    header: HEADER, year: YEAR, rows, rowsByMonth, throughMonth: 3, options, fixed: options.fijos,
  });
  // Simula un libro al que le falta la hoja del año y la de enero.
  workbook.removeWorksheet(workbook.getWorksheet('2026').id);
  workbook.removeWorksheet(workbook.getWorksheet('enero').id);
  const damaged = await loadWorkbook(await writeWorkbookBuffer(workbook));

  const existing = readRmeExisting(damaged, YEAR);
  assert.equal(existing.source, 'months');
  assert.equal(existing.sheet, null);
  // Primera fecha de febrero (2026-02-10) retrocede de 7 en 7 hasta el primer martes del año.
  assert.equal(existing.startDate, '2026-01-06');
  assert.equal(existing.header.sucursal, HEADER.sucursal);
  assert.equal(existing.fixed.empresa, 'TRISA COMERCIAL S.A DE C.V');
  assert.ok(existing.knownKg.size > 0);

  const next = plan(existing.startDate, 3, existing.knownKg);
  const result = await extendRmeWorkbook(damaged, {
    year: YEAR,
    annual: existing,
    newRows: next.rows,
    rowsByMonth: next.rowsByMonth,
    throughMonth: 3,
    options: next.options,
    fixed: existing.fixed,
    header: HEADER,
  });
  assert.equal(result.annualSheetCreated, true);
  assert.deepEqual(result.createdMonths, [1]);
  const rebuilt = await loadWorkbook(await writeWorkbookBuffer(damaged));
  assert.deepEqual(rebuilt.worksheets.map((sheet) => sheet.name), ['2026', 'enero', 'febrero', 'marzo']);
  const annual = readRmeAnnual(rebuilt, YEAR);
  assert.equal(annual.rows.length, rows.length);
  assert.equal(annual.startDate, '2026-01-06');
  assert.equal(rebuilt.getWorksheet('2026').getImages().length, 1);
});

test('extends a workbook that still carries the original "plantilla" sheet', async () => {
  const { options, rows, rowsByMonth } = plan('2026-01-06', 2);
  const { workbook } = await createRmeWorkbook({
    header: HEADER, year: YEAR, rows, rowsByMonth, throughMonth: 2, options, fixed: options.fijos,
  });
  // Simula un archivo de Drive que se copió de la plantilla y conserva su hoja con marcadores.
  const { loadRmeTemplate } = require('../src/formatosGeneradores/bitacoras/rmeWorkbookService');
  const template = await loadRmeTemplate();
  const { cloneWorksheet } = require('../src/formatosGeneradores/bitacoras/rpWorkbookService');
  cloneWorksheet(workbook, template.sheet, 'plantilla', { maxRows: 16 });
  const withTemplate = await loadWorkbook(await writeWorkbookBuffer(workbook));

  const existing = readRmeExisting(withTemplate, YEAR);
  const next = plan(existing.startDate, 4, existing.knownKg);
  const result = await extendRmeWorkbook(withTemplate, {
    year: YEAR,
    annual: existing,
    newRows: next.rows.filter((row) => row.date > existing.lastDate),
    rowsByMonth: next.rowsByMonth,
    throughMonth: 4,
    options: next.options,
    fixed: existing.fixed,
    header: HEADER,
  });
  assert.deepEqual(result.createdMonths, [3, 4]);
  assert.ok(withTemplate.getWorksheet('plantilla'));
});

test('swaps the logo of already generated sheets once, then leaves the workbook unchanged', async () => {
  const first = plan('2026-01-06', 2);
  const { workbook } = await createRmeWorkbook({
    header: HEADER, year: YEAR, rows: first.rows, rowsByMonth: first.rowsByMonth, throughMonth: 2,
    options: first.options, fixed: first.options.fijos,
  });
  const existingBook = await loadWorkbook(await writeWorkbookBuffer(workbook));
  const logo = await makeLogo('#00aa00');
  const run = async (book) => {
    const existing = readRmeExisting(book, YEAR);
    return extendRmeWorkbook(book, {
      year: YEAR,
      annual: existing,
      newRows: [],
      rowsByMonth: first.rowsByMonth,
      throughMonth: 2,
      options: first.options,
      fixed: existing.fixed,
      header: HEADER,
      logo,
    });
  };

  const swapped = await run(existingBook);
  assert.deepEqual(swapped.logoUpdatedSheets, ['2026', 'enero', 'febrero']);
  const reloaded = await loadWorkbook(await writeWorkbookBuffer(existingBook));
  for (const sheet of reloaded.worksheets) {
    assert.equal(sheet.getImages().length, 1, `${sheet.name} keeps a single logo`);
    const { data, info } = await sharp(reloaded.getImage(sheet.getImages()[0].imageId).buffer)
      .raw().toBuffer({ resolveWithObject: true });
    let green = 0;
    for (let index = 0; index < data.length; index += info.channels) {
      if (data[index] < 60 && data[index + 1] > 120 && data[index + 2] < 60) green += 1;
    }
    assert.ok(green > 100, `${sheet.name} shows the agency logo`);
  }
  assert.deepEqual((await run(reloaded)).logoUpdatedSheets, [], 'a second run does not touch the logos');
});

test('rewrites the date format of already generated sheets to month/day/year once', async () => {
  const first = plan('2026-01-06', 1);
  const { workbook } = await createRmeWorkbook({
    header: HEADER, year: YEAR, rows: first.rows, rowsByMonth: first.rowsByMonth, throughMonth: 1,
    options: first.options, fixed: first.options.fijos,
  });
  for (const name of ['2026', 'enero']) workbook.getWorksheet(name).getCell('G10').numFmt = 'dd/mm/yyyy';
  const book = await loadWorkbook(await writeWorkbookBuffer(workbook));
  const run = async (target) => {
    const existing = readRmeExisting(target, YEAR);
    return extendRmeWorkbook(target, {
      year: YEAR, annual: existing, newRows: [], rowsByMonth: first.rowsByMonth, throughMonth: 1,
      options: first.options, fixed: existing.fixed, header: HEADER,
    });
  };
  // ExcelJS comparte estilos entre celdas iguales, por eso puede reportar menos hojas que las corregidas.
  assert.ok((await run(book)).dateFormatSheets.length > 0);
  assert.equal(book.getWorksheet('enero').getCell('G10').numFmt, 'mm/dd/yyyy');
  assert.deepEqual((await run(book)).dateFormatSheets, []);
});
