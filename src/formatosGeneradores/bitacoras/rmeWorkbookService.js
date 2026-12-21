'use strict';

const {
  MONTH_NAMES,
  RpBitacoraError,
  cellText,
  cloneWorksheet,
  excelSerialToDate,
  loadWorkbook,
  monthDetails,
  normalizeText,
} = require('./rpWorkbookService');
const sharp = require('sharp');
const { parseHour, toIso } = require('./rmeSchedule');
const { readTemplateBuffer } = require('./bitacoraDriveStore');

const TEMPLATE_VERSION = '1';
const TEMPLATE_SHEET = 'plantilla';
const TEMPLATE_ROWS = 16;
const FIRST_DATA_ROW = 10;
const FIRST_COLUMN = 2;
const LAST_COLUMN = 9;
const FOOTER_GAP = 4;
const DEFAULT_ROW_HEIGHT = 14.25;
const LINE_HEIGHT = 15;
const CHARACTER_WIDTH_FACTOR = 1.15;
const FOOTER_TEXT = 'responsable tecnico';
const COLUMNS = {
  punto: 2,
  generacion: 3,
  nombre: 4,
  kg: 5,
  almacenamiento: 6,
  salida: 7,
  empresa: 8,
  tratamiento: 9,
};
const TEXT_COLUMNS = [
  COLUMNS.punto,
  COLUMNS.nombre,
  COLUMNS.almacenamiento,
  COLUMNS.empresa,
  COLUMNS.tratamiento,
];

class RmeBitacoraError extends RpBitacoraError {
  constructor(message, { code = 'RME_BITACORA_ERROR', status = 400, details } = {}) {
    super(message, { code, status, details });
    this.name = 'RmeBitacoraError';
  }
}

function templateError() {
  return new RmeBitacoraError('No se encontró la plantilla de Bitácora RME en el backend.', {
    code: 'RME_TEMPLATE_NOT_FOUND',
    status: 500,
  });
}

/**
 * Sustituye el logotipo de la plantilla por el de la agencia. Cada imagen se ajusta
 * ("contain") al tamaño de la original para respetar la proporción del logo y el
 * marco que ocupa en el encabezado.
 */
async function applyAgencyLogo(workbook, sheet, logo) {
  if (!logo?.buffer?.length) return;
  const replaced = new Set();
  for (const image of sheet.getImages()) {
    if (replaced.has(image.imageId)) continue;
    replaced.add(image.imageId);
    const media = workbook.getImage(image.imageId);
    const frame = await sharp(media.buffer).metadata();
    const width = frame.width || 300;
    const height = frame.height || 100;
    media.buffer = await sharp(logo.buffer)
      .resize(width, height, { fit: 'contain', background: { r: 255, g: 255, b: 255, alpha: 0 } })
      .png()
      .toBuffer();
    media.extension = 'png';
  }
}

function fitLogo(logo, width, height) {
  return sharp(logo.buffer)
    .resize(width, height, { fit: 'contain', background: { r: 255, g: 255, b: 255, alpha: 0 } })
    .png()
    .toBuffer();
}

/**
 * Cambia el logotipo de las hojas del año y de mes ya existentes por el de la agencia.
 * Solo toca las hojas cuyo logo es distinto, así un libro que ya lo tiene no se vuelve a subir.
 * Devuelve los nombres de las hojas modificadas.
 */
async function replaceLogoInExistingSheets(workbook, year, logo) {
  if (!logo?.buffer?.length) return [];
  const changed = [];
  for (const sheet of workbook.worksheets) {
    const isGenerated = normalizeText(sheet.name) === String(year) || monthDetails(sheet.name);
    if (!isGenerated) continue;
    const images = sheet.getImages();
    if (!images.length) continue;
    const next = [];
    let differs = false;
    for (const image of images) {
      const media = workbook.getImage(image.imageId);
      const frame = await sharp(media.buffer).metadata();
      const buffer = await fitLogo(logo, frame.width || 300, frame.height || 100);
      if (!buffer.equals(media.buffer)) differs = true;
      next.push({ buffer, range: image.range });
    }
    if (!differs) continue;
    sheet._media = sheet._media.filter((item) => item.type !== 'image');
    for (const item of next) {
      sheet.addImage(workbook.addImage({ buffer: item.buffer, extension: 'png' }), item.range);
    }
    changed.push(sheet.name);
  }
  return changed;
}

/** Pasa al formato mes/día/año las fechas de las hojas ya generadas. Devuelve las hojas modificadas. */
function normalizeDateFormats(workbook, year, showHour) {
  const target = dateFormatFor(showHour);
  const changed = [];
  for (const sheet of workbook.worksheets) {
    const isGenerated = normalizeText(sheet.name) === String(year) || monthDetails(sheet.name);
    if (!isGenerated) continue;
    const footer = findFooter(sheet);
    let touched = false;
    for (let rowNumber = FIRST_DATA_ROW; rowNumber < footer.lineRow; rowNumber += 1) {
      for (const column of [COLUMNS.generacion, COLUMNS.salida]) {
        const cell = sheet.getCell(rowNumber, column);
        if (cell.value instanceof Date && cell.numFmt !== target) {
          cell.numFmt = target;
          touched = true;
        }
      }
    }
    if (touched) changed.push(sheet.name);
  }
  return changed;
}

async function loadRmeTemplate({ logo = null } = {}) {
  const buffer = await readTemplateBuffer(
    (name) => normalizeText(name).includes('rme'),
    templateError(),
  );
  const workbook = await loadWorkbook(buffer);
  const sheet = workbook.worksheets.find((item) => normalizeText(item.name) === TEMPLATE_SHEET);
  if (!sheet) {
    throw new RmeBitacoraError('La plantilla RME no contiene la hoja "plantilla".', {
      code: 'RME_TEMPLATE_INVALID',
      status: 500,
    });
  }
  findFooter(sheet);
  await applyAgencyLogo(workbook, sheet, logo);
  return { workbook, sheet };
}

function plainStyle(cell) {
  return JSON.parse(JSON.stringify(cell.style || {}));
}

function findFooter(sheet) {
  const lastRow = Math.max(sheet.rowCount, FIRST_DATA_ROW + 2);
  for (let row = FIRST_DATA_ROW + 1; row <= lastRow; row += 1) {
    if (normalizeText(cellText(sheet.getCell(row, 6))).includes(FOOTER_TEXT)) {
      return { lineRow: row - 1, textRow: row };
    }
  }
  throw new RmeBitacoraError('La hoja RME no contiene la firma del responsable técnico.', {
    code: 'RME_TEMPLATE_INVALID',
    status: 422,
  });
}

function unmergeIfMerged(sheet, range) {
  if ((sheet.model.merges || []).includes(range)) sheet.unMergeCells(range);
}

/** Formato de las fechas en el Excel: mes/día/año. */
function dateFormatFor(showHour) {
  return showHour ? 'mm/dd/yyyy hh:mm' : 'mm/dd/yyyy';
}

function isoToDate(iso, { hours, minutes }) {
  const [year, month, day] = iso.split('-').map(Number);
  return new Date(Date.UTC(year, month - 1, day, hours, minutes));
}

function shiftIso(iso, days) {
  const [year, month, day] = iso.split('-').map(Number);
  return toIso(new Date(Date.UTC(year, month - 1, day - days)));
}

function estimateRowHeight(sheet, values) {
  let lines = 1;
  for (const column of TEXT_COLUMNS) {
    const width = sheet.getColumn(column).width || 10;
    const text = String(values[column] ?? '');
    lines = Math.max(lines, Math.ceil((text.length * CHARACTER_WIDTH_FACTOR) / width));
  }
  return lines * LINE_HEIGHT;
}

/**
 * Escribe renglones semanales en una hoja RME y recoloca la firma debajo de ellos.
 * `existingCount` permite agregar renglones a una hoja que ya tiene datos.
 */
function writeRmeRows(sheet, rows, {
  existingCount = 0,
  fixed,
  hour = '06:00',
  showHour = false,
  generationOffsetDays = 0,
}) {
  const footer = findFooter(sheet);
  const hourParts = parseHour(hour);
  const dataStyles = new Map();
  const blankStyles = new Map();
  for (let column = FIRST_COLUMN; column <= LAST_COLUMN; column += 1) {
    const style = plainStyle(sheet.getCell(FIRST_DATA_ROW, column));
    dataStyles.set(column, {
      ...style,
      alignment: { ...(style.alignment || {}), wrapText: TEXT_COLUMNS.includes(column) },
    });
    const { border, fill, ...rest } = style;
    blankStyles.set(column, rest);
  }
  const savedFooter = [footer.lineRow, footer.textRow].map((rowNumber) => ({
    height: sheet.getRow(rowNumber).height || DEFAULT_ROW_HEIGHT,
    cells: Array.from({ length: LAST_COLUMN - FIRST_COLUMN + 1 }, (_, index) => {
      const cell = sheet.getCell(rowNumber, FIRST_COLUMN + index);
      const isSlave = cell.isMerged && cell.master.address !== cell.address;
      return { style: plainStyle(cell), value: isSlave ? null : cell.value };
    }),
  }));
  for (const rowNumber of [footer.lineRow, footer.textRow]) {
    unmergeIfMerged(sheet, `F${rowNumber}:H${rowNumber}`);
  }

  const firstWriteRow = FIRST_DATA_ROW + existingCount;
  const lastDataRow = firstWriteRow + rows.length - 1;
  const newLineRow = lastDataRow + FOOTER_GAP;
  const newTextRow = newLineRow + 1;
  const clearUntil = Math.max(footer.textRow, newTextRow) + 1;
  for (let rowNumber = firstWriteRow; rowNumber <= clearUntil; rowNumber += 1) {
    const row = sheet.getRow(rowNumber);
    row.height = DEFAULT_ROW_HEIGHT;
    for (let column = FIRST_COLUMN; column <= LAST_COLUMN; column += 1) {
      const cell = sheet.getCell(rowNumber, column);
      cell.value = null;
      cell.style = JSON.parse(JSON.stringify(blankStyles.get(column)));
    }
  }

  const dateFormat = dateFormatFor(showHour);
  rows.forEach((row, index) => {
    const rowNumber = firstWriteRow + index;
    const values = {
      [COLUMNS.punto]: fixed.punto,
      [COLUMNS.generacion]: isoToDate(shiftIso(row.date, generationOffsetDays), hourParts),
      [COLUMNS.nombre]: fixed.nombre,
      [COLUMNS.kg]: row.kg,
      [COLUMNS.almacenamiento]: fixed.almacenamiento,
      [COLUMNS.salida]: isoToDate(row.date, hourParts),
      [COLUMNS.empresa]: fixed.empresa,
      [COLUMNS.tratamiento]: fixed.tratamiento,
    };
    for (let column = FIRST_COLUMN; column <= LAST_COLUMN; column += 1) {
      const cell = sheet.getCell(rowNumber, column);
      cell.style = JSON.parse(JSON.stringify(dataStyles.get(column)));
      cell.value = values[column];
      if (column === COLUMNS.generacion || column === COLUMNS.salida) cell.numFmt = dateFormat;
    }
    sheet.getRow(rowNumber).height = estimateRowHeight(sheet, values);
  });

  [newLineRow, newTextRow].forEach((rowNumber, index) => {
    const saved = savedFooter[index];
    sheet.getRow(rowNumber).height = saved.height;
    saved.cells.forEach((item, offset) => {
      const cell = sheet.getCell(rowNumber, FIRST_COLUMN + offset);
      cell.style = JSON.parse(JSON.stringify(item.style));
      cell.value = item.value;
    });
    sheet.mergeCellsWithoutStyle(`F${rowNumber}:H${rowNumber}`);
  });

  sheet.pageSetup.printArea = `B2:I${newTextRow}`;
  sheet.pageSetup.fitToPage = true;
  sheet.pageSetup.fitToWidth = 1;
  sheet.pageSetup.fitToHeight = 0;
  sheet.pageSetup.printTitlesRow = '9:9';
  return { lastDataRow, footerRow: newTextRow };
}

function replacePlaceholders(sheet, replacements) {
  for (let row = 1; row < FIRST_DATA_ROW - 1; row += 1) {
    for (let column = 1; column <= LAST_COLUMN; column += 1) {
      const cell = sheet.getCell(row, column);
      if (cell.isMerged && cell.master.address !== cell.address) continue;
      if (typeof cell.value !== 'string' || !cell.value.includes('{')) continue;
      cell.value = Object.entries(replacements).reduce(
        (text, [key, value]) => text.split(`{${key}}`).join(value),
        cell.value,
      );
    }
  }
}

function copySheetImages({ templateWorkbook, source, targetWorkbook, target, imageCache }) {
  for (const image of source.getImages()) {
    let imageId = image.imageId;
    if (targetWorkbook !== templateWorkbook) {
      if (!imageCache.has(imageId)) {
        const media = templateWorkbook.getImage(imageId);
        imageCache.set(imageId, targetWorkbook.addImage({
          buffer: media.buffer,
          extension: media.extension,
        }));
      }
      imageId = imageCache.get(imageId);
    }
    target.addImage(imageId, image.range);
  }
}

function monthSheetName(month) {
  return MONTH_NAMES[month - 1].toLocaleLowerCase('es-MX');
}

/** Clona la hoja `plantilla` (con logotipo) dentro del libro destino y llena su encabezado. */
function addRmeSheet(context, { name, header, periodLabel, rows, rowOptions }) {
  const { targetWorkbook, templateWorkbook, templateSheet, imageCache } = context;
  const sheet = cloneWorksheet(targetWorkbook, templateSheet, name, { maxRows: TEMPLATE_ROWS });
  copySheetImages({
    templateWorkbook,
    source: templateSheet,
    targetWorkbook,
    target: sheet,
    imageCache,
  });
  replacePlaceholders(sheet, {
    razon_social: header.razonSocial,
    sucursal: header.sucursal,
    'mes_año': periodLabel,
    mes_ano: periodLabel,
  });
  writeRmeRows(sheet, rows, rowOptions);
  return sheet;
}

function orderRmeSheets(workbook, year) {
  const rank = (sheet) => {
    if (normalizeText(sheet.name) === String(year)) return [0, 0];
    const details = monthDetails(sheet.name);
    return details ? [1, details.month] : [2, 0];
  };
  [...workbook.worksheets]
    .sort((left, right) => {
      const [a, b] = [rank(left), rank(right)];
      return a[0] - b[0] || a[1] - b[1] || left.orderNo - right.orderNo;
    })
    .forEach((sheet, index) => { sheet.orderNo = index + 1; });
}

function assertNoPlaceholders(workbook) {
  for (const sheet of workbook.worksheets) {
    // Un libro existente puede conservar su hoja "plantilla" original: esa conserva sus marcadores a propósito.
    if (normalizeText(sheet.name) === TEMPLATE_SHEET) continue;
    for (let row = 1; row < FIRST_DATA_ROW; row += 1) {
      for (let column = 1; column <= LAST_COLUMN; column += 1) {
        if (/\{[^}]+\}/.test(cellText(sheet.getCell(row, column)))) {
          throw new RmeBitacoraError(
            `La hoja ${sheet.name} conserva marcadores sin reemplazar (${sheet.getCell(row, column).address}).`,
            { code: 'RME_PLACEHOLDER_LEFT', status: 500 },
          );
        }
      }
    }
  }
}

function findAnnualSheet(workbook, year) {
  return workbook.worksheets.find((sheet) => normalizeText(sheet.name) === String(year)) || null;
}

function findRmeMonthSheet(workbook, month, year) {
  return workbook.worksheets.find((sheet) => {
    const details = monthDetails(sheet.name);
    return details?.month === month && (!details.year || details.year === year);
  }) || null;
}

function sheetDateToIso(value) {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : toIso(value);
  if (typeof value === 'number') {
    const date = excelSerialToDate(value);
    return date ? toIso(date) : null;
  }
  const text = typeof value === 'string' ? value.trim() : '';
  const mdy = text.match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})/);
  return mdy ? `${mdy[3]}-${mdy[1].padStart(2, '0')}-${mdy[2].padStart(2, '0')}` : null;
}

function rawCellValue(cell) {
  const value = cell.value;
  return value && typeof value === 'object' && !(value instanceof Date) && value.result !== undefined
    ? value.result
    : value;
}

function readSheetRows(sheet) {
  const footer = findFooter(sheet);
  const rows = [];
  for (let rowNumber = FIRST_DATA_ROW; rowNumber < footer.lineRow; rowNumber += 1) {
    const exitDate = sheetDateToIso(rawCellValue(sheet.getCell(rowNumber, COLUMNS.salida)));
    if (!exitDate) continue;
    const kg = Number(rawCellValue(sheet.getCell(rowNumber, COLUMNS.kg)));
    rows.push({
      rowNumber,
      exitDate,
      generationDate: sheetDateToIso(rawCellValue(sheet.getCell(rowNumber, COLUMNS.generacion))) || exitDate,
      quantityKg: Number.isFinite(kg) ? kg : null,
      punto: cellText(sheet.getCell(rowNumber, COLUMNS.punto)),
      nombre: cellText(sheet.getCell(rowNumber, COLUMNS.nombre)),
      almacenamiento: cellText(sheet.getCell(rowNumber, COLUMNS.almacenamiento)),
      empresa: cellText(sheet.getCell(rowNumber, COLUMNS.empresa)),
      tratamiento: cellText(sheet.getCell(rowNumber, COLUMNS.tratamiento)),
    });
  }
  return { rows, footerRow: footer.textRow };
}

/** Datos del libro anual que sirven para continuarlo mes a mes sin repetir la configuración. */
function readRmeAnnual(workbook, year) {
  const sheet = findAnnualSheet(workbook, year);
  if (!sheet) return null;
  const { rows } = readSheetRows(sheet);
  const last = rows[rows.length - 1] || null;
  return {
    sheet,
    rows,
    header: {
      razonSocial: cellText(sheet.getCell('D3')),
      sucursal: cellText(sheet.getCell('D4')),
    },
    fixed: last
      ? {
        punto: last.punto,
        nombre: last.nombre,
        almacenamiento: last.almacenamiento,
        empresa: last.empresa,
        tratamiento: last.tratamiento,
      }
      : null,
    startDate: rows[0]?.exitDate || null,
    lastDate: last?.exitDate || null,
    knownKg: new Map(rows.filter((row) => row.quantityKg !== null).map((row) => [row.exitDate, row.quantityKg])),
  };
}

/**
 * Lee lo que el libro ya trae del año, aunque falte la hoja anual: usa la hoja del año si
 * existe y, si no, las hojas de mes (enero, luego febrero, …) para recuperar la fecha de
 * inicio, el encabezado, los datos fijos y los kg ya capturados.
 */
function readRmeExisting(workbook, year) {
  const annual = readRmeAnnual(workbook, year);
  const months = [];
  for (let month = 1; month <= 12; month += 1) {
    const sheet = findRmeMonthSheet(workbook, month, year);
    if (!sheet) continue;
    const { rows } = readSheetRows(sheet);
    if (rows.length) months.push({ month, sheet, rows });
  }

  const knownKg = new Map(annual?.knownKg || []);
  for (const { rows } of months) {
    for (const row of rows) {
      if (row.exitDate && row.quantityKg !== null && !knownKg.has(row.exitDate)) {
        knownKg.set(row.exitDate, row.quantityKg);
      }
    }
  }

  let startDate = annual?.startDate || null;
  const firstDatedRow = months.flatMap(({ rows }) => rows).find((row) => /^\d{4}-\d{2}-\d{2}$/.test(row.exitDate || ''));
  if (!startDate && firstDatedRow) {
    // Primera fecha del primer mes con registros, retrocediendo semanas hasta el inicio del año.
    const first = new Date(`${firstDatedRow.exitDate}T00:00:00Z`);
    const yearStart = Date.UTC(year, 0, 1);
    while (first.getTime() - 7 * 86400000 >= yearStart) first.setUTCDate(first.getUTCDate() - 7);
    startDate = toIso(first);
  }

  const anyRows = annual?.rows.length ? annual.rows : months[0]?.rows || [];
  const last = anyRows[anyRows.length - 1] || null;
  const headerSheet = annual?.sheet || months[0]?.sheet || null;
  return {
    sheet: annual?.sheet || null,
    rows: annual?.rows || [],
    header: headerSheet
      ? { razonSocial: cellText(headerSheet.getCell('D3')), sucursal: cellText(headerSheet.getCell('D4')) }
      : null,
    fixed: annual?.fixed || (last
      ? {
        punto: last.punto,
        nombre: last.nombre,
        almacenamiento: last.almacenamiento,
        empresa: last.empresa,
        tratamiento: last.tratamiento,
      }
      : null),
    startDate,
    lastDate: annual?.lastDate || null,
    knownKg,
    source: annual?.rows.length ? 'annual' : months.length ? 'months' : 'none',
  };
}

function readRmeMonth(workbook, { year, month }) {
  const sheet = findRmeMonthSheet(workbook, month, year);
  if (!sheet) return null;
  const { rows } = readSheetRows(sheet);
  return {
    year,
    month,
    sheetName: sheet.name,
    records: rows,
    totalKg: rows.reduce((sum, row) => sum + (row.quantityKg || 0), 0),
  };
}

function rowOptionsFrom(options, fixed) {
  return {
    fixed,
    hour: options.hora,
    showHour: options.mostrarHora,
    generationOffsetDays: options.fechaGeneracionOffsetDias,
  };
}

function addMonthSheets(context, { year, rowsByMonth, throughMonth, header, rowOptions, skipExisting }) {
  const created = [];
  for (let month = 1; month <= throughMonth; month += 1) {
    const rows = rowsByMonth.get(month);
    if (!rows?.length) continue;
    if (skipExisting && findRmeMonthSheet(context.targetWorkbook, month, year)) continue;
    addRmeSheet(context, {
      name: monthSheetName(month),
      header,
      periodLabel: `${monthSheetName(month)} ${year}`,
      rows,
      rowOptions,
    });
    created.push(month);
  }
  return created;
}

/** Crea el libro anual a partir de la plantilla: hoja del año y una hoja por mes. */
async function createRmeWorkbook({
  header, year, rows, rowsByMonth, throughMonth, options, fixed, logo,
}) {
  const resolvedLogo = typeof logo === 'function' ? await logo() : logo;
  const template = await loadRmeTemplate({ logo: resolvedLogo });
  const context = {
    targetWorkbook: template.workbook,
    templateWorkbook: template.workbook,
    templateSheet: template.sheet,
    imageCache: new Map(),
  };
  const rowOptions = rowOptionsFrom(options, fixed);
  addRmeSheet(context, {
    name: String(year),
    header,
    periodLabel: String(year),
    rows,
    rowOptions,
  });
  const createdMonths = addMonthSheets(context, {
    year, rowsByMonth, throughMonth, header, rowOptions, skipExisting: false,
  });
  template.workbook.removeWorksheet(template.sheet.id);
  orderRmeSheets(template.workbook, year);
  assertNoPlaceholders(template.workbook);
  return { workbook: template.workbook, createdMonths };
}

/**
 * Agrega al libro existente las semanas faltantes y las hojas de mes que aún no existen.
 * Si el libro no trae la hoja del año, la crea completa con el calendario calculado.
 */
async function extendRmeWorkbook(workbook, {
  year, annual, newRows, rowsByMonth, throughMonth, options, fixed, header, logo,
}) {
  const needsAnnualSheet = !annual.sheet;
  const missingMonths = [];
  const updatedMonths = [];
  for (let month = 1; month <= throughMonth; month += 1) {
    if (rowsByMonth.get(month)?.length && !findRmeMonthSheet(workbook, month, year)) missingMonths.push(month);
  }
  const rowOptions = rowOptionsFrom(options, fixed);
  const sheetHeader = annual.header || header;
  let createdMonths = [];
  const resolvedLogo = typeof logo === 'function' ? await logo() : logo;
  const logoUpdatedSheets = await replaceLogoInExistingSheets(workbook, year, resolvedLogo);
  const dateFormatSheets = normalizeDateFormats(workbook, year, options.mostrarHora === true);

  // Las hojas de mes que ya existen reciben las semanas que les faltan (p. ej. al avanzar la fecha de corte).
  for (let month = 1; month <= throughMonth; month += 1) {
    const sheet = findRmeMonthSheet(workbook, month, year);
    const monthRows = rowsByMonth.get(month);
    if (!sheet || !monthRows?.length) continue;
    const present = readSheetRows(sheet).rows;
    const lastPresent = present.length ? present[present.length - 1].exitDate : '';
    const pending = monthRows.filter((row) => row.date > lastPresent);
    if (!pending.length) continue;
    writeRmeRows(sheet, pending, { ...rowOptions, existingCount: present.length });
    updatedMonths.push(month);
  }

  if (needsAnnualSheet || missingMonths.length) {
    const template = await loadRmeTemplate({ logo: resolvedLogo });
    const context = {
      targetWorkbook: workbook,
      templateWorkbook: template.workbook,
      templateSheet: template.sheet,
      imageCache: new Map(),
    };
    if (needsAnnualSheet) {
      addRmeSheet(context, {
        name: String(year),
        header: sheetHeader,
        periodLabel: String(year),
        rows: newRows,
        rowOptions,
      });
    }
    createdMonths = addMonthSheets(context, {
      year, rowsByMonth, throughMonth, header: sheetHeader, rowOptions, skipExisting: true,
    });
  }
  if (!needsAnnualSheet && newRows.length) {
    writeRmeRows(annual.sheet, newRows, { ...rowOptions, existingCount: annual.rows.length });
  }
  orderRmeSheets(workbook, year);
  assertNoPlaceholders(workbook);
  return {
    createdMonths,
    updatedMonths,
    logoUpdatedSheets,
    dateFormatSheets,
    appendedRows: newRows.length,
    annualSheetCreated: needsAnnualSheet,
  };
}

module.exports = {
  COLUMNS,
  FIRST_DATA_ROW,
  RmeBitacoraError,
  TEMPLATE_VERSION,
  createRmeWorkbook,
  extendRmeWorkbook,
  findAnnualSheet,
  loadRmeTemplate,
  monthSheetName,
  readRmeAnnual,
  readRmeExisting,
  readRmeMonth,
  writeRmeRows,
};
