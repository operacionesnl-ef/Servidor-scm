'use strict';

const mongoose = require('mongoose');
const ActivityLog = require('../models/ActivityLog');
const Agency = require('../models/Agency');
const AgencyHistory = require('../models/AgencyHistory');
const ServerEvent = require('../models/ServerEvent');
const User = require('../models/User');
const { describeActivity } = require('../utils/activityCatalog');
const { getEventCategory, getEventLabel, getEventLevel } = require('../utils/serverEventCatalog');

const OUTCOMES = new Set(['ok', 'rechazado', 'error']);
const LEVELS = new Set(['info', 'warning', 'error']);
const HISTORY_CLOCK_MARGIN_MS = 250;
const UNKNOWN_DURATION_MS = 5000; // Registros anteriores a que se guardara la duración.
const VISIT_HISTORY = /^(monthly_|calendar_)/;
const NOT_ROUTINE_READ = {
  $or: [
    { tipo: { $exists: true, $ne: 'consulta' } },
    { tipo: { $exists: false }, accion: { $not: /^(GET|HEAD) / } },
  ],
};

// Eventos que ya aparecen como acción de la persona. Las consultas de rutina fallidas sí se muestran aquí.
const NOT_SHOWN_AS_ACTION = {
  e: { $nin: ['session_started', 'record_restored'] },
  $nor: [{ e: 'request_failed', u: { $exists: true }, 'details.method': { $nin: ['GET', 'HEAD'] } }],
};

function escapeRegex(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function parseDay(value, endOfDay) {
  if (value === undefined || value === '') return null;
  const date = /^\d{4}-\d{2}-\d{2}$/.test(value)
    ? new Date(`${value}T${endOfDay ? '23:59:59.999' : '00:00:00.000'}-06:00`)
    : new Date(NaN);
  return Number.isNaN(date.getTime()) ? undefined : date;
}

/** Valida los filtros comunes. Devuelve { error } si alguno no es válido. */
function parseActivityFilters(query = {}) {
  const filters = {};
  for (const key of ['userId', 'agencyId']) {
    if (!query[key]) continue;
    if (!/^[a-f\d]{24}$/i.test(String(query[key]))) return { error: `${key} no es válido.` };
    filters[key] = new mongoose.Types.ObjectId(String(query[key]));
  }
  if (query.module) {
    if (!/^[a-z0-9_]{1,40}$/.test(String(query.module))) return { error: 'module no es válido.' };
    filters.module = String(query.module);
  }
  if (query.outcome) {
    if (!OUTCOMES.has(query.outcome)) return { error: 'outcome debe ser ok, rechazado o error.' };
    filters.outcome = query.outcome;
  }
  if (query.level) {
    if (!LEVELS.has(query.level)) return { error: 'level debe ser info, warning o error.' };
    filters.level = query.level;
  }
  filters.from = parseDay(query.from, false);
  filters.to = parseDay(query.to, true);
  if (filters.from === undefined || filters.to === undefined) {
    return { error: 'Las fechas deben tener formato YYYY-MM-DD.' };
  }
  if (query.q) filters.q = new RegExp(escapeRegex(String(query.q).trim().slice(0, 80)), 'i');
  return { filters };
}

function dateRange({ from, to }) {
  return from || to ? { ...(from ? { $gte: from } : {}), ...(to ? { $lte: to } : {}) } : null;
}

function outcomeFilter(outcome) {
  // Los registros anteriores no traen `resultado`; se deduce del código HTTP.
  const ranges = { ok: { $lt: 400 }, rechazado: { $gte: 400, $lt: 500 }, error: { $gte: 500 } };
  return { 'detalle.statusCode': ranges[outcome] };
}

function buildActivityFilter(filters, { movementsOnly = false } = {}) {
  const conditions = [];
  const range = dateRange(filters);
  if (filters.userId) conditions.push({ usuario: filters.userId });
  if (filters.agencyId) conditions.push({ agencyId: filters.agencyId });
  if (filters.module) conditions.push({ modulo: filters.module });
  if (filters.excludedModules) conditions.push({ modulo: { $nin: filters.excludedModules } });
  if (filters.outcome) conditions.push(outcomeFilter(filters.outcome));
  if (filters.level) conditions.push(outcomeFilter({ info: 'ok', warning: 'rechazado', error: 'error' }[filters.level]));
  if (range) conditions.push({ fecha: range });
  if (filters.q) {
    conditions.push({
      $or: ['descripcion', 'accion', 'usuarioNombre', 'usuarioCorreo'].map((field) => ({ [field]: filters.q })),
    });
  }
  if (movementsOnly) conditions.push(NOT_ROUTINE_READ);
  return conditions.length ? { $and: conditions } : {};
}

function buildEventFilter(filters) {
  const range = dateRange(filters);
  const level = filters.level || { ok: 'info', rechazado: 'warning', error: 'error' }[filters.outcome];
  return {
    ...(filters.userId ? { u: filters.userId } : {}),
    ...(filters.agencyId ? { agencyId: filters.agencyId } : {}),
    ...(filters.module ? { category: filters.module } : {}),
    ...(level ? { level } : {}),
    ...(range ? { at: range } : {}),
    ...(filters.q ? { $or: [{ e: filters.q }, { message: filters.q }] } : {}),
  };
}

function buildHistoryFilter(filters) {
  const range = dateRange(filters);
  return {
    ...(filters.userId ? { actorId: filters.userId } : {}),
    ...(filters.agencyId ? { agencyId: filters.agencyId } : {}),
    ...(filters.module === 'visitas' ? { action: VISIT_HISTORY } : {}),
    ...(filters.module === 'agencias' ? { action: { $not: VISIT_HISTORY } } : {}),
    ...(range ? { createdAt: range } : {}),
    ...(filters.q ? { $or: [{ summary: filters.q }, { actorName: filters.q }] } : {}),
  };
}

function serializeActivityEntry(entry) {
  const [method, path] = String(entry.accion || '').split(' ');
  const described = entry.descripcion && entry.modulo ? null : describeActivity(method, path);
  const statusCode = entry.detalle?.statusCode;
  return {
    label: entry.descripcion || described.label,
    module: entry.modulo || described.module,
    kind: entry.tipo || described?.type || describeActivity(method, path).type,
    outcome: entry.resultado
      || (statusCode >= 500 ? 'error' : statusCode >= 400 ? 'rechazado' : 'ok'),
    ...(entry.duracionMs != null ? { durationMs: entry.duracionMs } : {}),
    ...(entry.agencyId ? { agencyId: String(entry.agencyId) } : {}),
    ...(entry.detalle?.error ? { error: entry.detalle.error } : {}),
  };
}

function serializeServerEvent(event) {
  return {
    label: getEventLabel(event.e),
    level: event.level || getEventLevel(event.e, event.s),
    category: event.category || getEventCategory(event.e),
    ...(event.message ? { message: event.message } : {}),
    ...(event.agencyId ? { agencyId: String(event.agencyId) } : {}),
    ...(event.details ? { details: event.details } : {}),
  };
}

const SOURCES = {
  activity: {
    fetch: (filters) => ActivityLog.find(buildActivityFilter(filters, { movementsOnly: true }))
      .select('usuario usuarioNombre usuarioCorreo accion descripcion modulo tipo resultado duracionMs agencyId '
        + 'detalle.statusCode detalle.error detalle.recovery.entity detalle.recovery.restoredAt fecha'),
    toItem: (entry) => ({
      ...serializeActivityEntry(entry),
      source: 'activity',
      origin: 'usuario',
      at: entry.fecha,
      actor: { id: String(entry.usuario), name: entry.usuarioNombre || '', email: entry.usuarioCorreo || '' },
      statusCode: entry.detalle?.statusCode,
      ...(entry.detalle?.recovery?.entity ? {
        recovery: {
          entity: entry.detalle.recovery.entity,
          restoredAt: entry.detalle.recovery.restoredAt || null,
        },
      } : {}),
    }),
  },
  history: {
    // El historial solo contiene cambios aplicados: no aporta a filtros de error.
    applies: (filters) => (!filters.module || ['agencias', 'visitas'].includes(filters.module))
      && (!filters.outcome || filters.outcome === 'ok')
      && (!filters.level || filters.level === 'info'),
    fetch: (filters) => AgencyHistory.find(buildHistoryFilter(filters)),
    toItem: (entry) => ({
      source: 'history',
      origin: 'usuario',
      label: entry.summary,
      module: VISIT_HISTORY.test(entry.action) ? 'visitas' : 'agencias',
      outcome: 'ok',
      at: entry.createdAt,
      actor: { id: String(entry.actorId), name: entry.actorName || '', email: entry.actorEmail || '' },
      agencyId: String(entry.agencyId),
      details: entry.details,
    }),
  },
  system: {
    fetch: (filters) => ServerEvent.find({ $and: [buildEventFilter(filters), NOT_SHOWN_AS_ACTION] }),
    toItem: (event) => {
      const { level, category, ...data } = serializeServerEvent(event);
      return {
        ...data,
        source: 'system',
        origin: 'sistema',
        module: category,
        outcome: { info: 'ok', warning: 'rechazado', error: 'error' }[level],
        at: event.at,
        ...(event.u ? { actor: { id: String(event.u) } } : {}),
        ...(event.j ? { jobId: String(event.j) } : {}),
        ...(event.s ? { status: event.s } : {}),
        ...(event.c != null ? { completed: event.c } : {}),
        ...(event.n != null ? { total: event.n } : {}),
      };
    },
  },
};

function decodeCursor(value) {
  if (!value) return {};
  try {
    const parsed = JSON.parse(Buffer.from(String(value), 'base64url').toString('utf8'));
    const valid = parsed && typeof parsed === 'object' && Object.entries(parsed).every(([source, id]) => (
      Object.hasOwn(SOURCES, source) && /^[a-f\d]{24}$/i.test(id)
    ));
    return valid ? parsed : null;
  } catch {
    return null;
  }
}

/** Une la solicitud con el historial que ella misma generó, para mostrar un solo movimiento. */
function mergeSameAction(items) {
  const consumed = new Set();
  for (const item of items) {
    if (item.source !== 'activity' || !item.agencyId || item.outcome !== 'ok') continue;
    // El historial se escribe mientras se atiende la solicitud: entre su inicio y su fin.
    const finishedAt = new Date(item.at).getTime();
    const from = finishedAt - (item.durationMs ?? UNKNOWN_DURATION_MS) - HISTORY_CLOCK_MARGIN_MS;
    const distance = (candidate) => Math.abs(new Date(candidate.at).getTime() - finishedAt);
    const [match] = items.filter((candidate) => {
      const at = new Date(candidate.at).getTime();
      return candidate.source === 'history'
        && !consumed.has(candidate)
        && candidate.agencyId === item.agencyId
        && candidate.actor.id === item.actor.id
        && at >= from
        && at <= finishedAt + HISTORY_CLOCK_MARGIN_MS;
    }).sort((left, right) => distance(left) - distance(right));
    if (!match) continue;
    consumed.add(match);
    item.summary = match.label;
    if (match.details) item.details = match.details;
  }
  return items.filter((item) => !consumed.has(item));
}

async function attachNames(items) {
  const agencyIds = [...new Set(items.map((item) => item.agencyId).filter(Boolean))];
  const userIds = [...new Set(items.filter((item) => item.actor?.id && !item.actor.name).map((item) => item.actor.id))];
  const [agencies, users] = await Promise.all([
    agencyIds.length ? Agency.find({ _id: { $in: agencyIds } }).select('nombre').lean() : [],
    userIds.length ? User.find({ _id: { $in: userIds } }).select('nombre correo').lean() : [],
  ]);
  const agencyNames = new Map(agencies.map((agency) => [String(agency._id), agency.nombre]));
  const usersById = new Map(users.map((user) => [String(user._id), user]));
  for (const item of items) {
    if (item.agencyId) item.agencyName = agencyNames.get(item.agencyId) || '';
    const user = usersById.get(item.actor?.id);
    if (user) item.actor = { id: item.actor.id, name: user.nombre, email: user.correo };
  }
  return items;
}

/**
 * Bitácora única: acciones de personas, cambios en agencias y eventos del sistema.
 * Cada fuente avanza con su propio cursor, así que ningún registro se omite entre páginas.
 * `source` limita la consulta a una fuente o a una lista de ellas.
 */
async function listMovements({ filters, limit, cursor, source }) {
  const names = Object.keys(SOURCES).filter((name) => (
    (!source || [].concat(source).includes(name)) && (!SOURCES[name].applies || SOURCES[name].applies(filters))
  ));
  const batches = await Promise.all(names.map(async (name) => {
    const query = SOURCES[name].fetch(filters);
    if (cursor[name]) query.where({ _id: { $lt: new mongoose.Types.ObjectId(cursor[name]) } });
    const documents = await query.sort({ _id: -1 }).limit(limit + 1).lean();
    return documents.map((document) => ({ id: String(document._id), ...SOURCES[name].toItem(document) }));
  }));
  const pool = batches.flat().sort((left, right) => (left.id < right.id ? 1 : left.id > right.id ? -1 : 0));
  const page = pool.slice(0, limit);
  const nextCursor = { ...cursor };
  for (const item of page) nextCursor[item.source] = item.id;

  return {
    items: await attachNames(mergeSameAction(page)),
    nextCursor: pool.length > limit
      ? Buffer.from(JSON.stringify(nextCursor)).toString('base64url')
      : null,
  };
}

async function summarizeActivity(days, now = new Date()) {
  const since = new Date(now.getTime() - days * 24 * 60 * 60 * 1000);
  const isRead = {
    $and: [
      { $regexMatch: { input: '$accion', regex: /^(GET|HEAD) / } },
      { $in: [{ $ifNull: ['$tipo', 'consulta'] }, ['consulta']] },
    ],
  };
  const isError = { $gte: ['$detalle.statusCode', 500] };
  const [users, modules, failures, events] = await Promise.all([
    ActivityLog.aggregate([
      { $match: { fecha: { $gte: since } } },
      {
        $group: {
          _id: '$usuario',
          name: { $last: '$usuarioNombre' },
          email: { $last: '$usuarioCorreo' },
          movements: { $sum: { $cond: [isRead, 0, 1] } },
          reads: { $sum: { $cond: [isRead, '$veces', 0] } },
          errors: { $sum: { $cond: [isError, 1, 0] } },
          lastAt: { $max: '$ultimaFecha' },
        },
      },
      { $sort: { movements: -1, reads: -1 } },
      { $limit: 100 },
    ]),
    ActivityLog.aggregate([
      { $match: { $and: [{ fecha: { $gte: since }, modulo: { $exists: true } }, NOT_ROUTINE_READ] } },
      { $group: { _id: '$modulo', movements: { $sum: 1 } } },
      { $sort: { movements: -1 } },
    ]),
    ActivityLog.aggregate([
      { $match: { fecha: { $gte: since }, 'detalle.statusCode': { $gte: 500 } } },
      { $sort: { _id: 1 } },
      {
        $group: {
          _id: { $ifNull: ['$descripcion', '$accion'] },
          count: { $sum: '$veces' },
          lastError: { $last: '$detalle.error' },
          lastAt: { $max: '$ultimaFecha' },
        },
      },
      { $sort: { count: -1 } },
      { $limit: 20 },
    ]),
    ServerEvent.aggregate([
      { $match: { at: { $gte: since } } },
      { $group: { _id: { event: '$e', level: { $ifNull: ['$level', 'info'] } }, count: { $sum: 1 }, lastAt: { $max: '$at' } } },
      { $sort: { count: -1 } },
    ]),
  ]);
  return {
    since,
    days,
    users: users.map(({ _id, ...user }) => ({ id: String(_id), ...user })),
    modules: modules.map(({ _id, movements }) => ({ module: _id, movements })),
    failures: failures.map(({ _id, ...failure }) => ({ action: _id, ...failure })),
    systemEvents: events.map(({ _id, ...event }) => ({
      event: _id.event, label: getEventLabel(_id.event), level: _id.level, ...event,
    })),
  };
}

module.exports = {
  SOURCES,
  attachNames,
  buildActivityFilter,
  buildEventFilter,
  decodeCursor,
  listMovements,
  mergeSameAction,
  parseActivityFilters,
  serializeActivityEntry,
  serializeServerEvent,
  summarizeActivity,
};
