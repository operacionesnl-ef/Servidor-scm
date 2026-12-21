'use strict';

const Agency = require('../../models/Agency');
const DocumentAgencyAssignment = require('../../models/DocumentAgencyAssignment');
const googleDrive = require('../../config/googleDrive');
const {
  XLSX_MIME_TYPE,
  GOOGLE_SHEET_MIME_TYPE,
  createBitacoraDriveStore,
  withWriteLock,
} = require('./bitacoraDriveStore');
const { writeWorkbookBuffer } = require('./rpWorkbookService');
const {
  RmeValidationError,
  buildRmeRows,
  buildWeeklySchedule,
  groupRowsByMonth,
  firstWeekdayOfYear,
  normalizeGenerationOptions,
} = require('./rmeSchedule');
const {
  RmeBitacoraError,
  TEMPLATE_VERSION,
  createRmeWorkbook,
  extendRmeWorkbook,
  readRmeExisting,
  readRmeMonth,
} = require('./rmeWorkbookService');
const { getBrandLogo } = require('../rep/services/repDriveStorage');

const store = createBitacoraDriveStore({
  moduleKey: 'rme',
  code: 'RME',
  label: 'Bitácora RME',
  actionPrefix: 'rme_bitacora',
  ErrorClass: RmeBitacoraError,
});
const MAX_HEADER_LENGTH = 150;

function assertYear(year) {
  if (!Number.isInteger(year) || year < 2000 || year > 2100) {
    throw new RmeValidationError('El año debe estar entre 2000 y 2100.');
  }
}

function assertMonth(month) {
  if (!Number.isInteger(month) || month < 1 || month > 12) {
    throw new RmeValidationError('El mes debe estar entre 1 y 12.');
  }
}

function getRmeAnnualFileName(year, agency) {
  const agencyName = String(agency.nombre || 'Agencia')
    .replace(/[\\/:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return `Bitacora de RME (Basura comun) ${year} - ${agencyName}.xlsx`;
}

function headerText(value, fallback, field) {
  const text = String(value ?? '').trim() || String(fallback || '').trim();
  if (!text || text.length > MAX_HEADER_LENGTH) {
    throw new RmeValidationError(`${field} debe tener entre 1 y ${MAX_HEADER_LENGTH} caracteres.`);
  }
  return text;
}

function resolveHeader(input, agency) {
  return {
    razonSocial: headerText(input?.razonSocial, agency.razonSocial || agency.nombre, 'La razón social'),
    sucursal: headerText(input?.sucursal, agency.nombre, 'La sucursal'),
  };
}

async function requireAgency(agencyId) {
  const agency = await Agency.findById(agencyId).select('_id nombre razonSocial marca').lean();
  if (!agency) {
    throw new RmeBitacoraError('Agencia no encontrada.', { code: 'AGENCY_NOT_FOUND', status: 404 });
  }
  return agency;
}

/**
 * Devuelve una función que obtiene (una sola vez y solo si hace falta) el logo de la marca de la
 * agencia desde el diccionario de logotipos. Si no se puede leer se conserva el logo de la
 * plantilla y se avisa en el historial del trabajo.
 */
function createLogoProvider({ drive, agency, logStep }) {
  let pending = null;
  return () => {
    if (!pending) {
      pending = (async () => {
        const brand = String(agency.marca || '').trim();
        if (!brand) {
          await logStep?.('building_workbook', 'processing', 'La agencia no tiene marca; se usa el logo de la plantilla.');
          return null;
        }
        try {
          return await getBrandLogo(drive, brand);
        } catch (error) {
          await logStep?.(
            'building_workbook',
            'processing',
            `No se pudo obtener el logo de ${brand} (${error.message}); se usa el logo de la plantilla.`,
          );
          return null;
        }
      })();
    }
    return pending;
  };
}

function buildPlan({ startDate, year, options, seed, knownKg }) {
  const schedule = buildWeeklySchedule({
    startDate,
    year,
    fechasOmitir: options.fechasOmitir,
    festivos: options.festivos,
    throughMonth: options.throughMonth,
    throughDate: options.fechaCorte || null,
  });
  const rows = buildRmeRows({
    schedule,
    seed,
    kgMin: options.kgMin,
    kgMax: options.kgMax,
    knownKg,
  });
  return { schedule, rows, startDate, rowsByMonth: groupRowsByMonth(rows, year) };
}

function summarizePlan(plan, year) {
  return {
    weeks: plan.rows.length,
    skipped: plan.schedule.skipped,
    months: [...plan.rowsByMonth].map(([month, rows]) => ({
      month,
      weeks: rows.length,
      totalKg: rows.reduce((sum, row) => sum + row.kg, 0),
      firstDate: rows[0].date,
      lastDate: rows[rows.length - 1].date,
    })),
    year,
    startDate: plan.startDate,
  };
}

/** Vista previa del calendario sin tocar Drive: permite validar fechas y semanas omitidas. */
function previewRmePlan({ agencyId, year, input }) {
  assertYear(year);
  const options = normalizeGenerationOptions(input, { year, requireStartDate: true });
  const plan = buildPlan({
    startDate: options.fechaInicio,
    year,
    options,
    seed: `${agencyId}:${year}`,
  });
  return { ...summarizePlan(plan, year), throughMonth: options.throughMonth, startDate: options.fechaInicio };
}

async function listRmeBitacoras(agencyId) {
  const assignment = await store.getAssignment(agencyId);
  return store.listYears(assignment, agencyId);
}

function fileSummary(record, metadata, year) {
  return {
    fileId: record.fileId,
    fileName: record.fileName || metadata.name || '',
    year,
    parentFolderId: record.parentFolderId || metadata.parents?.[0] || '',
    webViewLink: record.webViewLink || metadata.webViewLink || '',
    mimeType: metadata.mimeType || XLSX_MIME_TYPE,
  };
}

/**
 * Busca en la carpeta un libro RME del año que ya exista, aunque no esté registrado en el sistema
 * (p. ej. el registro apunta a un archivo borrado y se subió otro). Primero por el nombre exacto y
 * después por cualquier .xlsx que contenga "RME" y el año.
 */
function normalizeName(value) {
  return String(value || '')
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/gi, ' ').trim().toLowerCase();
}

async function findExistingYearFile(drive, folderId, year, fileName, agencyName) {
  const exact = await store.findDriveFileByName(drive, folderId, fileName);
  if (exact) return exact;
  // Varias sucursales pueden compartir carpeta: solo se consideran los libros de ESTA sucursal.
  const agencyKey = normalizeName(agencyName);
  const all = (await store.listXlsxByNamePart(drive, folderId, 'RME'))
    .filter((file) => /\bRME\b/i.test(file.name || '') && String(file.name).includes(String(year)));
  const own = agencyKey
    ? all.filter((file) => ` ${normalizeName(file.name).replace(/ xlsx$/, '')} `.endsWith(` ${agencyKey} `))
    : all;
  // Varias sucursales comparten carpeta: solo se adopta un libro con el nombre de esta sucursal.
  const candidates = own;
  if (candidates.length > 1) {
    throw new RmeBitacoraError(
      `Hay más de un libro RME ${year} en la carpeta (${candidates.map((file) => file.name).join(', ')}); deja solo uno.`,
      { code: 'RME_DUPLICATE_ANNUAL_FILE', status: 409 },
    );
  }
  return candidates[0] || null;
}

async function createAnnualWorkbook({
  drive, assignment, agencyId, agency, year, input, userId, logStep,
}) {
  const options = normalizeGenerationOptions(input, { year, requireStartDate: false });
  const header = resolveHeader(input, agency);
  await logStep?.('resolving_folder', 'processing', 'Buscando la carpeta de destino en Drive.');
  const folder = await store.resolveParentFolder(drive, assignment, input?.folderId);
  const fileName = getRmeAnnualFileName(year, agency);
  const existing = await findExistingYearFile(drive, folder.id, year, fileName, agency.nombre);
  if (existing) {
    if (existing.mimeType !== XLSX_MIME_TYPE && existing.mimeType !== GOOGLE_SHEET_MIME_TYPE) {
      throw new RmeBitacoraError('Ya existe un archivo anual con ese nombre, pero no es un .xlsx ni una hoja de Google Sheets.', {
        code: 'RME_UNSUPPORTED_WORKBOOK',
        status: 415,
      });
    }
    const record = store.workbookRecordFromMetadata(existing, year, folder.id);
    await store.registerWorkbook(agencyId, record, { userId });
    return { adopted: record };
  }

  // Solo se llega aquí si de verdad no hay libro: sin fecha indicada, el calendario parte del primer martes.
  options.fechaInicio = options.fechaInicio || firstWeekdayOfYear(year);
  await logStep?.('building_workbook', 'processing', 'Calculando semanas y generando el libro desde la plantilla.');
  const plan = buildPlan({ startDate: options.fechaInicio, year, options, seed: `${agencyId}:${year}` });
  if (!plan.rows.length) {
    throw new RmeValidationError('El calendario no genera ninguna semana con la fecha de inicio indicada.');
  }
  const { workbook, createdMonths } = await createRmeWorkbook({
    header,
    year,
    rows: plan.rows,
    rowsByMonth: plan.rowsByMonth,
    throughMonth: options.throughMonth,
    options,
    fixed: options.fijos,
    logo: createLogoProvider({ drive, agency, logStep }),
  });
  const buffer = await writeWorkbookBuffer(workbook);
  await logStep?.('uploading', 'processing', 'Subiendo el libro a Google Drive.');
  const metadata = await store.createDriveWorkbook(drive, { fileName, folderId: folder.id, buffer });
  const record = store.workbookRecordFromMetadata(metadata, year, folder.id);
  await store.registerWorkbook(agencyId, record, { userId, action: 'rme_bitacora_annual_file_created' });
  return {
    created: {
      record,
      metadata,
      createdMonths,
      appendedRows: plan.rows.length,
      plan: summarizePlan(plan, year),
    },
  };
}

async function extendAnnualWorkbook({
  drive, agencyId, agency, year, record, loaded, input, userId, logStep,
}) {
  const options = normalizeGenerationOptions(input, { year, requireStartDate: false });
  // Hoja del año → hojas de mes (enero, febrero…) → fecha indicada → primer martes del año.
  const annual = readRmeExisting(loaded.workbook, year);
  const startDate = annual.startDate || options.fechaInicio || firstWeekdayOfYear(year);
  if (annual.source === 'months') {
    await logStep?.(
      'building_workbook',
      'processing',
      `El libro no tiene la hoja "${year}"; se toma ${startDate} como inicio a partir de las hojas de mes y se crea la hoja del año.`,
    );
  } else if (annual.source === 'none') {
    await logStep?.(
      'building_workbook',
      'processing',
      `El libro no tiene registros de ${year}; se inicia el calendario el ${startDate} y se crea la hoja del año.`,
    );
  }
  await logStep?.('building_workbook', 'processing', 'Calculando las semanas que faltan en el libro existente.');
  const plan = buildPlan({
    startDate,
    year,
    options,
    seed: `${agencyId}:${year}`,
    knownKg: annual.knownKg,
  });
  const newRows = annual.sheet
    ? plan.rows.filter((row) => !annual.lastDate || row.date > annual.lastDate)
    : plan.rows;
  const fixed = annual.fixed || options.fijos;
  const result = await extendRmeWorkbook(loaded.workbook, {
    year,
    annual,
    newRows,
    rowsByMonth: plan.rowsByMonth,
    throughMonth: options.throughMonth,
    options: { ...options, fechasOmitir: options.fechasOmitir },
    fixed,
    header: resolveHeader(input, agency),
    logo: createLogoProvider({ drive, agency, logStep }),
  });
  if (!result.appendedRows && !result.createdMonths.length && !result.updatedMonths.length
    && !result.logoUpdatedSheets.length && !result.dateFormatSheets.length) {
    return { unchanged: true, metadata: loaded.metadata, record, plan: summarizePlan(plan, year) };
  }
  await logStep?.('uploading', 'processing', 'Guardando los cambios en Google Drive.');
  const saved = await store.saveWorkbookToDrive(drive, {
    fileId: record.fileId,
    expectedVersion: String(loaded.metadata.version || ''),
    workbook: loaded.workbook,
  });
  await store.touchWorkbook(agencyId, record.fileId, saved.metadata, {
    year,
    userId,
    action: 'rme_bitacora_extended',
  });
  return {
    extended: {
      metadata: saved.metadata,
      record,
      createdMonths: result.createdMonths,
      updatedMonths: result.updatedMonths,
      logoUpdatedSheets: result.logoUpdatedSheets,
      appendedRows: result.appendedRows,
      plan: summarizePlan(plan, year),
    },
  };
}

/** Guarda la fecha de inicio con la que quedó el calendario, salvo que la haya fijado un usuario. */
async function rememberStartDate(agencyId, startDate) {
  if (!startDate) return;
  try {
    await DocumentAgencyAssignment.updateOne(
      { agencyId, 'rmeStart.source': { $ne: 'manual' } },
      { $set: { 'rmeStart.date': startDate, 'rmeStart.source': 'detected', 'rmeStart.updatedAt': new Date() } },
    );
  } catch (error) {
    // No debe romper la generación: es solo informativo.
  }
}

/**
 * Genera (o continúa) la Bitácora RME anual de una agencia. Si el libro ya existe agrega las
 * semanas y hojas de mes que falten; si no existe lo crea desde la plantilla del backend.
 */
async function generateRmeYear({
  agencyId, year, input = {}, userId, logStep,
}) {
  assertYear(year);
  return withWriteLock(`rme:${agencyId}:${year}`, async () => {
    const [agency, assignment] = await Promise.all([
      requireAgency(agencyId),
      store.getAssignment(agencyId),
    ]);
    const drive = googleDrive.createGoogleDriveClient();
    let record = store.findAnnualWorkbook(assignment, year);
    let loaded = null;
    let replacedFileId = null;

    if (record) {
      await logStep?.('loading_workbook', 'processing', 'Leyendo el libro actual desde Drive.');
      try {
        loaded = await store.loadDriveWorkbook(drive, record);
      } catch (error) {
        if (!store.isMissingDriveWorkbookError(error)) throw error;
        replacedFileId = record.fileId;
        record = null;
      }
    }

    let outcome;
    if (!record) {
      outcome = await createAnnualWorkbook({
        drive, assignment, agencyId, agency, year, input, userId, logStep,
      });
      if (outcome.adopted) {
        record = outcome.adopted;
        loaded = await store.loadDriveWorkbook(drive, record);
        outcome = null;
      }
    }
    if (!outcome) {
      outcome = await extendAnnualWorkbook({
        drive, agencyId, agency, year, record, loaded, input, userId, logStep,
      });
    }
    if (replacedFileId) {
      await store.markWorkbookMissing(agencyId, replacedFileId, { year, userId });
    }

    const done = outcome.created || outcome.extended || outcome;
    const finalRecord = done.record;
    await rememberStartDate(agencyId, done.plan?.startDate);
    return {
      status: outcome.created ? 'created' : outcome.extended ? 'extended' : 'unchanged',
      fileRecreated: Boolean(replacedFileId),
      file: fileSummary(finalRecord, done.metadata || {}, year),
      appendedRows: done.appendedRows || 0,
      createdMonths: done.createdMonths || [],
      updatedMonths: done.updatedMonths || [],
      plan: done.plan,
      templateVersion: TEMPLATE_VERSION,
    };
  });
}

async function getRmeBitacoraMonth({ agencyId, year, month }) {
  assertYear(year);
  assertMonth(month);
  const assignment = await store.getAssignment(agencyId);
  const record = store.findAnnualWorkbook(assignment, year);
  if (!record) {
    throw new RmeBitacoraError(`No existe una Bitácora RME para ${year}.`, {
      code: 'RME_WORKBOOK_NOT_FOUND',
      status: 404,
    });
  }
  const drive = googleDrive.createGoogleDriveClient();
  const { metadata, workbook } = await store.loadDriveWorkbook(drive, record, { readOnly: true });
  const bitacora = readRmeMonth(workbook, { year, month });
  if (!bitacora) {
    throw new RmeBitacoraError(`Aún no existe la hoja de ${month}/${year} en la Bitácora RME.`, {
      code: 'RME_MONTH_NOT_FOUND',
      status: 404,
    });
  }
  return {
    ...bitacora,
    fileName: record.fileName || metadata.name || '',
    drive: {
      fileId: record.fileId,
      version: String(metadata.version || ''),
      modifiedTime: metadata.modifiedTime || null,
    },
  };
}

module.exports = {
  generateRmeYear,
  getRmeAnnualFileName,
  getRmeBitacoraMonth,
  listRmeBitacoras,
  previewRmePlan,
  rmeStore: store,
};
