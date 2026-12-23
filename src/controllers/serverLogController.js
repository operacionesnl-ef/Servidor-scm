const mongoose = require('mongoose');
const ServerEvent = require('../models/ServerEvent');
const ActivityLog = require('../models/ActivityLog');
const User = require('../models/User');
const {
  SOURCES,
  buildActivityFilter,
  buildEventFilter,
  decodeCursor,
  listMovements,
  parseActivityFilters,
  serializeActivityEntry,
  serializeServerEvent,
  summarizeActivity,
} = require('../services/activityFeed');

async function getServerLogs(req, res, next) {
  const source = req.query.source || 'activity';
  if (!['activity', 'events'].includes(source)) {
    return res.status(400).json({ success: false, message: 'source must be activity or events' });
  }
  const requestedLimit = req.query.limit === undefined ? 50 : Number(req.query.limit);
  if (!Number.isInteger(requestedLimit) || requestedLimit < 1 || requestedLimit > 100) {
    return res.status(400).json({ success: false, message: 'limit must be between 1 and 100' });
  }
  if (req.query.cursor && !mongoose.isValidObjectId(req.query.cursor)) {
    return res.status(400).json({ success: false, message: 'Invalid cursor' });
  }

  const { filters, error: filterError } = parseActivityFilters(req.query);
  if (filterError) return res.status(400).json({ success: false, message: filterError });

  try {
    const filter = source === 'activity' ? buildActivityFilter(filters) : buildEventFilter(filters);
    if (req.query.cursor) filter._id = { $lt: new mongoose.Types.ObjectId(req.query.cursor) };
    if (source === 'activity') {
      const results = await ActivityLog.find(filter)
        .sort({ _id: -1 })
        .limit(requestedLimit + 1)
        .select('accion descripcion modulo tipo resultado duracionMs agencyId detalle.method detalle.path '
          + 'detalle.statusCode detalle.error fecha ultimaFecha veces usuarioNombre usuarioCorreo')
        .lean();
      const hasMore = results.length > requestedLimit;
      const events = results.slice(0, requestedLimit).map((entry) => ({
        ...serializeActivityEntry(entry),
        id: String(entry._id),
        type: 'request',
        action: entry.accion,
        at: entry.fecha,
        lastAt: entry.ultimaFecha,
        count: entry.veces,
        actor: { name: entry.usuarioNombre, email: entry.usuarioCorreo },
        detail: {
          method: entry.detalle?.method,
          path: entry.detalle?.path,
          statusCode: entry.detalle?.statusCode,
        },
      }));
      return res.json({
        events,
        nextCursor: hasMore ? events[events.length - 1].id : null,
      });
    }

    const results = await ServerEvent.find(filter)
      .sort({ _id: -1 })
      .limit(requestedLimit + 1)
      .select('e j s c n at u level category message agencyId details')
      .lean();
    const hasMore = results.length > requestedLimit;
    const page = results.slice(0, requestedLimit);
    const userIds = [...new Set(page.map((event) => event.u && String(event.u)).filter(Boolean))];
    const users = userIds.length
      ? await User.find({ _id: { $in: userIds } }).select('nombre correo').lean()
      : [];
    const usersById = new Map(users.map((user) => [String(user._id), {
      name: user.nombre,
      email: user.correo,
    }]));
    const events = page.map((event) => ({
      ...serializeServerEvent(event),
      id: String(event._id),
      type: event.e,
      at: event.at,
      ...(event.u ? { actor: usersById.get(String(event.u)) || null } : {}),
      ...(event.j ? { jobId: String(event.j) } : {}),
      ...(event.s ? { status: event.s } : {}),
      ...(event.c != null ? { completed: event.c } : {}),
      ...(event.n != null ? { total: event.n } : {}),
    }));

    return res.json({
      events,
      nextCursor: hasMore ? events[events.length - 1].id : null,
    });
  } catch (error) {
    return next(error);
  }
}

/** Bitácora unificada de movimientos por persona y por sistema. */
async function getMovements(req, res, next) {
  const limit = req.query.limit === undefined ? 50 : Number(req.query.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    return res.status(400).json({ message: 'limit debe ser un número entre 1 y 100.' });
  }
  if (req.query.source && !Object.hasOwn(SOURCES, req.query.source)) {
    return res.status(400).json({ message: `source debe ser ${Object.keys(SOURCES).join(', ')}.` });
  }
  const cursor = decodeCursor(req.query.cursor);
  if (!cursor) return res.status(400).json({ message: 'El cursor no es válido.' });
  const { filters, error } = parseActivityFilters(req.query);
  if (error) return res.status(400).json({ message: error });
  try {
    return res.json(await listMovements({ filters, limit, cursor, source: req.query.source }));
  } catch (requestError) {
    return next(requestError);
  }
}

async function getActivitySummary(req, res, next) {
  const days = req.query.days === undefined ? 7 : Number(req.query.days);
  if (!Number.isInteger(days) || days < 1 || days > 90) {
    return res.status(400).json({ message: 'days debe ser un número entre 1 y 90.' });
  }
  try {
    return res.json(await summarizeActivity(days));
  } catch (error) {
    return next(error);
  }
}

module.exports = { getActivitySummary, getMovements, getServerLogs };