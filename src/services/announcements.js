'use strict';

const mongoose = require('mongoose');
const Notification = require('../models/Notification');
const ScheduledNotice = require('../models/ScheduledNotice');
const { sendPushToAudience } = require('./pushNotificationService');
const { logServerEvent } = require('../utils/serverLogger');
const { ROLES } = require('../utils/notificationAudience');
const { REPEATS, getNextRun } = require('../utils/noticeSchedule');
const { trackWorkerRun } = require('../utils/workerStatus');
const { DAY_MS } = require('../utils/pushSchedule');

const POLL_MS = 30 * 1000;
const MAX_VISIBLE_DAYS = 180;
let pollTimer = null;
let running = null;

function isText(value, maxLength) {
  return typeof value === 'string' && Boolean(value.trim()) && value.trim().length <= maxLength;
}

/** Solo pantallas de EFCORE: nunca una dirección externa. */
function isInternalPath(value) {
  return typeof value === 'string' && value.length <= 500 && /^\/(?![/\\])[^\s\\]*$/.test(value);
}

/** Contenido y destinatarios, iguales al publicar ahora y al programar. Devuelve { error } o { value }. */
function validateAnnouncement(body) {
  const {
    title, message, severity = 'low', audience = 'all', roles = [], userIds = [], actionUrl = '', sendPush = true, visibleDays = MAX_VISIBLE_DAYS,
  } = body || {};
  if (!isText(title, 160) || !isText(message, 2000)
    || !['low', 'medium', 'high'].includes(severity) || !['all', 'admin', 'targeted'].includes(audience)) {
    return { error: 'Indica un título, mensaje, gravedad y audiencia válidos.' };
  }
  const isTargeted = audience === 'targeted';
  if (isTargeted) {
    const isValid = Array.isArray(roles) && Array.isArray(userIds)
      && roles.every((role) => ROLES.includes(role))
      && userIds.every((id) => typeof id === 'string' && /^[a-f\d]{24}$/i.test(id));
    if (!isValid || !(roles.length + userIds.length)) return { error: 'Elige al menos un rol o un usuario.' };
  }
  if (actionUrl && !isInternalPath(actionUrl)) return { error: 'La pantalla que abre el aviso no es válida.' };
  if (typeof sendPush !== 'boolean') return { error: 'Indica si el aviso suena en los dispositivos.' };
  if (!Number.isInteger(visibleDays) || visibleDays < 1 || visibleDays > MAX_VISIBLE_DAYS) {
    return { error: `El aviso puede estar visible de 1 a ${MAX_VISIBLE_DAYS} días.` };
  }
  return {
    value: {
      title: title.trim(),
      message: message.trim(),
      severity,
      audience,
      targetRoles: isTargeted ? [...new Set(roles)] : [],
      targetUserIds: isTargeted ? [...new Set(userIds)].map((id) => new mongoose.Types.ObjectId(id)) : [],
      actionUrl: actionUrl || null,
      sendPush,
      visibleDays,
    },
  };
}

function parseDate(value) {
  const date = typeof value === 'string' && value ? new Date(value) : new Date(NaN);
  return Number.isNaN(date.getTime()) ? null : date;
}

function validateSchedule(body, now = new Date()) {
  const { startAt, endsAt, repeat = 'none' } = body || {};
  const start = parseDate(startAt);
  const end = endsAt && repeat !== 'none' ? parseDate(endsAt) : null;
  if (!start || !REPEATS.includes(repeat) || (endsAt && repeat !== 'none' && !end)) {
    return { error: 'Indica una fecha y una repetición válidas.' };
  }
  const schedule = { startAt: start, endsAt: end, repeat };
  // Un ciclo puede haber empezado antes (al editarlo): sale en su siguiente turno.
  const nextRunAt = getNextRun(schedule, new Date(Math.max(now.getTime(), start.getTime() - 1)));
  if (!nextRunAt) {
    return { error: repeat === 'none' ? 'La fecha de envío ya pasó.' : 'Con esas fechas el aviso no saldría ninguna vez.' };
  }
  return { value: { ...schedule, nextRunAt } };
}

/** Publica el aviso y, si se pidió, lo envía a los dispositivos. Un fallo del push no deshace el aviso. */
async function publishAnnouncement(values, author, { scheduledNoticeId, idempotencyKey } = {}) {
  const { sendPush, visibleDays, ...content } = values;
  const notification = await Notification.create({
    ...content,
    notificationType: 'announcement',
    visibleUntil: new Date(Date.now() + visibleDays * DAY_MS),
    ...(author.nombre ? { actorName: author.nombre } : {}),
    createdBy: author._id,
    ...(scheduledNoticeId ? { scheduledNoticeId } : {}),
    ...(idempotencyKey ? { idempotencyKey } : {}),
  });
  if (!sendPush) return { notification, push: null };

  let push = { total: 0, sent: 0 };
  try {
    const { total, sent } = await sendPushToAudience(content, {
      title: notification.title,
      body: notification.message,
      url: notification.actionUrl || '/notificaciones',
      tag: `announcement-${notification._id}`,
      inFeed: true,
      ...(content.severity === 'high' ? { urgency: 'high' } : {}),
    });
    push = { total, sent };
    await Notification.updateOne({ _id: notification._id }, { $set: { devices: push } }, { timestamps: false });
  } catch (error) {
    void logServerEvent('push_failed', { userId: author._id, message: error.message });
  }
  return { notification, push };
}

async function runScheduledNotice(notice, now) {
  const {
    _id, title, message, severity, audience, targetRoles, targetUserIds, actionUrl, sendPush, visibleDays, createdBy, createdByName, nextRunAt,
  } = notice;
  try {
    await publishAnnouncement(
      { title, message, severity, audience, targetRoles, targetUserIds, actionUrl, sendPush, visibleDays },
      { _id: createdBy, nombre: createdByName },
      { scheduledNoticeId: _id, idempotencyKey: `scheduled-notice:${_id}:${nextRunAt.getTime()}` },
    );
  } catch (error) {
    // 11000: otro proceso ya publicó esta salida; solo falta pasar a la siguiente.
    if (error.code !== 11000) {
      const lastError = String(error.message).slice(0, 300);
      await ScheduledNotice.updateOne({ _id }, { $set: { lastError } });
      // Se reintenta en cada vuelta: la misma falla se registra una sola vez.
      if (lastError !== notice.lastError) void logServerEvent('notification_failed', { userId: createdBy, message: error.message, notificationType: 'announcement' });
      return false;
    }
  }
  // Si el servidor estuvo detenido varias salidas, se envía una sola y se sigue con la próxima.
  const next = getNextRun(notice, now);
  const { modifiedCount } = await ScheduledNotice.updateOne(
    { _id, nextRunAt },
    {
      $set: { nextRunAt: next, lastRunAt: now, lastError: '', ...(next ? {} : { status: 'finished' }) },
      $inc: { runs: 1 },
    },
  );
  return modifiedCount === 1;
}

/** Envía los avisos programados que ya tocan. */
async function dispatchScheduledNotices(now = new Date()) {
  const due = await ScheduledNotice.find({ status: 'active', nextRunAt: { $lte: now } }).sort({ nextRunAt: 1 }).lean();
  let sent = 0;
  for (const notice of due) {
    if (await runScheduledNotice(notice, now)) sent += 1;
  }
  return { due: due.length, sent };
}

function runScheduler() {
  running ||= trackWorkerRun('scheduled_notices', () => dispatchScheduledNotices())
    .catch((error) => { console.error('[Notifications] No se pudieron revisar los avisos programados:', error.message); })
    .finally(() => { running = null; });
  return running;
}

function startAnnouncementScheduler() {
  if (pollTimer) return pollTimer;
  void runScheduler();
  pollTimer = setInterval(runScheduler, POLL_MS);
  pollTimer.unref?.();
  return pollTimer;
}

module.exports = {
  dispatchScheduledNotices, publishAnnouncement, startAnnouncementScheduler, validateAnnouncement, validateSchedule,
};
