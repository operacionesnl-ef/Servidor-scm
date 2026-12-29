'use strict';

const Agency = require('../../models/Agency');
const googleDrive = require('../../config/googleDrive');
const {
  XLSX_MIME_TYPE,
  GOOGLE_SHEET_MIME_TYPE,
  createBitacoraDriveStore,
  readTemplateBuffer,
  withWriteLock,
} = require('./bitacoraDriveStore');
const {
  MONTH_NAMES,
  RpBitacoraError,
  addMonthSheet,
  createCatalogAccumulator,
  finalizeCatalog,
  findMonthSheet,
  loadWorkbook,
  readRpMonth,
  summarizeRpWorkbook,
  writeWorkbookBuffer,
  writeRpMonth,
} = require('./rpWorkbookService');

const store = createBitacoraDriveStore({
  moduleKey: 'rp',
  code: 'RP',
  label: 'Bitácora RP',
  actionPrefix: 'rp_bitacora',
  ErrorClass: RpBitacoraError,
});
const {
  assertDriveVersion,
  createDriveWorkbook,
  findDriveFileByName,
  getAssignment,
  isMissingDriveWorkbookError,
  loadDriveWorkbook,
  markWorkbookMissing: markAssignmentWorkbookMissing,
  registerWorkbook: updateAssignmentWorkbook,
  resolveParentFolder,
  saveWorkbookToDrive,
  touchWorkbook: updateExistingAssignmentWorkbook,
  workbookRecordFromMetadata: assignedWorkbookFromMetadata,
} = store;

function assertPeriod(year, month) {
  if (!Number.isInteger(year) || year < 1900 || year > 2100) {
    throw new RpBitacoraError('El año debe estar entre 1900 y 2100.', {
      code: 'RP_VALIDATION_ERROR',
      status: 400,
    });
  }
  if (!Number.isInteger(month) || month < 1 || month > 12) {
    throw new RpBitacoraError('El mes debe estar entre 1 y 12.', {
      code: 'RP_VALIDATION_ERROR',
      status: 400,
    });
  }
}

function getTemplateBuffer() {
  return readTemplateBuffer(
    (name) => name.toLocaleLowerCase('es-MX').includes('plantilla'),
    new RpBitacoraError('No se encontró la plantilla de Bitácora RP en el backend.', {
      code: 'RP_TEMPLATE_NOT_FOUND',
      status: 500,
    }),
  );
}

function getAnnualFileName(year, agency) {
  const agencyName = String(agency.nombre || 'Agencia')
    .replace(/[\\/:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return `Bitácora de RP ${year}_${agencyName}.xlsx`;
}

async function uploadNewAnnualWorkbook(drive, { agencyId, agency, year, month, folder, userId }) {
  const fileName = getAnnualFileName(year, agency);
  const existing = await findDriveFileByName(drive, folder.id, fileName);
  if (existing) {
    if (existing.mimeType !== XLSX_MIME_TYPE && existing.mimeType !== GOOGLE_SHEET_MIME_TYPE) {
      throw new RpBitacoraError('Ya existe un archivo anual con ese nombre, pero no es un .xlsx ni una hoja de Google Sheets.', {
        code: 'RP_UNSUPPORTED_WORKBOOK',
        status: 415,
      });
    }
    const workbookRecord = assignedWorkbookFromMetadata(existing, year, folder.id);
    await updateAssignmentWorkbook(agencyId, workbookRecord, { userId });
    return { workbookRecord, metadata: existing, isNew: false };
  }

  const workbook = await loadWorkbook(await getTemplateBuffer());
  const added = addMonthSheet(workbook, month, year);
  const buffer = await writeWorkbookBuffer(workbook);
  const metadata = await createDriveWorkbook(drive, { fileName, folderId: folder.id, buffer });
  const workbookRecord = assignedWorkbookFromMetadata(metadata, year, folder.id);
  await updateAssignmentWorkbook(agencyId, workbookRecord, {
    userId,
    action: 'rp_bitacora_annual_file_created',
  });
  return { workbookRecord, metadata, workbook, isNew: true, monthCreated: added.created };
}

function findAnnualWorkbook(drive, assignment, year) {
  return store.findAnnualWorkbook(assignment, year);
}

async function createReplacementWorkbook({
  drive,
  assignment,
  agencyId,
  agency,
  year,
  month,
  userId,
  folderId,
}) {
  const folder = await resolveParentFolder(drive, assignment, folderId);
  const replacement = await uploadNewAnnualWorkbook(drive, {
    agencyId,
    agency,
    year,
    month,
    folder,
    userId,
  });
  if (replacement.workbook) return replacement;
  const loaded = await loadDriveWorkbook(drive, replacement.workbookRecord);
  return { ...replacement, ...loaded };
}

function catalogOrderBase(year) {
  return (Number(year) - 1900) * 200000;
}

function driveInfo(annualWorkbook, metadata) {
  return {
    fileId: annualWorkbook.fileId,
    version: String(metadata.version || ''),
    modifiedTime: metadata.modifiedTime || null,
    md5Checksum: metadata.md5Checksum || '',
    parentFolderId: metadata.parents?.[0] || annualWorkbook.parentFolderId || '',
    webViewLink: metadata.webViewLink || annualWorkbook.webViewLink || '',
  };
}

const LAYOUT_INCOMPATIBLE_MESSAGE = 'El formato de esta bitácora no es el del sistema.';

/**
 * Un error de estructura (RP_LAYOUT_INCOMPATIBLE) significa que el Excel de Drive no sigue la
 * plantilla rp-v1. Se reescribe con un mensaje entendible y se adjunta dónde está el archivo
 * para que el usuario pueda abrir su carpeta y corregirlo; el detalle técnico se conserva.
 */
function attachWorkbookContext(error, annualWorkbook, metadata) {
  if (!(error instanceof RpBitacoraError) || error.code !== 'RP_LAYOUT_INCOMPATIBLE') return error;
  if (error.details?.technicalMessage) return error;
  const context = annualWorkbook || {};
  error.details = {
    ...(error.details || {}),
    technicalMessage: error.message,
    fileId: context.fileId || metadata?.id || '',
    fileName: context.fileName || metadata?.name || '',
    parentFolderId: metadata?.parents?.[0] || context.parentFolderId || '',
    webViewLink: metadata?.webViewLink || context.webViewLink || '',
  };
  error.message = LAYOUT_INCOMPATIBLE_MESSAGE;
  return error;
}

function serializeMonthWithContext(params) {
  try {
    return serializeMonth(params);
  } catch (error) {
    throw attachWorkbookContext(error, params.annualWorkbook, params.metadata);
  }
}

function serializeMonth({
  agencyId, year, month, annualWorkbook, metadata, workbook, accumulator,
}) {
  const summary = summarizeRpWorkbook(workbook, year, {
    catalog: accumulator || createCatalogAccumulator(),
    orderBase: catalogOrderBase(year),
  });
  const sheet = findMonthSheet(workbook, month, year);
  const bitacora = sheet
    ? { ...readRpMonth(workbook, { agencyId, year, month }), exists: true }
    : emptyMonth({ agencyId, year, month });
  bitacora.workbookExists = true;
  bitacora.drive = driveInfo(annualWorkbook, metadata);
  bitacora.fileName = annualWorkbook.fileName || metadata.name || '';
  bitacora.months = summary.months;
  bitacora.manifests = summary.manifests;
  bitacora.catalog = summary.catalog;
  return bitacora;
}

/**
 * Mes que todavía no tiene hoja en el libro (o año sin libro): se devuelve vacío para que el
 * usuario capture de inmediato. La hoja se crea al guardar, no al consultar.
 */
function emptyMonth({ agencyId, year, month }) {
  return {
    agencyId: agencyId ? String(agencyId) : '',
    year,
    month,
    sheetName: MONTH_NAMES[month - 1],
    exists: false,
    responsibleTechnicalName: null,
    records: [],
    layout: null,
    warnings: [],
  };
}

function emptySummaryMonths() {
  return MONTH_NAMES.map((name, index) => ({
    month: index + 1,
    name,
    exists: false,
    sheetName: null,
    recordCount: 0,
    totalKg: 0,
    responsibleTechnicalName: null,
    warningCount: 0,
    error: null,
  }));
}

/**
 * Catálogo del año anterior como respaldo (p. ej. en enero, cuando el libro nuevo aún no tiene
 * registros). Es informativo: cualquier error se ignora.
 */
async function loadPreviousYearCatalog(drive, assignment, year) {
  const previous = store.findAnnualWorkbook(assignment, year - 1);
  if (!previous) return null;
  try {
    const { workbook } = await loadDriveWorkbook(drive, previous, { readOnly: true });
    const accumulator = createCatalogAccumulator();
    summarizeRpWorkbook(workbook, year - 1, {
      catalog: accumulator,
      orderBase: catalogOrderBase(year - 1),
    });
    return accumulator;
  } catch (error) {
    return null;
  }
}

function needsPreviousCatalog(workbook, year) {
  if (!workbook) return true;
  return !summarizeRpWorkbook(workbook, year).catalog.templates.length;
}

async function listRpBitacoraYears(agencyId) {
  return store.listYears(await getAssignment(agencyId), agencyId);
}

async function getRpBitacoraMonth({ agencyId, year, month }) {
  assertPeriod(year, month);
  const assignment = await getAssignment(agencyId);
  const annualWorkbook = await findAnnualWorkbook(null, assignment, year);
  const drive = googleDrive.createGoogleDriveClient();
  if (!annualWorkbook) {
    const accumulator = await loadPreviousYearCatalog(drive, assignment, year);
    return {
      ...emptyMonth({ agencyId, year, month }),
      workbookExists: false,
      drive: null,
      fileName: '',
      months: emptySummaryMonths(),
      manifests: [],
      catalog: finalizeAccumulator(accumulator),
    };
  }
  let loaded;
  try {
    loaded = await loadDriveWorkbook(drive, annualWorkbook, { readOnly: true });
  } catch (error) {
    if (!isMissingDriveWorkbookError(error)) throw error;
    // El archivo registrado se borró: se trata como año sin libro; al guardar se recrea.
    return {
      ...emptyMonth({ agencyId, year, month }),
      workbookExists: false,
      workbookMissing: true,
      drive: null,
      fileName: annualWorkbook.fileName || '',
      months: emptySummaryMonths(),
      manifests: [],
      catalog: finalizeAccumulator(null),
    };
  }
  const { metadata, workbook } = loaded;
  try {
    const accumulator = needsPreviousCatalog(workbook, year)
      ? await loadPreviousYearCatalog(drive, assignment, year)
      : null;
    return serializeMonth({
      agencyId, year, month, annualWorkbook, metadata, workbook, accumulator,
    });
  } catch (error) {
    throw attachWorkbookContext(error, annualWorkbook, metadata);
  }
}

function finalizeAccumulator(accumulator) {
  return finalizeCatalog(accumulator || createCatalogAccumulator());
}

async function ensureRpBitacoraMonth({
  agencyId,
  year,
  month,
  folderId,
  userId,
}) {
  assertPeriod(year, month);
  return withWriteLock(`rp:${agencyId}:${year}`, async () => {
    const [agency, assignment] = await Promise.all([
      Agency.findById(agencyId).select('_id nombre').lean(),
      getAssignment(agencyId),
    ]);
    if (!agency) {
      throw new RpBitacoraError('Agencia no encontrada.', {
        code: 'AGENCY_NOT_FOUND',
        status: 404,
      });
    }
    const drive = googleDrive.createGoogleDriveClient();
    let annualWorkbook = await findAnnualWorkbook(drive, assignment, year);
    let metadata;
    let workbook;
    let createdFile = false;
    let createdMonth = false;
    let replacedFileId = null;

    if (!annualWorkbook) {
      const folder = await resolveParentFolder(drive, assignment, folderId);
      const created = await uploadNewAnnualWorkbook(drive, {
        agencyId,
        agency,
        year,
        month,
        folder,
        userId,
      });
      annualWorkbook = created.workbookRecord;
      metadata = created.metadata;
      workbook = created.workbook;
      createdFile = created.isNew;
      createdMonth = created.monthCreated || false;
    }

    if (!workbook) {
      let loaded;
      try {
        loaded = await loadDriveWorkbook(drive, annualWorkbook);
      } catch (error) {
        if (!annualWorkbook || !isMissingDriveWorkbookError(error)) throw error;
        replacedFileId = annualWorkbook.fileId;
        const replacement = await createReplacementWorkbook({
          drive,
          assignment,
          agencyId,
          agency,
          year,
          month,
          userId,
          folderId,
        });
        annualWorkbook = replacement.workbookRecord;
        metadata = replacement.metadata;
        workbook = replacement.workbook;
        createdFile = replacement.isNew;
        createdMonth = replacement.monthCreated || false;
      }
      if (loaded) {
        metadata = loaded.metadata;
        workbook = loaded.workbook;
      }
      if (!workbook) {
        const loadedWorkbook = await loadDriveWorkbook(drive, annualWorkbook);
        metadata = loadedWorkbook.metadata;
        workbook = loadedWorkbook.workbook;
      }
      const templateWorkbook = findMonthSheet(workbook, month, year)
        ? workbook
        : await loadWorkbook(await getTemplateBuffer());
      let added;
      try {
        added = addMonthSheet(workbook, month, year, templateWorkbook);
      } catch (error) {
        throw attachWorkbookContext(error, annualWorkbook, metadata);
      }
      createdMonth = createdMonth || added.created;
      if (added.created && !createdFile) {
        const saved = await saveWorkbookToDrive(drive, {
          fileId: annualWorkbook.fileId,
          expectedVersion: String(metadata.version || ''),
          workbook,
        });
        metadata = saved.metadata;
        await updateExistingAssignmentWorkbook(agencyId, annualWorkbook.fileId, metadata, {
          year,
          userId,
          action: 'rp_bitacora_month_created',
        });
        annualWorkbook = {
          ...annualWorkbook,
          fileName: metadata.name || annualWorkbook.fileName,
          parentFolderId: metadata.parents?.[0] || annualWorkbook.parentFolderId,
          driveVersion: String(metadata.version || ''),
        };
      }
    }

    if (replacedFileId && replacedFileId !== annualWorkbook.fileId) {
      await markAssignmentWorkbookMissing(agencyId, replacedFileId, { year, userId });
    }

    return {
      createdFile,
      createdMonth,
      file: {
        fileId: annualWorkbook.fileId,
        fileName: annualWorkbook.fileName || metadata.name || '',
        year,
        parentFolderId: annualWorkbook.parentFolderId || metadata.parents?.[0] || '',
        mimeType: metadata.mimeType || XLSX_MIME_TYPE,
      },
      bitacora: serializeMonthWithContext({
        agencyId,
        year,
        month,
        annualWorkbook,
        metadata,
        workbook,
      }),
    };
  });
}

async function saveRpBitacoraMonth({
  agencyId,
  year,
  month,
  expectedDriveVersion,
  expectedDriveChecksum = '',
  responsibleTechnicalName,
  records,
  userId,
}) {
  assertPeriod(year, month);
  if (!expectedDriveVersion || typeof expectedDriveVersion !== 'string') {
    throw new RpBitacoraError('Falta la versión de Drive con la que se abrió el mes.', {
      code: 'RP_DRIVE_VERSION_REQUIRED',
      status: 400,
    });
  }
  return withWriteLock(`rp:${agencyId}:${year}`, async () => {
    const assignment = await getAssignment(agencyId);
    let annualWorkbook = await findAnnualWorkbook(null, assignment, year);
    if (!annualWorkbook) {
      throw new RpBitacoraError(`No existe una Bitácora RP para ${year}.`, {
        code: 'RP_WORKBOOK_NOT_FOUND',
        status: 404,
      });
    }
    const drive = googleDrive.createGoogleDriveClient();
    let metadata;
    let workbook;
    let replacedFileId = null;
    let createdFile = false;
    try {
      const loaded = await loadDriveWorkbook(drive, annualWorkbook);
      metadata = loaded.metadata;
      workbook = loaded.workbook;
    } catch (error) {
      if (!isMissingDriveWorkbookError(error)) throw error;
      replacedFileId = annualWorkbook.fileId;
      const agency = await Agency.findById(agencyId).select('_id nombre').lean();
      if (!agency) {
        throw new RpBitacoraError('Agencia no encontrada.', {
          code: 'AGENCY_NOT_FOUND',
          status: 404,
        });
      }
      const replacement = await createReplacementWorkbook({
        drive,
        assignment,
        agencyId,
        agency,
        year,
        month,
        userId,
      });
      annualWorkbook = replacement.workbookRecord;
      metadata = replacement.metadata;
      workbook = replacement.workbook;
      createdFile = replacement.isNew;
    }
    const lastSave = {
      version: annualWorkbook.driveVersion,
      modifiedTime: annualWorkbook.driveModifiedTime,
    };
    if (!replacedFileId) assertDriveVersion(metadata, expectedDriveVersion, lastSave, expectedDriveChecksum);
    let monthCreated = false;
    let sheet = findMonthSheet(workbook, month, year);
    let saved;
    try {
      if (!sheet) {
        // El mes se consultó como vacío y se crea ahora, en la misma escritura del guardado.
        const added = addMonthSheet(workbook, month, year, await loadWorkbook(await getTemplateBuffer()));
        sheet = added.sheet;
        monthCreated = added.created;
      }
      saved = writeRpMonth(sheet, {
        month,
        year,
        responsibleTechnicalName,
        records,
      });
    } catch (error) {
      throw attachWorkbookContext(error, annualWorkbook, metadata);
    }
    const driveSave = await saveWorkbookToDrive(drive, {
      fileId: annualWorkbook.fileId,
      expectedVersion: replacedFileId ? String(metadata.version || '') : expectedDriveVersion,
      workbook,
      lastSave: replacedFileId ? null : lastSave,
      expectedChecksum: replacedFileId ? '' : expectedDriveChecksum,
    });
    await updateExistingAssignmentWorkbook(agencyId, annualWorkbook.fileId, driveSave.metadata, {
      year,
      userId,
      action: monthCreated ? 'rp_bitacora_month_created' : 'rp_bitacora_month_saved',
    });
    if (replacedFileId && replacedFileId !== annualWorkbook.fileId) {
      await markAssignmentWorkbookMissing(agencyId, replacedFileId, { year, userId });
    }

    const updatedWorkbook = {
      ...annualWorkbook,
      fileName: driveSave.metadata.name || annualWorkbook.fileName,
      driveVersion: String(driveSave.metadata.version || ''),
      driveModifiedTime: driveSave.metadata.modifiedTime || null,
    };
    const bitacora = serializeMonth({
      agencyId,
      year,
      month,
      annualWorkbook: updatedWorkbook,
      metadata: driveSave.metadata,
      workbook,
    });
    return {
      success: true,
      createdFile,
      fileId: annualWorkbook.fileId,
      driveVersion: bitacora.drive.version,
      lastSyncAt: bitacora.drive.modifiedTime,
      recordsSaved: saved.recordsSaved,
      footerRow: saved.layout.footerRow,
      monthCreated,
      ...(replacedFileId ? {
        fileRecreated: true,
        file: {
          fileId: annualWorkbook.fileId,
          fileName: updatedWorkbook.fileName,
          year,
          parentFolderId: updatedWorkbook.parentFolderId || driveSave.metadata.parents?.[0] || '',
          mimeType: driveSave.metadata.mimeType || XLSX_MIME_TYPE,
        },
      } : {}),
      bitacora,
    };
  });
}

module.exports = {
  XLSX_MIME_TYPE,
  ensureRpBitacoraMonth,
  getAnnualFileName,
  getRpBitacoraMonth,
  listRpBitacoraYears,
  saveRpBitacoraMonth,
};
