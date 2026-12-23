const mongoose = require('mongoose');
const ServerEvent = require('../models/ServerEvent');
const { sanitizeAuditValue } = require('./auditSanitizer');
const { logEvent } = require('./consoleLogger');
const { getEventCategory, getEventLevel } = require('./serverEventCatalog');

// Campos con columna propia; el resto se conserva saneado en `details`.
const COLUMN_FIELDS = new Set([
  'userId', 'jobId', 'status', 'completed', 'total', 'level', 'message', 'error', 'agencyId',
]);

function logConsoleEvent(event, details = {}) {
  logEvent(event, { timestamp: new Date().toISOString(), ...details });
}

function validIdOrUndefined(value) {
  return value && mongoose.isValidObjectId(value) ? value : undefined;
}

async function logServerEvent(event, details = {}) {
  const at = new Date();
  const message = String(details.message || details.error || '').slice(0, 1000);
  const extra = Object.fromEntries(Object.entries(details).filter(([key, value]) => (
    !COLUMN_FIELDS.has(key) && value !== undefined
  )));
  const summary = {
    at: at.toISOString(),
    e: event,
    ...(details.userId ? { u: String(details.userId) } : {}),
    ...(details.jobId ? { j: String(details.jobId) } : {}),
    ...(details.status ? { s: details.status } : {}),
    ...(details.completed != null ? { c: details.completed } : {}),
    ...(details.total != null ? { n: details.total } : {}),
    ...(message ? { message } : {}),
  };

  try {
    await ServerEvent.create({
      e: event,
      u: validIdOrUndefined(details.userId),
      j: validIdOrUndefined(details.jobId),
      s: details.status,
      c: details.completed,
      n: details.total,
      level: details.level || getEventLevel(event, details.status),
      category: getEventCategory(event),
      ...(message ? { message } : {}),
      agencyId: validIdOrUndefined(details.agencyId),
      ...(Object.keys(extra).length ? { details: sanitizeAuditValue(extra) } : {}),
      at,
    });
  } catch (error) {
    logEvent('event_store_failed', {
      at: summary.at,
      message: `No se guardó el evento ${event}: ${error.message}`,
    });
  }

  logConsoleEvent(event, summary);
}

module.exports = { logConsoleEvent, logServerEvent };
