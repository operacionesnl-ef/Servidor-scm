'use strict';

const os = require('node:os');
const { once } = require('node:events');
const mongoose = require('mongoose');
const JSZip = require('jszip');
const { EJSON } = mongoose.mongo.BSON;
const { getResourceMetrics } = require('../services/resourceMonitor');
const Agency = require('../models/Agency');
const AgencyHistory = require('../models/AgencyHistory');
require('../models/AgencyMonthlyFiles');
require('../models/AgencyRefreshJob');
const MailLog = require('../models/Maillog');
const User = require('../models/User');
require('../models/AuthSession');

const SENSITIVE_EXPORT_PATHS = {
  User: ['autenticacion.passwordHash', 'tokenUnico'],
  AuthSession: ['tokenHash'],
  MailJob: ['encryptedGoogleAccessToken'],
  AgencyRefreshJob: ['encryptedGoogleAccessToken'],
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
    return res.json({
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
      },
      host: {
        cpuCores: os.cpus().length,
        loadAverage: os.loadavg(),
        totalMemoryBytes: os.totalmem(),
        freeMemoryBytes: os.freemem(),
      },
      resources: getResourceMetrics(),
      database: {
        name: mongoose.connection.name,
        state: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected',
        collections: databaseStats.collections,
        documents: databaseStats.objects,
        dataSizeBytes: databaseStats.dataSize,
        storageSizeBytes,
        indexesSizeBytes: databaseStats.indexSize,
        storageLimitBytes,
        storageUsagePercentage: storageLimitBytes === null || storageSizeBytes == null
          ? null
          : (storageSizeBytes / storageLimitBytes) * 100,
      },
    });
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
  const excluded = new Set(SENSITIVE_EXPORT_PATHS[model.modelName] || []);
  return Object.keys(model.schema.paths)
    .filter((path) => path !== '__v' && !excluded.has(path));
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

module.exports = {
  getDashboard,
  getSystemMetrics,
  getExportCollections,
  exportCollection,
  exportFullDatabase,
};
