'use strict';

const CalendarEvent = require('../models/CalendarEvent');
const Notification = require('../models/Notification');
const ScheduledNotice = require('../models/ScheduledNotice');
const Subscription = require('../models/Subscription');
const User = require('../models/User');
const { getMexicoPeriod } = require('../utils/notificationUtils');
const { MOMENTARY_TYPES, getBaseType, getNotificationInfo } = require('../utils/notificationCatalog');
const { isRecipient } = require('../utils/notificationAudience');
const { PROFILE_FIELDS, getUserProfile } = require('../utils/userProfile');
const { getWorkerStatus } = require('../utils/workerStatus');
const { DAY_MS } = require('../utils/pushSchedule');

const MAX_SENT = 50;
const STATS_DAYS = 30;
// Los avisos sin tipo son de antes de que existieran los tipos: también los usaba el sistema, con estos títulos.
const OLD_SYSTEM_TITLES = /^((Actualización|Verificación) de archivos (completada|con incidencias)|Período de archivos actualizado)$/;
const IS_ANNOUNCEMENT = {
  audience: { $ne: 'personal' },
  $or: [{ notificationType: 'announcement' }, { notificationType: null, title: { $not: OLD_SYSTEM_TITLES } }],
};

const TYPE_LABELS = {
  visit_attendance_confirmation: 'Confirmar quién asiste a la visita',
  visit_scheduled: 'Visita programada',
  visit_changed: 'Visita cambiada',
  visit_changed_authorized: 'Visita cambiada y autorizada',
  visit_cancelled: 'Visita cancelada',
  visit_authorized: 'Visita autorizada',
  visit_not_authorized: 'Visita no autorizada',
  visit_attendance_confirmed: 'Asistencia confirmada',
  agency_assigned: 'Agencia asignada',
  agency_unassigned: 'Agencia retirada',
  agency_updated: 'Datos de agencia actualizados',
  agency_files_missing: 'Archivos faltantes',
  agency_files_updated: 'Archivos completos',
  process_completed: 'Proceso terminado',
  process_issues: 'Proceso con incidencias',
  process_failed: 'Proceso fallido',
};

/** Quiénes recibieron un aviso y quiénes lo leyeron. Quien llegó después no lo ve. */
function getReaders(notice, users) {
  const readIds = new Set((notice.readBy || []).map(String));
  return users
    .filter((user) => isRecipient(user, notice) && !(user.createdAt > notice.createdAt))
    .map((user) => ({ id: String(user._id), nombre: user.nombre, rol: user.rol, perfil: getUserProfile(user), read: readIds.has(String(user._id)) }));
}

function getAudienceInfo({ audience, targetRoles = [], targetUserIds = [] }) {
  return { audience, roles: targetRoles, userIds: targetUserIds.map(String) };
}

function serializeSent(notice, users, now) {
  const readers = getReaders(notice, users);
  const isVisible = !notice.visibleUntil || notice.visibleUntil > now;
  return {
    id: String(notice._id),
    title: notice.title,
    message: notice.message,
    severity: notice.severity,
    ...getAudienceInfo(notice),
    actionUrl: notice.actionUrl || '',
    actorName: notice.actorName || '',
    createdAt: notice.createdAt,
    visibleUntil: notice.visibleUntil || notice.expiresAt,
    status: notice.withdrawnAt ? 'withdrawn' : isVisible ? 'visible' : 'expired',
    isScheduled: Boolean(notice.scheduledNoticeId),
    recipients: readers.length,
    read: readers.filter(({ read }) => read).length,
    devices: notice.devices || null,
  };
}

function serializeScheduled(notice) {
  return {
    id: String(notice._id),
    title: notice.title,
    message: notice.message,
    severity: notice.severity,
    ...getAudienceInfo(notice),
    actionUrl: notice.actionUrl || '',
    sendPush: notice.sendPush,
    visibleDays: notice.visibleDays,
    repeat: notice.repeat,
    startAt: notice.startAt,
    endsAt: notice.endsAt,
    status: notice.status,
    nextRunAt: notice.nextRunAt,
    lastRunAt: notice.lastRunAt || null,
    runs: notice.runs,
    lastError: notice.lastError || '',
    createdByName: notice.createdByName || '',
  };
}

/** Avisos personales que generó el sistema, por tipo. Los momentáneos se borran solos y no se cuentan. */
async function getTypeStats(now) {
  const isStatus = (...statuses) => ({ $sum: { $cond: [{ $in: ['$push.status', statuses] }, 1, 0] } });
  const groups = await Notification.aggregate([
    {
      $match: {
        audience: 'personal',
        createdAt: { $gte: new Date(now.getTime() - STATS_DAYS * DAY_MS) },
        notificationType: { $nin: [...MOMENTARY_TYPES, null] },
      },
    },
    {
      $group: {
        _id: '$notificationType',
        total: { $sum: 1 },
        read: { $sum: { $cond: [{ $gt: [{ $size: { $ifNull: ['$readBy', []] } }, 0] }, 1, 0] } },
        sent: isStatus('sent'),
        waiting: isStatus('pending', 'sending'),
        skipped: isStatus('skipped'),
        failed: isStatus('failed'),
        lastAt: { $max: '$createdAt' },
      },
    },
  ]);
  const byType = new Map();
  for (const { _id, lastAt, ...counts } of groups) {
    const type = getBaseType(_id);
    const current = byType.get(type) || {
      type, label: TYPE_LABELS[type] || type, usesPush: getNotificationInfo(type).push, lastAt,
    };
    for (const [key, value] of Object.entries(counts)) current[key] = (current[key] || 0) + value;
    if (lastAt > current.lastAt) current.lastAt = lastAt;
    byType.set(type, current);
  }
  return [...byType.values()].sort((left, right) => right.lastAt - left.lastAt);
}

/** Procesos que mandan avisos solos: cuándo revisaron por última vez y qué tienen pendiente. */
async function getAutomations(users, deviceOwners, now) {
  const { year, month } = getMexicoPeriod(now);
  const period = `${year}-${String(month).padStart(2, '0')}`;
  const upcoming = { authorized: true, consultantId: { $ne: null }, 'reminders.enabled': true, startAt: { $gt: now } };
  const [visits, nextVisit, waiting] = await Promise.all([
    CalendarEvent.countDocuments(upcoming),
    CalendarEvent.findOne(upcoming).sort({ startAt: 1 }).select('startAt').lean(),
    Notification.countDocuments({ 'push.dueAt': { $exists: true } }),
  ]);
  const digestUsers = users.filter(({ _id, rol }) => (
    ['admin', 'developer', 'consultor'].includes(rol) && deviceOwners.has(String(_id))
  ));
  return [
    { key: 'visit_reminders', ...getWorkerStatus('visit_reminders'), pending: visits, nextAt: nextVisit?.startAt || null },
    {
      key: 'monthly_digest',
      ...getWorkerStatus('monthly_digest'),
      period,
      sent: digestUsers.filter(({ lastPushReminderPeriod }) => lastPushReminderPeriod === period).length,
      total: digestUsers.length,
    },
    { key: 'push_delivery', ...getWorkerStatus('push_delivery'), pending: waiting },
    { key: 'scheduled_notices', ...getWorkerStatus('scheduled_notices') },
  ];
}

function findActiveUsers() {
  return User.find({ status: 'activo' })
    .select(`nombre rol ${PROFILE_FIELDS} createdAt lastPushReminderPeriod`)
    .sort({ nombre: 1 })
    .lean();
}

async function getAnnouncementOverview(now = new Date()) {
  const [users, owners, sent, scheduled, types] = await Promise.all([
    findActiveUsers(),
    Subscription.distinct('userId'),
    Notification.find(IS_ANNOUNCEMENT).sort({ createdAt: -1 }).limit(MAX_SENT).lean(),
    ScheduledNotice.find().sort({ createdAt: -1 }).lean(),
    getTypeStats(now),
  ]);
  const deviceOwners = new Set(owners.map(String));
  return {
    users: users.map((user) => ({
      id: String(user._id), nombre: user.nombre, rol: user.rol, hasDevice: deviceOwners.has(String(user._id)),
    })),
    sent: sent.map((notice) => serializeSent(notice, users, now)),
    scheduled: scheduled.map(serializeScheduled),
    system: { days: STATS_DAYS, automations: await getAutomations(users, deviceOwners, now), types },
  };
}

/** Lectura persona por persona, o null si el aviso no existe. */
async function getAnnouncementReaders(id) {
  const notice = await Notification.findOne({ _id: id, ...IS_ANNOUNCEMENT }).lean();
  return notice && getReaders(notice, await findActiveUsers());
}

module.exports = { IS_ANNOUNCEMENT, getAnnouncementOverview, getAnnouncementReaders, serializeScheduled };
