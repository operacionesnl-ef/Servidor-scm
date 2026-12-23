'use strict';

const os = require('node:os');
const { once } = require('node:events');
const mongoose = require('mongoose');
const JSZip = require('jszip');
const { EJSON } = mongoose.mongo.BSON;
const { getResourceMetrics } = require('../services/resourceMonitor');
const { getRequestMetricsSnapshot } = require('../services/requestMetrics');
const { describeDatabase } = require('../services/databaseCatalog');
const { getSystemSettings } = require('../services/systemSettings');
const { getActiveResources, getEventLoopStats, getHostInfo, getMongoServerStatus, getProcessCpu } = require('../services/systemTelemetry');
const GenerationJob = require('../formatosGeneradores/models/GenerationJob');
const { getGenerationQueueState } = require('../formatosGeneradores/services/generationQueue');
const { getRmeAutoSchedulerState, updateSettings: updateRmeAutoSettings, runRmeAutoNow } = require('../formatosGeneradores/bitacoras/rmeAutoScheduler');
const Agency = require('../models/Agency');
const AgencyHistory = require('../models/AgencyHistory');
require('../models/AgencyMonthlyFiles');
require('../models/AgencyRefreshJob');
const MailLog = require('../models/Maillog');
const MailJob = require('../models/MailJob');
const AgencyRefreshJob = require('../models/AgencyRefreshJob');
const AutomaticRefreshJob = require('../models/AutomaticRefreshJob');
const DriveWatchChannel = require('../models/DriveWatchChannel');
const DriveFileSyncEvent = require('../models/DriveFileSyncEvent');
const User = require('../models/User');
require('../models/AuthSession');

const SENSITIVE_EXPORT_PATHS = {
  User: ['autenticacion.passwordHash', 'tokenUnico'],
  AuthSession: ['tokenHash'],
  MailJob: ['encryptedGoogleAccessToken'],
  AgencyRefreshJob: ['encryptedGoogleAccessToken'],
  DriveWatchChannel: ['tokenHash'],
  GoogleDriveOAuthState: ['stateHash'],
  Subscription: ['keys'],
};

function getPeriod(query, now = new Date()) {
  const year = query.year === undefined ? now.getUTCFullYear() : Number(query.year);
  const month = query.month === undefined ? now.getUTCMonth() + 1 : Number(query.month);
  if (!Number.isInteger(year) || year < 1900 || year > 2100) {
    return { error: 'year debe ser un año entre 1900 y 2100.' };
  }
  if (!Number.isInteger(month) || month < 1 || month > 12) {
    return { error: 'month debe ser un número entre 1 y 12.' };
  }
  return {
    year,
    month,
    start: new Date(Date.UTC(year, month - 1, 1)),
    end: new Date(Date.UTC(year, month, 1)),
  };
}

async function getDashboard(req, res, next) {
  const period = getPeriod(req.query);
  if (period.error) {
    return res.status(400).json({ success: false, message: period.error });
  }

  try {
    const [agencies, mailLogs, consultants] = await Promise.all([
      Agency.find().select('status').lean(),
      MailLog.find({
        $or: [
          { year: period.year, month: period.month },
          {
            year: { $exists: false },
            month: { $exists: false },
            createdAt: { $gte: period.start, $lt: period.end },
          },
        ],
      })
        .select('year month totalEnviados totalFallidos')
        .lean(),
      User.find({ rol: 'consultor' }).select('_id').lean(),
    ]);

    const activeAgencies = agencies.filter((agency) => agency.status === 'activa');
    let sentEmails = 0;
    let failedEmails = 0;

    for (const log of mailLogs) {
      sentEmails += log.totalEnviados || 0;
      failedEmails += log.totalFallidos || 0;
    }
    const consultantIds = consultants.map(({ _id }) => _id);
    const consultantHistory = consultantIds.length
      ? await AgencyHistory.find({ actorId: { $in: consultantIds } })
        .sort({ createdAt: -1, _id: -1 })
        .limit(6)
        .populate('actorId', 'nombre')
        .populate('agencyId', 'nombre')
        .lean()
      : [];

    return res.json({
      period: { year: period.year, month: period.month, start: period.start, end: period.end },
      agencies: {
        total: agencies.length,
        active: activeAgencies.length,
      },
      mail: {
        batches: mailLogs.length,
        sent: sentEmails,
        failed: failedEmails,
      },
      recentConsultantActivity: consultantHistory
        .map((entry) => ({
          id: String(entry._id),
          consultant: entry.actorId?.nombre || entry.actorName || '',
          action: entry.summary,
          agency: entry.agencyId?.nombre || '',
          at: entry.createdAt,
        }))
        .filter((entry) => entry.consultant && entry.action),
    });
  } catch (error) {
    return next(error);
  }
}

function buildQuotas({ storageSizeBytes, storageLimitBytes, storageRemainingBytes, resources }) {
  const memory = resources.memory;
  const disk = resources.disk;
  return [
    {
      key: 'storage',
      label: 'Almacenamiento MongoDB',
      usedBytes: storageSizeBytes ?? null,
      limitBytes: storageLimitBytes,
      remainingBytes: storageRemainingBytes,
      usagePercentage: storageLimitBytes === null || storageSizeBytes == null
        ? null
        : (storageSizeBytes / storageLimitBytes) * 100,
      source: storageLimitBytes === null ? null : 'STORAGE_LIMIT_BYTES',
    },
    {
      key: 'jobMemory',
      label: 'Memoria para trabajos',
      usedBytes: memory.usedBytes,
      limitBytes: memory.limitBytes,
      remainingBytes: memory.availableBytes,
      usagePercentage: memory.usagePercentage,
      source: memory.limitSource,
    },
    {
      key: 'disk',
      label: 'Disco del servidor',
      usedBytes: disk.usedBytes,
      limitBytes: disk.totalBytes,
      remainingBytes: disk.availableBytes,
      usagePercentage: disk.usagePercentage,
      source: 'filesystem',
    },
  ];
}

async function getSystemMetrics(req, res, next) {
  const configuredStorageLimit = process.env.STORAGE_LIMIT_BYTES?.trim();
  const storageLimitBytes = !configuredStorageLimit
    ? null
    : Number(configuredStorageLimit);
  if (
    storageLimitBytes !== null &&
    (!Number.isSafeInteger(storageLimitBytes) || storageLimitBytes <= 0)
  ) {
    return res.status(500).json({
      success: false,
      message: 'STORAGE_LIMIT_BYTES debe ser un entero positivo.',
    });
  }

  try {
    const databaseStats = await mongoose.connection.db.stats();
    const memory = process.memoryUsage();
    const storageSizeBytes = databaseStats.storageSize;
    const storageRemainingBytes = storageLimitBytes === null || storageSizeBytes == null
      ? null
      : Math.max(0, storageLimitBytes - storageSizeBytes);
    const resources = getResourceMetrics();
    const mongoServer = await getMongoServerStatus();

    return res.json({
      checkedAt: new Date().toISOString(),
      process: {
        pid: process.pid,
        nodeVersion: process.version,
        platform: process.platform,
        architecture: process.arch,
        uptimeSeconds: Math.floor(process.uptime()),
        memory: {
          rssBytes: memory.rss,
          heapTotalBytes: memory.heapTotal,
          heapUsedBytes: memory.heapUsed,
          externalBytes: memory.external,
          arrayBuffersBytes: memory.arrayBuffers,
        },
        cpu: getProcessCpu(),
        eventLoop: getEventLoopStats(),
        activeResources: getActiveResources(),
      },
      host: getHostInfo(),
      traffic: getRequestMetricsSnapshot(),
      resources,
      quotas: buildQuotas({
        storageSizeBytes,
        storageLimitBytes,
        storageRemainingBytes,
        resources,
      }),
      database: {
        name: mongoose.connection.name,
        state: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected',
        collections: databaseStats.collections,
        documents: databaseStats.objects,
        dataSizeBytes: databaseStats.dataSize,
        storageSizeBytes,
        indexesSizeBytes: databaseStats.indexSize,
        avgObjectSizeBytes: databaseStats.avgObjSize ?? null,
        storageLimitBytes,
        storageRemainingBytes,
        storageUsagePercentage: storageLimitBytes === null || storageSizeBytes == null
          ? null
          : (storageSizeBytes / storageLimitBytes) * 100,
        server: mongoServer,
      },
    });
  } catch (error) {
    return next(error);
  }
}

async function getSystemServices(req, res, next) {
  try {
    const since24h = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const countByStatus = (rows) => Object.fromEntries(
      rows.map((row) => [row._id ?? 'desconocido', row.count]),
    );
    const groupByStatus = [{ $group: { _id: '$status', count: { $sum: 1 } } }];

    const [
      mailJobs,
      mailBatches24h,
      agencyRefreshJobs,
      driveJobs,
      activeChannels,
      driveEvents24h,
    ] = await Promise.all([
      MailJob.aggregate(groupByStatus),
      MailLog.countDocuments({ createdAt: { $gte: since24h } }),
      AgencyRefreshJob.aggregate(groupByStatus),
      AutomaticRefreshJob.aggregate(groupByStatus),
      DriveWatchChannel.find({ status: 'active' }).select('expiration').sort({ expiration: 1 }).limit(5).lean(),
      DriveFileSyncEvent.countDocuments({ detectedAt: { $gte: since24h } }),
    ]);

    const complexJobs = getResourceMetrics().complexJobs;

    return res.json({
      checkedAt: new Date().toISOString(),
      mail: {
        jobsByStatus: countByStatus(mailJobs),
        batchesLast24h: mailBatches24h,
        paused: complexJobs.mailJobsPaused,
        pauseReason: complexJobs.mailPauseReason,
      },
      agencyRefresh: {
        jobsByStatus: countByStatus(agencyRefreshJobs),
      },
      driveAutomation: {
        jobsByStatus: countByStatus(driveJobs),
        eventsLast24h: driveEvents24h,
        activeChannels: activeChannels.map((channel) => ({ expiration: channel.expiration })),
      },
      generationQueue: getGenerationQueueState(),
    });
  } catch (error) {
    return next(error);
  }
}

async function getDatabaseOverview(req, res, next) {
  try {
    return res.json(await describeDatabase());
  } catch (error) {
    return next(error);
  }
}

async function getSettingsOverview(req, res, next) {
  try {
    return res.json({ settings: await getSystemSettings() });
  } catch (error) {
    return next(error);
  }
}

function getExportModels() {
  return mongoose.modelNames()
    .map((name) => mongoose.model(name))
    .filter((model) => !model.collection.name.startsWith('system.'));
}

async function getExportCollections(req, res, next) {
  try {
    const collections = await Promise.all(getExportModels().map(async (model) => ({
      name: model.collection.name,
      model: model.modelName,
      estimatedDocuments: await model.estimatedDocumentCount(),
      formats: ['json', 'csv'],
    })));
    return res.json({ collections });
  } catch (error) {
    return next(error);
  }
}

function getExportProjection(model) {
  return Object.fromEntries(
    (SENSITIVE_EXPORT_PATHS[model.modelName] || []).map((path) => [path, 0])
  );
}

function sanitizeExportDocument(model, document) {
  const output = { ...document };
  for (const path of SENSITIVE_EXPORT_PATHS[model.modelName] || []) {
    const segments = path.split('.');
    let parent = output;
    for (const segment of segments.slice(0, -1)) {
      parent = parent?.[segment];
      if (!parent) break;
    }
    if (parent) delete parent[segments[segments.length - 1]];
  }
  return output;
}

function csvFieldsForModel(model) {
  const excluded = SENSITIVE_EXPORT_PATHS[model.modelName] || [];
  return Object.keys(model.schema.paths)
    .filter((path) => path !== '__v'
      && !excluded.some((hidden) => path === hidden || path.startsWith(`${hidden}.`)));
}

function getDocumentValue(document, path) {
  const [segment, ...remaining] = path.split('.');
  const value = document?.[segment];
  if (Array.isArray(value)) {
    return value.map((item) => remaining.length ? getDocumentValue(item, remaining.join('.')) : item);
  }
  if (remaining.length) return getDocumentValue(value, remaining.join('.'));
  return value;
}

function csvCell(value) {
  if (value == null) return '';
  let text = value instanceof Date
    ? value.toISOString()
    : typeof value === 'object'
      ? JSON.stringify(value)
      : String(value);
  if (typeof value === 'string' && /^[=+\-@\t\r]/.test(text)) text = `'${text}`;
  return `"${text.replace(/"/g, '""')}"`;
}

async function writeWithBackpressure(res, text) {
  if (res.write(text)) return true;
  await Promise.race([once(res, 'drain'), once(res, 'close')]);
  return !res.destroyed;
}

async function exportCollection(req, res, next) {
  const { collection } = req.params;
  const format = req.query.format || 'json';
  if (!['json', 'csv'].includes(format)) {
    return res.status(400).json({ success: false, message: 'format debe ser json o csv.' });
  }

  const model = getExportModels().find((candidate) => candidate.collection.name === collection);
  if (!model) {
    return res.status(404).json({ success: false, message: 'Colección exportable no encontrada.' });
  }

  const filename = `${collection}-${new Date().toISOString().slice(0, 10)}.${format}`;
  res.attachment(filename);
  res.type(format === 'json' ? 'json' : 'text/csv');

  const cursor = model.collection.find({}, { projection: getExportProjection(model) });
  try {
    if (format === 'json') {
      for await (const document of cursor) {
        const item = EJSON.stringify(sanitizeExportDocument(model, document), { relaxed: true });
        if (!await writeWithBackpressure(res, `${item}\n`)) return;
      }
      res.end();
      return;
    }

    const fields = csvFieldsForModel(model);
    if (!await writeWithBackpressure(res, `${fields.map(csvCell).join(',')}\r\n`)) return;
    for await (const document of cursor) {
      const row = fields.map((field) => csvCell(getDocumentValue(document, field))).join(',');
      if (!await writeWithBackpressure(res, `${row}\r\n`)) return;
    }
    res.end();
  } catch (error) {
    if (res.headersSent) {
      res.destroy(error);
      return;
    }
    return next(error);
  } finally {
    await cursor.close();
  }
}

async function exportFullDatabase(req, res, next) {
  try {
    const database = mongoose.connection.db;
    const collections = await database.listCollections({}, { nameOnly: true }).toArray();
    const zip = new JSZip();
    const exportedAt = new Date().toISOString().slice(0, 10);

    for (const { name } of collections) {
      if (name.startsWith('system.')) continue;
      const model = getExportModels().find((candidate) => candidate.collection.name === name);
      const projection = model ? getExportProjection(model) : {};
      const documents = await database.collection(name).find({}, { projection }).toArray();
      const sanitizedDocuments = model
        ? documents.map((document) => sanitizeExportDocument(model, document))
        : documents;
      const contents = sanitizedDocuments
        .map((document) => EJSON.stringify(document, { relaxed: true }))
        .join('\n');
      zip.file(`${name}.json`, contents ? `${contents}\n` : '');
    }

    const archive = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' });
    res.attachment(`database-${exportedAt}.zip`);
    res.type('application/zip');
    return res.send(archive);
  } catch (error) {
    return next(error);
  }
}

const GENERATION_JOB_STATUSES = ['queued', 'processing', 'ready', 'failed'];
const GENERATION_JOBS_MAX_LIMIT = 100;

function parseGenerationYear(job) {
  const match = String(job.reportId || '').match(/^rme:[^:]+:(\d{4})$/);
  return match ? Number(match[1]) : null;
}

/**
 * Estado de la cola de generación (FOR, REP, REV, RME…): conteos por tipo y estado,
 * si el worker está activo o en pausa por recursos y los trabajos más recientes.
 */
async function getGenerationJobs(req, res, next) {
  const limit = Math.min(
    Math.max(Number.parseInt(req.query.limit, 10) || 20, 1),
    GENERATION_JOBS_MAX_LIMIT,
  );
  const type = typeof req.query.type === 'string' && /^[A-Za-z0-9_-]{1,20}$/.test(req.query.type)
    ? req.query.type.toUpperCase()
    : null;
  try {
    const filter = type ? { type } : {};
    const [grouped, jobs] = await Promise.all([
      GenerationJob.aggregate([
        { $match: filter },
        {
          $group: {
            _id: { type: '$type', status: '$status' },
            count: { $sum: 1 },
            oldestQueuedAt: { $min: '$queuedAt' },
            lastFinishedAt: { $max: '$finishedAt' },
          },
        },
      ]),
      GenerationJob.find(filter).sort({ updatedAt: -1 }).limit(limit).lean(),
    ]);

    const summaryByType = new Map();
    for (const item of grouped) {
      const entry = summaryByType.get(item._id.type) || {
        type: item._id.type,
        queued: 0,
        processing: 0,
        ready: 0,
        failed: 0,
        oldestQueuedAt: null,
        lastFinishedAt: null,
      };
      if (GENERATION_JOB_STATUSES.includes(item._id.status)) entry[item._id.status] = item.count;
      if (item._id.status === 'queued') entry.oldestQueuedAt = item.oldestQueuedAt;
      if (item.lastFinishedAt && (!entry.lastFinishedAt || item.lastFinishedAt > entry.lastFinishedAt)) {
        entry.lastFinishedAt = item.lastFinishedAt;
      }
      summaryByType.set(entry.type, entry);
    }

    const agencyIds = [...new Set(jobs.filter((job) => job.type === 'RME').map((job) => String(job.entityId)))];
    const agencies = agencyIds.length
      ? await Agency.find({ _id: { $in: agencyIds } }).select('nombre').lean()
      : [];
    const agencyNames = new Map(agencies.map((agency) => [String(agency._id), agency.nombre]));

    return res.json({
      queue: getGenerationQueueState(),
      autoSchedule: await getRmeAutoSchedulerState(),
      summary: [...summaryByType.values()].sort((a, b) => a.type.localeCompare(b.type)),
      jobs: jobs.map((job) => ({
        id: String(job._id),
        type: job.type,
        reportId: job.reportId,
        revision: job.revision,
        agencyId: job.type === 'RME' ? String(job.entityId) : null,
        agencyName: job.type === 'RME' ? agencyNames.get(String(job.entityId)) || '' : '',
        year: job.type === 'RME' ? parseGenerationYear(job) : null,
        status: job.status,
        step: job.step,
        attempts: job.attempts,
        queuedAt: job.queuedAt || null,
        startedAt: job.startedAt || null,
        finishedAt: job.finishedAt || null,
        error: job.error || '',
        result: job.type === 'RME' && job.result
          ? {
            status: job.result.status,
            appendedRows: job.result.appendedRows,
            createdMonths: job.result.createdMonths,
          }
          : null,
      })),
    });
  } catch (error) {
    return next(error);
  }
}

async function getRmeAutoSchedule(req, res, next) {
  try {
    return res.json(await getRmeAutoSchedulerState());
  } catch (error) {
    return next(error);
  }
}

async function updateRmeAutoSchedule(req, res, next) {
  try {
    await updateRmeAutoSettings(req.body, req.user?._id || req.user?.id);
    return res.json(await getRmeAutoSchedulerState());
  } catch (error) {
    if (error?.name === 'RmeValidationError') return res.status(400).json({ message: error.message });
    return next(error);
  }
}

async function runRmeAutoScheduleNow(req, res, next) {
  try {
    await runRmeAutoNow({ cutoffDate: req.body?.cutoffDate });
    return res.json(await getRmeAutoSchedulerState());
  } catch (error) {
    if (error?.name === 'RmeValidationError') return res.status(400).json({ message: error.message });
    return next(error);
  }
}

module.exports = {
  runRmeAutoScheduleNow,
  getRmeAutoSchedule,
  updateRmeAutoSchedule,
  getDashboard,
  getGenerationJobs,
  getSystemMetrics,
  getSystemServices,
  getDatabaseOverview,
  getSettingsOverview,
  getExportCollections,
  exportCollection,
  exportFullDatabase,
};
