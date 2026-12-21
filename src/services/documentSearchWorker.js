'use strict';

const Agency = require('../models/Agency');
const DocumentAgencyAssignment = require('../models/DocumentAgencyAssignment');
const DocumentFileReview = require('../models/DocumentFileReview');
const DocumentLocatorConfig = require('../models/DocumentLocatorConfig');
const DocumentSearchResult = require('../models/DocumentSearchResult');
const DocumentSearchRun = require('../models/DocumentSearchRun');
const { createGoogleDriveClient } = require('../config/googleDrive');
const { logEvent } = require('../utils/consoleLogger');
const { scanDriveRoot } = require('./documentLocatorService');
const { createSearchReport } = require('./documentSearchEngine');

const ROOT_TYPES = ['excelBitacoras', 'pdfSoporte'];
let workerPromise = null;
let pollTimer = null;

async function scanRoots(run, drive) {
  const entries = [];
  const totals = { folders: 0, files: 0, errors: 0, scannedItems: 0, truncated: false };
  for (const rootType of ROOT_TYPES) {
    run.progress.currentRoot = rootType;
    await run.save();
    logEvent('document_search_root_started', {
      runId: String(run._id),
      rootType,
    });
    const rootOffset = totals.scannedItems;
    const counts = await scanDriveRoot(drive, {
      rootType,
      rootFolderId: run.roots[rootType],
      onEntry: async (entry) => entries.push(entry),
      onProgress: async (progress) => {
        run.progress.scannedItems = rootOffset + progress.scannedItems;
        run.progress.errors = totals.errors + progress.errors;
        run.progress.truncated = totals.truncated || progress.truncated;
        await run.save();
        logEvent('document_search_progress', {
          runId: String(run._id),
          rootType,
          scannedItems: run.progress.scannedItems,
          files: totals.files + progress.files,
          folders: totals.folders + progress.folders,
          errors: run.progress.errors,
          truncated: run.progress.truncated,
        });
      },
    });
    totals.folders += counts.folders;
    totals.files += counts.files;
    totals.errors += counts.errors;
    totals.scannedItems += counts.scannedItems;
    totals.truncated ||= counts.truncated;
    run.progress.scannedItems = totals.scannedItems;
    run.progress.errors = totals.errors;
    run.progress.truncated = totals.truncated;
    await run.save();
  }
  run.progress.currentRoot = '';
  return { entries, totals };
}

function toResultDocument(runId, result) {
  return {
    runId,
    driveId: result.driveId,
    rootType: result.rootType,
    fileType: result.fileType,
    documentModule: result.documentModule || '',
    status: result.status,
    name: result.name,
    path: result.path,
    parentFolderId: result.parentFolderId,
    mimeType: result.mimeType,
    sizeBytes: result.sizeBytes,
    driveModifiedTime: result.driveModifiedTime,
    driveVersion: result.driveVersion,
    webViewLink: result.webViewLink,
    agencyId: result.agencyId,
    agencyName: result.agencyName,
    agencySimilarityPercent: result.agencySimilarityPercent,
    period: result.period,
    year: result.year,
    folio: result.folio,
    date: result.date,
    reasons: result.reasons,
    candidates: result.candidates,
  };
}

async function saveSearchResults(run, results) {
  await DocumentSearchResult.deleteMany({ runId: run._id });
  for (let offset = 0; offset < results.length; offset += 500) {
    const batch = results.slice(offset, offset + 500).map((result) => toResultDocument(run._id, result));
    if (batch.length) await DocumentSearchResult.insertMany(batch, { ordered: false });
  }
}

function groupByAgency(results) {
  const byAgency = new Map();
  for (const result of results) {
    if (result.status !== 'matched' || !result.agencyId) continue;
    const group = byAgency.get(result.agencyId) || [];
    group.push(result);
    byAgency.set(result.agencyId, group);
  }
  return byAgency;
}

function toWorkbook(result) {
  return {
    year: result.year,
    fileId: result.driveId,
    fileName: result.name,
    path: result.path,
    webViewLink: result.webViewLink,
    parentFolderId: result.parentFolderId,
    mimeType: result.mimeType,
    driveModifiedTime: result.driveModifiedTime || null,
    driveVersion: result.driveVersion,
    lastSystemUpdateAt: new Date(),
    status: 'available',
  };
}

function toManifest(result) {
  return {
    fileId: result.driveId,
    fileName: result.name,
    path: result.path,
    webViewLink: result.webViewLink,
    mimeType: result.mimeType,
    sizeBytes: result.sizeBytes,
    folio: result.folio,
    manifestDate: result.date ? new Date(`${result.date}T00:00:00.000Z`) : null,
    driveModifiedTime: result.driveModifiedTime || null,
    status: 'available',
  };
}

async function persistAgencyDocuments(run, results) {
  const groups = groupByAgency(results);
  if (!groups.size) return 0;
  const agencyIds = [...groups.keys()];
  const assignments = await DocumentAgencyAssignment.find({ agencyId: { $in: agencyIds } }).lean();
  const assignmentByAgency = new Map(assignments.map((assignment) => [String(assignment.agencyId), assignment]));
  let updated = 0;
  let errors = 0;

  for (const [agencyId, agencyResults] of groups) {
    try {
      const previous = assignmentByAgency.get(agencyId);
      const annualWorkbooks = [...(previous?.documents?.rp?.annualWorkbooks || [])];
      const manifestsByPeriod = new Map(
        (previous?.documents?.rp?.manifestsByPeriod || []).map((period) => [period.period, {
          period: period.period,
          folderId: period.folderId || '',
          files: [...(period.files || [])],
        }]),
      );
      const workbookByYear = new Map(annualWorkbooks.map((workbook) => [workbook.year, workbook]));
      const rmeWorkbookByYear = new Map(
        (previous?.documents?.rme?.annualWorkbooks || []).map((workbook) => [workbook.year, workbook]),
      );

      for (const result of agencyResults) {
        if (result.fileType === 'excelBitacoras') {
          const target = result.documentModule === 'rme' ? rmeWorkbookByYear : workbookByYear;
          target.set(result.year, toWorkbook(result));
        } else {
          const period = manifestsByPeriod.get(result.period) || {
            period: result.period,
            folderId: result.parentFolderId || '',
            files: [],
          };
          const manifest = toManifest(result);
          const index = period.files.findIndex((file) => file.fileId === result.driveId);
          if (index === -1) period.files.push(manifest);
          else period.files[index] = manifest;
          manifestsByPeriod.set(result.period, period);
        }
      }

      const now = new Date();
      await DocumentAgencyAssignment.findOneAndUpdate(
        { agencyId },
        {
          $set: {
            'documents.rp.annualWorkbooks': [...workbookByYear.values()].sort((a, b) => a.year - b.year),
            'documents.rme.annualWorkbooks': [...rmeWorkbookByYear.values()].sort((a, b) => a.year - b.year),
            'documents.rp.manifestsByPeriod': [...manifestsByPeriod.values()]
              .sort((a, b) => a.period.localeCompare(b.period)),
            'documents.rp.lastEngineRunAt': now,
            'documents.rp.lastEngineRunId': run._id,
          },
          $push: {
            history: {
              $each: [{
                actor: run.owner,
                action: 'document_search_persisted',
                at: now,
                details: {
                  runId: String(run._id),
                  mode: run.mode,
                  files: agencyResults.length,
                },
              }],
              $slice: -100,
            },
          },
        },
        { upsert: true, runValidators: true, setDefaultsOnInsert: true },
      );
      updated += 1;
    } catch (error) {
      errors += 1;
      logEvent('document_search_agency_persist_failed', {
        runId: String(run._id),
        agencyId,
        message: error.message,
      });
    }
  }
  return { updated, errors };
}

async function updateReviewRecords(run, results) {
  let errors = 0;
  for (const result of results) {
    if (!result.fileType || result.status === 'ignored') continue;
    try {
      if (['pending_review', 'duplicate', 'replaced'].includes(result.status)) {
        const status = result.status === 'pending_review' ? 'pending' : result.status;
        await DocumentFileReview.findOneAndUpdate(
          { driveId: result.driveId },
          {
            $set: {
              name: result.name,
              path: result.path,
              type: result.fileType,
              status,
              reason: result.reasons.join(','),
              candidates: result.candidates,
              datosDetectados: {
                agencyId: result.agencyId || null,
                similarityPercent: result.agencySimilarityPercent,
                folio: result.folio || null,
                fecha: result.date,
                periodo: result.period || null,
              },
              ejecucionId: run._id,
              fechaDeteccion: new Date(),
            },
          },
          { upsert: true, runValidators: true },
        );
      } else if (result.status === 'matched') {
        await DocumentFileReview.updateOne(
          { driveId: result.driveId, status: { $in: ['pending', 'duplicate', 'replaced'] } },
          { $set: { status: 'resolved', fechaRevision: new Date(), ejecucionId: run._id } },
        );
      }
    } catch (error) {
      errors += 1;
      logEvent('document_search_review_write_failed', {
        runId: String(run._id),
        driveId: result.driveId,
        message: error.message,
      });
    }
  }
  return errors;
}

async function processRun(run) {
  const config = await DocumentLocatorConfig.findOne({ key: 'rp_rme' }).lean();
  const currentRoots = Object.fromEntries(ROOT_TYPES.map((rootType) => [
    rootType,
    config?.roots?.[rootType]?.folderId || '',
  ]));
  if (ROOT_TYPES.some((rootType) => currentRoots[rootType] !== run.roots[rootType])) {
    throw new Error('Las raíces cambiaron después de iniciar el motor; vuelve a iniciar el proceso.');
  }

  const [agencies, drive] = await Promise.all([
    Agency.find({}).select('nombre razonSocial marca brand ciudad entidadFederativa').lean(),
    Promise.resolve(createGoogleDriveClient()),
  ]);
  logEvent('document_search_started', { runId: String(run._id), mode: run.mode });
  const { entries, totals } = await scanRoots(run, drive);
  logEvent('document_search_retrieval_finished', {
    runId: String(run._id),
    files: totals.files,
    folders: totals.folders,
    scannedItems: totals.scannedItems,
    errors: totals.errors,
    truncated: totals.truncated,
  });
  const report = createSearchReport(entries, agencies);
  run.summary = { ...run.summary.toObject?.(), ...report.summary };
  await saveSearchResults(run, report.results);

  const scanComplete = totals.errors === 0 && !totals.truncated;
  if (run.mode === 'execute' && scanComplete) {
    const persistence = await persistAgencyDocuments(run, report.results);
    run.summary.relationsUpdated = persistence.updated;
    run.summary.relationsErrors = persistence.errors;
    run.summary.reviewErrors = await updateReviewRecords(run, report.results);
    if (persistence.errors || run.summary.reviewErrors) {
      run.error = 'Algunas relaciones o registros de revisión no pudieron guardarse; consulta el CSV y los logs de ejecución.';
    }
  }

  run.progress.errors = totals.errors;
  run.progress.truncated = totals.truncated;
  run.progress.currentRoot = '';
  const hasClassificationIssues = report.summary.pendingReview > 0
    || report.summary.duplicatePdfs > 0
    || report.summary.replacedWorkbooks > 0
    || run.summary.relationsErrors > 0
    || run.summary.reviewErrors > 0;
  run.status = scanComplete && !hasClassificationIssues
    ? 'completed'
    : 'completed_with_issues';
  if (!scanComplete) {
    run.error = 'El recorrido tuvo errores o alcanzó el límite; no se actualizaron las relaciones de agencia.';
  }
  run.completedAt = new Date();
  await run.save();
}

async function processQueuedRuns() {
  if (workerPromise) return workerPromise;
  workerPromise = (async () => {
    while (true) {
      const run = await DocumentSearchRun.findOneAndUpdate(
        { status: 'queued' },
        { $set: { status: 'processing', startedAt: new Date(), error: '' } },
        { sort: { createdAt: 1 }, new: true },
      );
      if (!run) break;
      try {
        await processRun(run);
      } catch (error) {
        run.status = 'failed';
        run.error = error.message || 'No se pudo completar el motor de búsqueda documental.';
        run.completedAt = new Date();
        await run.save();
        logEvent('document_search_run_failed', {
          runId: String(run._id),
          message: run.error,
        });
      }
    }
  })().finally(() => { workerPromise = null; });
  return workerPromise;
}

function kickDocumentSearchWorker() {
  processQueuedRuns().catch((error) => {
    logEvent('document_search_worker_failed', { message: error.message });
  });
}

async function startDocumentSearchWorker() {
  await DocumentSearchRun.updateMany({ status: 'processing' }, { $set: { status: 'queued' } });
  kickDocumentSearchWorker();
  if (!pollTimer) {
    pollTimer = setInterval(kickDocumentSearchWorker, 1500);
    pollTimer.unref?.();
  }
}

module.exports = {
  kickDocumentSearchWorker,
  persistAgencyDocuments,
  startDocumentSearchWorker,
  updateReviewRecords,
};
