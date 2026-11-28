'use strict';

const mongoose = require('mongoose');
const Dc3Job = require('../../../models/Dc3Job');
const Dc3Document = require('../../../models/Dc3Document');
const RegistroFormulario = require('../../../models/RegistroFormulario');
const { logServerEvent } = require('../../../utils/serverLogger');
const { generateDc3FromSpreadsheet } = require('../services/dc3ExcelImport');
const {
  cancelDc3ExcelBatch,
  getDc3Courses,
  getDc3Stats,
  getDc3Versions,
  listDc3Registrations,
  prioritizePendingExcelJobs,
  requestBulkDc3Generation,
  requestDc3Generation,
  retryDc3Job,
} = require('../services/dc3Service');
const { getDc3WorkerStatus } = require('../services/dc3Worker');

const multer = require('multer');
const MAX_EXCEL_BYTES = 10 * 1024 * 1024;
const uploadDc3Excel = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_EXCEL_BYTES, files: 1, fields: 0 },
}).single('file');

function respondError(res, error) {
  const status = Number(error?.status) || 500;
  return res.status(status).json({
    success: false,
    message: status >= 500 ? 'No se pudo completar la operación DC3.' : error.message,
  });
}

function receiveDc3Excel(req, res, next) {
  uploadDc3Excel(req, res, (error) => {
    if (error) {
      const tooLarge = error.code === 'LIMIT_FILE_SIZE';
      return res.status(tooLarge ? 413 : 400).json({
        success: false,
        message: tooLarge
          ? 'El archivo Excel no puede exceder 10 MB.'
          : 'No se pudo recibir el archivo Excel.',
      });
    }
    if (!req.file) {
      return res.status(400).json({ success: false, message: 'Selecciona un archivo Excel .xlsx.' });
    }
    if (!req.file.originalname.toLocaleLowerCase('es-MX').endsWith('.xlsx')) {
      return res.status(400).json({ success: false, message: 'El archivo debe tener formato .xlsx.' });
    }
    return next();
  });
}

async function getDc3(req, res, next) {
  try {
    const result = await listDc3Registrations(req.query);
    return res.json({ success: true, ...result });
  } catch (error) {
    return next(error);
  }
}

async function getStats(req, res, next) {
  try {
    return res.json({ success: true, data: await getDc3Stats() });
  } catch (error) {
    return next(error);
  }
}

async function getWorkerStatus(req, res, next) {
  try {
    return res.json({ success: true, data: await getDc3WorkerStatus() });
  } catch (error) {
    return next(error);
  }
}

async function getCourses(req, res, next) {
  try {
    return res.json({ success: true, data: await getDc3Courses() });
  } catch (error) {
    return next(error);
  }
}

async function getDetail(req, res, next) {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(404).json({ success: false, message: 'Registro DC3 no encontrado.' });
  }
  try {
    const registro = await RegistroFormulario.findById(req.params.id).lean();
    if (!registro) return res.status(404).json({ success: false, message: 'Registro DC3 no encontrado.' });
    const [document, jobs] = await Promise.all([
      Dc3Document.findOne({ registroId: registro._id }).lean(),
      Dc3Job.find({ registroId: registro._id }).sort({ version: -1 }).lean(),
    ]);
    return res.json({ success: true, data: { registro, document, jobs } });
  } catch (error) {
    return next(error);
  }
}

async function getVersions(req, res, next) {
  try {
    return res.json({ success: true, data: await getDc3Versions(req.params.id) });
  } catch (error) {
    if (error.status) return respondError(res, error);
    return next(error);
  }
}

async function generateIndividual(req, res, next) {
  try {
    const job = await requestDc3Generation(req.params.inscripcionId, {
      requestedBy: req.user?._id || null,
      reason: req.body?.reason || 'Generación solicitada desde el administrador DC3',
    });
    await logServerEvent('dc3_generation_requested', {
      userId: req.user?._id,
      jobId: job._id,
      status: job.status,
    });
    return res.status(202).json({
      success: true,
      message: 'La generación DC3 quedó en cola.',
      data: { jobId: String(job._id), version: job.version, status: job.status },
    });
  } catch (error) {
    if (error.status) return respondError(res, error);
    return next(error);
  }
}

async function generateBulk(req, res, next) {
  try {
    const results = await requestBulkDc3Generation(req.body?.registrationIds, {
      requestedBy: req.user?._id || null,
      reason: req.body?.reason || 'Generación múltiple solicitada desde el administrador DC3',
    });
    const queued = results.filter((result) => result.jobId).length;
    await logServerEvent('dc3_bulk_generation_requested', {
      userId: req.user?._id,
      total: results.length,
      completed: queued,
    });
    return res.status(202).json({ success: true, data: results, queued });
  } catch (error) {
    if (error.status) return respondError(res, error);
    return next(error);
  }
}

async function generateFromExcel(req, res, next) {
  try {
    const result = await generateDc3FromSpreadsheet(req.file.buffer, {
      requestedBy: req.user?._id || null,
    });
    await logServerEvent('dc3_excel_generation_requested', {
      userId: req.user?._id,
      total: result.data.length,
      queued: result.queued,
      failed: result.failed,
    });
    return res.status(202).json({ success: true, ...result });
  } catch (error) {
    if (error.status) return respondError(res, error);
    return next(error);
  }
}

async function prioritizeExcelQueue(req, res, next) {
  try {
    const result = await prioritizePendingExcelJobs();
    await logServerEvent('dc3_excel_queue_prioritized', {
      userId: req.user?._id,
      pending: result.pending,
      prioritized: result.prioritized,
    });
    return res.json({ success: true, data: result });
  } catch (error) {
    if (error.status) return respondError(res, error);
    return next(error);
  }
}

async function cancelExcelBatch(req, res, next) {
  try {
    const result = await cancelDc3ExcelBatch(req.params.batchId);
    await logServerEvent('dc3_excel_batch_cancelled', {
      userId: req.user?._id,
      batchId: req.params.batchId,
      cancelled: result.cancelled,
      cancellationRequested: result.cancellationRequested,
      uploading: result.uploading,
    });
    return res.json({ success: true, data: result });
  } catch (error) {
    if (error.status) return respondError(res, error);
    return next(error);
  }
}

async function retry(req, res, next) {
  try {
    const job = await retryDc3Job(req.params.jobId);
    await logServerEvent('dc3_job_retried', {
      userId: req.user?._id,
      jobId: job._id,
      status: job.status,
    });
    return res.status(202).json({
      success: true,
      message: 'El trabajo DC3 se agregó nuevamente a la cola.',
      data: { jobId: String(job._id), status: job.status },
    });
  } catch (error) {
    if (error.status) return respondError(res, error);
    return next(error);
  }
}

async function getDrive(req, res, next) {
  if (!mongoose.isValidObjectId(req.params.jobId)) {
    return res.status(404).json({ success: false, message: 'Trabajo DC3 no encontrado.' });
  }
  try {
    const job = await Dc3Job.findById(req.params.jobId).select('status file folder').lean();
    if (!job) return res.status(404).json({ success: false, message: 'Trabajo DC3 no encontrado.' });
    if (job.status !== 'completed' || !job.file?.driveFileId) {
      return res.status(409).json({ success: false, message: 'El PDF todavía no está disponible en Google Drive.' });
    }
    return res.json({ success: true, data: { ...job.file, folderId: job.folder?.driveFolderId || '' } });
  } catch (error) {
    return next(error);
  }
}

module.exports = {
  generateBulk,
  generateFromExcel,
  generateIndividual,
  cancelExcelBatch,
  getCourses,
  getDc3,
  getDetail,
  getDrive,
  getStats,
  getVersions,
  getWorkerStatus,
  prioritizeExcelQueue,
  receiveDc3Excel,
  retry,
};
