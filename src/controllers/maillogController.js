const MailLog = require('../models/Maillog');
const MailJob = require('../models/MailJob');
const Template = require('../models/Template');
const mongoose = require('mongoose');
const { logError } = require('../utils/consoleLogger');
const recoveryService = require('../services/recoveryService');
const { setAuditError } = require('../utils/response');

const MAIL_LOG_STATUSES = new Set(['processing', 'interrupted', 'completed', 'completed-with-errors', 'failed']);
const MAX_HISTORY_LIMIT = 100;
const MAIL_JOB_RESUME_WINDOW_MS = 30 * 24 * 60 * 60 * 1000;

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function parseHistoryDate(value, field, endOfDay = false) {
  if (value === undefined) return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return { error: `${field} debe tener formato YYYY-MM-DD.` };
  }
  const date = new Date(`${value}T00:00:00.000Z`);
  if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== value) {
    return { error: `${field} no es una fecha válida.` };
  }
  if (endOfDay) date.setUTCDate(date.getUTCDate() + 1);
  return date;
}

/*
 * Qué clase de correo es cada envío. Los de inspección se reconocen por la visita de su proceso;
 * los demás, por los archivos que adjunta la plantilla (sirve también si todos los envíos fallaron).
 */
async function getMailKinds(logs) {
  const jobIds = logs.map((log) => log.mailJobId).filter(Boolean);
  const templateKeys = [...new Set(logs.map((log) => log.templateKey).filter(Boolean))];
  const [inspectionJobs, templates] = await Promise.all([
    jobIds.length
      ? MailJob.find({
        _id: { $in: jobIds },
        $or: [
          { inspectionVisitKey: { $exists: true } },
          { 'recipients.inspectionVisitKey': { $exists: true } },
        ],
      }).select('_id').lean()
      : [],
    templateKeys.length
      ? Template.find({ key: { $in: templateKeys } }).select('key archivosIndividuales').lean()
      : [],
  ]);
  const inspectionJobIds = new Set(inspectionJobs.map((job) => String(job._id)));
  const codesByTemplate = new Map(templates.map((template) => [template.key, template.archivosIndividuales || []]));
  return (log) => ({
    isInspection: Boolean(log.mailJobId) && inspectionJobIds.has(String(log.mailJobId)),
    fileCodes: codesByTemplate.get(log.templateKey) || [],
  });
}

function serializeHistoryLog(log, user) {
  const recipients = log.recipients || [];
  const totalSent = recipients.filter((recipient) => recipient.status === 'sent').length;
  const totalFailed = recipients.filter((recipient) => recipient.status === 'failed').length;
  const batchStatus = log.batchStatus || (totalSent === 0
    ? 'failed'
    : totalFailed ? 'completed-with-errors' : 'completed');
  const hasRetryableResults = recipients.some((recipient) => (
    recipient.status === 'cancelled' ||
    (recipient.status === 'failed' && recipient.retryable)
  ));
  const hasLegacyJobFailure = log.mailJobId
    && !log.mailJobStatus
    && recipients.some((recipient) => recipient.status === 'failed');
  const canResume = Boolean(
    log.mailJobId &&
    String(log.sentBy || '').toLowerCase() === String(user?.correo || '').toLowerCase() &&
    log.mailJobStatus !== 'queued' &&
    log.mailJobStatus !== 'processing' &&
    Date.now() - new Date(log.updatedAt || log.createdAt).getTime() < MAIL_JOB_RESUME_WINDOW_MS &&
    (hasRetryableResults || hasLegacyJobFailure),
  );
  return {
    id: String(log._id),
    mailJobId: log.mailJobId ? String(log.mailJobId) : '',
    canResume,
    sentBy: log.sentBy,
    templateKey: log.templateKey,
    templateName: log.templateName,
    year: log.year,
    month: log.month,
    subject: log.asuntoResuelto || '',
    recipientCount: recipients.length,
    totalEnviados: totalSent,
    totalFallidos: totalFailed,
    totalInciertos: recipients.filter((recipient) => recipient.status === 'unknown').length,
    totalCancelados: recipients.filter((recipient) => recipient.status === 'cancelled').length,
    batchStatus,
    createdAt: log.createdAt,
    recipients: recipients.map((recipient) => ({
      agencyId: String(recipient.agencyId),
      agencyName: recipient.agencyName,
      correo: recipient.correo,
      status: recipient.status,
      error: recipient.error || '',
      retryable: Boolean(recipient.retryable),
      attachedFiles: (recipient.attachedFiles || []).map(({ code, driveId, nombre }) => ({ code, driveId, nombre })),
    })),
  };
}

function serializeHistoryDetail(log, user) {
  return {
    ...serializeHistoryLog(log, user),
    message: log.cuerpoResuelto || '',
    archivosGlobales: log.archivosGlobales || [],
    recipients: (log.recipients || []).map((recipient) => ({
      agencyId: String(recipient.agencyId),
      agencyName: recipient.agencyName,
      correo: recipient.correo,
      status: recipient.status,
      gmailMessageId: recipient.gmailMessageId || '',
      error: recipient.error || '',
      retryable: Boolean(recipient.retryable),
      attachedFiles: recipient.attachedFiles || [],
    })),
  };
}

/* ────────────────────────────────────────────────────────────
   POST /api/maillogs
   Guarda el resultado de un lote de envíos.
   Body esperado:
   {
     templateKey, templateName,
     year, month,
     asuntoResuelto, cuerpoResuelto,
     archivosGlobales: [{ driveId, nombre }],
     recipients: [
       {
         agencyId, agencyName, correo,
         status: 'sent' | 'failed',
         gmailMessageId?,
         error?,
         attachedFiles: [{ code, driveId, nombre }]
       }
     ]
   }
──────────────────────────────────────────────────────────── */
async function createMailLog(req, res) {
  try {
    const {
      templateKey,
      templateName,
      year,
      month,
      asuntoResuelto,
      cuerpoResuelto,
      archivosGlobales = [],
      recipients = [],
    } = req.body;

    if (!templateKey || !templateName) {
      return res.status(400).json({ error: 'templateKey y templateName son requeridos.' });
    }
    if (!Array.isArray(recipients) || recipients.length === 0) {
      return res.status(400).json({ error: 'El campo recipients no puede estar vacío.' });
    }

    const log = new MailLog({
      sentBy:          req.user.correo,
      templateKey,
      templateName,
      year,
      month,
      asuntoResuelto,
      cuerpoResuelto,
      archivosGlobales,
      recipients,
    });

    await log.save();
    res.status(201).json(log);
  } catch (err) {
    logError('No se pudo guardar el historial de envío', err);
    setAuditError(res, err);
    res.status(500).json({ error: err.message || 'No se pudo guardar el log de envío.' });
  }
}

/* ────────────────────────────────────────────────────────────
   GET /api/maillogs
   Lista los lotes del usuario autenticado (paginado).
   Query params: page, limit, templateKey, year, month, batchStatus, search, from, to
──────────────────────────────────────────────────────────── */
async function getMailLogs(req, res) {
  try {
    const {
      page = 1,
      limit = 20,
      templateKey,
      year,
      month,
      batchStatus,
      search,
      from,
      to,
    } = req.query;

    const parsedPage = Number(page);
    const parsedLimit = Number(limit);
    if (!Number.isSafeInteger(parsedPage) || parsedPage < 1 || parsedPage > 1000000) {
      return res.status(400).json({ message: 'page debe ser un entero positivo.' });
    }
    if (!Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > MAX_HISTORY_LIMIT) {
      return res.status(400).json({ message: `limit debe ser un entero entre 1 y ${MAX_HISTORY_LIMIT}.` });
    }
    if (year !== undefined && (!/^\d{4}$/.test(String(year)) || Number(year) < 1900 || Number(year) > 2100)) {
      return res.status(400).json({ message: 'year debe ser un año entre 1900 y 2100.' });
    }
    if (month !== undefined && (!/^\d{1,2}$/.test(String(month)) || Number(month) < 1 || Number(month) > 12)) {
      return res.status(400).json({ message: 'month debe ser un número entre 1 y 12.' });
    }
    const batchStatuses = batchStatus === undefined
      ? []
      : (Array.isArray(batchStatus) ? batchStatus : [batchStatus])
        .flatMap((value) => String(value).split(','))
        .map((value) => value.trim())
        .filter(Boolean);
    if (batchStatuses.some((status) => !MAIL_LOG_STATUSES.has(status))) {
      return res.status(400).json({ message: 'batchStatus no es un estado de envío válido.' });
    }
    if (search !== undefined && (typeof search !== 'string' || search.trim().length > 120)) {
      return res.status(400).json({ message: 'search debe contener hasta 120 caracteres.' });
    }
    const fromDate = parseHistoryDate(from, 'from');
    const toDate = parseHistoryDate(to, 'to', true);
    if (fromDate?.error) return res.status(400).json({ message: fromDate.error });
    if (toDate?.error) return res.status(400).json({ message: toDate.error });
    if (fromDate && toDate && fromDate >= toDate) {
      return res.status(400).json({ message: 'from debe ser anterior o igual a to.' });
    }

    const filter = ['admin', 'developer', 'organizador'].includes(req.user.rol)
      ? {}
      : { sentBy: req.user.correo };
    if (templateKey)  filter.templateKey  = templateKey;
    if (batchStatuses.length === 1) filter.batchStatus = batchStatuses[0];
    else if (batchStatuses.length > 1) filter.batchStatus = { $in: [...new Set(batchStatuses)] };
    if (year)         filter.year         = Number(year);
    if (month)        filter.month        = Number(month);
    if (fromDate || toDate) {
      filter.createdAt = {
        ...(fromDate ? { $gte: fromDate } : {}),
        ...(toDate ? { $lt: toDate } : {}),
      };
    }
    const normalizedSearch = search?.trim();
    if (normalizedSearch) {
      const searchPattern = new RegExp(escapeRegex(normalizedSearch), 'i');
      filter.$or = [
        { templateName: searchPattern },
        { templateKey: searchPattern },
        { asuntoResuelto: searchPattern },
        { sentBy: searchPattern },
        { recipients: { $elemMatch: { agencyName: searchPattern } } },
        { recipients: { $elemMatch: { correo: searchPattern } } },
      ];
    }

    const skip  = (parsedPage - 1) * parsedLimit;
    const total = await MailLog.countDocuments(filter);
    const logs  = await MailLog.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(parsedLimit)
      .select('mailJobId mailJobStatus sentBy templateKey templateName year month asuntoResuelto recipients.agencyId recipients.agencyName recipients.correo recipients.status recipients.error recipients.retryable recipients.attachedFiles totalEnviados totalFallidos batchStatus createdAt updatedAt');

    const getKind = await getMailKinds(logs);
    return res.json({
      total,
      page: parsedPage,
      limit: parsedLimit,
      pages: Math.ceil(total / parsedLimit),
      data: logs.map((log) => ({ ...serializeHistoryLog(log, req.user), ...getKind(log) })),
    });
  } catch (err) {
    logError('No se pudo listar el historial de envíos', err);
    setAuditError(res, err);
    return res.status(500).json({ message: 'No se pudieron obtener los logs.' });
  }
}

/* ────────────────────────────────────────────────────────────
   GET /api/maillogs/:id
   Detalle completo de un lote (incluye todos los recipients).
──────────────────────────────────────────────────────────── */
async function getMailLogById(req, res) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(404).json({ message: 'No se encontró el registro de envío.' });
    }
    const filter = { _id: req.params.id };
    if (!['admin', 'developer', 'organizador'].includes(req.user.rol)) {
      filter.sentBy = req.user.correo;
    }
    const log = await MailLog.findOne(filter);
    if (!log) return res.status(404).json({ message: 'No se encontró el registro de envío.' });
    return res.json(serializeHistoryDetail(log, req.user));
  } catch (err) {
    logError('No se pudo obtener el registro de envío', err);
    setAuditError(res, err);
    return res.status(500).json({ message: 'No se pudo obtener el registro de envío.' });
  }
}

async function getMailLogByJobId(req, res) {
  try {
    if (!mongoose.isValidObjectId(req.params.jobId)) {
      return res.status(404).json({ error: 'Log no encontrado.' });
    }
    const log = await MailLog.findOne({
      mailJobId: req.params.jobId,
      sentBy: req.user.correo,
    });
    if (!log) return res.status(404).json({ error: 'Log no encontrado.' });
    return res.json(log);
  } catch (err) {
    logError('No se pudo recuperar el historial del envío', err);
    setAuditError(res, err);
    return res.status(500).json({ error: 'No se pudo recuperar el historial del envío.' });
  }
}

/* ────────────────────────────────────────────────────────────
   GET /api/maillogs/agency/:agencyId
   Historial de envíos para una agencia específica.
──────────────────────────────────────────────────────────── */
async function getMailLogsByAgency(req, res) {
  try {
    const { agencyId } = req.params;
    const { page = 1, limit = 10 } = req.query;

    const parsedPage = Number(page);
    const parsedLimit = Number(limit);
    if (!mongoose.isValidObjectId(agencyId)) {
      return res.status(400).json({ message: 'agencyId no es válido.' });
    }
    if (!Number.isInteger(parsedPage) || parsedPage < 1 || !Number.isInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > MAX_HISTORY_LIMIT) {
      return res.status(400).json({ message: 'page o limit no son válidos.' });
    }
    const filter = { sentBy: req.user.correo, 'recipients.agencyId': agencyId };
    const skip   = (parsedPage - 1) * parsedLimit;
    const total  = await MailLog.countDocuments(filter);

    const logs = await MailLog.find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(parsedLimit)
      .select('templateKey templateName year month asuntoResuelto batchStatus createdAt recipients.$');

    return res.json({ total, page: parsedPage, pages: Math.ceil(total / parsedLimit), data: logs });
  } catch (err) {
    logError('No se pudo obtener el historial de la agencia', err);
    setAuditError(res, err);
    res.status(500).json({ error: err.message || 'No se pudo obtener el historial.' });
  }
}

/* ────────────────────────────────────────────────────────────
   DELETE /api/maillogs/:id
   Elimina un registro (solo admin).
──────────────────────────────────────────────────────────── */
async function deleteMailLog(req, res) {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(404).json({ message: 'Log no encontrado.' });
    }
    if (!['admin', 'developer'].includes(req.user.rol)) {
      return res.status(403).json({ message: 'Se requiere acceso de administrador para eliminar un registro.' });
    }
    const log = await MailLog.findById(req.params.id);
    if (!log) return res.status(404).json({ error: 'Log no encontrado.' });
    await recoveryService.saveRecovery(req, 'MailLog', log._id, {
      subject: log.asuntoResuelto || log.templateName,
    });
    await log.deleteOne();
    res.json({ message: 'Log eliminado.', id: req.params.id });
  } catch (err) {
    logError('No se pudo eliminar el registro de envío', err);
    setAuditError(res, err);
    res.status(500).json({ error: err.message || 'No se pudo eliminar el log.' });
  }
}

module.exports = {
  createMailLog,
  getMailLogs,
  getMailLogById,
  getMailLogByJobId,
  getMailLogsByAgency,
  deleteMailLog,
};