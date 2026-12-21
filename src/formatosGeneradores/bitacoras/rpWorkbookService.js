'use strict';

const ExcelJS = require('exceljs');
const JSZip = require('jszip');

const MONTH_NAMES = [
  'Enero',
  'Febrero',
  'Marzo',
  'Abril',
  'Mayo',
  'Junio',
  'Julio',
  'Agosto',
  'Septiembre',
  'Octubre',
  'Noviembre',
  'Diciembre',
];
const CPR_CODES = ['C', 'R', 'E', 'T', 'Te', 'Th', 'Tt', 'I', 'B', 'M'];
const DATA_START_ROW = 13;
const MAX_RECORDS = 1000;
const MAX_TEXT_LENGTH = 500;
const MAX_RESPONSIBLE_LENGTH = 200;
const MAX_CATALOG_VALUES = 60;
const MAX_CATALOG_TEMPLATES = 80;
const CATALOG_FIELDS = [
  'wasteName',
  'containerType',
  'generationArea',
  'nextManagementPhase',
  'serviceProviderName',
  'authorizationNumber',
];
const FIELD_COLUMNS = {
  wasteName: 3,
  containerType: 4,
  quantityKg: 5,
  generationArea: 16,
  entryDate: 17,
  exitDate: 18,
  nextManagementPhase: 19,
  serviceProviderName: 20,
  authorizationNumber: 21,
  manifestNumber: 22,
};

class RpBitacoraError extends Error {
  constructor(message, { code = 'RP_BITACORA_ERROR', status = 400, details } = {}) {
    super(message);
    this.name = 'RpBitacoraError';
    this.code = code;
    this.status = status;
    if (details) this.details = details;
  }
}

function normalizeText(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLocaleLowerCase('es-MX');
}

function monthDetails(value) {
  const normalized = normalizeText(value);
  const match = normalized.match(/^([a-z]+)(?:\s+(\d{4}))?$/);
  if (!match) return null;
  const month = MONTH_NAMES.findIndex((name) => normalizeText(name) === match[1]) + 1;
  if (!month) return null;
  return { month, year: match[2] ? Number(match[2]) : null };
}

function titlePeriod(value) {
  const normalized = normalizeText(value);
  const monthIndex = MONTH_NAMES.findIndex((name) => {
    const monthName = normalizeText(name);
    return new RegExp(`(^|[^a-z])${monthName}([^a-z]|$)`).test(normalized);
  });
  const yearMatch = normalized.match(/\b(19\d{2}|20\d{2}|21\d{2})\b/);
  return {
    month: monthIndex >= 0 ? monthIndex + 1 : null,
    year: yearMatch ? Number(yearMatch[1]) : null,
  };
}

function cellValue(cell) {
  const value = cell?.value;
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    if (value.result !== undefined) return value.result;
    if (Array.isArray(value.richText)) {
      return value.richText.map((item) => item.text || '').join('');
    }
    if (value.text !== undefined) return value.text;
  }
  return value;
}

function cellText(cell) {
  const value = cellValue(cell);
  return value === null || value === undefined ? '' : String(value);
}

function hasFormula(cell) {
  const value = cell?.value;
  return Boolean(value && typeof value === 'object'
    && (value.formula !== undefined || value.sharedFormula !== undefined));
}

/** Texto de una celda para un campo de texto del registro; null si está vacía. */
function textFromCellValue(value) {
  if (value === null || value === undefined) return null;
  if (value instanceof Date) return dateToIso(value);
  if (typeof value === 'object') {
    if (value.error) return String(value.error);
    // Fórmula sin resultado calculado: no hay texto confiable que mostrar.
    return null;
  }
  const text = String(value);
  return text.trim() === '' ? null : text;
}

function dateToIso(date) {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) return null;
  return [
    String(date.getUTCFullYear()).padStart(4, '0'),
    String(date.getUTCMonth() + 1).padStart(2, '0'),
    String(date.getUTCDate()).padStart(2, '0'),
  ].join('-');
}

function excelSerialToDate(serial, date1904 = false) {
  if (!Number.isFinite(serial)) return null;
  const millisecondsPerDay = 24 * 60 * 60 * 1000;
  const epoch = date1904
    ? Date.UTC(1904, 0, 1)
    : Date.UTC(1899, 11, 31);
  const leapYearAdjustment = !date1904 && serial >= 60 ? 1 : 0;
  const date = new Date(epoch + (serial - leapYearAdjustment) * millisecondsPerDay);
  return Number.isNaN(date.getTime()) ? null : date;
}

function parseDateCell(value, date1904) {
  if (value instanceof Date) return dateToIso(value);
  if (typeof value === 'number') {
    return dateToIso(excelSerialToDate(value, date1904));
  }
  if (typeof value !== 'string') return null;
  const text = value.trim();
  const isoMatch = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  const dmyMatch = text.match(/^(\d{1,2})[/-](\d{1,2})[/-](\d{4})$/);
  const parts = isoMatch
    ? [Number(isoMatch[1]), Number(isoMatch[2]), Number(isoMatch[3])]
    : dmyMatch
      ? [Number(dmyMatch[3]), Number(dmyMatch[2]), Number(dmyMatch[1])]
      : null;
  if (!parts) return null;
  const date = new Date(Date.UTC(parts[0], parts[1] - 1, parts[2]));
  if (date.getUTCFullYear() !== parts[0]
    || date.getUTCMonth() !== parts[1] - 1
    || date.getUTCDate() !== parts[2]) return null;
  return dateToIso(date);
}

function parseRange(range) {
  const match = String(range || '').match(/^([A-Z]+)(\d+):([A-Z]+)(\d+)$/i);
  if (!match) return null;
  const start = { row: Number(match[2]), column: columnNumber(match[1]) };
  const end = { row: Number(match[4]), column: columnNumber(match[3]) };
  return { start, end };
}

function columnNumber(letters) {
  return String(letters).toUpperCase().split('').reduce(
    (number, letter) => number * 26 + letter.charCodeAt(0) - 64,
    0,
  );
}

function getMergeRanges(sheet) {
  return Object.values(sheet._merges || {}).map((merge) => merge.range);
}

function locateFooter(sheet) {
  for (let rowNumber = DATA_START_ROW; rowNumber <= sheet.rowCount; rowNumber += 1) {
    if (normalizeText(cellText(sheet.getCell(rowNumber, 3))) !== 'total') continue;
    const hasResponsibleLabel = Array.from({ length: 16 }, (_, index) => index + 6)
      .some((column) => normalizeText(cellText(sheet.getCell(rowNumber, column)))
        .includes('nombre del responsable tecnico de la bitacora'));
    if (hasResponsibleLabel) return rowNumber;
  }
  return null;
}

function findResponsibleCell(sheet, footerRow) {
  const nameRow = footerRow + 1;
  const merges = getMergeRanges(sheet)
    .map(parseRange)
    .filter((range) => range
      && range.start.row === nameRow
      && range.end.row === nameRow
      && range.start.column >= 6
      && range.end.column <= 21)
    .sort((left, right) => left.start.column - right.start.column);
  if (merges.length) return sheet.getCell(nameRow, merges[0].start.column);

  for (let column = 6; column <= 21; column += 1) {
    if (cellValue(sheet.getCell(nameRow, column)) !== null
      && cellValue(sheet.getCell(nameRow, column)) !== undefined) {
      return sheet.getCell(nameRow, column);
    }
  }
  return sheet.getCell(nameRow, 6);
}

function detectLayout(sheet, { month, year, allowTemplate = false } = {}) {
  const title = normalizeText(cellText(sheet.getCell('C1')));
  if (!title.includes('bitacora de residuos peligrosos')) {
    throw new RpBitacoraError(
      `La hoja "${sheet.name}" no contiene el título esperado de Bitácora de RP en C1.`,
      { code: 'RP_LAYOUT_INCOMPATIBLE', status: 422, details: { sheetName: sheet.name, cell: 'C1' } },
    );
  }

  const templateTitle = title.includes('{mes}') && title.includes('{año}');
  const expectedHeaders = [
    [3, 'residuos peligroso'],
    [4, 'tipo de envase'],
    [5, 'cantidad generada'],
    [16, 'area o proceso de generacion'],
    [17, 'fecha de ingreso'],
    [18, 'fecha de salida'],
    [19, 'fase de manejo siguiente'],
  ];
  for (const [column, expected] of expectedHeaders) {
    if (!normalizeText(cellText(sheet.getCell(8, column))).includes(expected)) {
      throw new RpBitacoraError(
        `El encabezado ${sheet.getCell(8, column).address} no coincide con el perfil rp-v1.`,
        {
          code: 'RP_LAYOUT_INCOMPATIBLE',
          status: 422,
          details: { sheetName: sheet.name, cell: sheet.getCell(8, column).address },
        },
      );
    }
  }
  const providerHeaders = [
    [20, 'nombre, denominacion o razon social'],
    [21, 'numero de autorizacion'],
    [22, 'numero de manifiesto'],
  ];
  for (const [column, expected] of providerHeaders) {
    if (!normalizeText(cellText(sheet.getCell(12, column))).includes(expected)) {
      throw new RpBitacoraError(
        `El encabezado ${sheet.getCell(12, column).address} no coincide con el perfil rp-v1.`,
        {
          code: 'RP_LAYOUT_INCOMPATIBLE',
          status: 422,
          details: { sheetName: sheet.name, cell: sheet.getCell(12, column).address },
        },
      );
    }
  }
  for (let index = 0; index < CPR_CODES.length; index += 1) {
    const column = index + 6;
    if (normalizeText(cellText(sheet.getCell(12, column))) !== normalizeText(CPR_CODES[index])) {
      throw new RpBitacoraError(
        `El código CPR esperado no coincide en ${sheet.getCell(12, column).address}.`,
        {
          code: 'RP_LAYOUT_INCOMPATIBLE',
          status: 422,
          details: { sheetName: sheet.name, cell: sheet.getCell(12, column).address },
        },
      );
    }
  }

  const footerRow = locateFooter(sheet);
  if (!footerRow) {
    throw new RpBitacoraError(
      `No se encontró el bloque de cierre "Total" y responsable técnico en la hoja "${sheet.name}".`,
      {
        code: 'RP_LAYOUT_INCOMPATIBLE',
        status: 422,
        details: { sheetName: sheet.name, cell: 'C13:U' },
      },
    );
  }

  const sheetMonth = monthDetails(sheet.name);
  if (sheetMonth && month && sheetMonth.month !== month) {
    throw new RpBitacoraError(`El nombre de la hoja "${sheet.name}" no corresponde al mes solicitado.`, {
      code: 'RP_LAYOUT_INCOMPATIBLE',
      status: 422,
      details: { sheetName: sheet.name },
    });
  }
  if (sheetMonth?.year && year && sheetMonth.year !== year) {
    throw new RpBitacoraError(`El año del nombre de la hoja "${sheet.name}" no coincide con el libro solicitado.`, {
      code: 'RP_LAYOUT_INCOMPATIBLE',
      status: 422,
      details: { sheetName: sheet.name },
    });
  }
  if (!allowTemplate && templateTitle) {
    throw new RpBitacoraError(`La hoja "${sheet.name}" todavía contiene el título de la plantilla.`, {
      code: 'RP_LAYOUT_INCOMPATIBLE',
      status: 422,
      details: { sheetName: sheet.name, cell: 'C1' },
    });
  }
  if (!templateTitle && month && year) {
    const periodInTitle = titlePeriod(title);
    if ((periodInTitle.month && periodInTitle.month !== month)
      || (periodInTitle.year && periodInTitle.year !== year)) {
      throw new RpBitacoraError(`El título de la hoja "${sheet.name}" no coincide con ${MONTH_NAMES[month - 1]} ${year}.`, {
        code: 'RP_LAYOUT_INCOMPATIBLE',
        status: 422,
        details: { sheetName: sheet.name, cell: 'C1' },
      });
    }
  }

  const responsibleCell = findResponsibleCell(sheet, footerRow);
  return {
    profile: 'rp-v1',
    dataStartRow: DATA_START_ROW,
    footerRow,
    recordsEndRow: footerRow - 1,
    responsibleCell: responsibleCell.address,
    totalCell: sheet.getCell(footerRow, FIELD_COLUMNS.quantityKg).address,
  };
}

function isBlankRow(sheet, rowNumber) {
  for (let column = 3; column <= 22; column += 1) {
    const value = cellValue(sheet.getCell(rowNumber, column));
    if (value !== null && value !== undefined && String(value).trim() !== '') return false;
  }
  return true;
}

function readRpMonth(workbook, { agencyId, year, month }) {
  const sheet = findMonthSheet(workbook, month, year);
  if (!sheet) {
    throw new RpBitacoraError(`No existe la hoja de ${MONTH_NAMES[month - 1]} ${year}.`, {
      code: 'RP_MONTH_NOT_FOUND',
      status: 404,
      details: { year, month },
    });
  }

  const layout = detectLayout(sheet, { month, year });
  const warnings = [];
  const records = [];
  for (let rowNumber = layout.dataStartRow; rowNumber <= layout.recordsEndRow; rowNumber += 1) {
    if (isBlankRow(sheet, rowNumber)) continue;
    const record = {
      recordKey: `row-${rowNumber}`,
      sourceRow: rowNumber,
      hazardCodes: {},
      warnings: [],
    };
    for (const [field, column] of Object.entries(FIELD_COLUMNS)) {
      const cell = sheet.getCell(rowNumber, column);
      const value = cellValue(cell);
      if (field === 'quantityKg') {
        if (value === null || value === undefined || value === '') {
          record.quantityKg = null;
        } else if (typeof value === 'number' && Number.isFinite(value)) {
          record.quantityKg = value;
        } else if (typeof value === 'string' && value.trim() !== ''
          && Number.isFinite(Number(value))) {
          record.quantityKg = Number(value);
        } else {
          record.quantityKg = null;
          record.rawQuantityKg = value;
          record.warnings.push({
            code: 'INVALID_QUANTITY',
            cell: cell.address,
            message: `La cantidad en ${cell.address} no es numérica y se conserva para revisión.`,
          });
        }
      } else if (field === 'entryDate' || field === 'exitDate') {
        const parsed = parseDateCell(value, Boolean(workbook.properties.date1904));
        record[field] = parsed;
        if (value !== null && value !== undefined && value !== '' && !parsed) {
          record[field === 'entryDate' ? 'rawEntryDate' : 'rawExitDate'] = value;
          record.warnings.push({
            code: 'INVALID_DATE',
            cell: cell.address,
            message: `La fecha en ${cell.address} no se pudo interpretar y se conserva para revisión.`,
          });
        }
      } else {
        record[field] = textFromCellValue(value);
      }
    }

    record.rawHazardCodes = {};
    for (let index = 0; index < CPR_CODES.length; index += 1) {
      const code = CPR_CODES[index];
      const cell = sheet.getCell(rowNumber, index + 6);
      const value = cellValue(cell);
      if (value === null || value === undefined || value === '') {
        record.hazardCodes[code] = false;
      } else if (typeof value === 'string' && value.trim().toUpperCase() === 'X') {
        record.hazardCodes[code] = true;
      } else {
        record.hazardCodes[code] = false;
        record.rawHazardCodes[code] = value;
        record.warnings.push({
          code: 'UNKNOWN_CPR_VALUE',
          cell: cell.address,
          message: `El valor "${String(value)}" en ${cell.address} no es una marca CPR reconocida.`,
        });
      }
    }
    if (Object.keys(record.rawHazardCodes).length === 0) delete record.rawHazardCodes;
    records.push(record);
    warnings.push(...record.warnings.map((warning) => ({
      ...warning,
      recordKey: record.recordKey,
    })));
  }

  const responsibleCell = sheet.getCell(layout.responsibleCell);
  const responsibleValue = cellValue(responsibleCell);
  return {
    agencyId: agencyId ? String(agencyId) : '',
    year,
    month,
    sheetName: sheet.name,
    responsibleTechnicalName: responsibleValue === null || responsibleValue === undefined
      || responsibleValue === ''
      ? null
      : String(responsibleValue),
    records,
    layout,
    warnings,
  };
}

function cloneValue(value) {
  if (value instanceof Date) return new Date(value.getTime());
  if (Array.isArray(value)) return value.map(cloneValue);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, item]) => [key, cloneValue(item)]));
  }
  return value;
}

function cloneWorksheet(workbook, source, name, { maxRows = Infinity } = {}) {
  const target = workbook.addWorksheet(name);
  target.properties = cloneValue(source.properties);
  target.pageSetup = cloneValue(source.pageSetup);
  target.pageMargins = cloneValue(source.pageMargins);
  target.headerFooter = cloneValue(source.headerFooter);
  target.views = cloneValue(source.views);
  target.state = 'visible';
  const sourceRows = Math.min(source.rowCount, maxRows);
  const sourceColumns = source.columnCount;
  target.columns = source.columns.map((column) => ({
    width: column.width,
    hidden: column.hidden,
    outlineLevel: column.outlineLevel,
    style: column.style || {},
  }));
  for (let rowNumber = 1; rowNumber <= sourceRows; rowNumber += 1) {
    const sourceRow = source.getRow(rowNumber);
    const targetRow = target.getRow(rowNumber);
    targetRow.height = sourceRow.height;
    targetRow.hidden = sourceRow.hidden;
    targetRow.outlineLevel = sourceRow.outlineLevel;
    targetRow.style = sourceRow.style || {};
    for (let column = 1; column <= sourceColumns; column += 1) {
      const sourceCell = source.getCell(rowNumber, column);
      const targetCell = target.getCell(rowNumber, column);
      targetCell.style = sourceCell.style || {};
      if (sourceCell.numFmt) targetCell.numFmt = sourceCell.numFmt;
      if (!sourceCell.isMerged || sourceCell.master.address === sourceCell.address) {
        targetCell.value = cloneValue(sourceCell.value);
      }
    }
  }
  for (const merge of getMergeRanges(source)) target.mergeCellsWithoutStyle(merge);
  return target;
}

function setMonthTitle(sheet, month, year) {
  const titleCell = sheet.getCell('C1');
  const currentTitle = cellText(titleCell);
  const updatedTitle = currentTitle
    .replace(/\{mes\}/gi, MONTH_NAMES[month - 1])
    .replace(/\{año\}/gi, String(year))
    .replace(/\{ano\}/gi, String(year));
  titleCell.value = updatedTitle === currentTitle
    ? `BITÁCORA DE RESIDUOS PELIGROSOS - ${MONTH_NAMES[month - 1]} ${year}`
    : updatedTitle;
}

function clearMonthData(sheet, layout) {
  for (let rowNumber = layout.dataStartRow; rowNumber <= layout.recordsEndRow; rowNumber += 1) {
    for (let column = 3; column <= 22; column += 1) {
      sheet.getCell(rowNumber, column).value = null;
    }
  }
  sheet.getCell(layout.responsibleCell).value = null;
}

function setVisibleRecordRows(sheet, layout, recordCount) {
  for (let rowNumber = layout.dataStartRow; rowNumber <= layout.recordsEndRow; rowNumber += 1) {
    sheet.getRow(rowNumber).hidden = rowNumber >= layout.dataStartRow + recordCount;
  }
}

function findTemplateSheet(workbook) {
  const template = workbook.worksheets.find(
    (sheet) => normalizeText(sheet.name) === 'plantilla',
  );
  if (template) {
    detectLayout(template, { allowTemplate: true });
    return template;
  }
  const copy = workbook.worksheets.find((sheet) => normalizeText(sheet.name) === 'copia');
  if (!copy) return null;
  const layout = detectLayout(copy);
  for (let rowNumber = layout.dataStartRow; rowNumber <= layout.recordsEndRow; rowNumber += 1) {
    if (!isBlankRow(copy, rowNumber)) return null;
  }
  return copy;
}

/**
 * Hoja del mes en el libro. Si conviven "Enero" y "Enero 2026", se prefiere la que
 * nombra explícitamente el año; una hoja "Enero 2025" nunca se toma para 2026.
 */
function findMonthSheet(workbook, month, year) {
  const candidates = workbook.worksheets.filter((sheet) => {
    const details = monthDetails(sheet.name);
    return details?.month === month && (!details.year || details.year === year);
  });
  return candidates.find((sheet) => monthDetails(sheet.name).year === year)
    || candidates[0]
    || null;
}

function orderMonthSheets(workbook) {
  const worksheets = workbook.worksheets;
  const monthSheets = worksheets
    .filter((sheet) => monthDetails(sheet.name))
    .sort((left, right) => monthDetails(left.name).month - monthDetails(right.name).month);
  const orderedSheets = [
    ...monthSheets,
    ...worksheets.filter((sheet) => !monthDetails(sheet.name)),
  ];
  orderedSheets.forEach((sheet, index) => {
    sheet.orderNo = index + 1;
  });
}

function addMonthSheet(workbook, month, year, templateWorkbook = workbook) {
  const name = MONTH_NAMES[month - 1];
  const existing = findMonthSheet(workbook, month, year);
  if (existing) {
    detectLayout(existing, { month, year });
    return { sheet: existing, created: false };
  }

  const template = findTemplateSheet(templateWorkbook);
  if (!template) {
    throw new RpBitacoraError(
      'El libro no contiene una hoja Plantilla ni una hoja COPIA compatible con rp-v1.',
      { code: 'RP_TEMPLATE_NOT_FOUND', status: 422 },
    );
  }
  const sheet = cloneWorksheet(workbook, template, name);
  setMonthTitle(sheet, month, year);
  const layout = detectLayout(sheet, { month, year });
  clearMonthData(sheet, layout);
  setVisibleRecordRows(sheet, layout, 0);
  detectLayout(sheet, { month, year });
  orderMonthSheets(workbook);
  return { sheet, created: true };
}

function parseIsoDate(value, field) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    throw new RpBitacoraError(`${field} debe tener formato YYYY-MM-DD o ser null.`, {
      code: 'RP_VALIDATION_ERROR',
      status: 400,
    });
  }
  const [year, month, day] = value.split('-').map(Number);
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1
    || date.getUTCDate() !== day) {
    throw new RpBitacoraError(`${field} no es una fecha válida.`, {
      code: 'RP_VALIDATION_ERROR',
      status: 400,
    });
  }
  return date;
}

const DEFAULT_DATE_FORMAT = 'dd/mm/yyyy';

function sameCellValue(left, right) {
  if (left instanceof Date || right instanceof Date) {
    return left instanceof Date && right instanceof Date && left.getTime() === right.getTime();
  }
  if (left === null || left === undefined || left === '') {
    return right === null || right === undefined || right === '';
  }
  return left === right;
}

/** Escribe sin destruir una fórmula cuyo resultado ya es el valor que se quiere guardar. */
function assignCellValue(cell, value) {
  if (hasFormula(cell) && sameCellValue(cellValue(cell), value)) return;
  cell.value = value;
}

function setRecordValue(sheet, rowNumber, field, record) {
  const cell = sheet.getCell(rowNumber, FIELD_COLUMNS[field]);
  if (field === 'quantityKg') {
    if (Object.prototype.hasOwnProperty.call(record, 'rawQuantityKg')
      && record.rawQuantityKg !== null && record.rawQuantityKg !== undefined) {
      cell.value = record.rawQuantityKg;
    } else {
      assignCellValue(cell, record.quantityKg ?? null);
    }
    return;
  }
  if (field === 'entryDate' || field === 'exitDate') {
    const rawField = field === 'entryDate' ? 'rawEntryDate' : 'rawExitDate';
    if (Object.prototype.hasOwnProperty.call(record, rawField)
      && record[rawField] !== null && record[rawField] !== undefined) {
      cell.value = record[rawField];
    } else {
      const date = parseIsoDate(record[field], field);
      assignCellValue(cell, date);
      // Una fila insertada o una celda "General" mostraría el serial en lugar de la fecha.
      if (date && (!cell.numFmt || cell.numFmt === 'General')) cell.numFmt = DEFAULT_DATE_FORMAT;
    }
    return;
  }
  const value = record[field];
  assignCellValue(cell, value === '' || value === undefined ? null : value);
}

function validationError(message) {
  return new RpBitacoraError(message, { code: 'RP_VALIDATION_ERROR', status: 400 });
}

function validateRecord(record, index) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) {
    throw validationError(`El registro ${index + 1} no es válido.`);
  }
  for (const field of Object.keys(FIELD_COLUMNS)) {
    if (field === 'quantityKg' || field === 'entryDate' || field === 'exitDate') continue;
    const value = record[field];
    if (value !== null && value !== undefined && typeof value !== 'string') {
      throw validationError(`${field} debe ser texto o null en el registro ${index + 1}.`);
    }
    if (typeof value === 'string' && value.length > MAX_TEXT_LENGTH) {
      throw validationError(
        `${field} supera ${MAX_TEXT_LENGTH} caracteres en el registro ${index + 1}.`,
      );
    }
  }
  if (record.quantityKg !== null && record.quantityKg !== undefined
    && (typeof record.quantityKg !== 'number' || !Number.isFinite(record.quantityKg))) {
    throw validationError(`quantityKg debe ser numérico o null en el registro ${index + 1}.`);
  }
  if (typeof record.quantityKg === 'number' && record.quantityKg < 0) {
    throw validationError(`La cantidad del registro ${index + 1} no puede ser negativa.`);
  }
  parseIsoDate(record.entryDate, `entryDate del registro ${index + 1}`);
  parseIsoDate(record.exitDate, `exitDate del registro ${index + 1}`);
  if (!record.hazardCodes || typeof record.hazardCodes !== 'object') {
    throw validationError(`Faltan los códigos CPR del registro ${index + 1}.`);
  }
  for (const code of CPR_CODES) {
    if (typeof record.hazardCodes[code] !== 'boolean') {
      throw validationError(`Falta el valor CPR ${code} del registro ${index + 1}.`);
    }
  }
}

function hasRawValue(record, field) {
  return record[field] !== null && record[field] !== undefined && record[field] !== '';
}

/** Un registro sin ningún dato escribiría una fila vacía que la lectura descartaría. */
function isBlankRecord(record) {
  const textEmpty = Object.keys(FIELD_COLUMNS).every((field) => {
    const value = record[field];
    return value === null || value === undefined
      || (typeof value === 'string' && value.trim() === '');
  });
  const noCpr = CPR_CODES.every((code) => !record.hazardCodes?.[code]);
  const noRaw = !['rawQuantityKg', 'rawEntryDate', 'rawExitDate'].some((field) => hasRawValue(record, field))
    && Object.keys(record.rawHazardCodes || {}).length === 0;
  return textEmpty && noCpr && noRaw;
}

/**
 * Celda «Total» del cierre (columna E, combinada con la fila del nombre del responsable):
 * suma de la cantidad generada del mes. Se escribe como fórmula para que Excel la mantenga si
 * se edita el archivo, con el resultado ya calculado para quien lo lea sin recalcular.
 */
function writeTotalKg(sheet, layout) {
  const column = FIELD_COLUMNS.quantityKg;
  let total = 0;
  for (let rowNumber = layout.dataStartRow; rowNumber <= layout.recordsEndRow; rowNumber += 1) {
    const value = cellValue(sheet.getCell(rowNumber, column));
    if (typeof value === 'number' && Number.isFinite(value)) total += value;
  }
  const cell = sheet.getCell(layout.totalCell);
  const first = sheet.getCell(layout.dataStartRow, column).address;
  const last = sheet.getCell(layout.recordsEndRow, column).address;
  cell.value = { formula: `SUM(${first}:${last})`, result: Math.round(total * 1000) / 1000 };
  const dataFormat = sheet.getCell(layout.dataStartRow, column).numFmt;
  if ((!cell.numFmt || cell.numFmt === 'General') && dataFormat && dataFormat !== 'General') {
    cell.numFmt = dataFormat;
  }
}

function writeRpMonth(sheet, { month, year, responsibleTechnicalName, records: inputRecords }) {
  if (!Array.isArray(inputRecords)) {
    throw validationError('records debe ser una lista de registros.');
  }
  if (inputRecords.length > MAX_RECORDS) {
    throw validationError(`La bitácora admite como máximo ${MAX_RECORDS} registros.`);
  }
  inputRecords.forEach(validateRecord);
  const records = inputRecords.filter((record) => !isBlankRecord(record));
  if (responsibleTechnicalName !== null && responsibleTechnicalName !== undefined
    && typeof responsibleTechnicalName !== 'string') {
    throw validationError('responsibleTechnicalName debe ser texto o null.');
  }
  if (typeof responsibleTechnicalName === 'string'
    && responsibleTechnicalName.length > MAX_RESPONSIBLE_LENGTH) {
    throw validationError(
      `El nombre del responsable técnico supera ${MAX_RESPONSIBLE_LENGTH} caracteres.`,
    );
  }

  let layout = detectLayout(sheet, { month, year });
  const availableRows = layout.recordsEndRow - layout.dataStartRow + 1;
  const rowsToInsert = Math.max(0, records.length - availableRows);
  if (rowsToInsert) {
    sheet.insertRows(layout.footerRow, Array.from({ length: rowsToInsert }, () => []), 'i+');
    layout = detectLayout(sheet, { month, year });
  }

  for (let index = 0; index < records.length; index += 1) {
    const rowNumber = layout.dataStartRow + index;
    const record = records[index];
    for (const field of Object.keys(FIELD_COLUMNS)) {
      setRecordValue(sheet, rowNumber, field, record);
    }
    for (let codeIndex = 0; codeIndex < CPR_CODES.length; codeIndex += 1) {
      const code = CPR_CODES[codeIndex];
      const cell = sheet.getCell(rowNumber, codeIndex + 6);
      if (Object.prototype.hasOwnProperty.call(record.rawHazardCodes || {}, code)) {
        cell.value = record.rawHazardCodes[code];
      } else if (record.hazardCodes[code]) {
        // Conserva una "x" minúscula histórica en lugar de reescribirla.
        if (String(cellValue(cell) ?? '').trim().toUpperCase() !== 'X') cell.value = 'X';
      } else {
        cell.value = null;
      }
    }
  }
  for (let rowNumber = layout.dataStartRow + records.length;
    rowNumber <= layout.recordsEndRow;
    rowNumber += 1) {
    for (let column = 3; column <= 22; column += 1) {
      sheet.getCell(rowNumber, column).value = null;
    }
  }
  setVisibleRecordRows(sheet, layout, records.length);
  assignCellValue(
    sheet.getCell(layout.responsibleCell),
    responsibleTechnicalName?.trim() ? responsibleTechnicalName : null,
  );
  writeTotalKg(sheet, layout);
  const verifiedLayout = detectLayout(sheet, { month, year });
  return { layout: verifiedLayout, recordsSaved: records.length };
}

function catalogKey(value) {
  return normalizeText(value);
}

function addCatalogValue(map, value, order) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text) return;
  const key = catalogKey(text);
  const current = map.get(key);
  if (current) {
    current.count += 1;
    if (order >= current.order) {
      current.value = text;
      current.order = order;
    }
  } else {
    map.set(key, { value: text, count: 1, order });
  }
}

function sortedCatalogValues(map) {
  return [...map.values()]
    .sort((left, right) => right.count - left.count
      || right.order - left.order
      || left.value.localeCompare(right.value, 'es-MX'))
    .slice(0, MAX_CATALOG_VALUES)
    .map((item) => item.value);
}

function createCatalogAccumulator() {
  return {
    values: Object.fromEntries(CATALOG_FIELDS.map((field) => [field, new Map()])),
    templates: new Map(),
    providers: new Map(),
  };
}

/**
 * Acumula un registro en el catálogo. `order` crece con el tiempo (año, mes y fila) para que
 * el último registro capturado de cada residuo sea la plantilla que se sugiere.
 */
function addRecordToCatalog(accumulator, record, order) {
  for (const field of CATALOG_FIELDS) addCatalogValue(accumulator.values[field], record[field], order);
  const wasteName = typeof record.wasteName === 'string' ? record.wasteName.trim() : '';
  if (wasteName) {
    const key = catalogKey(wasteName);
    const current = accumulator.templates.get(key);
    if (!current || order >= current.order) {
      accumulator.templates.set(key, {
        order,
        count: (current?.count || 0) + 1,
        template: {
          wasteName,
          containerType: record.containerType || null,
          hazardCodes: Object.fromEntries(CPR_CODES.map((code) => [code, Boolean(record.hazardCodes?.[code])])),
          generationArea: record.generationArea || null,
          nextManagementPhase: record.nextManagementPhase || null,
          serviceProviderName: record.serviceProviderName || null,
          authorizationNumber: record.authorizationNumber || null,
        },
      });
    } else {
      current.count += 1;
    }
  }
  const provider = typeof record.serviceProviderName === 'string' ? record.serviceProviderName.trim() : '';
  if (provider && record.authorizationNumber) {
    const key = catalogKey(provider);
    const current = accumulator.providers.get(key);
    if (!current || order >= current.order) {
      accumulator.providers.set(key, {
        order,
        provider: {
          serviceProviderName: provider,
          authorizationNumber: record.authorizationNumber,
          nextManagementPhase: record.nextManagementPhase || null,
        },
      });
    }
  }
}

function finalizeCatalog(accumulator) {
  return {
    values: Object.fromEntries(CATALOG_FIELDS.map((field) => [
      field,
      sortedCatalogValues(accumulator.values[field]),
    ])),
    templates: [...accumulator.templates.values()]
      .sort((left, right) => right.count - left.count || right.order - left.order)
      .slice(0, MAX_CATALOG_TEMPLATES)
      .map((item) => item.template),
    providers: [...accumulator.providers.values()]
      .sort((left, right) => right.order - left.order)
      .slice(0, MAX_CATALOG_VALUES)
      .map((item) => item.provider),
  };
}

/**
 * Resumen del libro anual sin modificarlo: estado de cada mes, catálogo de valores ya
 * capturados (para autocompletar) y manifiestos registrados (para marcar soportes capturados).
 * Una hoja ilegible no impide leer las demás; se informa en `months[].error`.
 */
function summarizeRpWorkbook(workbook, year, { catalog: accumulator = createCatalogAccumulator(), orderBase = 0 } = {}) {
  const months = [];
  const manifests = [];
  for (let month = 1; month <= 12; month += 1) {
    const entry = {
      month,
      name: MONTH_NAMES[month - 1],
      exists: false,
      sheetName: null,
      recordCount: 0,
      totalKg: 0,
      responsibleTechnicalName: null,
      warningCount: 0,
      error: null,
    };
    const sheet = findMonthSheet(workbook, month, year);
    if (sheet) {
      entry.exists = true;
      entry.sheetName = sheet.name;
      try {
        const data = readRpMonth(workbook, { year, month });
        entry.recordCount = data.records.length;
        entry.totalKg = Math.round(data.records.reduce(
          (sum, record) => sum + (Number.isFinite(record.quantityKg) ? record.quantityKg : 0),
          0,
        ) * 1000) / 1000;
        entry.responsibleTechnicalName = data.responsibleTechnicalName;
        entry.warningCount = data.warnings.length;
        data.records.forEach((record, index) => {
          addRecordToCatalog(accumulator, record, orderBase + month * 10000 + index);
          if (record.manifestNumber) {
            manifests.push({
              month,
              manifestNumber: record.manifestNumber,
              wasteName: record.wasteName,
              exitDate: record.exitDate,
            });
          }
        });
      } catch (error) {
        entry.error = error.message;
      }
    }
    months.push(entry);
  }
  return { months, manifests, catalog: finalizeCatalog(accumulator), accumulator };
}

async function loadWorkbook(buffer) {
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(buffer);
  } catch (error) {
    throw new RpBitacoraError('El archivo no es un libro .xlsx legible.', {
      code: 'RP_INVALID_WORKBOOK',
      status: 422,
      details: { reason: error.message },
    });
  }
  return workbook;
}

async function writeWorkbookBuffer(workbook) {
  const zip = await JSZip.loadAsync(Buffer.from(await workbook.xlsx.writeBuffer()));
  const worksheetFiles = Object.values(zip.files).filter((file) => (
    !file.dir && /^xl\/worksheets\/[^/]+\.xml$/i.test(file.name)
  ));
  await Promise.all(worksheetFiles.map(async (file) => {
    const xml = await file.async('string');
    const normalizedXml = xml.replace(/(\s)hidden="1"/g, '$1hidden="true"');
    if (normalizedXml !== xml) zip.file(file.name, normalizedXml);
  }));
  return zip.generateAsync({
    type: 'nodebuffer',
    compression: 'DEFLATE',
    compressionOptions: { level: 6 },
  });
}

module.exports = {
  CATALOG_FIELDS,
  CPR_CODES,
  MAX_RESPONSIBLE_LENGTH,
  MAX_TEXT_LENGTH,
  addRecordToCatalog,
  createCatalogAccumulator,
  finalizeCatalog,
  isBlankRecord,
  summarizeRpWorkbook,
  DATA_START_ROW,
  FIELD_COLUMNS,
  MAX_RECORDS,
  MONTH_NAMES,
  RpBitacoraError,
  addMonthSheet,
  cloneWorksheet,
  detectLayout,
  cellText,
  excelSerialToDate,
  findTemplateSheet,
  findMonthSheet,
  loadWorkbook,
  monthDetails,
  normalizeText,
  readRpMonth,
  titlePeriod,
  writeRpMonth,
  writeWorkbookBuffer,
};
