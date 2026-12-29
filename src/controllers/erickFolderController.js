'use strict';

const Agency = require('../models/Agency');
const AgencyMonthlyFiles = require('../models/AgencyMonthlyFiles');
const ErickFolderJob = require('../models/ErickFolderJob');
const { createGoogleDriveClient, getGoogleDriveOAuthConfig } = require('../config/googleDrive');
const { buildErickFolder, folderExists, getMissingFiles } = require('../services/erickFolderService');
const { notifyProcessFinished } = require('../services/processNotifications');
const { logServerEvent } = require('../utils/serverLogger');

const PERIOD_PATTERN = /^20\d{2}-(0[1-9]|1[0-2])$/;
const HEARTBEAT_MS = 15_000;
const STALE_MS = 2 * 60_000;

const failure = (res, status, message) => res.status(status).json({ success: false, message });

const getFolderUrl = (folderId) => (folderId ? `https://drive.google.com/drive/folders/${folderId}` : '');

function serializeJob(job) {
  if (!job) return null;
  const {
    period, status, total, completed, copied, unchanged, replaced, failures, folderId, error,
  } = job;
  return {
    id: String(job._id),
    period,
    status,
    total,
    completed,
    copied,
    unchanged,
    replaced,
    failures: (failures || []).map(({ name, code, agencyName, error: reason }) => ({ name, code, agencyName, error: reason })),
    folderUrl: getFolderUrl(folderId),
    error,
  };
}

async function loadPeriod(period) {
  const agencies = await Agency.find({ status: 'activa' })
    .select('nombre marca brand reviewPeriods').sort({ nombre: 1 }).lean();
  const records = await AgencyMonthlyFiles.find({ period, agencyId: { $in: agencies.map(({ _id }) => _id) } })
    .select('agencyId archivos fuentesPrincipales').lean();
  return { agencies, recordsByAgency: new Map(records.map((record) => [String(record.agencyId), record])) };
}

/** Deja el resultado en la campana de quien lo inició y en los eventos del servidor, como los demás procesos. */
async function announceResult(job) {
  await notifyProcessFinished('erick', job);
  await logServerEvent(job.status === 'failed' ? 'erick_folder_failed' : 'erick_folder_finished', {
    userId: job.owner,
    jobId: job._id,
    status: job.status,
    completed: job.completed,
    total: job.total,
  });
}

async function closeInterruptedJobs() {
  const job = await ErickFolderJob.findOneAndUpdate(
    { status: 'processing', heartbeatAt: { $lt: new Date(Date.now() - STALE_MS) } },
    { $set: {
      status: 'failed',
      error: 'El proceso se interrumpió. Vuelve a generar la carpeta: continuará con lo que falta.',
      completedAt: new Date(),
    } },
    { new: true },
  ).lean();
  if (job) await announceResult(job);
}

/** Enlace a la carpeta ya generada de un período; vacío si no existe. */
async function findFolderUrl(period) {
  const job = await ErickFolderJob.findOne({ period, folderId: { $ne: '' } }).sort({ createdAt: -1 }).lean();
  if (!job) return '';
  try {
    if (!await folderExists(createGoogleDriveClient(), job.folderId)) return '';
  } catch {
    // Drive no respondió: es mejor ofrecer el enlace que esconder una carpeta que existe.
  }
  return getFolderUrl(job.folderId);
}

async function runJob(job) {
  const filter = { _id: job._id, status: 'processing' };
  const save = (values) => ErickFolderJob.updateOne(filter, { $set: { ...values, heartbeatAt: new Date() } });
  let progress = {};
  const heartbeat = setInterval(() => { save(progress).catch(() => {}); }, HEARTBEAT_MS);
  let lastSave = 0;
  try {
    const { agencies, recordsByAgency } = await loadPeriod(job.period);
    const result = await buildErickFolder(createGoogleDriveClient(), {
      rootFolderId: getGoogleDriveOAuthConfig().rootFolderId,
      period: job.period,
      agencies,
      recordsByAgency,
      onProgress: (next) => {
        progress = next;
        if (Date.now() - lastSave < 1500) return;
        lastSave = Date.now();
        save(next).catch(() => {});
      },
    });
    await save({
      ...result,
      status: result.failures.length ? 'completed_with_issues' : 'completed',
      completedAt: new Date(),
    });
  } catch (error) {
    await save({
      ...progress,
      status: 'failed',
      error: error.message || 'No se pudo generar la carpeta.',
      completedAt: new Date(),
    }).catch(() => {});
  } finally {
    clearInterval(heartbeat);
  }
  try {
    const finished = await ErickFolderJob.findById(job._id).lean();
    if (finished && finished.status !== 'processing') await announceResult(finished);
  } catch {
    logServerEvent('notification_failed', { jobId: job._id, status: 'failed' }).catch(() => {});
  }
}

async function getSummary(req, res, next) {
  try {
    const period = String(req.query.period || '');
    if (!PERIOD_PATTERN.test(period)) return failure(res, 400, 'Indica un período válido (AAAA-MM).');
    const [{ agencies, recordsByAgency }, folderUrl] = await Promise.all([
      loadPeriod(period),
      findFolderUrl(period),
    ]);
    const missing = getMissingFiles(agencies, recordsByAgency, period);
    return res.json({ success: true, data: {
      period,
      activeAgencies: agencies.length,
      missingFiles: missing.reduce((total, { files }) => total + files.length, 0),
      missing,
      folderUrl,
    } });
  } catch (error) { return next(error); }
}

async function startJob(req, res, next) {
  try {
    const period = String(req.body?.period || '');
    if (!PERIOD_PATTERN.test(period)) return failure(res, 400, 'Indica un período válido (AAAA-MM).');
    if (!getGoogleDriveOAuthConfig().rootFolderId) {
      return failure(res, 409, 'Falta configurar la carpeta raíz de Google Drive.');
    }
    await closeInterruptedJobs();
    let job;
    try {
      job = await ErickFolderJob.create({ owner: req.user._id || req.user.id, period });
    } catch (error) {
      if (error?.code !== 11000) throw error;
      const running = await ErickFolderJob.findOne({ status: 'processing' }).lean();
      return failure(res, 409, `Ya se está generando la carpeta${running ? ` de ${running.period}` : ''}. Espera a que termine.`);
    }
    setImmediate(() => runJob(job));
    return res.status(202).json({ success: true, data: serializeJob(job) });
  } catch (error) { return next(error); }
}

async function getActiveJob(_req, res, next) {
  try {
    await closeInterruptedJobs();
    const job = await ErickFolderJob.findOne({ status: 'processing' }).lean();
    return res.json({ success: true, data: { job: serializeJob(job) } });
  } catch (error) { return next(error); }
}

async function getJob(req, res, next) {
  try {
    await closeInterruptedJobs();
    const job = await ErickFolderJob.findById(req.params.id).lean();
    if (!job) return failure(res, 404, 'No se encontró el proceso.');
    return res.json({ success: true, data: serializeJob(job) });
  } catch (error) {
    if (error.name === 'CastError') return failure(res, 404, 'No se encontró el proceso.');
    return next(error);
  }
}

module.exports = { getActiveJob, getJob, getSummary, startJob };
