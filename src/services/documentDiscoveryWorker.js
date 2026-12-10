'use strict';

const Agency = require('../models/Agency');
const DocumentAgencyAssignment = require('../models/DocumentAgencyAssignment');
const DocumentDiscoveryJob = require('../models/DocumentDiscoveryJob');
const DocumentLocatorConfig = require('../models/DocumentLocatorConfig');
const { createGoogleDriveClient } = require('../config/googleDrive');
const { logEvent } = require('../utils/consoleLogger');
const { logServerEvent } = require('../utils/serverLogger');
const { buildAgencyFolderMatches, scanDriveRoot } = require('./documentLocatorService');

const ROOT_TYPES = ['excelBitacoras', 'pdfSoporte'];
let workerPromise = null;
let pollTimer = null;

function getAssignmentStatus(match) {
  const statuses = [match.excelBitacorasStatus, match.pdfSoporteStatus];
  if (statuses.includes('ambiguous')) return 'ambiguous';
  if (statuses.every((status) => status === 'matched')) return 'needs_review';
  if (statuses.every((status) => status === 'missing')) return 'missing';
  return 'needs_review';
}

async function scanFoldersForDiscovery(job, drive) {
  const foldersByRoot = { excelBitacoras: [], pdfSoporte: [] };
  for (const rootType of ROOT_TYPES) {
    job.progress.currentRoot = rootType;
    await job.save();
    const rootScannedBefore = job.progress.scannedItems;
    const errorsBefore = job.progress.errors;
    const foldersBefore = job.summary.folders;
    const filesBefore = job.summary.files;
    const counts = await scanDriveRoot(drive, {
      rootType,
      rootFolderId: job.roots[rootType],
      onEntry: async (entry) => {
        if (entry.itemType === 'folder') foldersByRoot[rootType].push(entry);
      },
      onProgress: async (progress) => {
        job.progress.scannedItems = rootScannedBefore + progress.scannedItems;
        job.progress.errors = errorsBefore + progress.errors;
        job.progress.truncated ||= progress.truncated;
        job.summary.folders = foldersBefore + progress.folders;
        job.summary.files = filesBefore + progress.files;
        await job.save();
      },
    });
    job.progress.scannedItems = rootScannedBefore + counts.scannedItems;
    job.progress.errors = errorsBefore + counts.errors;
    job.progress.truncated ||= counts.truncated;
    job.summary.folders = foldersBefore + counts.folders;
    job.summary.files = filesBefore + counts.files;
    if (counts.errors || counts.truncated) {
      await job.save();
      throw new Error(`El recorrido de ${rootType} tuvo incidencias; no se guardaron asignaciones.`);
    }
    await job.save();
  }
  return foldersByRoot;
}

async function processDiscovery(job) {
  const config = await DocumentLocatorConfig.findOne({ key: 'rp_rme' }).lean();
  const configuredRoots = Object.fromEntries(ROOT_TYPES.map((rootType) => [
    rootType,
    config?.roots?.[rootType]?.folderId || '',
  ]));
  if (ROOT_TYPES.some((rootType) => configuredRoots[rootType] !== job.roots[rootType])) {
    throw new Error('Las raíces cambiaron después de descargar el reporte; ejecuta un sondeo nuevo.');
  }

  const drive = createGoogleDriveClient();
  const foldersByRoot = await scanFoldersForDiscovery(job, drive);
  job.progress.currentRoot = '';
  await job.save();
  const agencies = await Agency.find({}).select('nombre razonSocial').lean();
  const matches = buildAgencyFolderMatches(agencies, foldersByRoot);
  const existing = await DocumentAgencyAssignment.find({
    agencyId: { $in: agencies.map((agency) => agency._id) },
  }).lean();
  const existingByAgency = new Map(existing.map((record) => [String(record.agencyId), record]));
  const folderIdsByRoot = Object.fromEntries(ROOT_TYPES.map((rootType) => [
    rootType,
    new Set(foldersByRoot[rootType].map((folder) => folder.driveId)),
  ]));
  const now = new Date();

  for (const match of matches) {
    const agencyId = String(match.agency._id);
    const previous = existingByAgency.get(agencyId);
    const effectiveMatch = { ...match };
    const currentManualFolders = {};
    const invalidatedManualFolders = [];
    for (const rootType of ROOT_TYPES) {
      const previousFolder = previous?.folders?.[rootType];
      currentManualFolders[rootType] = previousFolder?.source === 'manual'
        && Boolean(previousFolder.folderId)
        && folderIdsByRoot[rootType].has(previousFolder.folderId);
      if (currentManualFolders[rootType]) {
        effectiveMatch[`${rootType}Status`] = 'matched';
      } else if (previousFolder?.source === 'manual' && previousFolder.folderId) {
        invalidatedManualFolders.push({ rootType, folderId: previousFolder.folderId });
      }
    }

    const status = getAssignmentStatus(effectiveMatch);
    const set = {
      'discovery.status': status,
      'discovery.lastCheckedAt': now,
      'discovery.lastJobId': job._id,
      'discovery.notes': [
        'La coincidencia de carpetas usa nombre exacto normalizado (nombre o razón social).',
        'Los patrones de archivos RP aún requieren validación con el reporte .txt.',
      ],
    };
    const excelCandidate = match.excelBitacorasStatus === 'matched' ? match.excelBitacoras[0] : null;
    const pdfCandidate = match.pdfSoporteStatus === 'matched' ? match.pdfSoporte[0] : null;

    if (excelCandidate && !currentManualFolders.excelBitacoras) {
      set['folders.excelBitacoras'] = {
        folderId: excelCandidate.driveId,
        folderName: excelCandidate.name,
        path: excelCandidate.path,
        source: 'discovery',
        assignedBy: job.owner,
        assignedAt: now,
      };
    } else if (invalidatedManualFolders.some(({ rootType }) => rootType === 'excelBitacoras')) {
      set['folders.excelBitacoras'] = {
        folderId: '',
        folderName: '',
        path: '',
        source: 'discovery',
        assignedBy: job.owner,
        assignedAt: now,
      };
    }
    if (pdfCandidate && !currentManualFolders.pdfSoporte) {
      set['folders.pdfSoporte'] = {
        folderId: pdfCandidate.driveId,
        folderName: pdfCandidate.name,
        path: pdfCandidate.path,
        source: 'discovery',
        assignedBy: job.owner,
        assignedAt: now,
      };
    } else if (invalidatedManualFolders.some(({ rootType }) => rootType === 'pdfSoporte')) {
      set['folders.pdfSoporte'] = {
        folderId: '',
        folderName: '',
        path: '',
        source: 'discovery',
        assignedBy: job.owner,
        assignedAt: now,
      };
    }
    if (invalidatedManualFolders.length) {
      set['discovery.notes'].push('Una carpeta asignada manualmente ya no pertenece a la raíz actual y requiere revisión.');
    }

    await DocumentAgencyAssignment.findOneAndUpdate(
      { agencyId: match.agency._id },
      {
        $set: set,
        $push: {
          history: {
            $each: [{
              actor: job.owner,
              action: 'discovery_scan',
              at: now,
              details: {
                jobId: String(job._id),
                excelCandidates: match.excelBitacoras.map((folder) => folder.driveId),
                pdfCandidates: match.pdfSoporte.map((folder) => folder.driveId),
                invalidatedManualFolders,
                status,
              },
            }],
            $slice: -100,
          },
        },
      },
      { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true },
    );

    if (match.excelBitacorasStatus === 'matched' || match.pdfSoporteStatus === 'matched') {
      job.summary.agenciesMatched += 1;
    }
    if (status === 'ambiguous') job.summary.agenciesAmbiguous += 1;
    if (status === 'missing') job.summary.agenciesMissing += 1;
    job.summary.assignmentsUpdated += 1;
    job.progress.assignmentsProcessed = job.summary.assignmentsUpdated;
    if (job.summary.assignmentsUpdated % 25 === 0) await job.save();
  }

  job.status = job.summary.agenciesAmbiguous || job.summary.agenciesMissing
    ? 'completed_with_issues'
    : 'completed';
  job.completedAt = new Date();
  job.progress.currentRoot = '';
  await job.save();
  await DocumentLocatorConfig.updateOne(
    { key: 'rp_rme' },
    { $set: { lastDiscoveryAt: job.completedAt } },
  );
}

async function processQueuedJobs() {
  if (workerPromise) return workerPromise;
  workerPromise = (async () => {
    while (true) {
      const job = await DocumentDiscoveryJob.findOneAndUpdate(
        { type: 'discovery', status: 'queued' },
        { $set: { status: 'processing', startedAt: new Date() } },
        { sort: { createdAt: 1 }, new: true },
      );
      if (!job) break;
      try {
        await processDiscovery(job);
        await logServerEvent('document_discovery_job_finished', {
          userId: job.owner,
          jobId: job._id,
          jobType: job.type,
          status: job.status,
          summary: job.summary,
        });
      } catch (error) {
        job.status = 'failed';
        job.error = error.message || 'No se pudo completar el proceso documental.';
        job.completedAt = new Date();
        await job.save();
        logEvent('document_discovery_job_failed', {
          jobId: String(job._id),
          type: job.type,
          message: job.error,
        });
      }
    }
  })().finally(() => { workerPromise = null; });
  return workerPromise;
}

function kickDocumentDiscoveryWorker() {
  processQueuedJobs().catch((error) => {
    logEvent('document_discovery_worker_failed', { message: error.message });
  });
}

async function startDocumentDiscoveryWorker() {
  await DocumentDiscoveryJob.updateMany(
    { type: 'discovery', status: 'processing' },
    { $set: { status: 'queued' } },
  );
  kickDocumentDiscoveryWorker();
  if (!pollTimer) {
    pollTimer = setInterval(kickDocumentDiscoveryWorker, 1500);
    pollTimer.unref?.();
  }
}

module.exports = {
  kickDocumentDiscoveryWorker,
  startDocumentDiscoveryWorker,
};
