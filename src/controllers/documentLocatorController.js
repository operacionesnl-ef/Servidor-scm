'use strict';

const mongoose = require('mongoose');
const { createHash } = require('node:crypto');
const { PassThrough, Readable } = require('node:stream');
const Agency = require('../models/Agency');
const DocumentAgencyAssignment = require('../models/DocumentAgencyAssignment');
const DocumentDiscoveryJob = require('../models/DocumentDiscoveryJob');
const DocumentSearchResult = require('../models/DocumentSearchResult');
const DocumentSearchRun = require('../models/DocumentSearchRun');
const DocumentLocatorConfig = require('../models/DocumentLocatorConfig');
const { createGoogleDriveClient } = require('../config/googleDrive');
const { isSameContent, isUnchangedSinceLastSave } = require('../formatosGeneradores/bitacoras/bitacoraDriveStore');
const { kickDocumentDiscoveryWorker } = require('../services/documentDiscoveryWorker');
const { kickDocumentSearchWorker } = require('../services/documentSearchWorker');
const {
  getDriveFolderPathWithinRoot,
  getDriveRootManifest,
  scanDriveRoot,
} = require('../services/documentLocatorService');
const { classifyEntry, resolveDuplicates } = require('../services/documentSearchEngine');
const { logEvent } = require('../utils/consoleLogger');
const {
  findMissingSupports,
  findMissingWorkbooks,
  markWorkbooksMissing,
  pruneMissingSupports,
  withoutSupports,
  withoutWorkbooks,
} = require('../services/documentSupportReconciler');

const ROOTS = {
  excelBitacoras: 'BITACORAS RP Y RME',
  pdfSoporte: 'SOPORTE (REMISION)',
};
const XLSX_MIME_TYPE = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';
const MAX_EDITABLE_XLSX_BYTES = 5 * 1024 * 1024;
const EXCEL_MIME_TYPES = new Set([
  XLSX_MIME_TYPE,
  'application/vnd.ms-excel',
  'application/vnd.ms-excel.sheet.macroenabled.12',
  'application/vnd.ms-excel.sheet.binary.macroenabled.12',
]);

function failure(res, status, message) {
  return res.status(status).json({ success: false, message });
}

function handlePdfPreviewError(error, res, next, agencyId) {
  if (res.headersSent) {
    return res.destroy(error);
  }
  const googleErrors = error?.response?.data?.error?.errors;
  if (Array.isArray(googleErrors)
    && googleErrors.some((detail) => detail?.reason === 'appNotAuthorizedToFile')) {
    logEvent('document_pdf_preview_scope_missing', { agencyId: String(agencyId) });
    return failure(
      res,
      403,
      'La cuenta de Google Drive del servidor no tiene permiso para leer este PDF. Reautoriza Drive con drive.readonly, actualiza GOOGLE_OAUTH_REFRESH_TOKEN y reinicia el backend.',
    );
  }
  return next(error);
}

function handleWorkbookPreviewError(error, res, next, agencyId) {
  if (res.headersSent) {
    return res.destroy(error);
  }
  const googleErrors = error?.response?.data?.error?.errors;
  if (Array.isArray(googleErrors)
    && googleErrors.some((detail) => detail?.reason === 'appNotAuthorizedToFile')) {
    logEvent('document_workbook_preview_scope_missing', { agencyId: String(agencyId) });
    return failure(
      res,
      403,
      'La cuenta de Google Drive del servidor no tiene permiso para leer esta bitácora. Reautoriza Drive con drive.readonly, actualiza GOOGLE_OAUTH_REFRESH_TOKEN y reinicia el backend.',
    );
  }
  return next(error);
}

function safeJob(job) {
  return {
    id: String(job._id),
    type: job.type,
    status: job.status,
    roots: job.roots,
    progress: job.progress,
    summary: job.summary,
    error: job.error,
    startedAt: job.startedAt,
    completedAt: job.completedAt,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
  };
}

async function getConfigDocument() {
  const config = await DocumentLocatorConfig.findOne({ key: 'rp_rme' }).lean();
  return config || {
    roots: {
      excelBitacoras: { folderId: '', folderName: '' },
      pdfSoporte: { folderId: '', folderName: '' },
    },
    configuredBy: null,
    configuredAt: null,
    lastDiscoveryAt: null,
  };
}

async function getConfiguration(req, res, next) {
  try {
    const config = await getConfigDocument();
    return res.json({
      success: true,
      data: {
        roots: config.roots,
        configuredBy: config.configuredBy,
        configuredAt: config.configuredAt,
        lastDiscoveryAt: config.lastDiscoveryAt,
      },
    });
  } catch (error) {
    return next(error);
  }
}

async function updateConfiguration(req, res, next) {
  const roots = req.body?.roots;
  const acceptedKeys = Object.keys(ROOTS);
  if (!roots || typeof roots !== 'object'
    || !acceptedKeys.some((key) => Object.prototype.hasOwnProperty.call(roots, key))) {
    return failure(res, 400, 'Indica al menos una raíz documental para actualizar.');
  }
  const invalidKey = Object.keys(roots).find((key) => !acceptedKeys.includes(key));
  if (invalidKey) return failure(res, 400, `La raíz "${invalidKey}" no está permitida.`);

  try {
    const drive = createGoogleDriveClient();
    const configuredRoots = {};
    for (const [key, folderIdValue] of Object.entries(roots)) {
      if (typeof folderIdValue !== 'string' || !folderIdValue.trim() || folderIdValue.length > 2048) {
        return failure(res, 400, `El ID de carpeta para ${ROOTS[key]} no es válido.`);
      }
      const { data: folder } = await drive.files.get({
        fileId: folderIdValue.trim(),
        fields: 'id,name,mimeType,trashed',
        supportsAllDrives: true,
      });
      if (folder.mimeType !== 'application/vnd.google-apps.folder' || folder.trashed) {
        return failure(res, 400, `El ID configurado para ${ROOTS[key]} no corresponde a una carpeta accesible.`);
      }
      configuredRoots[`roots.${key}`] = { folderId: folder.id, folderName: folder.name };
    }

    const config = await DocumentLocatorConfig.findOneAndUpdate(
      { key: 'rp_rme' },
      {
        $set: {
          ...configuredRoots,
          configuredBy: req.user._id,
          configuredAt: new Date(),
        },
      },
      { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true },
    );
    return res.json({ success: true, data: { roots: config.roots, configuredAt: config.configuredAt } });
  } catch (error) {
    return next(error);
  }
}

function escapeTsvCell(value) {
  return String(value ?? '').replace(/[\t\r\n]+/g, ' ');
}

async function writeProbeLine(stream, values) {
  if (!stream.write(`${values.map(escapeTsvCell).join('\t')}\r\n`)) {
    await new Promise((resolve, reject) => {
      const cleanup = () => {
        stream.removeListener('drain', onDrain);
        stream.removeListener('error', onError);
        stream.removeListener('close', onClose);
      };
      const onDrain = () => {
        cleanup();
        resolve();
      };
      const onError = (error) => {
        cleanup();
        reject(error);
      };
      const onClose = () => {
        cleanup();
        reject(new Error('La descarga del reporte fue interrumpida.'));
      };
      stream.once('drain', onDrain);
      stream.once('error', onError);
      stream.once('close', onClose);
    });
  }
}

async function downloadProbeReport(req, res, next) {
  let stream;
  let onResponseClose;
  try {
    const config = await DocumentLocatorConfig.findOne({ key: 'rp_rme' }).lean();
    const roots = Object.fromEntries(Object.keys(ROOTS).map((key) => [key, config?.roots?.[key]?.folderId || '']));
    if (Object.values(roots).some((folderId) => !folderId)) {
      return failure(res, 409, 'Configura las dos raíces documentales antes de ejecutar el sondeo.');
    }

    const drive = createGoogleDriveClient();
    const timestamp = new Date().toISOString().replace(/[-:.]/g, '').replace('T', '-').replace('Z', '');
    stream = new PassThrough();
    res.setHeader('Content-Type', 'text/plain; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="sondeo-documental-RP-RME-${timestamp}.txt"`);
    res.setHeader('Cache-Control', 'no-store');
    stream.pipe(res);
    onResponseClose = () => {
      if (!stream.writableEnded) stream.destroy();
    };
    res.once('close', onResponseClose);
    stream.once('end', () => res.removeListener('close', onResponseClose));
    stream.once('close', () => res.removeListener('close', onResponseClose));

    await writeProbeLine(stream, ['SONDEO DOCUMENTAL EFCORE', new Date().toISOString()]);
    await writeProbeLine(stream, ['Solo lectura: el inventario no se persiste en MongoDB ni modifica Drive.']);
    await writeProbeLine(stream, ['Elemento', 'Raiz', 'Tipo', 'ID Drive', 'ID carpeta padre', 'Ruta', 'Nombre', 'MIME', 'Bytes', 'Modificado en Drive', 'Incidencia']);

    const summary = { folders: 0, files: 0, errors: 0, truncated: false };
    for (const rootType of Object.keys(ROOTS)) {
      try {
        const counts = await scanDriveRoot(drive, {
          rootType,
          rootFolderId: roots[rootType],
          onEntry: async (entry) => writeProbeLine(stream, [
            'item',
            rootType,
            entry.itemType,
            entry.driveId,
            entry.parentFolderId,
            entry.path,
            entry.name,
            entry.mimeType,
            entry.sizeBytes,
            entry.driveModifiedTime,
            entry.issue,
          ]),
        });
        summary.folders += counts.folders;
        summary.files += counts.files;
        summary.errors += counts.errors;
        summary.truncated ||= counts.truncated;
      } catch (error) {
        summary.errors += 1;
        await writeProbeLine(stream, [
          'error',
          rootType,
          'error',
          roots[rootType],
          '',
          '',
          ROOTS[rootType],
          '',
          '',
          '',
          error.message || 'No se pudo acceder a esta raíz.',
        ]);
      }
    }
    await writeProbeLine(stream, ['Resumen', '', '', '', '', '', '', '', '', '', JSON.stringify(summary)]);
    stream.end();
    return undefined;
  } catch (error) {
    if (stream) {
      if (!stream.destroyed) stream.destroy();
      return undefined;
    }
    return next(error);
  }
}

async function createDiscovery(req, res, next) {
  const { reviewedReport, reviewedRoots } = req.body || {};
  if (reviewedReport !== true || !reviewedRoots || typeof reviewedRoots !== 'object') {
    return failure(res, 400, 'Confirma que revisaste el reporte .txt y envía las raíces revisadas.');
  }
  try {
    const config = await DocumentLocatorConfig.findOne({ key: 'rp_rme' }).lean();
    const currentRoots = Object.fromEntries(Object.keys(ROOTS).map((key) => [key, config?.roots?.[key]?.folderId || '']));
    if (Object.values(currentRoots).some((folderId) => !folderId)) {
      return failure(res, 409, 'Configura las dos raíces documentales antes del descubrimiento.');
    }
    if (Object.keys(ROOTS).some((key) => reviewedRoots[key] !== currentRoots[key])) {
      return failure(res, 409, 'Las raíces cambiaron después de descargar el reporte; ejecuta un sondeo nuevo.');
    }
    const job = await DocumentDiscoveryJob.create({
      type: 'discovery',
      owner: req.user._id,
      roots: currentRoots,
    });
    kickDocumentDiscoveryWorker();
    return res.status(202).json({ success: true, data: safeJob(job) });
  } catch (error) {
    return next(error);
  }
}

async function getJob(req, res, next) {
  if (!mongoose.isValidObjectId(req.params.jobId)) return failure(res, 404, 'Trabajo documental no encontrado.');
  try {
    const job = await DocumentDiscoveryJob.findOne({ _id: req.params.jobId, type: 'discovery' }).lean();
    if (!job) return failure(res, 404, 'Trabajo documental no encontrado.');
    return res.json({ success: true, data: safeJob(job) });
  } catch (error) {
    return next(error);
  }
}

function safeSearchRun(run) {
  return {
    id: String(run._id),
    type: 'search',
    mode: run.mode,
    status: run.status,
    roots: run.roots,
    progress: run.progress,
    summary: run.summary,
    error: run.error,
    startedAt: run.startedAt,
    completedAt: run.completedAt,
    createdAt: run.createdAt,
    updatedAt: run.updatedAt,
  };
}

async function createSearchRun(req, res, next) {
  const mode = req.body?.mode;
  if (mode !== 'execute') {
    return failure(res, 400, 'La ejecución persistente requiere el modo "execute".');
  }
  try {
    const activeRun = await DocumentSearchRun.findOne({ status: { $in: ['queued', 'processing'] } }).lean();
    if (activeRun) return failure(res, 409, 'Ya existe una ejecución del motor en curso.');
    const config = await DocumentLocatorConfig.findOne({ key: 'rp_rme' }).lean();
    const roots = Object.fromEntries(Object.keys(ROOTS).map((key) => [
      key,
      config?.roots?.[key]?.folderId || '',
    ]));
    if (Object.values(roots).some((folderId) => !folderId)) {
      return failure(res, 409, 'Configura las dos raíces documentales antes de ejecutar el motor.');
    }
    const run = await DocumentSearchRun.create({
      mode,
      owner: req.user._id,
      roots,
    });
    kickDocumentSearchWorker();
    return res.status(202).json({ success: true, data: safeSearchRun(run) });
  } catch (error) {
    return next(error);
  }
}

async function getSearchRun(req, res, next) {
  if (!mongoose.isValidObjectId(req.params.runId)) return failure(res, 404, 'Ejecución del motor no encontrada.');
  try {
    const run = await DocumentSearchRun.findById(req.params.runId).lean();
    if (!run) return failure(res, 404, 'Ejecución del motor no encontrada.');
    return res.json({ success: true, data: safeSearchRun(run) });
  } catch (error) {
    return next(error);
  }
}

function escapeCsv(value) {
  const text = value === null || value === undefined ? '' : String(value);
  const safeText = /^[\s]*[=+\-@]/.test(text) ? `'${text}` : text;
  return `"${safeText.replace(/"/g, '""')}"`;
}

const SEARCH_REPORT_COLUMNS = [
  'ID Drive', 'Tipo', 'Estado', 'Nombre', 'Ruta', 'Modificado en Drive',
  'Versión de Drive', 'Tamaño (bytes)', 'URL Drive', 'Agencia', 'ID agencia',
  'Similitud agencia (%)', 'Periodo', 'Folio', 'Fecha', 'Motivo revisión', 'Candidatos',
];

function searchResultCsvRow(result) {
  const candidates = (result.candidates || [])
    .map((candidate) => `${candidate.nombre} (${candidate.similarityPercent}%)`)
    .join('; ');
  return [
    result.driveId,
    result.fileType || result.rootType,
    result.status,
    result.name,
    result.path,
    result.driveModifiedTime,
    result.driveVersion,
    result.sizeBytes,
    result.webViewLink,
    result.agencyName,
    result.agencyId,
    result.agencySimilarityPercent,
    result.period,
    result.folio,
    result.date,
    (result.reasons || []).join('; '),
    candidates,
  ];
}

async function writeCsvLine(stream, values) {
  if (!stream.write(`${values.map(escapeCsv).join(',')}\r\n`)) {
    await new Promise((resolve, reject) => {
      const cleanup = () => {
        stream.removeListener('drain', onDrain);
        stream.removeListener('error', onError);
        stream.removeListener('close', onClose);
      };
      const onDrain = () => {
        cleanup();
        resolve();
      };
      const onError = (error) => {
        cleanup();
        reject(error);
      };
      const onClose = () => {
        cleanup();
        reject(new Error('La descarga del reporte fue interrumpida.'));
      };
      stream.once('drain', onDrain);
      stream.once('error', onError);
      stream.once('close', onClose);
    });
  }
}

async function downloadSearchPreviewReport(req, res, next) {
  let stream;
  let onResponseClose;
  try {
    const config = await DocumentLocatorConfig.findOne({ key: 'rp_rme' }).lean();
    const roots = Object.fromEntries(Object.keys(ROOTS).map((key) => [
      key,
      config?.roots?.[key]?.folderId || '',
    ]));
    if (Object.values(roots).some((folderId) => !folderId)) {
      return failure(res, 409, 'Configura las dos raíces documentales antes de ejecutar la vista previa.');
    }

    const agencies = await Agency.find({})
      .select('nombre razonSocial marca brand ciudad entidadFederativa')
      .lean();
    const drive = createGoogleDriveClient();
    const timestamp = new Date().toISOString().replace(/[-:.]/g, '').replace('T', '-').replace('Z', '');
    stream = new PassThrough();
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="motor-busqueda-preview-RP-${timestamp}.csv"`);
    res.setHeader('Cache-Control', 'no-store');
    stream.pipe(res);
    onResponseClose = () => {
      if (!stream.writableEnded) stream.destroy();
    };
    res.once('close', onResponseClose);
    stream.once('end', () => res.removeListener('close', onResponseClose));
    stream.once('close', () => res.removeListener('close', onResponseClose));

    await writeCsvLine(stream, SEARCH_REPORT_COLUMNS);
    const pendingResults = [];
    const summary = {
      scannedFiles: 0,
      ignored: 0,
      assigned: 0,
      pendingReview: 0,
      duplicatePdfs: 0,
      replacedWorkbooks: 0,
      errors: 0,
      truncated: false,
    };
    const retrieval = { scannedItems: 0, files: 0, folders: 0, errors: 0 };
    logEvent('document_search_started', { status: 'vista previa' });
    for (const rootType of Object.keys(ROOTS)) {
      logEvent('document_search_root_started', { rootType, status: 'vista previa' });
      try {
        const counts = await scanDriveRoot(drive, {
          rootType,
          rootFolderId: roots[rootType],
          onProgress: async (progress) => {
            logEvent('document_search_progress', {
              rootType,
              scannedItems: retrieval.scannedItems + progress.scannedItems,
              files: retrieval.files + progress.files,
              folders: retrieval.folders + progress.folders,
              errors: retrieval.errors + progress.errors,
              truncated: summary.truncated || progress.truncated,
            });
          },
          onEntry: async (entry) => {
            if (entry.itemType === 'error') {
              await writeCsvLine(stream, searchResultCsvRow({
                driveId: entry.driveId,
                fileType: 'INCIDENCIA',
                status: 'error',
                name: entry.name,
                path: entry.path,
                reasons: [entry.issue],
              }));
              return;
            }
            if (entry.itemType !== 'file') return;
            summary.scannedFiles += 1;
            const result = classifyEntry(entry, agencies);
            if (result.status === 'ignored') {
              summary.ignored += 1;
              await writeCsvLine(stream, searchResultCsvRow(result));
            } else {
              pendingResults.push(result);
            }
          },
        });
        summary.errors += counts.errors;
        summary.truncated ||= counts.truncated;
        retrieval.scannedItems += counts.scannedItems;
        retrieval.files += counts.files;
        retrieval.folders += counts.folders;
        retrieval.errors += counts.errors;
      } catch (error) {
        summary.errors += 1;
        retrieval.errors += 1;
        logEvent('document_search_preview_error', {
          rootType,
          message: error.message || 'No se pudo acceder a esta raíz.',
        });
        await writeCsvLine(stream, searchResultCsvRow({
          driveId: roots[rootType],
          fileType: 'INCIDENCIA',
          status: 'error',
          name: ROOTS[rootType],
          reasons: [error.message || 'No se pudo acceder a esta raíz.'],
        }));
      }
    }

    logEvent('document_search_retrieval_finished', {
      scannedItems: retrieval.scannedItems,
      files: retrieval.files,
      folders: retrieval.folders,
      errors: retrieval.errors,
      truncated: summary.truncated,
    });
    resolveDuplicates(pendingResults);
    for (const result of pendingResults) {
      if (result.status === 'matched') summary.assigned += 1;
      if (result.status === 'pending_review') summary.pendingReview += 1;
      if (result.status === 'duplicate') summary.duplicatePdfs += 1;
      if (result.status === 'replaced') summary.replacedWorkbooks += 1;
      await writeCsvLine(stream, searchResultCsvRow(result));
    }
    await writeCsvLine(stream, searchResultCsvRow({
      fileType: 'RESUMEN',
      status: summary.errors || summary.truncated ? 'completado_con_incidencias' : 'completado',
      name: JSON.stringify(summary),
    }));
    stream.end();
    return undefined;
  } catch (error) {
    if (stream) {
      if (!stream.destroyed) stream.destroy();
      return undefined;
    }
    return next(error);
  }
}

async function downloadSearchReport(req, res, next) {
  if (!mongoose.isValidObjectId(req.params.runId)) return failure(res, 404, 'Ejecución del motor no encontrada.');
  let cursor;
  try {
    const run = await DocumentSearchRun.findById(req.params.runId).lean();
    if (!run) return failure(res, 404, 'Ejecución del motor no encontrada.');
    if (!['completed', 'completed_with_issues'].includes(run.status)) {
      return failure(res, 409, 'El reporte estará disponible cuando termine el proceso de búsqueda.');
    }

    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader(
      'Content-Disposition',
      `attachment; filename="motor-busqueda-RP-${String(run._id)}.csv"`,
    );
    res.setHeader('Cache-Control', 'no-store');
    res.write('\uFEFF');
    await writeCsvLine(res, SEARCH_REPORT_COLUMNS);
    cursor = DocumentSearchResult.find({ runId: run._id })
      .sort({ rootType: 1, name: 1, driveId: 1 })
      .lean()
      .cursor();
    for await (const result of cursor) {
      await writeCsvLine(res, searchResultCsvRow(result));
    }
    await writeCsvLine(res, searchResultCsvRow({
      fileType: 'RESUMEN',
      status: run.status,
      name: JSON.stringify(run.summary || {}),
      reasons: run.error ? [run.error] : [],
    }));
    return res.end();
  } catch (error) {
    if (cursor) await cursor.close().catch(() => {});
    if (res.headersSent) return res.destroy(error);
    return next(error);
  }
}

async function listAssignments(req, res, next) {
  const parsedLimit = Number.parseInt(req.query.limit, 10);
  const parsedOffset = Number.parseInt(req.query.offset, 10);
  const limit = Number.isInteger(parsedLimit) ? Math.min(Math.max(parsedLimit, 1), 500) : 100;
  const offset = Number.isInteger(parsedOffset) ? Math.min(Math.max(parsedOffset, 0), 1000000) : 0;
  const filter = {};
  if (req.query.status && ['pending', 'matched', 'ambiguous', 'missing', 'needs_review', 'error'].includes(req.query.status)) {
    filter['discovery.status'] = req.query.status;
  } else if (req.query.status) {
    return failure(res, 400, 'El estado de descubrimiento no es válido.');
  }
  try {
    const [assignments, total] = await Promise.all([
      DocumentAgencyAssignment.find(filter)
        .populate('agencyId', 'nombre razonSocial status')
        .sort({ updatedAt: -1 })
        .skip(offset)
        .limit(limit)
        .lean(),
      DocumentAgencyAssignment.countDocuments(filter),
    ]);
    // Agencias sin asignación todavía (p. ej. dadas de alta después del último
    // descubrimiento): se listan para poder configurarlas; al guardar se crean.
    let missing = [];
    if (!req.query.status) {
      const assigned = await DocumentAgencyAssignment.find({}).select('agencyId').lean();
      const assignedIds = assigned.map((item) => item.agencyId);
      const agencies = await Agency.find({ _id: { $nin: assignedIds } })
        .select('nombre razonSocial status')
        .sort({ nombre: 1 })
        .lean();
      missing = agencies.map((agency) => ({
        agencyId: agency,
        discovery: { status: 'pending', notes: ['Sin asignación: aún no se ha ejecutado el descubrimiento para esta agencia.'] },
        folders: {},
        documentModules: {},
        placeholder: true,
      }));
    }
    const merged = offset === 0 ? [...assignments, ...missing] : assignments;
    return res.json({
      success: true,
      data: { assignments: merged, total: total + missing.length, limit, offset },
    });
  } catch (error) {
    return next(error);
  }
}

async function getAssignment(req, res, next) {
  if (!mongoose.isValidObjectId(req.params.agencyId)) return failure(res, 404, 'Agencia no encontrada.');
  try {
    const assignment = await DocumentAgencyAssignment.findOne({ agencyId: req.params.agencyId })
      .populate('agencyId', 'nombre razonSocial status')
      .lean();
    return res.json({ success: true, data: { assignment } });
  } catch (error) {
    return next(error);
  }
}

async function getAgencyExplorerWorkspace(req, res, next) {
  if (!mongoose.isValidObjectId(req.params.agencyId)) return failure(res, 404, 'Agencia no encontrada.');
  try {
    const [assignment, config] = await Promise.all([
      DocumentAgencyAssignment.findOne({ agencyId: req.params.agencyId })
        .populate('agencyId', 'nombre razonSocial status')
        .lean(),
      getConfigDocument(),
    ]);
    const rootFolderId = config.roots?.pdfSoporte?.folderId || '';
    let explorer;
    let drive = null;
    const getDrive = () => {
      drive = drive || createGoogleDriveClient();
      return drive;
    };

    if (!rootFolderId) {
      explorer = {
        root: null,
        items: [],
        summary: null,
        issues: [],
        generatedAt: null,
        error: 'La carpeta raíz SOPORTE (REMISION) aún no está configurada.',
      };
    } else {
      try {
        explorer = await getDriveRootManifest(
          getDrive(),
          rootFolderId,
          { forceRefresh: req.query.refresh === '1' },
        );
      } catch (error) {
        logEvent('document_explorer_load_failed', {
          agencyId: String(req.params.agencyId),
          message: error.message || 'No se pudo leer SOPORTE (REMISION) desde Google Drive.',
        });
        explorer = {
          root: null,
          items: [],
          summary: null,
          issues: [],
          generatedAt: null,
          error: 'No se pudo leer la carpeta SOPORTE (REMISION). Intenta recargar.',
        };
      }
    }

    // Los PDF detectados que ya no están en Drive (borrados o movidos fuera de SOPORTE) se
    // retiran de la respuesta y de Mongo; solo con un escaneo completo de la carpeta.
    let responseAssignment = assignment;
    const missingSupports = findMissingSupports(assignment, explorer);
    if (missingSupports.length) {
      responseAssignment = withoutSupports(assignment, missingSupports.map((item) => item.fileId));
      try {
        const pruned = await pruneMissingSupports(
          DocumentAgencyAssignment,
          req.params.agencyId,
          missingSupports,
          { actor: req.user?._id || null },
        );
        logEvent('document_supports_pruned', { agencyId: String(req.params.agencyId), files: pruned });
      } catch (pruneError) {
        logEvent('document_supports_prune_failed', {
          agencyId: String(req.params.agencyId),
          message: pruneError.message || 'No se pudieron retirar los soportes que ya no existen.',
        });
      }
    }

    // Libros anuales en la papelera o borrados: se marcan como faltantes y no se listan.
    let missingWorkbooks = [];
    try {
      missingWorkbooks = await findMissingWorkbooks(getDrive(), assignment);
    } catch (checkError) {
      logEvent('document_workbooks_check_failed', {
        agencyId: String(req.params.agencyId),
        message: checkError.message || 'No se pudieron verificar los libros anuales en Drive.',
      });
    }
    if (missingWorkbooks.length) {
      try {
        const marked = await markWorkbooksMissing(
          DocumentAgencyAssignment,
          req.params.agencyId,
          missingWorkbooks,
          { actor: req.user?._id || null },
        );
        logEvent('document_workbooks_marked_missing', { agencyId: String(req.params.agencyId), files: marked });
      } catch (markError) {
        logEvent('document_workbooks_mark_failed', {
          agencyId: String(req.params.agencyId),
          message: markError.message || 'No se pudieron marcar los libros faltantes.',
        });
      }
    }
    if (responseAssignment) responseAssignment = withoutWorkbooks(responseAssignment, missingWorkbooks);

    res.setHeader('Cache-Control', 'no-store');
    return res.json({ success: true, data: { assignment: responseAssignment, explorer } });
  } catch (error) {
    return next(error);
  }
}

async function getAgencyDocumentPdfPreview(req, res, next) {
  if (!mongoose.isValidObjectId(req.params.agencyId)) {
    return failure(res, 404, 'Agencia no encontrada.');
  }
  const fileId = String(req.params.fileId || '').trim();
  if (!/^[A-Za-z0-9_-]{1,256}$/.test(fileId)) {
    return failure(res, 400, 'El ID del archivo no es válido.');
  }

  let driveStream;
  let onResponseClose;
  try {
    const config = await getConfigDocument();
    const rootFolderId = config.roots?.pdfSoporte?.folderId || '';
    if (!rootFolderId) {
      return failure(res, 409, 'La carpeta raíz SOPORTE (REMISION) aún no está configurada.');
    }

    const drive = createGoogleDriveClient();
    const explorer = await getDriveRootManifest(drive, rootFolderId);
    const file = explorer.items.find((item) => (
      item.kind === 'file'
      && item.key === fileId
      && item.contentType === 'application/pdf'
    ));
    if (!file) return failure(res, 404, 'No se encontró el PDF en SOPORTE (REMISION).');

    const response = await drive.files.get({
      fileId,
      alt: 'media',
      supportsAllDrives: true,
    }, { responseType: 'stream' });
    driveStream = response.data;
    if (!driveStream || typeof driveStream.pipe !== 'function') {
      throw new Error('Google Drive no devolvió el contenido del PDF como flujo de lectura.');
    }

    const fileName = file.name || 'documento.pdf';
    const safeFileName = fileName
      .replace(/[^\x20-\x7E]/g, '_')
      .replace(/[\r\n"\\]/g, '_');
    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader(
      'Content-Disposition',
      `inline; filename="${safeFileName}"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
    );
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    if (Number.isFinite(file.size) && file.size >= 0) {
      res.setHeader('Content-Length', String(file.size));
    }

    const removeResponseCloseListener = () => {
      if (onResponseClose) res.removeListener('close', onResponseClose);
    };
    onResponseClose = () => {
      if (!driveStream.destroyed && !driveStream.readableEnded) driveStream.destroy();
    };
    res.once('close', onResponseClose);
    driveStream.once('end', removeResponseCloseListener);
    driveStream.once('close', removeResponseCloseListener);
    driveStream.once('error', (error) => {
      removeResponseCloseListener();
      handlePdfPreviewError(error, res, next, req.params.agencyId);
    });
    return driveStream.pipe(res);
  } catch (error) {
    if (onResponseClose) res.removeListener('close', onResponseClose);
    return handlePdfPreviewError(error, res, next, req.params.agencyId);
  }
}

const WORKBOOK_MODULE_KEYS = ['rp', 'rme'];

function findAssignedWorkbook(assignment, fileId) {
  for (const moduleKey of WORKBOOK_MODULE_KEYS) {
    const workbook = assignment?.documents?.[moduleKey]?.annualWorkbooks?.find((item) => (
      item.fileId === fileId && item.status !== 'missing'
    ));
    if (workbook) return { workbook, moduleKey };
  }
  return { workbook: null, moduleKey: null };
}

async function getAgencyDocumentWorkbookPreview(req, res, next) {
  if (!mongoose.isValidObjectId(req.params.agencyId)) {
    return failure(res, 404, 'Agencia no encontrada.');
  }
  const fileId = String(req.params.fileId || '').trim();
  if (!/^[A-Za-z0-9_-]{1,256}$/.test(fileId)) {
    return failure(res, 400, 'El ID del archivo no es válido.');
  }

  let driveStream;
  let onResponseClose;
  try {
    const assignment = await DocumentAgencyAssignment.findOne({
      agencyId: req.params.agencyId,
    }).lean();
    const { workbook, moduleKey } = findAssignedWorkbook(assignment, fileId);
    if (!workbook) {
      return failure(res, 404, 'No se encontró la bitácora asignada para esta agencia.');
    }

    const drive = createGoogleDriveClient();
    const metadataResponse = await drive.files.get({
      fileId,
      fields: 'id,version,modifiedTime,mimeType,md5Checksum,trashed',
      supportsAllDrives: true,
    });
    const driveMetadata = metadataResponse.data || {};
    if (driveMetadata.trashed) {
      return failure(res, 404, 'La bitácora asignada ya no está disponible en Drive.');
    }

    const mimeType = String(driveMetadata.mimeType || workbook.mimeType || '').trim().toLowerCase();
    const fileName = String(workbook.fileName || '').trim();
    const extension = fileName.match(/\.(xlsx|xlsm|xlsb|xls)$/i)?.[1]?.toLowerCase();
    const isGoogleSpreadsheet = mimeType === 'application/vnd.google-apps.spreadsheet';
    const inferredMimeType = {
      xlsx: XLSX_MIME_TYPE,
      xlsm: 'application/vnd.ms-excel.sheet.macroenabled.12',
      xlsb: 'application/vnd.ms-excel.sheet.binary.macroenabled.12',
      xls: 'application/vnd.ms-excel',
    }[extension] || '';
    const responseMimeType = isGoogleSpreadsheet
      ? XLSX_MIME_TYPE
      : (EXCEL_MIME_TYPES.has(mimeType) ? mimeType : inferredMimeType);
    if (!responseMimeType) {
      return failure(res, 415, 'La bitácora asignada no tiene un formato Excel compatible.');
    }

    const response = isGoogleSpreadsheet
      ? await drive.files.export({
        fileId,
        mimeType: XLSX_MIME_TYPE,
      }, { responseType: 'stream' })
      : await drive.files.get({
        fileId,
        alt: 'media',
        supportsAllDrives: true,
      }, { responseType: 'stream' });
    driveStream = response.data;
    if (!driveStream || typeof driveStream.pipe !== 'function') {
      throw new Error('Google Drive no devolvió el contenido de la bitácora como flujo de lectura.');
    }

    const exportFileName = isGoogleSpreadsheet
      ? `${fileName.replace(/\.(xlsx|xlsm|xlsb|xls)$/i, '') || `Bitácora de RP ${workbook.year || ''}`}.xlsx`
      : (fileName || `Bitácora de RP ${workbook.year || ''}.xlsx`);
    const safeFileName = exportFileName
      .replace(/[^\x20-\x7E]/g, '_')
      .replace(/[\r\n"\\]/g, '_');
    res.setHeader('Content-Type', responseMimeType);
    res.setHeader(
      'Content-Disposition',
      `inline; filename="${safeFileName}"; filename*=UTF-8''${encodeURIComponent(exportFileName)}`,
    );
    res.setHeader('Cache-Control', 'private, no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Drive-Version', String(driveMetadata.version || ''));
    if (driveMetadata.md5Checksum) res.setHeader('X-Drive-Checksum', String(driveMetadata.md5Checksum));

    const removeResponseCloseListener = () => {
      if (onResponseClose) res.removeListener('close', onResponseClose);
    };
    onResponseClose = () => {
      if (!driveStream.destroyed && !driveStream.readableEnded) driveStream.destroy();
    };
    res.once('close', onResponseClose);
    driveStream.once('end', removeResponseCloseListener);
    driveStream.once('close', removeResponseCloseListener);
    driveStream.once('error', (error) => {
      removeResponseCloseListener();
      handleWorkbookPreviewError(error, res, next, req.params.agencyId);
    });
    return driveStream.pipe(res);
  } catch (error) {
    if (onResponseClose) res.removeListener('close', onResponseClose);
    return handleWorkbookPreviewError(error, res, next, req.params.agencyId);
  }
}

function handleWorkbookSaveError(error, res, next, agencyId) {
  if (res.headersSent) return res.destroy(error);
  const googleErrors = error?.response?.data?.error?.errors;
  if (Array.isArray(googleErrors)
    && googleErrors.some((detail) => detail?.reason === 'appNotAuthorizedToFile')) {
    logEvent('document_workbook_save_scope_missing', { agencyId: String(agencyId) });
    return failure(
      res,
      403,
      'La cuenta OAuth del servidor no puede editar esta bitácora. Confirma que tenga permiso de editor sobre el archivo y que GOOGLE_OAUTH_REFRESH_TOKEN provenga de una autorización con scope drive.',
    );
  }
  return next(error);
}

async function saveAgencyDocumentWorkbook(req, res, next) {
  if (!mongoose.isValidObjectId(req.params.agencyId)) {
    return failure(res, 404, 'Agencia no encontrada.');
  }
  const fileId = String(req.params.fileId || '').trim();
  if (!/^[A-Za-z0-9_-]{1,256}$/.test(fileId)) {
    return failure(res, 400, 'El ID del archivo no es válido.');
  }
  const contentType = String(req.get?.('content-type') || req.headers?.['content-type'] || '')
    .split(';')[0]
    .trim()
    .toLowerCase();
  if (contentType !== XLSX_MIME_TYPE) {
    return failure(res, 415, 'Solo se pueden guardar archivos Excel .xlsx.');
  }
  if (!Buffer.isBuffer(req.body) || !req.body.length) {
    return failure(res, 400, 'El contenido del libro Excel está vacío o no es válido.');
  }
  if (req.body.length > MAX_EDITABLE_XLSX_BYTES) {
    return failure(res, 413, 'El libro supera el límite de 5 MB del editor.');
  }
  if (req.body.length < 4 || req.body.subarray(0, 4).toString('binary') !== 'PK\u0003\u0004') {
    return failure(res, 400, 'El contenido recibido no es un archivo .xlsx válido.');
  }

  const expectedVersion = String(
    req.get?.('x-drive-version') || req.headers?.['x-drive-version'] || '',
  ).trim();
  if (!expectedVersion) {
    return failure(res, 400, 'Falta la versión de Drive del libro que se está editando.');
  }

  try {
    const assignment = await DocumentAgencyAssignment.findOne({
      agencyId: req.params.agencyId,
    }).lean();
    const { workbook, moduleKey } = findAssignedWorkbook(assignment, fileId);
    if (!workbook) {
      return failure(res, 404, 'No se encontró la bitácora asignada para esta agencia.');
    }

    const drive = createGoogleDriveClient();
    const { data: currentFile = {} } = await drive.files.get({
      fileId,
      fields: 'id,name,mimeType,version,modifiedTime,md5Checksum,trashed',
      supportsAllDrives: true,
    });
    if (currentFile.trashed) {
      return failure(res, 404, 'La bitácora asignada ya no está disponible en Drive.');
    }
    if (currentFile.mimeType === 'application/vnd.google-apps.spreadsheet') {
      return failure(res, 415, 'Las hojas nativas de Google Sheets se pueden consultar, pero no guardar desde el editor Excel.');
    }
    if (currentFile.mimeType !== XLSX_MIME_TYPE) {
      return failure(res, 415, 'Solo se pueden guardar archivos Excel .xlsx.');
    }
    const currentVersion = String(currentFile.version || '');
    if (!currentVersion) {
      return failure(res, 502, 'Google Drive no devolvió la versión actual de la bitácora.');
    }
    const unchangedSinceLastSave = isUnchangedSinceLastSave(currentFile, expectedVersion, {
      version: workbook.driveVersion,
      modifiedTime: workbook.driveModifiedTime,
    });
    const expectedChecksum = String(
      req.get?.('x-drive-checksum') || req.headers?.['x-drive-checksum'] || '',
    ).trim();
    if (currentVersion !== expectedVersion && !unchangedSinceLastSave
      && !isSameContent(currentFile, expectedChecksum)) {
      return res.status(409).json({
        success: false,
        code: 'DRIVE_VERSION_CONFLICT',
        message: 'La bitácora cambió en Google Drive desde que se abrió. El guardado se bloqueó para evitar sobrescribir cambios externos; revisa tu borrador local antes de volver a guardar.',
        currentVersion,
      });
    }

    const contentChecksum = createHash('md5').update(req.body).digest('hex');
    let savedFile = currentFile;
    if (contentChecksum !== currentFile.md5Checksum) {
      const { data } = await drive.files.update({
        fileId,
        supportsAllDrives: true,
        media: {
          mimeType: XLSX_MIME_TYPE,
          body: Readable.from([req.body]),
        },
        fields: 'id,name,mimeType,version,modifiedTime,size,md5Checksum',
      });
      savedFile = data;
    }

    const savedVersion = String(savedFile.version || currentVersion);
    await DocumentAgencyAssignment.updateOne(
      {
        agencyId: req.params.agencyId,
        [`documents.${moduleKey}.annualWorkbooks.fileId`]: fileId,
      },
      {
        $set: {
          [`documents.${moduleKey}.annualWorkbooks.$.driveModifiedTime`]: savedFile.modifiedTime || new Date(),
          [`documents.${moduleKey}.annualWorkbooks.$.driveVersion`]: savedVersion,
        },
      },
    );

    return res.json({
      success: true,
      data: {
        fileId,
        fileName: savedFile.name || workbook.fileName,
        version: savedVersion,
        modifiedTime: savedFile.modifiedTime || null,
        md5Checksum: savedFile.md5Checksum || contentChecksum,
        size: savedFile.size || req.body.length,
      },
    });
  } catch (error) {
    return handleWorkbookSaveError(error, res, next, req.params.agencyId);
  }
}

async function updateFolders(req, res, next) {
  if (!mongoose.isValidObjectId(req.params.agencyId)) return failure(res, 404, 'Agencia no encontrada.');
  const folders = req.body?.folders;
  const allowedKeys = Object.keys(ROOTS);
  if (!folders || typeof folders !== 'object'
    || !allowedKeys.some((key) => Object.prototype.hasOwnProperty.call(folders, key))) {
    return failure(res, 400, 'Indica al menos una carpeta para asignar.');
  }
  const invalidKey = Object.keys(folders).find((key) => !allowedKeys.includes(key));
  if (invalidKey) return failure(res, 400, `El tipo de carpeta "${invalidKey}" no es válido.`);
  try {
    const [agency, config] = await Promise.all([
      Agency.findById(req.params.agencyId).select('_id').lean(),
      DocumentLocatorConfig.findOne({ key: 'rp_rme' }).lean(),
    ]);
    if (!agency) return failure(res, 404, 'Agencia no encontrada.');
    const drive = createGoogleDriveClient();

    const set = {};
    const audit = {};
    for (const [key, folderIdValue] of Object.entries(folders)) {
      const field = `folders.${key}`;
      if (folderIdValue === null || folderIdValue === '') {
        set[field] = {
          folderId: '',
          folderName: '',
          path: '',
          source: 'manual',
          assignedBy: req.user._id,
          assignedAt: new Date(),
        };
        audit[key] = { folderId: '' };
        continue;
      }
      if (typeof folderIdValue !== 'string' || !folderIdValue.trim()) {
        return failure(res, 400, `El ID para ${ROOTS[key]} no es válido.`);
      }
      const rootFolderId = config?.roots?.[key]?.folderId;
      if (!rootFolderId) return failure(res, 409, `Configura la raíz ${ROOTS[key]} antes de asignar carpetas.`);
      const folder = await getDriveFolderPathWithinRoot(drive, folderIdValue.trim(), rootFolderId);
      if (!folder) {
        return failure(res, 400, `La carpeta no pertenece a la raíz configurada de ${ROOTS[key]}.`);
      }
      set[field] = {
        folderId: folder.folderId,
        folderName: folder.folderName,
        path: folder.path,
        source: 'manual',
        assignedBy: req.user._id,
        assignedAt: new Date(),
      };
      audit[key] = { folderId: folder.folderId, folderName: folder.folderName, path: folder.path };
    }
    set['discovery.lastCheckedAt'] = new Date();
    set['discovery.status'] = 'needs_review';
    set['discovery.notes'] = ['La asignación manual de carpetas requiere revisar y ejecutar el descubrimiento documental.'];
    const assignment = await DocumentAgencyAssignment.findOneAndUpdate(
      { agencyId: agency._id },
      {
        $set: set,
        $push: {
          history: {
            $each: [{
              actor: req.user._id,
              action: 'manual_folder_assignment',
              details: { folders: audit },
            }],
            $slice: -100,
          },
        },
      },
      { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true },
    ).populate('agencyId', 'nombre razonSocial status');
    return res.json({ success: true, data: { assignment } });
  } catch (error) {
    return next(error);
  }
}

async function updateApplicability(req, res, next) {
  if (!mongoose.isValidObjectId(req.params.agencyId)) return failure(res, 404, 'Agencia no encontrada.');
  const input = req.body?.documentModules;
  if (!input || typeof input !== 'object'
    || !Object.keys(input).length
    || Object.keys(input).some((key) => !['rp', 'rme'].includes(key))
    || Object.values(input).some((value) => !['pending', 'enable', 'disable'].includes(value))) {
    return failure(res, 400, 'Indica rp y/o rme con valor "pending", "enable" o "disable".');
  }
  try {
    const agency = await Agency.findById(req.params.agencyId).select('_id').lean();
    if (!agency) return failure(res, 404, 'Agencia no encontrada.');
    const set = Object.fromEntries(Object.entries(input).map(([key, value]) => [`documentModules.${key}`, value]));
    const assignment = await DocumentAgencyAssignment.findOneAndUpdate(
      { agencyId: agency._id },
      {
        $set: set,
        $push: {
          history: {
            $each: [{
              actor: req.user._id,
              action: 'module_applicability_changed',
              details: { documentModules: input },
            }],
            $slice: -100,
          },
        },
      },
      { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true },
    ).populate('agencyId', 'nombre razonSocial status');
    return res.json({ success: true, data: { assignment } });
  } catch (error) {
    return next(error);
  }
}

async function updateRmeStart(req, res, next) {
  if (!mongoose.isValidObjectId(req.params.agencyId)) return failure(res, 404, 'Agencia no encontrada.');
  const raw = req.body?.startDate;
  const clear = raw === null || raw === '';
  if (!clear) {
    const valid = typeof raw === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw)
      && !Number.isNaN(Date.parse(`${raw}T00:00:00Z`))
      && new Date(`${raw}T00:00:00Z`).toISOString().slice(0, 10) === raw;
    if (!valid) return failure(res, 400, 'La fecha de inicio debe tener formato AAAA-MM-DD.');
  }
  try {
    const agency = await Agency.findById(req.params.agencyId).select('_id').lean();
    if (!agency) return failure(res, 404, 'Agencia no encontrada.');
    const set = clear
      ? { 'rmeStart.date': '', 'rmeStart.source': '', 'rmeStart.updatedAt': new Date() }
      : { 'rmeStart.date': raw, 'rmeStart.source': 'manual', 'rmeStart.updatedAt': new Date() };
    const assignment = await DocumentAgencyAssignment.findOneAndUpdate(
      { agencyId: agency._id },
      {
        $set: set,
        $push: {
          history: {
            $each: [{ actor: req.user._id, action: 'rme_start_date_changed', details: { startDate: clear ? '' : raw } }],
            $slice: -100,
          },
        },
      },
      { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true },
    ).populate('agencyId', 'nombre razonSocial status');
    return res.json({ success: true, data: { assignment } });
  } catch (error) {
    return next(error);
  }
}

module.exports = {
  updateRmeStart,
  createDiscovery,
  createSearchRun,
  downloadProbeReport,
  getAgencyDocumentPdfPreview,
  getAgencyDocumentWorkbookPreview,
  saveAgencyDocumentWorkbook,
  downloadSearchPreviewReport,
  downloadSearchReport,
  getAssignment,
  getAgencyExplorerWorkspace,
  getConfiguration,
  getJob,
  getSearchRun,
  listAssignments,
  updateApplicability,
  updateConfiguration,
  updateFolders,
};
