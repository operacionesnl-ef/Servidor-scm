'use strict';

const Notification = require('../models/Notification');
const { publishNotificationChange } = require('./notificationEvents');
const { wakeDelivery } = require('./notificationDelivery');
const { getAgencyConsultants } = require('../utils/agencyConsultants');
const { logServerEvent } = require('../utils/serverLogger');
const { getNotificationInfo } = require('../utils/notificationCatalog');

// Alcanza para los reintentos del push (1, 5 y 15 minutos); después el aviso se borra solo.
const MOMENTARY_RETENTION_MS = 30 * 60 * 1000;

/** Las fechas terminan en "a.m.": se evita el doble punto al cerrar la frase. */
function cleanText(text, maxLength) {
  return text.replace(/([ap]\.\s?m\.)\./g, '$1').slice(0, maxLength);
}

/**
 * Guarda un aviso personal. Si su tipo se envía al dispositivo, queda en la cola de entrega
 * (notificationDelivery.js): así no se pierde si el servidor se reinicia y se agrupa con otros.
 */
async function createConsultantNotification({
  consultantId,
  title,
  message,
  detail,
  notificationType,
  actionUrl,
  agencyId,
  agencyName,
  eventAt,
  countdown,
  silent,
  idempotencyKey,
  threadKey,
  actor,
  severity,
}) {
  if (!consultantId || !title || !message || !notificationType || !idempotencyKey) return null;
  const info = getNotificationInfo(notificationType);
  const delayMs = info.delay * 1000;
  try {
    const notification = await Notification.findOneAndUpdate(
      { idempotencyKey },
      {
        $setOnInsert: {
          title: title.slice(0, 160),
          message: cleanText(message, 2000),
          ...(detail ? { detail: cleanText(detail, 300) } : {}),
          severity: severity || info.severity,
          audience: 'personal',
          recipientUserId: consultantId,
          notificationType,
          actionUrl: actionUrl || '/notificaciones',
          ...(agencyId ? { agencyId } : {}),
          ...(agencyName ? { agencyName: agencyName.slice(0, 200) } : {}),
          ...(eventAt ? { eventAt } : {}),
          ...(countdown ? { countdown } : {}),
          ...(silent ? { silent } : {}),
          ...(threadKey ? { threadKey } : {}),
          ...(actor?.nombre ? { actorName: actor.nombre } : {}),
          ...(info.push
            ? { push: { status: 'pending', attempts: 0, dueAt: new Date(Date.now() + delayMs) } }
            : {}),
          ...(info.momentary ? { expiresAt: new Date(Date.now() + MOMENTARY_RETENTION_MS) } : {}),
          idempotencyKey,
          createdBy: actor?._id || consultantId,
        },
      },
      { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true },
    );
    publishNotificationChange({ userId: consultantId });
    if (info.push) wakeDelivery(delayMs);
    return notification || null;
  } catch (error) {
    if (error.code !== 11000) {
      void logServerEvent('notification_failed', {
        userId: consultantId,
        agencyId,
        message: error.message,
        notificationType,
      });
      return null;
    }
  }
  try {
    return await Notification.findOne({ idempotencyKey });
  } catch (lookupError) {
    console.error('[Notifications] No se pudo recuperar un aviso ya registrado:', lookupError.message);
    return null;
  }
}

/** A nadie se le avisa de lo que acaba de hacer: ya lo vio en pantalla. */
function notifyConsultant(payload) {
  const actorId = payload.actor?._id;
  if (actorId && String(actorId) === String(payload.consultantId)) return Promise.resolve(null);
  return createConsultantNotification(payload);
}

/** Aviso personal para cualquier usuario, no solo consultores. */
function notifyUser({ userId, ...payload }) {
  return notifyConsultant({ ...payload, consultantId: userId });
}

async function notifyAgencyConsultants(agency, payload) {
  const recipients = getAgencyConsultants(agency);
  return Promise.all(recipients.map(({ id, role }) => {
    const isAuxiliary = role === 'auxiliary';
    return notifyConsultant({
      agencyName: agency.nombre,
      ...payload,
      consultantId: id,
      title: isAuxiliary ? payload.auxiliaryTitle || `${payload.title} · Auxiliar` : payload.title,
      message: isAuxiliary ? payload.auxiliaryMessage || payload.message : payload.message,
      detail: isAuxiliary ? payload.auxiliaryDetail || payload.detail : payload.detail,
      notificationType: isAuxiliary
        ? payload.auxiliaryNotificationType || `${payload.notificationType}_auxiliary`
        : payload.notificationType,
      idempotencyKey: `${payload.idempotencyKey}:${role}:${id}`,
    });
  }));
}

/** La persona ya hizo lo que le pedían los avisos de este asunto. */
async function resolveNotifications({ userId, threadKey }) {
  try {
    await Notification.updateMany(
      { recipientUserId: userId, threadKey, resolvedAt: { $exists: false } },
      { $set: { resolvedAt: new Date() }, $addToSet: { readBy: userId } },
      { timestamps: false },
    );
    publishNotificationChange({ userId });
  } catch (error) {
    // Lo que pidió la persona ya se guardó: solo quedaría el aviso sin cerrar.
    console.error('[Notifications] No se pudo cerrar un aviso atendido:', error.message);
  }
}

module.exports = {
  createConsultantNotification,
  notifyAgencyConsultants,
  notifyConsultant,
  notifyUser,
  resolveNotifications,
};
