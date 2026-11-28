'use strict';

const crypto = require('node:crypto');
const { Readable } = require('node:stream');
const { createGoogleDriveClient, getGoogleDriveOAuthConfig } = require('../../../config/googleDrive');
const {
  findDriveFileByAppProperties,
  findOrCreateFolder,
  getDriveFileMetadata,
  uploadDriveFile,
} = require('../../../services/googleDriveService');
const { getResourceMetrics } = require('../../../services/resourceMonitor');
const Dc3Job = require('../../../models/Dc3Job');
const Dc3WorkerState = require('../../../models/Dc3WorkerState');
const RegistroFormulario = require('../../../models/RegistroFormulario');
const { logConsoleEvent } = require('../../../utils/serverLogger');
const { generarConstancia, nombreArchivo } = require('./generardc3');
const {
  persistVersion,
  queuePendingAutomaticRegistrations,
  validateDc3Snapshot,
} = require('./dc3Service');

const POLL_INTERVAL_MS = 60_000;
const BETWEEN_JOB_PAUSE_MS = 1_000;
const GLOBAL_LEASE_MS = 60_000;
const JOB_LEASE_MS = 120_000;
const HEARTBEAT_INTERVAL_MS = 15_000;
const MAX_ATTEMPTS = 3;
const workerId = `${process.pid}:${crypto.randomUUID()}`;
const templatePath = require('node:path').join(__dirname, '../templates/DC3_Plantilla.pdf');

let workerStarted = false;
let cyclePromise = null;
let rerunRequested = false;
let pollTimer = null;
const workerState = {
  status: 'stopped',
  currentJobId: null,
  lastHeartbeatAt: null,
  lastJobAt: null,
  lastError: '',
};

function normalizeFolderSegment(value) {
  const normalized = String(value || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[\\/:*?"<>|]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return normalized || 'SIN_DATO';
}

function getNameWithCollisionFallback(baseName, registrationId, collision) {
  if (!collision) return baseName;
  return baseName.replace(/\.pdf$/i, `_${String(registrationId).slice(-6)}.pdf`);
}

function getDc3FolderSegments(job) {
  return [
    'DC3',
    job.folder.year,
    job.folder.month,
    job.folder.course,
    job.folder.state,
    job.folder.brand,
    job.folder.city,
  ].map(normalizeFolderSegment);
}

async function ensureDc3Folder(drive, job) {
  const { rootFolderId } = getGoogleDriveOAuthConfig();
  if (!rootFolderId) throw new Error('Falta configurar la carpeta raíz de Google Drive.');
  let parentId = rootFolderId;
  for (const segment of getDc3FolderSegments(job)) {
    const folder = await findOrCreateFolder(drive, parentId, segment);
    parentId = folder.id;
  }
  return parentId;
}

async function findNameCollision(drive, folderId, fileName, job) {
  const escapedName = String(fileName).replace(/\\/g, '\\\\').replace(/'/g, "\\'");
  const { data } = await drive.files.list({
    q: `'${folderId}' in parents and name = '${escapedName}' and mimeType = 'application/pdf' and trashed = false`,
    spaces: 'drive',
    pageSize: 10,
    fields: 'files(id,name,appProperties)',
    supportsAllDrives: true,
    includeItemsFromAllDrives: true,
  });
  return (data.files || []).some((file) => {
    const ownerKey = job.source === 'excel' ? 'efcoreDc3JobId' : 'dc3RegistrationId';
    const ownerId = job.source === 'excel' ? job._id : job.registroId;
    return file.appProperties?.[ownerKey] !== String(ownerId);
  });
}

async function uploadOrRecoverPdf(drive, job, folderId, pdfBytes) {
  const appProperties = {
    efcoreDc3JobId: String(job._id),
    dc3Source: job.source || 'registration',
    dc3Version: String(job.version),
  };
  if (job.registroId) appProperties.dc3RegistrationId = String(job.registroId);
  const existing = await findDriveFileByAppProperties(drive, folderId, appProperties);
  if (existing) {
    const metadata = await getDriveFileMetadata(drive, existing.id);
    const { data } = await drive.files.get({
      fileId: existing.id,
      fields: 'id,name,webViewLink',
      supportsAllDrives: true,
    });
    return {
      driveFileId: metadata.id,
      name: metadata.name,
      driveUrl: data.webViewLink || '',
    };
  }

  const baseName = nombreArchivo(job.snapshot.NOMBRE);
  const collisionId = job.source === 'excel' ? job._id : job.registroId;
  const collision = await findNameCollision(drive, folderId, baseName, job);
  const fileName = getNameWithCollisionFallback(baseName, collisionId, collision);
  const uploaded = await uploadDriveFile(drive, {
    folderId,
    fileName: job.version > 1 ? fileName.replace(/\.pdf$/i, `_V${job.version}.pdf`) : fileName,
    mimeType: 'application/pdf',
    body: Readable.from([Buffer.from(pdfBytes)]),
    appProperties,
  });
  const { data } = await drive.files.get({
    fileId: uploaded.id,
    fields: 'id,name,webViewLink',
    supportsAllDrives: true,
  });
  return {
    driveFileId: uploaded.id,
    name: uploaded.name,
    driveUrl: data.webViewLink || '',
  };
}

async function updateJob(job, values) {
  const updated = await Dc3Job.findOneAndUpdate(
    { _id: job._id, 'lock.owner': workerId },
    {
      $set: {
        ...values,
        'lock.expiresAt': new Date(Date.now() + JOB_LEASE_MS),
      },
    },
    { new: true, runValidators: true },
  );
  if (!updated) throw new Error('El trabajo perdió su bloqueo y ya no puede modificarse.');
  await persistVersion(updated);
  return updated;
}

function updateLocalWorkerState(values) {
  const metrics = getResourceMetrics();
  Object.assign(workerState, values, {
    resourceMetrics: metrics,
    lastHeartbeatAt: new Date(),
  });
}

async function updateWorkerState(values) {
  updateLocalWorkerState(values);
  return Dc3WorkerState.updateOne(
    { _id: 'dc3-global', owner: workerId },
    {
      $set: {
        ...values,
        resourceMetrics: workerState.resourceMetrics,
        lastHeartbeatAt: workerState.lastHeartbeatAt,
        leaseExpiresAt: new Date(Date.now() + GLOBAL_LEASE_MS),
      },
    },
  );
}

async function renewWorkerLease() {
  const now = new Date();
  workerState.lastHeartbeatAt = now;
  return Dc3WorkerState.updateOne(
    { _id: 'dc3-global', owner: workerId },
    { $set: { lastHeartbeatAt: now, leaseExpiresAt: new Date(now.getTime() + GLOBAL_LEASE_MS) } },
  );
}

async function claimGlobalLease() {
  let state = await Dc3WorkerState.findById('dc3-global').lean();
  if (!state) {
    try {
      await Dc3WorkerState.create({ _id: 'dc3-global', owner: '', status: 'starting' });
    } catch (error) {
      if (error?.code !== 11000) throw error;
    }
    state = await Dc3WorkerState.findById('dc3-global').lean();
  }
  if (!state) throw new Error('No se pudo inicializar el estado del Worker DC3.');
  const now = new Date();
  const result = await Dc3WorkerState.findOneAndUpdate(
    {
      _id: 'dc3-global',
      $or: [
        { owner: '' },
        { owner: workerId },
        { leaseExpiresAt: { $lte: now } },
      ],
    },
    {
      $set: {
        owner: workerId,
        status: 'starting',
        currentJobId: null,
        lastHeartbeatAt: now,
        leaseExpiresAt: new Date(now.getTime() + GLOBAL_LEASE_MS),
        lastError: '',
      },
    },
    { new: true },
  );
  if (result) updateLocalWorkerState({ status: 'starting', currentJobId: null, lastError: '' });
  return Boolean(result);
}

async function releaseGlobalLease(status = 'idle', errorMessage = '') {
  const values = {
    status,
    currentJobId: null,
    lastError: String(errorMessage).slice(0, 500),
  };
  updateLocalWorkerState(values);
  await Dc3WorkerState.updateOne(
    { _id: 'dc3-global', owner: workerId },
    {
      $set: {
        owner: '',
        leaseExpiresAt: null,
        ...values,
        lastHeartbeatAt: workerState.lastHeartbeatAt,
        resourceMetrics: workerState.resourceMetrics,
      },
    },
  );
}

function claimableJobFilter(now) {
  return {
    attempts: { $lt: MAX_ATTEMPTS },
    $or: [
      { status: 'pending' },
      { status: 'retry', nextAttemptAt: { $lte: now } },
      { status: { $in: ['processing', 'uploading'] }, 'lock.expiresAt': { $lte: now } },
    ],
  };
}

async function claimNextJob() {
  const now = new Date();
  return Dc3Job.findOneAndUpdate(
    claimableJobFilter(now),
    {
      $set: {
        status: 'processing',
        startedAt: now,
        error: '',
        'lock.owner': workerId,
        'lock.expiresAt': new Date(now.getTime() + JOB_LEASE_MS),
      },
      $inc: { attempts: 1 },
    },
    { sort: { priority: -1, createdAt: 1 }, new: true },
  );
}

async function markExhaustedJobs() {
  const now = new Date();
  const jobs = await Dc3Job.find({
    attempts: { $gte: MAX_ATTEMPTS },
    $or: [
      { status: 'retry', nextAttemptAt: { $lte: now } },
      { status: { $in: ['processing', 'uploading'] }, 'lock.expiresAt': { $lte: now } },
    ],
  }).limit(25);
  for (const job of jobs) {
    const failed = await Dc3Job.findOneAndUpdate(
      { _id: job._id, attempts: { $gte: MAX_ATTEMPTS } },
      {
        $set: {
          status: 'failed',
          error: 'Se agotaron los intentos después de una interrupción del Worker.',
          completedAt: new Date(),
          'lock.owner': '',
          'lock.expiresAt': null,
        },
      },
      { new: true },
    );
    if (failed) await persistVersion(failed);
  }
}

async function isExcelCancellationRequested(job) {
  if (job.source !== 'excel') return false;
  const current = await Dc3Job.findById(job._id).select('cancelRequestedAt').lean();
  return Boolean(current?.cancelRequestedAt);
}

async function cancelClaimedJob(job) {
  await updateJob(job, {
    status: 'cancelled',
    error: 'Cancelado por solicitud del administrador.',
    nextAttemptAt: null,
    completedAt: new Date(),
  });
  await Dc3Job.updateOne(
    { _id: job._id, 'lock.owner': workerId },
    { $set: { 'lock.owner': '', 'lock.expiresAt': null } },
  );
}

async function processJob(job) {
  const heartbeat = setInterval(() => {
    updateLocalWorkerState({ status: 'processing', currentJobId: job._id });
    Promise.all([
      Dc3Job.updateOne(
        { _id: job._id, 'lock.owner': workerId },
        { $set: { 'lock.expiresAt': new Date(Date.now() + JOB_LEASE_MS) } },
      ),
      renewWorkerLease(),
    ]).catch((error) => {
      logConsoleEvent('dc3_worker_heartbeat_failed', {
        jobId: String(job._id),
        message: String(error?.message || 'No se pudo renovar el bloqueo DC3.').slice(0, 300),
      });
    });
  }, HEARTBEAT_INTERVAL_MS);
  heartbeat.unref?.();

  try {
    if (await isExcelCancellationRequested(job)) {
      await cancelClaimedJob(job);
      return;
    }
    const validationErrors = validateDc3Snapshot(job.snapshot);
    if (Object.keys(validationErrors).length) {
      throw Object.assign(new Error(Object.values(validationErrors).join(' ')), { permanent: true });
    }
    if (job.source !== 'excel') {
      const registro = await RegistroFormulario.findById(job.registroId).select('estado').lean();
      if (!registro || registro.estado !== 'valido') {
        throw Object.assign(new Error('El registro ya no está disponible para generar un DC3.'), { permanent: true });
      }
    }
    const fs = require('node:fs/promises');
    const templateBytes = await fs.readFile(templatePath);
    const pdfBytes = await generarConstancia(job.snapshot, templateBytes);
    if (await isExcelCancellationRequested(job)) {
      await cancelClaimedJob(job);
      return;
    }
    const drive = createGoogleDriveClient();
    const folderId = await ensureDc3Folder(drive, job);
    await updateJob(job, {
      status: 'uploading',
      'folder.driveFolderId': folderId,
    });
    if (await isExcelCancellationRequested(job)) {
      await cancelClaimedJob(job);
      return;
    }
    const file = await uploadOrRecoverPdf(drive, job, folderId, pdfBytes);
    const completed = await updateJob(job, {
      status: 'completed',
      file,
      error: '',
      nextAttemptAt: null,
      completedAt: new Date(),
    });
    await persistVersion(completed);
    await Dc3Job.updateOne(
      { _id: job._id, 'lock.owner': workerId },
      { $set: { 'lock.owner': '', 'lock.expiresAt': null } },
    );
    workerState.lastJobAt = completed.completedAt;
    await Dc3WorkerState.updateOne(
      { _id: 'dc3-global', owner: workerId },
      { $set: { lastJobAt: completed.completedAt } },
    );
  } catch (error) {
    const retry = !error.permanent && job.attempts < MAX_ATTEMPTS;
    const delayMs = 30_000 * (2 ** Math.max(0, job.attempts - 1));
    const updated = await Dc3Job.findOneAndUpdate(
      { _id: job._id, 'lock.owner': workerId },
      {
        $set: {
          status: retry ? 'retry' : 'failed',
          error: String(error?.message || 'Error al generar la constancia DC3.').slice(0, 1000),
          nextAttemptAt: retry ? new Date(Date.now() + delayMs) : null,
          completedAt: retry ? null : new Date(),
          'lock.owner': '',
          'lock.expiresAt': null,
        },
      },
      { new: true },
    );
    if (updated) await persistVersion(updated);
    logConsoleEvent('dc3_job_failed', {
      jobId: String(job._id),
      status: retry ? 'retry' : 'failed',
      attempts: job.attempts,
      message: String(error?.message || 'Error al generar la constancia DC3.').slice(0, 500),
    });
  } finally {
    clearInterval(heartbeat);
  }
}

async function runWorkerCycle() {
  if (cyclePromise) {
    rerunRequested = true;
    return cyclePromise;
  }
  cyclePromise = (async () => {
    let leaseClaimed = false;
    try {
      await queuePendingAutomaticRegistrations();
      await markExhaustedJobs();
      while (true) {
        const metrics = getResourceMetrics();
        if (metrics.complexJobs.paused) {
          updateLocalWorkerState({ status: 'paused', currentJobId: null, resourceMetrics: metrics });
          return;
        }
        const hasRunnableJob = await Dc3Job.exists(claimableJobFilter(new Date()));
        if (!hasRunnableJob) {
          updateLocalWorkerState({ status: 'idle', currentJobId: null, lastError: '' });
          return;
        }
        if (!(await claimGlobalLease())) return;
        leaseClaimed = true;
        const job = await claimNextJob();
        if (!job) {
          await releaseGlobalLease('idle');
          leaseClaimed = false;
          return;
        }
        await updateWorkerState({ status: 'processing', currentJobId: job._id, lastError: '' });
        await processJob(job);
        await releaseGlobalLease('idle');
        leaseClaimed = false;
        await new Promise((resolve) => setTimeout(resolve, BETWEEN_JOB_PAUSE_MS));
      }
    } catch (error) {
      if (leaseClaimed) {
        await releaseGlobalLease('idle', error?.message || 'Error del Worker DC3.');
      } else {
        updateLocalWorkerState({
          status: 'idle',
          currentJobId: null,
          lastError: String(error?.message || 'Error del Worker DC3.').slice(0, 500),
        });
      }
      logConsoleEvent('dc3_worker_cycle_failed', {
        message: String(error?.message || 'Error del ciclo del Worker DC3.').slice(0, 500),
      });
    }
  })().finally(() => {
    cyclePromise = null;
    if (rerunRequested) {
      rerunRequested = false;
      kickDc3Worker();
    }
  });
  return cyclePromise;
}

function kickDc3Worker() {
  if (!workerStarted) return;
  runWorkerCycle().catch((error) => {
    logConsoleEvent('dc3_worker_cycle_failed', {
      message: String(error?.message || 'Error del Worker DC3.').slice(0, 500),
    });
  });
}

async function startDc3Worker() {
  if (workerStarted) return;
  workerStarted = true;
  updateLocalWorkerState({ status: 'starting', currentJobId: null, lastError: '' });
  await queuePendingAutomaticRegistrations();
  await runWorkerCycle();
  if (!pollTimer) {
    pollTimer = setInterval(() => {
      runWorkerCycle().catch((error) => {
        logConsoleEvent('dc3_worker_cycle_failed', {
          message: String(error?.message || 'Error del ciclo del Worker DC3.').slice(0, 500),
        });
      });
    }, POLL_INTERVAL_MS);
    pollTimer.unref?.();
  }
}

async function getDc3WorkerStatus() {
  const [worker, metrics] = await Promise.all([
    Dc3WorkerState.findById('dc3-global').lean(),
    Promise.resolve(getResourceMetrics()),
  ]);
  const hasActiveLease = Boolean(worker?.owner
    && worker.leaseExpiresAt
    && new Date(worker.leaseExpiresAt).getTime() > Date.now());
  const currentJobId = hasActiveLease ? worker.currentJobId : workerState.currentJobId;
  const currentJob = currentJobId
    ? await Dc3Job.findById(currentJobId)
      .select('source snapshot status priority attempts startedAt batchPosition batchTotal cancelRequestedAt')
      .lean()
    : null;
  let drive = { configured: false, connected: false, error: '' };
  try {
    const { getRootFolderStatus } = require('../../../services/googleDriveService');
    const status = await getRootFolderStatus();
    drive = {
      configured: Boolean(status.configured),
      connected: Boolean(status.accessible),
      folderName: status.folder?.name || '',
      error: status.configured ? '' : status.message,
    };
  } catch (error) {
    drive = {
      configured: true,
      connected: false,
      error: String(error?.message || 'No se pudo verificar Google Drive.').slice(0, 300),
    };
  }
  return {
    worker: {
      active: Boolean(workerStarted || hasActiveLease),
      status: hasActiveLease ? worker.status : workerStarted ? workerState.status : 'stopped',
      currentJob: currentJob ? {
        jobId: String(currentJob._id),
        source: currentJob.source || 'registration',
        participant: currentJob.snapshot?.NOMBRE || '',
        course: currentJob.snapshot?.NOMBRE_CURSO || '',
        status: currentJob.status,
        priority: currentJob.priority || 0,
        attempts: currentJob.attempts || 0,
        startedAt: currentJob.startedAt || null,
        batchPosition: currentJob.batchPosition || null,
        batchTotal: currentJob.batchTotal || null,
        cancelRequested: Boolean(currentJob.cancelRequestedAt),
      } : null,
      lastHeartbeatAt: hasActiveLease
        ? worker.lastHeartbeatAt
        : workerState.lastHeartbeatAt || worker?.lastHeartbeatAt || null,
      lastJobAt: worker?.lastJobAt || workerState.lastJobAt || null,
      lastError: (hasActiveLease ? worker?.lastError : workerState.lastError)
        || worker?.lastError
        || workerState.lastError
        || '',
    },
    resources: metrics,
    drive,
  };
}

module.exports = {
  getDc3FolderSegments,
  getDc3WorkerStatus,
  kickDc3Worker,
  startDc3Worker,
};
