const { createHash } = require('node:crypto');
const mongoose = require('mongoose');
const ActivityLog = require('../models/ActivityLog');
const { createRecoverySnapshot, sanitizeAuditValue } = require('../utils/auditSanitizer');
const { getActivityLogExpiryDate, getMovementExpiryDate } = require('../utils/activityLogRetention');
const { describeActivity, isRoutineRead } = require('../utils/activityCatalog');
const { logEvent, logRequest } = require('../utils/consoleLogger');
const { logServerEvent } = require('../utils/serverLogger');

const MAX_ERROR_LENGTH = 500;

function withoutUndefined(value) {
  return Object.fromEntries(Object.entries(value).filter(([, item]) => item !== undefined));
}

function getAuditPath(req) {
  return `${req.baseUrl}${req.path}`.replace(
    /^\/api\/publico\/formularios\/[^/]+/,
    '/api/publico/formularios/[token]',
  );
}

function getRequestData(req, path, readOnly) {
  if (path.startsWith('/api/publico/formularios/')) {
    return req.auditRequestSummary || { hasRequestData: req.method !== 'GET' };
  }
  if (readOnly && /^\/api\/formularios\/[^/]+\/registros$/.test(path)) {
    return {
      page: req.query?.page,
      limit: req.query?.limit,
      hasSearch: Boolean(req.query?.search),
      hasMarcaFilter: Boolean(req.query?.marcaId),
      hasAgencyFilter: Boolean(req.query?.agenciaId),
      status: req.query?.estado,
    };
  }
  // De los reportes solo se guarda un resumen: su contenido y evidencias son privados.
  const isForReport = path.startsWith('/api/for-aud-amb');
  if (isForReport || path.startsWith('/api/rep')) {
    const summary = {
      reportId: req.params?.reportId,
      agencyId: req.body?.agencyId || req.query?.agencyId,
      inspectionDate: req.body?.generalData?.inspectionDate || req.query?.inspectionDate,
      status: req.body?.status,
    };
    if (!isForReport) {
      return withoutUndefined({
        ...summary,
        findingCount: Array.isArray(req.body?.findings) ? req.body.findings.length : undefined,
      });
    }
    const evidence = Array.isArray(req.body?.evidence) ? req.body.evidence : undefined;
    return withoutUndefined({
      ...summary,
      evidenceId: req.params?.evidenceId,
      imageId: req.params?.imageId,
      aspectCount: Array.isArray(req.body?.environmentalAspects)
        ? req.body.environmentalAspects.length
        : undefined,
      evidenceCount: evidence?.length,
      imageCount: evidence?.reduce((total, entry) => (
        total + (Array.isArray(entry.images) ? entry.images.length : 0)
      ), 0),
    });
  }
  return readOnly ? req.query : req.body || {};
}

function getAgencyId(req, path) {
  const fromPath = path.match(/^\/api\/(?:agencies|admin\/documentos\/asignaciones)\/([a-f\d]{24})(?:\/|$)/i)?.[1];
  const known = req.auditAgencyId ? String(req.auditAgencyId) : '';
  const candidate = fromPath || known || req.body?.agencyId || req.query?.agencyId;
  return typeof candidate === 'string' && /^[a-f\d]{24}$/i.test(candidate)
    ? new mongoose.Types.ObjectId(candidate)
    : undefined;
}

function getErrorMessage(statusCode, responseBody, error) {
  if (statusCode < 400) return undefined;
  const message = error?.message || responseBody?.message || responseBody?.error;
  return typeof message === 'string' && message ? message.slice(0, MAX_ERROR_LENGTH) : undefined;
}

function auditActivity(req, res, next) {
  const startedAt = Date.now();
  const originalJson = res.json.bind(res);
  let responseHandled = false;

  function audit(responseBody) {
    const finishedAt = new Date();
    const { method, user } = req;
    const { statusCode } = res;
    const path = getAuditPath(req);
    const readOnly = method === 'GET' || method === 'HEAD';
    const safeRequestData = sanitizeAuditValue(getRequestData(req, path, readOnly));
    const durationMs = Date.now() - startedAt;
    const errorMessage = getErrorMessage(statusCode, responseBody, res.locals?.auditError);

    logRequest({
      timestamp: finishedAt.toISOString(),
      user: user
        ? { id: String(user._id), nombre: user.nombre, correo: user.correo, status: user.status }
        : null,
      method,
      path,
      statusCode,
      durationMs,
      data: safeRequestData,
    });

    if (statusCode >= 500) {
      void logServerEvent('request_failed', {
        userId: user?._id,
        agencyId: getAgencyId(req, path),
        message: errorMessage || 'Error interno sin detalle.',
        method,
        path,
        statusCode,
        durationMs,
        stack: res.locals?.auditError?.stack?.slice(0, 1900),
      });
    }

    if (!user || (path.startsWith('/api/activity') && readOnly)) return null;

    const { label, module, type } = describeActivity(method, path);
    const routineRead = isRoutineRead(method, type);
    const detail = {
      method,
      path,
      statusCode,
      ...(errorMessage ? { error: errorMessage } : {}),
      ...(readOnly ? { query: safeRequestData } : { input: safeRequestData }),
    };
    if (req.auditRecovery) {
      const snapshot = createRecoverySnapshot(req.auditRecovery.snapshot);
      detail.recovery = {
        entity: req.auditRecovery.entity,
        snapshot,
        unavailable: snapshot === null,
      };
    }

    const action = `${method} ${path}`;
    const agencyId = getAgencyId(req, path);
    const logEntry = {
      usuario: user._id,
      usuarioNombre: user.nombre,
      usuarioCorreo: user.correo,
      accion: action,
      descripcion: `${label}${req.auditSubject ? `: ${req.auditSubject}` : ''}`.slice(0, 240),
      modulo: module,
      tipo: type,
      resultado: statusCode >= 500 ? 'error' : statusCode >= 400 ? 'rechazado' : 'ok',
      duracionMs: durationMs,
      ...(agencyId ? { agencyId } : {}),
      detalle: detail,
      fecha: finishedAt,
      ultimaFecha: finishedAt,
      veces: 1,
      ip: req.ip,
      expiresAt: routineRead ? getActivityLogExpiryDate(finishedAt) : getMovementExpiryDate(finishedAt),
    };

    const persistActivity = async () => {
      // El respaldo de un borrado se guardó antes de borrar; aquí solo se completa el resultado.
      if (req.auditLogId) {
        const { detalle, ...fields } = logEntry;
        await ActivityLog.updateOne({ _id: req.auditLogId }, {
          $set: {
            ...fields,
            ...Object.fromEntries(Object.entries(detalle).map(([key, value]) => [`detalle.${key}`, value])),
          },
        });
        return;
      }
      if (routineRead) {
        const coalesceKey = createHash('sha256')
          .update(JSON.stringify({ query: safeRequestData, statusCode }))
          .digest('hex');
        const existing = await ActivityLog.findOneAndUpdate(
          {
            usuario: user._id,
            accion: action,
            coalesceKey,
            ultimaFecha: { $gte: new Date(finishedAt.getTime() - 60_000) },
          },
          {
            $inc: { veces: 1 },
            $set: { ultimaFecha: finishedAt, ip: req.ip, expiresAt: logEntry.expiresAt },
          },
          { sort: { ultimaFecha: -1 }, new: true }
        );
        if (existing) return;
        logEntry.coalesceKey = coalesceKey;
      }
      await ActivityLog.create(logEntry);
    };

    return persistActivity().catch((error) => {
      logEvent('activity_log_failed', { timestamp: finishedAt.toISOString(), message: error.message });
    });
  }

  res.json = (responseBody) => {
    if (responseHandled) return originalJson(responseBody);
    responseHandled = true;
    const pending = audit(responseBody);
    // Un respaldo de borrado debe quedar escrito antes de confirmar; lo demás no retrasa la respuesta.
    if (pending && (req.auditRecovery || req.auditLogId)) {
      return pending.then(() => originalJson(responseBody));
    }
    const response = originalJson(responseBody);
    return pending ? pending.then(() => response) : response;
  };

  // Descargas y archivos no pasan por res.json: antes no dejaban ningún rastro.
  res.once?.('finish', () => {
    if (responseHandled) return;
    responseHandled = true;
    const isDownload = /attachment/i.test(String(res.getHeader?.('Content-Disposition') || ''));
    const isRead = req.method === 'GET' || req.method === 'HEAD';
    if (isDownload || !isRead || res.statusCode >= 400) void audit(null);
  });

  return next();
}

module.exports = auditActivity;
