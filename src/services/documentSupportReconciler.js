'use strict';

/**
 * Concilia los soportes PDF detectados (documents.rp.manifestsByPeriod, que escribe el motor de
 * búsqueda y que solo agrega o actualiza) con un escaneo actual de la carpeta SOPORTE (REMISION).
 * Un PDF que se borró o movió fuera de la raíz en Drive deja de existir en el escaneo, pero seguía
 * listado en "Detectados" hasta una nueva corrida del motor.
 *
 * Solo se concilia con un escaneo completo: si Drive truncó el listado o hubo carpetas con error,
 * la ausencia de un archivo no prueba que se haya borrado y no se toca nada.
 */

function isCompleteScan(explorer) {
  return Boolean(explorer
    && !explorer.error
    && explorer.root?.id
    && Array.isArray(explorer.items)
    && explorer.summary
    // Una lista servida desde caché vencida puede no incluir archivos recientes.
    && !explorer.stale
    && !explorer.summary.truncated
    && !Number(explorer.summary.errors || 0));
}

function scannedFileIds(explorer) {
  return new Set(explorer.items
    .filter((item) => item.kind === 'file')
    .map((item) => String(item.metadata?.driveId || item.key || ''))
    .filter(Boolean));
}

/** Soportes registrados que el escaneo completo ya no encuentra: [{ fileId, period, fileName }]. */
function findMissingSupports(assignment, explorer) {
  if (!isCompleteScan(explorer)) return [];
  const present = scannedFileIds(explorer);
  const missing = [];
  for (const period of assignment?.documents?.rp?.manifestsByPeriod || []) {
    for (const file of period.files || []) {
      const fileId = String(file?.fileId || '');
      if (fileId && !present.has(fileId)) {
        missing.push({ fileId, period: period.period, fileName: file.fileName || '' });
      }
    }
  }
  return missing;
}

/** Copia de la asignación sin los soportes indicados (y sin periodos que queden vacíos). */
function withoutSupports(assignment, fileIds) {
  const removed = new Set(fileIds);
  if (!removed.size || !assignment?.documents?.rp) return assignment;
  const manifestsByPeriod = (assignment.documents.rp.manifestsByPeriod || [])
    .map((period) => ({
      ...period,
      files: (period.files || []).filter((file) => !removed.has(String(file?.fileId || ''))),
    }))
    .filter((period) => period.files.length > 0);
  return {
    ...assignment,
    documents: {
      ...assignment.documents,
      rp: { ...assignment.documents.rp, manifestsByPeriod },
    },
  };
}

/**
 * Quita de Mongo los soportes que ya no existen en Drive. Es idempotente: si el motor los vuelve
 * a escribir desde una instantánea vieja, la siguiente conciliación los retira otra vez.
 */
async function pruneMissingSupports(Model, agencyId, missing, { actor = null, now = new Date() } = {}) {
  const fileIds = [...new Set(missing.map((item) => item.fileId))];
  if (!fileIds.length) return 0;
  await Model.updateOne(
    { agencyId },
    {
      $pull: { 'documents.rp.manifestsByPeriod.$[].files': { fileId: { $in: fileIds } } },
      $push: {
        history: {
          $each: [{
            actor,
            action: 'rp_supports_pruned',
            at: now,
            details: {
              files: fileIds.length,
              fileNames: missing.map((item) => item.fileName).filter(Boolean).slice(0, 20),
            },
          }],
          $slice: -100,
        },
      },
    },
  );
  await Model.updateOne(
    { agencyId },
    { $pull: { 'documents.rp.manifestsByPeriod': { files: { $size: 0 } } } },
  );
  return fileIds.length;
}

const WORKBOOK_MODULES = ['rp', 'rme'];

function isNotFoundError(error) {
  const status = Number(error?.response?.status || error?.status || error?.code);
  return status === 404;
}

/**
 * Libros anuales (RP y RME) registrados como disponibles que ya no existen en Drive: en la
 * papelera o borrados (404). Viven en la raíz de Excel, que el explorador de SOPORTE no recorre,
 * así que se consultan uno por uno. Cualquier otro error (permisos, red) no prueba nada y el
 * libro se deja como está.
 */
async function findMissingWorkbooks(drive, assignment) {
  const registered = WORKBOOK_MODULES.flatMap((module) => (
    (assignment?.documents?.[module]?.annualWorkbooks || [])
      .filter((workbook) => workbook?.fileId && workbook.status !== 'missing')
      .map((workbook) => ({
        module, fileId: String(workbook.fileId), year: workbook.year, fileName: workbook.fileName || '',
      }))
  ));
  if (!drive || !registered.length) return [];
  const checks = await Promise.all(registered.map(async (workbook) => {
    try {
      const { data } = await drive.files.get({
        fileId: workbook.fileId,
        fields: 'id,trashed',
        supportsAllDrives: true,
      });
      return data?.trashed ? workbook : null;
    } catch (error) {
      return isNotFoundError(error) ? workbook : null;
    }
  }));
  return checks.filter(Boolean);
}

/** Copia de la asignación sin los libros indicados ni los ya marcados como faltantes. */
function withoutWorkbooks(assignment, missing = []) {
  const removed = new Set(missing.map((item) => `${item.module}:${item.fileId}`));
  const hasStale = WORKBOOK_MODULES.some((module) => (
    (assignment?.documents?.[module]?.annualWorkbooks || []).some((workbook) => workbook?.status === 'missing')
  ));
  if (!removed.size && !hasStale) return assignment;
  const documents = { ...assignment.documents };
  for (const module of WORKBOOK_MODULES) {
    if (!documents[module]?.annualWorkbooks) continue;
    documents[module] = {
      ...documents[module],
      annualWorkbooks: documents[module].annualWorkbooks.filter((workbook) => (
        workbook?.status !== 'missing' && !removed.has(`${module}:${String(workbook?.fileId || '')}`)
      )),
    };
  }
  return { ...assignment, documents };
}

/** Marca en Mongo como `missing` los libros que ya no existen (no los borra: queda el rastro). */
async function markWorkbooksMissing(Model, agencyId, missing, { actor = null, now = new Date() } = {}) {
  let marked = 0;
  for (const module of WORKBOOK_MODULES) {
    const fileIds = [...new Set(missing.filter((item) => item.module === module).map((item) => item.fileId))];
    if (!fileIds.length) continue;
    // eslint-disable-next-line no-await-in-loop
    await Model.updateOne(
      { agencyId },
      {
        $set: { [`documents.${module}.annualWorkbooks.$[workbook].status`]: 'missing' },
        $push: {
          history: {
            $each: [{
              actor,
              action: `${module}_bitacora_workbook_missing`,
              at: now,
              details: {
                files: fileIds.length,
                fileNames: missing.filter((item) => item.module === module).map((item) => item.fileName).filter(Boolean),
              },
            }],
            $slice: -100,
          },
        },
      },
      { arrayFilters: [{ 'workbook.fileId': { $in: fileIds } }] },
    );
    marked += fileIds.length;
  }
  return marked;
}

module.exports = {
  findMissingSupports,
  findMissingWorkbooks,
  isCompleteScan,
  markWorkbooksMissing,
  pruneMissingSupports,
  withoutSupports,
  withoutWorkbooks,
};
