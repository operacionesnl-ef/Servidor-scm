'use strict';

const DriveWatchChannel = require('../models/DriveWatchChannel');
const DriveWatchState = require('../models/DriveWatchState');
const AutomaticRefreshJob = require('../models/AutomaticRefreshJob');
const DriveFileSyncEvent = require('../models/DriveFileSyncEvent');
const Agency = require('../models/Agency');
const { getGoogleDriveOAuthConfig } = require('../config/googleDrive');
const {
  ACCOUNT_KEY,
  getWatchState,
  validateChannelToken,
} = require('../services/driveSyncService');
const { kickDriveSyncWorker } = require('../services/automaticRefreshWorker');
const { logEvent } = require('../utils/consoleLogger');

const VALID_RESOURCE_STATES = new Set(['sync', 'add', 'remove', 'update', 'trash', 'untrash']);

function getHeader(req, name) {
  if (typeof req.get === 'function') return req.get(name) || '';
  const key = name.toLowerCase();
  return req.headers?.[key] || '';
}

async function handleDriveWatchNotification(req, res, next) {
  try {
    const channelId = getHeader(req, 'X-Goog-Channel-ID');
    const resourceId = getHeader(req, 'X-Goog-Resource-ID');
    const channelToken = getHeader(req, 'X-Goog-Channel-Token');
    const resourceState = getHeader(req, 'X-Goog-Resource-State');
    const messageNumber = getHeader(req, 'X-Goog-Message-Number');
    if (
      !channelId
      || !resourceId
      || !channelToken
      || !VALID_RESOURCE_STATES.has(resourceState)
      || !/^\d+$/.test(messageNumber)
    ) {
      return res.status(400).end();
    }

    const channel = await DriveWatchChannel.findOne({
      channelId,
      status: { $in: ['provisioning', 'active', 'retiring'] },
    }).select('+tokenHash');
    if (
      !validateChannelToken(channel, channelToken)
      || (channel.resourceId && channel.resourceId !== resourceId)
      || (channel.expiration && channel.expiration <= new Date())
    ) {
      return res.status(404).end();
    }

    if (!channel.resourceId) {
      await DriveWatchChannel.updateOne(
        { channelId, status: 'provisioning', resourceId: '' },
        { $set: { resourceId } },
      );
    }
    await DriveWatchState.updateOne(
      { _id: ACCOUNT_KEY },
      {
        $set: { pendingChanges: true, lastNotificationAt: new Date() },
        $inc: { notificationCount: 1 },
      },
    );
    return res.status(204).end();
  } catch (error) {
    return next(error);
  }
}

async function initializeDriveWatch(req, res, next) {
  try {
    await DriveWatchState.updateOne(
      { _id: ACCOUNT_KEY },
      {
        $set: {
          initialSyncComplete: false,
          fullResyncRequired: true,
          bootstrapAttemptAt: null,
          bootstrapErrors: [],
        },
        $setOnInsert: { pageToken: '', status: 'uninitialized' },
      },
      { upsert: true, setDefaultsOnInsert: true },
    );
    kickDriveSyncWorker().catch((error) => {
      logEvent('drive_sync_manual_kick_failed', { message: error.message });
    });
    const state = await getWatchState();
    return res.status(202).json({
      status: state.status,
      initialSyncComplete: state.initialSyncComplete,
      message: 'Se solicitó la inicialización de la sincronización de Drive.',
    });
  } catch (error) {
    return next(error);
  }
}

async function renewDriveWatch(req, res, next) {
  try {
    await DriveWatchState.updateOne(
      { _id: ACCOUNT_KEY },
      {
        $set: { renewRequested: true },
        $setOnInsert: { status: 'uninitialized', pageToken: '' },
      },
      { upsert: true, setDefaultsOnInsert: true },
    );
    kickDriveSyncWorker().catch((error) => {
      logEvent('drive_watch_renewal_request_failed', { message: error.message });
    });
    return res.status(202).json({
      accepted: true,
      message: 'Se solicitó la renovación del canal Watch.',
    });
  } catch (error) {
    return next(error);
  }
}

async function requestDriveSync(req, res, next) {
  try {
    kickDriveSyncWorker().catch((error) => {
      logEvent('drive_sync_manual_kick_failed', { message: error.message });
    });
    return res.status(202).json({ accepted: true });
  } catch (error) {
    return next(error);
  }
}

async function getDriveSyncStatus(req, res, next) {
  try {
    const config = getGoogleDriveOAuthConfig();
    const missingConfiguration = [];
    if (!config.clientId) missingConfiguration.push('GOOGLE_OAUTH_CLIENT_ID');
    if (!config.clientSecret) missingConfiguration.push('GOOGLE_OAUTH_CLIENT_SECRET');
    if (!config.redirectUri) missingConfiguration.push('GOOGLE_OAUTH_REDIRECT_URI');
    if (!config.refreshToken) missingConfiguration.push('GOOGLE_OAUTH_REFRESH_TOKEN');
    if (!config.watchWebhookUrl) missingConfiguration.push('DRIVE_WATCH_WEBHOOK_URL');
    const [state, channels, queued, processing, errors, jobs, recentJobs] = await Promise.all([
      getWatchState(),
      DriveWatchChannel.find({
        status: { $in: ['provisioning', 'active', 'retiring'] },
      }).select('channelId resourceId expiration status createdAt').sort({ createdAt: -1 }).lean(),
      AutomaticRefreshJob.countDocuments({ status: 'queued' }),
      AutomaticRefreshJob.countDocuments({ status: 'processing' }),
      AutomaticRefreshJob.countDocuments({ status: 'error' }),
      AutomaticRefreshJob.find({
        status: { $in: ['queued', 'processing', 'error'] },
      }).sort({ scheduledAt: 1, createdAt: 1 }).limit(50)
        .populate('agencyId', 'nombre')
        .lean(),
      AutomaticRefreshJob.find({
        status: 'completed',
      }).sort({ completedAt: -1 }).limit(10)
        .populate('agencyId', 'nombre')
        .lean(),
    ]);
    return res.json({
      configured: missingConfiguration.length === 0,
      missingConfiguration,
      hasServerRefreshToken: Boolean(config.refreshToken),
      hasWebhookUrl: Boolean(config.watchWebhookUrl),
      workerEnabled: missingConfiguration.length === 0,
      state: {
        status: state.status,
        initialSyncComplete: state.initialSyncComplete,
        pendingChanges: state.pendingChanges,
        lastNotificationAt: state.lastNotificationAt,
        lastProcessedAt: state.lastProcessedAt,
        lastError: state.lastError,
        bootstrapAttemptAt: state.bootstrapAttemptAt,
        bootstrapErrors: state.bootstrapErrors || [],
      },
      channels,
      jobs: { queued, processing, error: errors },
      activeJobs: jobs.map((job) => ({
        id: String(job._id),
        agencyId: job.agencyId?._id ? String(job.agencyId._id) : String(job.agencyId || ''),
        agencyName: job.agencyId?.nombre || 'Agencia no disponible',
        year: job.year,
        month: job.month,
        source: job.source,
        status: job.status,
        attempts: job.attempts,
        scheduledAt: job.scheduledAt,
        startedAt: job.startedAt,
        lastError: job.lastError,
      })),
      recentJobs: recentJobs.map((job) => ({
        id: String(job._id),
        agencyName: job.agencyId?.nombre || 'Agencia no disponible',
        year: job.year,
        month: job.month,
        source: job.source,
        status: job.status,
        attempts: job.attempts,
        completedAt: job.completedAt,
      })),
    });
  } catch (error) {
    return next(error);
  }
}

async function getAutomaticRefreshStatus(req, res, next) {
  try {
    const jobs = await AutomaticRefreshJob.find({
      status: { $in: ['queued', 'processing', 'error'] },
    }).sort({ scheduledAt: 1, createdAt: 1 }).limit(100).lean();
    return res.json(jobs);
  } catch (error) {
    return next(error);
  }
}

async function getDriveSyncEvents(req, res, next) {
  const limit = req.query.limit === undefined ? 30 : Number(req.query.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    return res.status(400).json({ message: 'El límite debe ser un entero entre 1 y 100.' });
  }
  try {
    const events = await DriveFileSyncEvent.find({})
      .sort({ detectedAt: -1, _id: -1 })
      .limit(limit)
      .lean();
    const agencyIds = [...new Set(events.flatMap((event) => (
      [event.agencyId, event.previousAgencyId].filter(Boolean).map(String)
    )))];
    const agencies = agencyIds.length
      ? await Agency.find({ _id: { $in: agencyIds } }).select('_id nombre').lean()
      : [];
    const agencyNames = new Map(agencies.map((agency) => [String(agency._id), agency.nombre]));
    return res.json({
      events: events.map((event) => ({
        id: String(event._id),
        fileId: event.fileId,
        eventType: event.eventType,
        agencyName: agencyNames.get(String(event.agencyId || '')) || '',
        previousAgencyName: agencyNames.get(String(event.previousAgencyId || '')) || '',
        year: event.periodYear,
        month: event.periodMonth,
        previousYear: event.previousPeriodYear,
        previousMonth: event.previousPeriodMonth,
        detectedAt: event.detectedAt,
        processedAt: event.processedAt,
        result: event.result,
        error: event.error,
      })),
    });
  } catch (error) {
    return next(error);
  }
}

module.exports = {
  getAutomaticRefreshStatus,
  getDriveSyncEvents,
  getDriveSyncStatus,
  handleDriveWatchNotification,
  initializeDriveWatch,
  requestDriveSync,
  renewDriveWatch,
};
