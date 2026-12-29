'use strict';

const mongoose = require('mongoose');
const ActivityLog = require('../models/ActivityLog');
const AuthSession = require('../models/AuthSession');
const { SOURCES, attachNames, listMovements, mergeSameAction } = require('./activityFeed');

/*
 * Cuándo se conectó cada persona y qué hizo, para Control de usuarios. Todo se lee de lo que ya se guarda
 * (AuthSession, ActivityLog y AgencyHistory): aquí no se escribe nada.
 */
// La sesión anota su uso cada minuto; con más margen seguiría «en línea» quien ya cerró la pestaña.
const ONLINE_MS = 5 * 60 * 1000;
// Entrar o marcar un aviso como leído no es un movimiento.
const NOT_A_MOVEMENT = ['sesiones', 'notificaciones'];
const PERSON_SOURCES = ['activity', 'history'];
// Lo justo para unir una solicitud con el historial que ella misma escribió.
const LAST_RECORDS = 5;

const VIEWS = {
  movements: { excludedModules: NOT_A_MOVEMENT },
  connections: { module: 'sesiones' },
};

const newest = (dates) => dates.filter(Boolean).reduce((last, date) => (
  !last || new Date(date) > new Date(last) ? date : last
), null);

function serializeMovement({
  id, at, label, summary, module, outcome, agencyId, agencyName, error,
}) {
  return {
    id, at, label, module, outcome,
    ...(summary && summary !== label ? { summary } : {}),
    ...(agencyId ? { agencyId } : {}),
    ...(agencyName ? { agencyName } : {}),
    ...(error ? { error } : {}),
  };
}

async function getLastMovement(userId) {
  const filters = { userId, outcome: 'ok', excludedModules: NOT_A_MOVEMENT };
  const batches = await Promise.all(PERSON_SOURCES.map(async (name) => {
    const documents = await SOURCES[name].fetch(filters)
      .sort(name === 'history' ? { createdAt: -1 } : { _id: -1 })
      .limit(LAST_RECORDS)
      .lean();
    return documents.map((document) => ({ id: String(document._id), ...SOURCES[name].toItem(document) }));
  }));
  // Los registros antiguos no traen módulo: se conoce al describirlos.
  const items = batches.flat().filter(({ module }) => !NOT_A_MOVEMENT.includes(module));
  return mergeSameAction(items).sort((left, right) => new Date(right.at) - new Date(left.at))[0] || null;
}

/** Por persona: si está en línea, cuándo se le vio por última vez y su último movimiento. */
async function getUsersActivity(users, now = new Date()) {
  const sessions = await AuthSession.find({ expiresAt: { $gt: now }, absoluteExpiresAt: { $gt: now } })
    .select('userId userIdString lastActivityAt')
    .lean();
  const sessionActivity = new Map();
  for (const { userId, userIdString, lastActivityAt } of sessions) {
    const id = userIdString || String(userId);
    sessionActivity.set(id, newest([sessionActivity.get(id), lastActivityAt]));
  }

  const entries = await Promise.all(users.map(async (user) => {
    const id = String(user._id);
    const [lastRequest, lastMovement] = await Promise.all([
      ActivityLog.findOne({ usuario: user._id }).sort({ _id: -1 }).select('ultimaFecha fecha').lean(),
      getLastMovement(user._id),
    ]);
    const lastUse = sessionActivity.get(id);
    return {
      id,
      online: Boolean(lastUse) && now - new Date(lastUse) < ONLINE_MS,
      lastSeenAt: newest([
        lastUse, lastRequest?.ultimaFecha || lastRequest?.fecha, user.autenticacion?.ultimoAcceso, lastMovement?.at,
      ]),
      lastMovement,
    };
  }));
  await attachNames(entries.map(({ lastMovement }) => lastMovement).filter(Boolean));

  return new Map(entries.map(({ id, lastMovement, ...activity }) => [id, {
    ...activity,
    lastMovement: lastMovement && serializeMovement(lastMovement),
  }]));
}

/** Movimientos o conexiones de una persona, de lo más reciente a lo más antiguo. */
async function listUserActivity(userId, { view, limit, cursor }) {
  const { items, nextCursor } = await listMovements({
    filters: { userId: new mongoose.Types.ObjectId(String(userId)), ...VIEWS[view] },
    limit,
    cursor,
    source: PERSON_SOURCES,
  });
  return { items: items.map(serializeMovement), nextCursor };
}

module.exports = { VIEWS, getUsersActivity, listUserActivity };
