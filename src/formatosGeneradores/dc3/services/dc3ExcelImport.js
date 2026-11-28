'use strict';

const crypto = require('node:crypto');
const ExcelJS = require('exceljs');
const { DC3_CONSTANTS } = require('./generardc3');
const { requestDc3GenerationFromExcel, validateDc3Snapshot } = require('./dc3Service');

const REQUIRED_HEADERS = ['curp'];
const MAX_IMPORT_ROWS = 5000;

function importError(message) {
  const error = new Error(message);
  error.status = 400;
  return error;
}

function normalizeText(value) {
  return String(value ?? '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLocaleUpperCase('es-MX');
}

function normalizeCurp(value) {
  return normalizeText(value).replace(/[^A-Z0-9]/g, '');
}

function cellText(cell) {
  return String(cell?.text ?? '').trim();
}

function excelDateToIso(value) {
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? '' : value.toISOString().slice(0, 10);
  }
  const text = String(value ?? '').trim();
  let year;
  let month;
  let day;
  let match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (match) {
    [, year, month, day] = match;
  } else {
    match = /^(\d{1,2})\/(\d{1,2})\/(\d{4})$/.exec(text);
    if (!match) return '';
    [, month, day, year] = match;
  }
  const date = new Date(Date.UTC(Number(year), Number(month) - 1, Number(day)));
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== `${year}-${month.padStart(2, '0')}-${day.padStart(2, '0')}`) {
    return '';
  }
  return date.toISOString().slice(0, 10);
}

function displayText(value) {
  return String(value ?? '').trim().replace(/\s+/g, ' ').toLocaleUpperCase('es-MX');
}

async function parseDc3Spreadsheet(buffer) {
  const workbook = new ExcelJS.Workbook();
  try {
    await workbook.xlsx.load(buffer);
  } catch {
    throw importError('El archivo no es un Excel .xlsx válido.');
  }

  const sheet = workbook.getWorksheet('Participantes') || workbook.worksheets[0];
  if (!sheet) throw importError('El archivo no contiene una hoja de participantes.');

  const columns = new Map();
  sheet.getRow(1).eachCell((cell, columnNumber) => {
    const header = normalizeText(cellText(cell)).toLocaleLowerCase('es-MX');
    if (header) columns.set(header, columnNumber);
  });
  const missingHeaders = REQUIRED_HEADERS.filter((header) => !columns.has(header));
  if (missingHeaders.length) {
    throw importError(`Faltan columnas requeridas en el Excel: ${missingHeaders.join(', ')}.`);
  }

  const column = (header) => columns.get(normalizeText(header).toLocaleLowerCase('es-MX'));
  const value = (row, header) => {
    const columnNumber = column(header);
    return columnNumber ? cellText(row.getCell(columnNumber)) : '';
  };
  const dateValue = (row, header) => {
    const columnNumber = column(header);
    if (!columnNumber) return '';
    const cell = row.getCell(columnNumber);
    return cell.value instanceof Date ? cell.value : cellText(cell);
  };
  const rows = [];
  sheet.eachRow((row, rowNumber) => {
    if (rowNumber === 1) return;
    const nombre = value(row, 'Nombre');
    const currentCourseName = value(row, 'Curso') || value(row, 'Nombre del curso');
    const legacyCourseName = value(row, 'Nombre DC3 completo');
    const participant = {
      row: rowNumber,
      nombre,
      curp: value(row, 'CURP').toLocaleUpperCase('es-MX'),
      puesto: value(row, 'Puesto') || value(row, 'Ocupación'),
      marca: value(row, 'Marca'),
      agencia: value(row, 'Agencia'),
      razonSocial: value(row, 'Razón social'),
      nombreCurso: currentCourseName || (
        normalizeText(legacyCourseName) === normalizeText(nombre) ? '' : legacyCourseName
      ),
      areaTematica: value(row, 'Área temática'),
      rfc: value(row, 'RFC'),
      agenteCapacitador: value(row, 'Agente capacitador'),
      fechaInicio: dateValue(row, 'Fecha inicio'),
      fechaFin: dateValue(row, 'Fecha fin'),
    };
    if (Object.entries(participant).some(([key, value]) => key !== 'row' && value)) {
      rows.push(participant);
    }
  });

  if (!rows.length) throw importError('El Excel no contiene participantes para procesar.');
  if (rows.length > MAX_IMPORT_ROWS) {
    throw importError(`El Excel supera el máximo de ${MAX_IMPORT_ROWS} participantes por archivo.`);
  }
  return rows;
}

async function generateDc3FromSpreadsheet(buffer, options = {}) {
  const rows = await parseDc3Spreadsheet(buffer);
  const batchId = crypto.randomUUID();
  const seenParticipants = new Set();
  const data = [];

  for (let index = 0; index < rows.length; index += 100) {
    const batch = rows.slice(index, index + 100);
    const results = await Promise.all(batch.map(async (row, batchIndex) => {
      const curp = normalizeCurp(row.curp);
      const startDate = excelDateToIso(row.fechaInicio);
      const endDate = excelDateToIso(row.fechaFin);
      const puesto = displayText(row.puesto);
      const snapshot = {
        NOMBRE: displayText(row.nombre),
        PUESTO: puesto,
        OCUPACION: puesto,
        RAZON_SOCIAL: displayText(row.razonSocial),
        NOMBRE_CURSO: String(row.nombreCurso ?? '').trim().replace(/\s+/g, ' '),
        DURACION_HORAS: DC3_CONSTANTS.DURACION_HORAS,
        AREA_TEMATICA: displayText(row.areaTematica),
        AGENTE_CAPACITADOR: DC3_CONSTANTS.AGENTE_CAPACITADOR,
        CURP: curp,
        RFC: displayText(row.rfc),
        FECHA_INICIO: startDate,
        FECHA_FIN: endDate,
      };
      const validationErrors = validateDc3Snapshot(snapshot);
      if (!startDate) validationErrors.FECHA_INICIO = 'FECHA_INICIO debe ser una fecha válida (MM/DD/AAAA o AAAA-MM-DD).';
      if (!endDate) validationErrors.FECHA_FIN = 'FECHA_FIN debe ser una fecha válida (MM/DD/AAAA o AAAA-MM-DD).';
      if (Object.keys(validationErrors).length) {
        return {
          row: row.row,
          curp: row.curp,
          error: Object.values(validationErrors).join(' '),
        };
      }

      const participantKey = [
        curp,
        normalizeText(snapshot.NOMBRE_CURSO),
        normalizeText(row.agencia),
        normalizeText(snapshot.NOMBRE),
      ].join('|');
      if (seenParticipants.has(participantKey)) {
        return { row: row.row, curp: row.curp, error: 'El participante y el curso aparecen más de una vez en el Excel.' };
      }
      seenParticipants.add(participantKey);

      const [year, month] = startDate.split('-');
      const folder = {
        year,
        month,
        course: snapshot.NOMBRE_CURSO,
        state: 'SIN_DATO',
        brand: displayText(row.marca),
        agency: displayText(row.agencia),
        city: '',
      };
      try {
        const job = await requestDc3GenerationFromExcel(snapshot, {
          batchId,
          rowNumber: row.row,
          batchPosition: index + batchIndex + 1,
          batchTotal: rows.length,
          folder,
          requestedBy: options.requestedBy || null,
        });
        return {
          row: row.row,
          curp: row.curp,
          jobId: String(job._id),
          status: job.status,
        };
      } catch (error) {
        return {
          row: row.row,
          curp: row.curp,
          error: String(error?.message || 'No se pudo encolar la constancia DC3.').slice(0, 500),
        };
      }
    }));
    data.push(...results);
  }

  return {
    batchId,
    data,
    queued: data.filter((row) => row.jobId).length,
    failed: data.filter((row) => row.error).length,
  };
}

module.exports = {
  generateDc3FromSpreadsheet,
  parseDc3Spreadsheet,
};
