'use strict';

const { randomUUID } = require('node:crypto');
const Notification = require('../models/Notification');
const User = require('../models/User');
const pushNotificationService = require('./pushNotificationService');
const { logServerEvent } = require('../utils/serverLogger');
const {
  GROUPED_TYPES,
  getBaseType,
  getNotificationInfo,
  isTopicMuted,
  listNames,
} = require('../utils/notificationCatalog');
const { getDaytime } = require('../utils/pushSchedule');
const { trackWorkerRun } = require('../utils/workerStatus');

const POLL_MS = 15 * 1000;
// Si el proceso muere a mitad de un envío, otro lo retoma pasado este tiempo.
const LEASE_MS = 2 * 60 * 1000;
// Entre dos avisos que no urgen; los que lleguen mientras tanto salen juntos en el siguiente.
const MIN_GAP_MS = 10 * 60 * 1000;
const RETRY_DELAYS_MS = [1, 5, 15].map((minutes) => minutes * 60 * 1000);
const MAX_SEPARATE_PUSHES = 2;
// Un paso de la cuenta regresiva deja de servir cuando toca el siguiente.
const COUNTDOWN_STEP_TTL_S = 5 * 60;

let pollTimer = null;
let wakeTimer = null;
let wakeAt = Infinity;
let running = null;
let runAgain = false;

function isUrgent({ notificationType }) {
  return getNotificationInfo(notificationType).urgency === 'high';
}

/** Un solo push para varios avisos del mismo tipo. */
function buildGroupedPush(userId, type, entries) {
  if (entries.length === 1) return entries[0].push;
  return {
    title: GROUPED_TYPES[type].title(entries.length),
    body: `${listNames(entries.map(({ agencyName }) => agencyName)) || 'Consulta el detalle en tus notificaciones'}.`,
    url: '/notificaciones',
    tag: `${type}-${userId}`,
    type,
    inFeed: true,
  };
}

function buildSinglePush(notification, now) {
  const { eventAt, notificationType: type } = notification;
  const isReminder = /^(visit_reminder|calendar_reminder)/.test(type) && eventAt;
  return {
    // Lo momentáneo se borra solo: al abrirlo no hay nada que marcar como leído.
    ...(getNotificationInfo(type).momentary ? {} : { id: String(notification._id) }),
    title: notification.title,
    body: notification.message,
    url: notification.actionUrl,
    // Un aviso posterior sobre lo mismo reemplaza al anterior en el dispositivo.
    tag: notification.threadKey || `aviso-${notification._id}`,
    type,
    inFeed: true,
    ...(isReminder ? { ttl: (new Date(eventAt).getTime() - now.getTime()) / 1000 } : {}),
    ...(notification.countdown ? { until: new Date(eventAt).getTime() } : {}),
    ...(notification.silent ? { silent: true, ttl: COUNTDOWN_STEP_TTL_S } : {}),
  };
}

/** Reparte los avisos listos en los push que se van a enviar. */
function buildPushes(userId, notifications, now = new Date()) {
  const single = (notification) => ({
    notifications: [notification], push: buildSinglePush(notification, now),
  });
  const separate = [];
  const byType = new Map();
  for (const notification of notifications) {
    const type = getBaseType(notification.notificationType);
    if (Object.hasOwn(GROUPED_TYPES, type)) {
      byType.set(type, [...(byType.get(type) || []), notification]);
    } else {
      separate.push(single(notification));
    }
  }
  const grouped = [...byType].map(([type, items]) => ({
    notifications: items,
    push: buildGroupedPush(userId, type, items.map((item) => ({
      agencyName: item.agencyName, push: buildSinglePush(item, now),
    }))),
  }));
  if (grouped.length <= MAX_SEPARATE_PUSHES) return [...separate, ...grouped];

  const items = grouped.flatMap((entry) => entry.notifications);
  return [...separate, {
    notifications: items,
    push: {
      title: `Tienes ${items.length} avisos nuevos`,
      body: `${grouped.map(({ push }) => push.title).join(' · ')}.`,
      url: '/notificaciones',
      tag: `resumen-${userId}`,
      inFeed: true,
      urgency: items.some(isUrgent) ? 'high' : 'normal',
    },
  }];
}

/** Motivo por el que un aviso ya no debe sonar, o '' si sigue vigente. */
function getSkipReason(notification, userId, newestIdByThread, now) {
  if ((notification.readBy || []).some((id) => String(id) === String(userId))) return 'read';
  const { threadKey, eventAt, notificationType: type } = notification;
  if (threadKey && newestIdByThread.get(threadKey) !== String(notification._id)) return 'superseded';
  const graceMs = getBaseType(type) === 'visit_started' ? getNotificationInfo(type).ttl * 1000 : 0;
  if (eventAt && new Date(eventAt).getTime() + graceMs < now.getTime()) return 'expired';
  const age = now.getTime() - new Date(notification.createdAt).getTime();
  return age > getNotificationInfo(type).ttl * 1000 ? 'expired' : '';
}

/** El aviso más reciente de cada hilo, aunque ya se haya enviado o no lleve push. */
async function getNewestIdByThread(userId, notifications) {
  const threadKeys = [...new Set(notifications.map(({ threadKey }) => threadKey).filter(Boolean))];
  if (!threadKeys.length) return new Map();
  const related = await Notification.find({ recipientUserId: userId, threadKey: { $in: threadKeys } })
    .select('threadKey createdAt')
    .sort({ createdAt: 1, _id: 1 })
    .lean();
  return new Map(related.map(({ threadKey, _id }) => [threadKey, String(_id)]));
}

function updatePush(notifications, update) {
  if (!notifications.length) return null;
  return Notification.updateMany(
    { _id: { $in: notifications.map(({ _id }) => _id) } },
    update,
    { timestamps: false },
  );
}

function finish(notifications, status, values = {}) {
  return updatePush(notifications, {
    $set: {
      'push.status': status,
      ...Object.fromEntries(Object.entries(values).map(([key, value]) => [`push.${key}`, value])),
    },
    $unset: { 'push.dueAt': 1, 'push.claim': 1 },
  });
}

/** Cuándo puede sonar de nuevo un aviso que no urge para esta persona. */
async function getNextTurn(userId, now) {
  const last = await Notification.findOne({
    recipientUserId: userId,
    silent: { $ne: true }, // Lo que no suena no hace esperar a los demás.
    'push.sentAt': { $gt: new Date(now.getTime() - MIN_GAP_MS) },
  }).sort({ 'push.sentAt': -1 }).select('push.sentAt').lean();
  return getDaytime(last ? new Date(last.push.sentAt.getTime() + MIN_GAP_MS) : now);
}

async function selectBatch(userId, now) {
  const waiting = (await Notification.find({
    recipientUserId: userId, 'push.dueAt': { $exists: true },
  }).select('+push').lean())
    .filter(({ push }) => push.status === 'pending' || push.dueAt <= now);
  const isDue = ({ push }) => push.dueAt <= now;
  const urgent = waiting.filter((item) => isUrgent(item) && isDue(item));
  const normal = waiting.filter((item) => !isUrgent(item));
  if (!normal.some(isDue)) return urgent;

  const nextTurn = await getNextTurn(userId, now);
  if (nextTurn <= now) return [...urgent, ...normal];
  await Notification.updateMany(
    { _id: { $in: normal.map(({ _id }) => _id) }, 'push.dueAt': { $lt: nextTurn } },
    { $set: { 'push.dueAt': nextTurn, 'push.status': 'pending' } },
    { timestamps: false },
  );
  return urgent;
}

/** Reserva los avisos para que dos procesos no envíen el mismo. */
async function claimBatch(batch, now) {
  const claim = randomUUID();
  await Notification.updateMany(
    {
      _id: { $in: batch.map(({ _id }) => _id) },
      'push.dueAt': { $exists: true },
      $or: [{ 'push.status': 'pending' }, { 'push.dueAt': { $lte: now } }],
    },
    {
      $set: {
        'push.status': 'sending', 'push.claim': claim, 'push.dueAt': new Date(now.getTime() + LEASE_MS),
      },
    },
    { timestamps: false },
  );
  return Notification.find({ 'push.claim': claim }).select('+push').sort({ createdAt: 1 }).lean();
}

async function sendOne(userId, { notifications, push }, now) {
  const attempts = Math.max(...notifications.map((item) => item.push?.attempts || 0)) + 1;
  let result;
  try {
    result = await pushNotificationService.sendPushToUser(userId, push);
  } catch (error) {
    result = { total: 1, sent: 0, retry: true, reason: error.message };
  }
  if (result.sent) {
    await finish(notifications, 'sent', { attempts, sentAt: now });
    return 1;
  }
  if (!result.total) {
    await finish(notifications, 'skipped', { reason: 'no_device' });
    return 0;
  }
  if (result.retry && attempts <= RETRY_DELAYS_MS.length) {
    await updatePush(notifications, {
      $set: {
        'push.status': 'pending',
        'push.attempts': attempts,
        'push.dueAt': new Date(now.getTime() + RETRY_DELAYS_MS[attempts - 1]),
      },
      $unset: { 'push.claim': 1 },
    });
    return 0;
  }
  await finish(notifications, 'failed', { attempts, reason: 'undelivered' });
  void logServerEvent('push_failed', {
    userId, message: result.reason || 'Ningún dispositivo recibió el aviso.', attempts,
  });
  return 0;
}

async function deliverToUser(userId, now) {
  const batch = await selectBatch(userId, now);
  if (!batch.length) return 0;
  const claimed = await claimBatch(batch, now);
  if (!claimed.length) return 0;
  const user = await User.findOne({ _id: userId, status: 'activo' }).select('rol mutedPushTopics').lean();
  if (!user) {
    await finish(claimed, 'skipped', { reason: 'inactive_user' });
    return 0;
  }

  const newestIdByThread = await getNewestIdByThread(userId, claimed);
  const ready = [];
  const skipped = new Map();
  for (const notification of claimed) {
    const isMuted = isTopicMuted(user, getNotificationInfo(notification.notificationType).topic);
    const reason = isMuted ? 'muted' : getSkipReason(notification, userId, newestIdByThread, now);
    if (reason) skipped.set(reason, [...(skipped.get(reason) || []), notification]);
    else ready.push(notification);
  }
  for (const [reason, items] of skipped) await finish(items, 'skipped', { reason });

  let sent = 0;
  for (const entry of buildPushes(userId, ready, now)) sent += await sendOne(userId, entry, now);
  return sent;
}

/** Envía todo lo que ya toca. El resultado queda guardado en cada aviso. */
async function deliverDuePushes(now = new Date()) {
  const userIds = await Notification.distinct('recipientUserId', { 'push.dueAt': { $lte: now } });
  let sent = 0;
  for (const userId of userIds) {
    try {
      sent += await deliverToUser(userId, now);
    } catch (error) {
      // Lo de esta persona se reintenta en la siguiente vuelta; no detiene a las demás.
      void logServerEvent('push_failed', { userId, message: error.message });
    }
  }
  return { recipients: userIds.length, sent };
}

function runDelivery() {
  if (running) {
    runAgain = true;
    return running;
  }
  running = trackWorkerRun('push_delivery', () => deliverDuePushes())
    .catch((error) => { console.error('[Push] No se pudo revisar la cola de avisos:', error.message); })
    .finally(() => {
      running = null;
      if (!runAgain) return;
      runAgain = false;
      void runDelivery();
    });
  return running;
}

/** Adelanta la siguiente revisión de la cola; sin llamarla, corre sola cada 15 segundos. */
function wakeDelivery(delayMs = 0) {
  if (!pollTimer) return;
  const at = Date.now() + delayMs;
  if (at >= wakeAt) return;
  clearTimeout(wakeTimer);
  wakeAt = at;
  wakeTimer = setTimeout(() => {
    wakeAt = Infinity;
    void runDelivery();
  }, delayMs + 50);
  wakeTimer.unref?.();
}

function startNotificationDelivery() {
  if (pollTimer) return pollTimer;
  pollTimer = setInterval(runDelivery, POLL_MS);
  pollTimer.unref?.();
  void runDelivery();
  return pollTimer;
}

function stopNotificationDelivery() {
  clearInterval(pollTimer);
  clearTimeout(wakeTimer);
  pollTimer = null;
  wakeAt = Infinity;
}

module.exports = {
  buildGroupedPush,
  buildPushes,
  deliverDuePushes,
  startNotificationDelivery,
  stopNotificationDelivery,
  wakeDelivery,
};
