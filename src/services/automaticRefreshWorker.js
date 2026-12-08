'use strict';

const crypto = require('node:crypto');
const Agency = require('../models/Agency');
const AgencyRefreshJob = require('../models/AgencyRefreshJob');
const AutomaticRefreshJob = require('../models/AutomaticRefreshJob');
const DriveFileSyncEvent = require('../models/DriveFileSyncEvent');
const DriveFileSyncRegistry = require('../models/DriveFileSyncRegistry');
const DriveWatchState = require('../models/DriveWatchState');
const { createGoogleDriveClient, getGoogleDriveOAuthConfig } = require('../config/googleDrive');
const { refreshAgencyFromDrive } = require('./agencyDriveRefresh');
const {
  ACCOUNT_KEY,
  ensureDriveSyncReady,
  getWatchState,
  isGoogleInvalidGrantError,
  processPendingChanges,
  stopExpiredChannels,
} = require('./driveSyncService');
const { logEvent } = require('../utils/consoleLogger');

const WORKER_POLL_MS = 30 * 1000;
const LEASE_DURATION_MS = 2 * 60 * 1000;
const LEASE_HEARTBEAT_MS = 30 * 1000;
const MAX_ATTEMPTS = 3;
const MAX_JOBS_PER_CYCLE = 10;

let workerPromise = null;
let pollTimer = null;

async function acquireLease() {
  const owner = crypto.randomUUID();
  const now = new Date();
  const state = await DriveWatchState.findOneAndUpdate(
    {
      _id: ACCOUNT_KEY,
      $or: [
        { leaseExpiresAt: { $lte: now } },
        { leaseExpiresAt: null },
        { leaseExpiresAt: { $exists: false } },
      ],
    },
    {
      $set: {
        leaseOwner: owner,
        leaseExpiresAt: new Date(now.getTime() + LEASE_DURATION_MS),
      },
    },
    { new: true },
  );
  return state?.leaseOwner === owner ? owner : '';
}

async function releaseLease(owner) {
  await DriveWatchState.updateOne(
    { _id: ACCOUNT_KEY, leaseOwner: owner },
    { $set: { leaseOwner: '', leaseExpiresAt: null } },
  );
}

async function recoverInterruptedJobs(owner) {
  await AutomaticRefreshJob.updateMany(
    { status: 'processing', leaseOwner: { $ne: owner } },
    {
      $set: {
        status: 'queued',
        leaseOwner: '',
        dirty: true,
        scheduledAt: new Date(),
        lastError: 'Se recuperó el trabajo después de una interrupción del worker.',
      },
    },
  );
}

async function finalizeJob(job, owner, outcome, error) {
  const filter = { _id: job._id, status: 'processing', leaseOwner: owner };
  if (outcome === 'completed') {
    const queuedAgain = await AutomaticRefreshJob.updateOne(
      { ...filter, dirty: true },
      {
        $set: {
          status: 'queued',
          dirty: false,
          leaseOwner: '',
          firstQueuedAt: new Date(),
          scheduledAt: new Date(Date.now() + 30 * 1000),
          completedAt: null,
        },
      },
    );
    if (queuedAgain.matchedCount) return;
    await AutomaticRefreshJob.updateOne(
      { ...filter, dirty: false },
      {
        $set: {
          status: 'completed',
          leaseOwner: '',
          completedAt: new Date(),
          lastError: '',
        },
      },
    );
    return;
  }

  const lastError = String(error?.message || 'Falló la actualización automática.').slice(0, 1000);
  if (job.attempts < MAX_ATTEMPTS) {
    const delayMs = Math.min(60 * 1000 * (2 ** Math.max(0, job.attempts - 1)), 15 * 60 * 1000);
    await AutomaticRefreshJob.updateOne(filter, {
      $set: {
        status: 'queued',
        leaseOwner: '',
        scheduledAt: new Date(Date.now() + delayMs),
        lastError,
      },
    });
    logEvent('drive_automatic_refresh_retry', {
      jobId: String(job._id),
      attempt: job.attempts,
      message: lastError,
    });
    return;
  }
  await AutomaticRefreshJob.updateOne(filter, {
    $set: {
      status: 'error',
      leaseOwner: '',
      completedAt: new Date(),
      lastError,
    },
  });
  logEvent('drive_automatic_refresh_failed', {
    jobId: String(job._id),
    agencyId: String(job.agencyId),
    year: job.year,
    month: job.month,
    message: lastError,
  });
}

async function processRefreshJob(job, drive, owner) {
  const agency = await Agency.findById(job.agencyId);
  if (!agency) throw new Error(`La agencia ${job.agencyId} ya no existe.`);
  if (!agency.archivos?.carpetaPrincipal) {
    throw new Error(`La agencia ${agency.nombre} no tiene carpeta principal de Drive configurada.`);
  }
  const update = await refreshAgencyFromDrive(agency, drive, job.year, job.month);
  await DriveFileSyncRegistry.updateMany(
    {
      agencyId: agency._id,
      periodYear: job.year,
      periodMonth: job.month,
    },
    { $set: { lastProcessedAt: new Date() } },
  );
  await DriveFileSyncEvent.updateMany(
    {
      processedAt: null,
      $or: [
        { agencyId: agency._id, periodYear: job.year, periodMonth: job.month },
        {
          previousAgencyId: agency._id,
          previousPeriodYear: job.year,
          previousPeriodMonth: job.month,
        },
      ],
    },
    { $set: { processedAt: new Date(), result: 'processed' } },
  );
  await finalizeJob(job, owner, 'completed');
  logEvent('drive_automatic_refresh_completed', {
    jobId: String(job._id),
    agencyId: String(agency._id),
    year: job.year,
    month: job.month,
    scannedFiles: update.scannedFiles || 0,
    result: update.status,
  });
}

async function deferIfManualRefreshIsActive(job, owner) {
  const manualJob = await AgencyRefreshJob.exists({
    jobType: 'refresh',
    year: job.year,
    month: job.month,
    agencyIds: String(job.agencyId),
    status: { $in: ['queued', 'processing'] },
  });
  if (!manualJob) return false;
  await AutomaticRefreshJob.updateOne(
    { _id: job._id, status: 'processing', leaseOwner: owner },
    {
      $set: {
        status: 'queued',
        leaseOwner: '',
        startedAt: null,
        scheduledAt: new Date(Date.now() + WORKER_POLL_MS),
      },
      $inc: { attempts: -1 },
    },
  );
  logEvent('drive_automatic_refresh_deferred', {
    jobId: String(job._id),
    agencyId: String(job.agencyId),
    manualJobId: String(manualJob._id || manualJob),
  });
  return true;
}

async function processQueuedRefreshJobs(drive, owner) {
  for (let count = 0; count < MAX_JOBS_PER_CYCLE; count += 1) {
    const job = await AutomaticRefreshJob.findOneAndUpdate(
      { status: 'queued', scheduledAt: { $lte: new Date() } },
      {
        $set: { status: 'processing', startedAt: new Date(), leaseOwner: owner, dirty: false },
        $inc: { attempts: 1 },
      },
      { sort: { scheduledAt: 1, createdAt: 1 }, new: true },
    );
    if (!job) break;
    if (await deferIfManualRefreshIsActive(job, owner)) continue;
    try {
      await processRefreshJob(job, drive, owner);
    } catch (error) {
      await finalizeJob(job, owner, 'error', error);
    }
  }
}

function isAuthorizationError(error) {
  return [401, 403].includes(Number(error?.code || error?.response?.status))
    || isGoogleInvalidGrantError(error);
}

async function setWorkerError(error) {
  const status = isAuthorizationError(error) ? 'reauthorization_required' : 'error';
  const message = isGoogleInvalidGrantError(error)
    ? 'Google rechazó el refresh token (invalid_grant). El token puede estar mal copiado, revocado o pertenecer a otro cliente OAuth. Reautoriza desde el panel, actualiza GOOGLE_OAUTH_REFRESH_TOKEN y reinicia el backend.'
    : String(error.message || 'Drive synchronization failed').slice(0, 1000);
  await DriveWatchState.updateOne(
    { _id: ACCOUNT_KEY },
    { $set: { status, lastError: message } },
  );
  logEvent('drive_sync_worker_failed', {
    status,
    message: message.slice(0, 300),
  });
}

async function runWorkerCycle() {
  const config = getGoogleDriveOAuthConfig();
  if (!config.refreshToken || !config.watchWebhookUrl) return;
  const owner = await acquireLease();
  if (!owner) return;

  let leaseLost = false;
  const heartbeat = setInterval(async () => {
    try {
      const result = await DriveWatchState.updateOne(
        { _id: ACCOUNT_KEY, leaseOwner: owner },
        { $set: { leaseExpiresAt: new Date(Date.now() + LEASE_DURATION_MS) } },
      );
      if (!result.matchedCount) leaseLost = true;
    } catch (error) {
      leaseLost = true;
      logEvent('drive_sync_lease_heartbeat_failed', { message: error.message });
    }
  }, LEASE_HEARTBEAT_MS);
  heartbeat.unref?.();

  try {
    await recoverInterruptedJobs(owner);
    const { state, drive } = await ensureDriveSyncReady();
    if (leaseLost) return;
    const changes = await processPendingChanges(drive);
    if (!leaseLost) await processQueuedRefreshJobs(drive, owner);
    if (!leaseLost) await stopExpiredChannels(drive);
    if (!leaseLost) {
      await DriveWatchState.updateOne(
        { _id: ACCOUNT_KEY, leaseOwner: owner },
        { $set: { status: 'active', lastError: '' } },
      );
    }
    logEvent('drive_sync_cycle_completed', {
      changes: changes.totalChanges,
      resynchronized: changes.resynchronized,
      initialSyncComplete: state.initialSyncComplete,
    });
  } catch (error) {
    await setWorkerError(error);
  } finally {
    clearInterval(heartbeat);
    await releaseLease(owner);
  }
}

function kickDriveSyncWorker() {
  if (workerPromise) return workerPromise;
  workerPromise = runWorkerCycle().finally(() => { workerPromise = null; });
  return workerPromise;
}

async function startDriveSyncWorker() {
  const config = getGoogleDriveOAuthConfig();
  const missing = [];
  if (!config.clientId) missing.push('GOOGLE_OAUTH_CLIENT_ID');
  if (!config.clientSecret) missing.push('GOOGLE_OAUTH_CLIENT_SECRET');
  if (!config.redirectUri) missing.push('GOOGLE_OAUTH_REDIRECT_URI');
  if (!config.refreshToken) missing.push('GOOGLE_OAUTH_REFRESH_TOKEN');
  if (!config.watchWebhookUrl) missing.push('DRIVE_WATCH_WEBHOOK_URL');
  if (missing.length) {
    try {
      await DriveWatchState.updateOne(
        { _id: ACCOUNT_KEY },
        {
          $setOnInsert: { pageToken: '', initialSyncComplete: false },
          $set: { status: 'configuration_required', lastError: `Falta configurar: ${missing.join(', ')}` },
        },
        { upsert: true, setDefaultsOnInsert: true },
      );
    } catch (error) {
      logEvent('drive_sync_configuration_status_failed', { message: error.message });
    }
    logEvent('drive_sync_worker_not_started', { missingConfiguration: missing });
    return;
  }
  try {
    await getWatchState();
    kickDriveSyncWorker().catch((error) => setWorkerError(error));
  } catch (error) {
    logEvent('drive_sync_worker_start_failed', { message: error.message });
  }
  if (!pollTimer) {
    pollTimer = setInterval(() => {
      kickDriveSyncWorker().catch((error) => setWorkerError(error));
    }, WORKER_POLL_MS);
    pollTimer.unref?.();
  }
}

module.exports = {
  isAuthorizationError,
  kickDriveSyncWorker,
  runWorkerCycle,
  startDriveSyncWorker,
};
