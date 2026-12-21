'use strict';

const zlib = require('node:zlib');
const Agency = require('../models/Agency');
const EnvironmentControlConfig = require('../models/EnvironmentControlConfig');
const EnvironmentControlJob = require('../models/EnvironmentControlJob');
const { createGoogleDriveClient } = require('../config/googleDrive');
const { buildEnvironmentControlWorkbook } = require('../formatosGeneradores/medioAmbiente/environmentControlWorkbook');
const {
  buildControlRows,
  buildFolderUrl,
  buildRawCsv,
  extractFolderId,
  normalizeName,
  scanEnvironmentTree,
} = require('../services/environmentControlScanner');
const { logServerEvent } = require('../utils/serverLogger');

const CONFIG_KEY = 'medio_ambiente';
const STALE_JOB_MS = 30 * 60 * 1000;
const XLSX_MIME = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

function failure(res, status, message) {
  return res.status(status).json({ success: false, message });
}

function serializeConfig(config) {
  return {
    rootFolderId: config?.rootFolderId || '',
    rootFolderName: config?.rootFolderName || '',
    rootUrl: config?.rootUrl || '',
    configuredAt: config?.configuredAt || null,
  };
}

function serializeJob(job) {
  if (!job) return null;
  return {
    id: String(job._id),
    status: job.status,
    rootFolderName: job.rootFolderName,
    progress: job.progress,
    summary: job.summary,
    error: job.error,
    startedAt: job.startedAt,
    completedAt: job.completedAt,
  };
}

function timestamp() {
  return new Date().toISOString().replace(/[-:.]/g, '').replace('T', '-').slice(0, 15);
}

// Estado desde Agency.entidadFederativa: marca+ciudad; si no, ciudad con un único estado.
async function resolveStates(rows) {
  const agencies = await Agency.find({}).select('nombre marca brand ciudad entidadFederativa').lean();
  const byBranch = new Map();
  const byCity = new Map();
  for (const agency of agencies) {
    const state = agency.entidadFederativa || '';
    const city = normalizeName(agency.ciudad);
    const brand = normalizeName(agency.marca || agency.brand);
    if (brand && city) byBranch.set(`${brand} ${city}`, { state, id: agency._id });
    byBranch.set(normalizeName(agency.nombre), { state, id: agency._id });
    if (city && state) {
      const states = byCity.get(city) || new Set();
      states.add(state);
      byCity.set(city, states);
    }
  }
  for (const row of rows) {
    const key = normalizeName(row.sucursal);
    const hit = byBranch.get(key) || byBranch.get(normalizeName(`${row.marca} ${row.ciudad}`));
    if (hit) {
      row.estado = hit.state;
      row.agencyId = String(hit.id);
      continue;
    }
    const states = byCity.get(normalizeName(row.ciudad));
    row.estado = states?.size === 1 ? [...states][0] : '';
  }
}

async function runScan(jobId, rootFolderId) {
  try {
    const drive = createGoogleDriveClient();
    let lastSave = 0;
    const { root, entries, counts } = await scanEnvironmentTree(drive, rootFolderId, {
      onProgress: (progress) => {
        const now = Date.now();
        if (now - lastSave < 1500) return;
        lastSave = now;
        EnvironmentControlJob.updateOne({ _id: jobId }, { $set: { progress } }).catch(() => {});
      },
    });
    const { rows, annotations, summary } = buildControlRows(entries);
    await resolveStates(rows);
    const rawGz = zlib.gzipSync(Buffer.from(buildRawCsv(entries, annotations), 'utf8'));
    await EnvironmentControlJob.updateOne({ _id: jobId }, {
      $set: {
        status: 'completed',
        rootFolderName: root.name,
        progress: { folders: counts.folders, files: counts.files, errors: counts.errors },
        summary: { ...summary, truncated: counts.truncated },
        rows,
        rawGz,
        completedAt: new Date(),
      },
    });
  } catch (error) {
    await EnvironmentControlJob.updateOne({ _id: jobId }, {
      $set: { status: 'failed', error: error.message || 'Error al recorrer Drive.', completedAt: new Date() },
    }).catch(() => {});
    logServerEvent('environment_control_scan_failed', { jobId, status: 'failed' }).catch(() => {});
  }
}

async function getConfiguration(req, res, next) {
  try {
    const config = await EnvironmentControlConfig.findOne({ key: CONFIG_KEY }).lean();
    return res.json({ success: true, data: serializeConfig(config) });
  } catch (error) { return next(error); }
}

async function updateConfiguration(req, res, next) {
  try {
    const folderId = extractFolderId(req.body?.url);
    if (!folderId) return failure(res, 400, 'Escribe la URL de la carpeta padre de Google Drive.');
    let folder;
    try {
      const drive = createGoogleDriveClient();
      ({ data: folder } = await drive.files.get({
        fileId: folderId, fields: 'id,name,mimeType,trashed', supportsAllDrives: true,
      }));
    } catch {
      return failure(res, 400, 'No se pudo acceder a la carpeta. Verifica la URL y los permisos de Drive.');
    }
    if (folder.mimeType !== 'application/vnd.google-apps.folder' || folder.trashed) {
      return failure(res, 400, 'La URL no corresponde a una carpeta de Google Drive.');
    }
    const config = await EnvironmentControlConfig.findOneAndUpdate(
      { key: CONFIG_KEY },
      { $set: {
        rootFolderId: folder.id, rootFolderName: folder.name, rootUrl: buildFolderUrl(folder.id),
        configuredBy: req.user?._id || req.user?.id || null, configuredAt: new Date(),
      } },
      { upsert: true, new: true },
    ).lean();
    return res.json({ success: true, data: serializeConfig(config) });
  } catch (error) { return next(error); }
}

async function startScan(req, res, next) {
  try {
    const config = await EnvironmentControlConfig.findOne({ key: CONFIG_KEY }).lean();
    if (!config?.rootFolderId) return failure(res, 409, 'Guarda primero la URL de la carpeta padre.');
    const running = await EnvironmentControlJob.findOne({ status: 'processing' }).sort({ startedAt: -1 });
    if (running) {
      if (Date.now() - new Date(running.startedAt).getTime() < STALE_JOB_MS) {
        return res.status(202).json({ success: true, data: serializeJob(running) });
      }
      running.status = 'failed';
      running.error = 'El sondeo no terminó (reinicio del servidor o tiempo excedido).';
      running.completedAt = new Date();
      await running.save();
    }
    const job = await EnvironmentControlJob.create({
      owner: req.user?._id || req.user?.id,
      rootFolderId: config.rootFolderId,
      rootFolderName: config.rootFolderName,
    });
    setImmediate(() => runScan(job._id, config.rootFolderId));
    return res.status(202).json({ success: true, data: serializeJob(job) });
  } catch (error) { return next(error); }
}

async function getLatestScan(req, res, next) {
  try {
    const job = await EnvironmentControlJob.findOne({}).sort({ startedAt: -1 }).lean();
    const lastCompleted = await EnvironmentControlJob.findOne({ status: 'completed' })
      .sort({ completedAt: -1 }).select('-rows').lean();
    return res.json({ success: true, data: { job: serializeJob(job), lastCompleted: serializeJob(lastCompleted) } });
  } catch (error) { return next(error); }
}

async function getScan(req, res, next) {
  try {
    const job = await EnvironmentControlJob.findById(req.params.id).select('-rows').lean();
    if (!job) return failure(res, 404, 'Sondeo no encontrado.');
    return res.json({ success: true, data: serializeJob(job) });
  } catch (error) {
    if (error.name === 'CastError') return failure(res, 404, 'Sondeo no encontrado.');
    return next(error);
  }
}

async function downloadRawReport(req, res, next) {
  try {
    const job = await EnvironmentControlJob.findById(req.params.id).select('+rawGz status').lean();
    if (!job) return failure(res, 404, 'Sondeo no encontrado.');
    if (job.status !== 'completed' || !job.rawGz) return failure(res, 409, 'El sondeo aún no termina.');
    const csv = zlib.gunzipSync(job.rawGz.buffer ? Buffer.from(job.rawGz.buffer) : job.rawGz);
    res.setHeader('Content-Type', 'text/csv; charset=utf-8');
    res.setHeader('Content-Disposition', `attachment; filename="sondeo-medio-ambiente-${timestamp()}.csv"`);
    res.setHeader('Cache-Control', 'no-store');
    return res.send(csv);
  } catch (error) {
    if (error.name === 'CastError') return failure(res, 404, 'Sondeo no encontrado.');
    return next(error);
  }
}

async function generateWorkbook(req, res, next) {
  try {
    const job = await EnvironmentControlJob.findOne({ status: 'completed' }).sort({ completedAt: -1 }).lean();
    if (!job) return failure(res, 409, 'Ejecuta primero el sondeo completo.');
    const buffer = await buildEnvironmentControlWorkbook(job.rows || []);
    res.setHeader('Content-Type', XLSX_MIME);
    res.setHeader('Content-Disposition', `attachment; filename="Control Carpeta Medio Ambiente ${timestamp()}.xlsx"`);
    res.setHeader('Cache-Control', 'no-store');
    return res.send(Buffer.from(buffer));
  } catch (error) { return next(error); }
}

module.exports = {
  downloadRawReport,
  generateWorkbook,
  getConfiguration,
  getLatestScan,
  getScan,
  startScan,
  updateConfiguration,
};
