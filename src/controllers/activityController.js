const mongoose = require('mongoose');
const ServerEvent = require('../models/ServerEvent');
const ActivityLog = require('../models/ActivityLog');
const { serializeActivityEntry, serializeServerEvent } = require('../services/activityFeed');
const { recordAgencyHistory } = require('../services/agencyHistory');
const { RECOVERABLE, restoreRecovery, summarizeRecovery } = require('../services/recoveryService');
const { logServerEvent } = require('../utils/serverLogger');

const canRecoverAny = (user) => ['admin', 'developer'].includes(user?.rol);

async function getActivity(req, res, next) {
  const requestedLimit = req.query.limit === undefined ? 50 : Number(req.query.limit);
  if (!Number.isInteger(requestedLimit) || requestedLimit < 1 || requestedLimit > 100) {
    return res.status(400).json({ message: 'limit debe ser un número entre 1 y 100.' });
  }
  if (req.query.cursor && !mongoose.isValidObjectId(req.query.cursor)) {
    return res.status(400).json({ message: 'El cursor del historial no es válido.' });
  }

  try {
    const filter = { usuario: req.user._id };
    if (req.query.cursor) filter._id = { $lt: new mongoose.Types.ObjectId(req.query.cursor) };

    const results = await ActivityLog.find(filter)
      .sort({ _id: -1 })
      .limit(requestedLimit + 1)
      .select('accion descripcion modulo tipo resultado duracionMs agencyId detalle fecha ultimaFecha veces ip usuarioNombre usuarioCorreo')
      .lean();
    const hasMore = results.length > requestedLimit;
    const events = results.slice(0, requestedLimit).map((event) => ({
      ...serializeActivityEntry(event),
      id: String(event._id),
      action: event.accion,
      at: event.fecha,
      lastAt: event.ultimaFecha,
      count: event.veces,
      user: { name: event.usuarioNombre, email: event.usuarioCorreo },
      detail: {
        method: event.detalle?.method,
        path: event.detalle?.path,
        statusCode: event.detalle?.statusCode,
        ...(event.detalle?.input ? { inputFields: Object.keys(event.detalle.input) } : {}),
        ...(event.detalle?.recovery ? {
          recovery: {
            entity: event.detalle.recovery.entity,
            available: Boolean(event.detalle.recovery.snapshot) && !event.detalle.recovery.restoredAt,
            restoredAt: event.detalle.recovery.restoredAt,
          },
        } : {}),
      },
    }));

    return res.json({
      events,
      nextCursor: hasMore ? events[events.length - 1].id : null,
    });
  } catch (error) {
    return next(error);
  }
}

async function getActivityById(req, res, next) {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(404).json({ message: 'No se encontró la actividad.' });
  }
  try {
    const activity = await ActivityLog.findOne({ _id: req.params.id, usuario: req.user._id })
      .select('-usuario')
      .lean();
    if (!activity) return res.status(404).json({ message: 'No se encontró la actividad.' });
    return res.json(activity);
  } catch (error) {
    return next(error);
  }
}

async function getSystemActivity(req, res, next) {
  const requestedLimit = req.query.limit === undefined ? 50 : Number(req.query.limit);
  if (!Number.isInteger(requestedLimit) || requestedLimit < 1 || requestedLimit > 100) {
    return res.status(400).json({ message: 'limit debe ser un número entre 1 y 100.' });
  }
  if (req.query.cursor && !mongoose.isValidObjectId(req.query.cursor)) {
    return res.status(400).json({ message: 'El cursor del historial no es válido.' });
  }

  try {
    const filter = {
      $or: [
        { u: req.user._id },
        { u: { $exists: false }, e: 'server_started' },
      ],
    };
    if (req.query.cursor) filter._id = { $lt: new mongoose.Types.ObjectId(req.query.cursor) };
    const results = await ServerEvent.find(filter)
      .sort({ _id: -1 })
      .limit(requestedLimit + 1)
      .select('e j s c n at level category message')
      .lean();
    const hasMore = results.length > requestedLimit;
    const events = results.slice(0, requestedLimit).map((event) => ({
      ...serializeServerEvent(event),
      id: String(event._id),
      type: event.e,
      at: event.at,
      ...(event.j ? { jobId: String(event.j) } : {}),
      ...(event.s ? { status: event.s } : {}),
      ...(event.c != null ? { completed: event.c } : {}),
      ...(event.n != null ? { total: event.n } : {}),
    }));
    return res.json({ events, nextCursor: hasMore ? events[events.length - 1].id : null });
  } catch (error) {
    return next(error);
  }
}

/** Papelera: todo lo eliminado que aún puede recuperarse, sin importar en qué tabla estaba. */
async function getRecoverableActivity(req, res, next) {
  const limit = req.query.limit === undefined ? 50 : Number(req.query.limit);
  if (!Number.isInteger(limit) || limit < 1 || limit > 100) {
    return res.status(400).json({ message: 'limit debe ser un número entre 1 y 100.' });
  }
  if (req.query.cursor && !mongoose.isValidObjectId(req.query.cursor)) {
    return res.status(400).json({ message: 'El cursor no es válido.' });
  }
  if (req.query.entity && !Object.hasOwn(RECOVERABLE, req.query.entity)) {
    return res.status(400).json({ message: `entity debe ser ${Object.keys(RECOVERABLE).join(', ')}.` });
  }
  try {
    const results = await ActivityLog.find({
      'detalle.recovery.entity': req.query.entity || { $exists: true },
      ...(canRecoverAny(req.user) ? {} : { usuario: req.user._id }),
      ...(req.query.cursor ? { _id: { $lt: new mongoose.Types.ObjectId(req.query.cursor) } } : {}),
    }).sort({ _id: -1 }).limit(limit + 1).lean();
    const page = results.slice(0, limit);
    return res.json({
      items: page.map((entry) => ({
        id: String(entry._id),
        ...summarizeRecovery(entry.detalle.recovery),
        deletedAt: entry.fecha,
        deletedBy: { name: entry.usuarioNombre || '', email: entry.usuarioCorreo || '' },
        recoverableUntil: entry.expiresAt,
      })),
      nextCursor: results.length > limit ? String(page.at(-1)._id) : null,
    });
  } catch (error) {
    return next(error);
  }
}

async function restoreActivity(req, res, next) {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(404).json({ message: 'No se encontró un respaldo recuperable.' });
  }

  try {
    // Cada persona recupera lo que borró; administración puede recuperar lo de cualquiera.
    const activity = await ActivityLog.findOne({
      _id: req.params.id,
      ...(canRecoverAny(req.user) ? {} : { usuario: req.user._id }),
    }).lean();
    const recovery = activity?.detalle?.recovery;
    if (!recovery?.snapshot || !RECOVERABLE[recovery.entity]) {
      return res.status(404).json({ message: 'No se encontró un respaldo recuperable.' });
    }
    if (recovery.restoredAt) {
      return res.status(409).json({ message: 'Este registro ya fue restaurado.' });
    }

    const restored = await restoreRecovery(activity._id, req.user);
    const { label, subject } = summarizeRecovery(recovery);
    const agencyId = recovery.entity === 'Agency' ? restored.id : recovery.snapshot.agencyId;
    req.auditSubject = [label, subject].filter(Boolean).join(' · ');
    req.auditAgencyId = agencyId;
    await logServerEvent('record_restored', {
      userId: req.user._id,
      agencyId,
      message: req.auditSubject,
      entity: recovery.entity,
      related: restored.related,
    });
    if (agencyId) {
      await recordAgencyHistory({
        agencyId,
        actor: req.user,
        action: 'record_restored',
        summary: `Se restauró: ${req.auditSubject}`.slice(0, 240),
        details: { related: restored.related },
      }).catch(() => {}); // La restauración ya se aplicó; el evento anterior la deja registrada.
    }
    return res.status(201).json({ restored: true, ...restored });
  } catch (error) {
    if (error.code === 11000) {
      return res.status(409).json({ message: 'No se puede restaurar: ya existe un registro con esos datos únicos.' });
    }
    if (error.name === 'RecoveryError') return res.status(error.statusCode).json({ message: error.message });
    return next(error);
  }
}

module.exports = {
  getActivity,
  getActivityById,
  getRecoverableActivity,
  getSystemActivity,
  restoreActivity,
};
