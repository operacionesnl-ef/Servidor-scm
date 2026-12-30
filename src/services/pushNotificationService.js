'use strict';

const webpush = require('web-push');
const Subscription = require('../models/Subscription');
const User = require('../models/User');
const { getRecipientFilter } = require('../utils/notificationAudience');
const { getNotificationInfo } = require('../utils/notificationCatalog');

const PUSH_TIMEOUT_MS = 15 * 1000;

/** Fallos que pueden resolverse solos: sin respuesta, demasiadas peticiones o error del servicio push. */
function isTemporaryFailure({ statusCode }) {
  return !statusCode || statusCode === 429 || statusCode >= 500;
}

/** `retry` indica que no llegó a ningún dispositivo, pero vale la pena volver a intentarlo. */
async function deliverPush(subscriptions, notification) {
  if (!subscriptions.length) return { total: 0, sent: 0, retry: false };

  const info = getNotificationInfo(notification.type);
  const payload = JSON.stringify({
    title: notification.title,
    body: notification.body,
    url: notification.url || '/notificaciones',
    ...(notification.tag ? { tag: notification.tag } : {}),
    ...(notification.type ? { type: notification.type, actionLabel: info.actionLabel } : {}),
    ...(notification.id ? { id: notification.id } : {}),
    // Lo momentáneo se cierra solo en el dispositivo; la cuenta regresiva, al llegar la hora (`until`).
    ...(info.momentary ? { momentary: true } : {}),
    ...(notification.until ? { until: notification.until } : {}),
    ...(notification.silent ? { silent: true } : {}),
    // Con EFCORE a la vista basta el aviso dentro de la pantalla: ya está en el centro.
    ...(notification.inFeed ? { inFeed: true } : {}),
  });
  // Sin TTL, un "tu visita es en 30 minutos" podía llegar días después al encender el equipo.
  const options = {
    TTL: Math.max(60, Math.round(notification.ttl ?? info.ttl)),
    urgency: notification.urgency || info.urgency,
    timeout: PUSH_TIMEOUT_MS,
  };

  let retry = false;
  let removed = 0;
  const results = await Promise.all(subscriptions.map(async (subscription) => {
    try {
      await webpush.sendNotification({
        endpoint: subscription.endpoint,
        expirationTime: subscription.expirationTime,
        keys: subscription.keys,
      }, payload, options);
      return true;
    } catch (error) {
      if (error.statusCode === 404 || error.statusCode === 410) {
        removed += 1; // El dispositivo ya no existe: no cuenta como envío fallido.
        await Subscription.deleteOne({ _id: subscription._id });
      } else {
        retry ||= isTemporaryFailure(error);
        console.error('[Push] Error enviando notificación:', subscription._id, error.statusCode, error.body || error.message);
      }
      return false;
    }
  }));

  const sent = results.filter(Boolean).length;
  return { total: subscriptions.length - removed, sent, retry: retry && !sent };
}

async function sendPushToUser(userId, notification) {
  if (!userId) return { total: 0, sent: 0, retry: false };
  const subscriptions = await Subscription.find({ userId }).lean();
  return deliverPush(subscriptions, notification);
}

/** `target`: { audience, targetRoles, targetUserIds }, como en Notification. */
async function sendPushToAudience(target, notification) {
  const users = await User.find(getRecipientFilter(target)).select('_id').lean();
  if (!users.length) return { total: 0, sent: 0 };

  const subscriptions = await Subscription.find({
    userId: { $in: users.map((user) => user._id) },
  }).lean();
  return deliverPush(subscriptions, notification);
}

module.exports = { sendPushToAudience, sendPushToUser };
