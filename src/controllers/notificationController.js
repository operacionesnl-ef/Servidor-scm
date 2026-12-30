'use strict';

const mongoose = require('mongoose');
const Agency = require('../models/Agency');
const AgencyMonthlyFiles = require('../models/AgencyMonthlyFiles');
const AgencyMonthlyInspection = require('../models/AgencyMonthlyInspection');
const AgencyRefreshJob = require('../models/AgencyRefreshJob');
const CalendarEvent = require('../models/CalendarEvent');
const ErickFolderJob = require('../models/ErickFolderJob');
const MailJob = require('../models/MailJob');
const Notification = require('../models/Notification');
const User = require('../models/User');
const { getAgencyConsultantFilter } = require('../utils/agencyConsultants');
const {
  isChangeForUser,
  publishNotificationChange,
  subscribeToNotificationChanges,
} = require('../services/notificationEvents');
const { getTeamActivity } = require('../services/teamActivity');
const { getVisitCountdowns } = require('../services/visitCountdown');
const {
  buildNotificationFeed,
  getMexicoPeriod,
  serializeAnnouncement,
} = require('../utils/notificationUtils');
const { getSharedAudiences } = require('../utils/notificationAudience');
const { getGroupFilter } = require('../utils/notificationGroups');
const { MOMENTARY_TYPES } = require('../utils/notificationCatalog');
const { PROFILE_FIELDS, getUserProfile } = require('../utils/userProfile');

const ACTIVE_STATUSES = ['queued', 'processing'];
const RECENT_COMPLETION_DAYS = 7;
const MAX_FEED_NOTIFICATIONS = 200;
const RECENT_PANEL_NOTIFICATIONS = 20;
const MAX_PANEL_NOTIFICATIONS = 60;
const MAX_QUICK_VIEW_HIDDEN_NOTIFICATIONS = 1000;
const REMINDER_ID_PATTERN = /^reminder:\d{4}-\d{2}:[a-f\d]{24}$/i;
const PENDING_GROUP_ID_PATTERN = /^pending_(?:files|schedule|authorization):(?:global|admin|consultant:[a-f\d]{24}):\d{4}-\d{2}$/i;
const JOB_ID_PATTERN = /^job:(refresh|integrity|mail|erick):[a-f\d]{24}$/i;
const ACTIVITY_ID_PATTERN = /^activit(?:y|ies):[a-f\d]{24}$/i;
const MAX_READ_IDS = 500;
// Margen para que una pantalla abierta lo reciba, aunque consulte cada 30 segundos.
const MOMENTARY_WINDOW_MS = 60 * 1000;
const UNREAD_CATEGORIES = ['reminder', 'personal', 'system', 'activity'];

function isQuickViewNotificationId(id) {
  return mongoose.isValidObjectId(id)
    || REMINDER_ID_PATTERN.test(id)
    || PENDING_GROUP_ID_PATTERN.test(id)
    || JOB_ID_PATTERN.test(id)
    || ACTIVITY_ID_PATTERN.test(id);
}

function isAdministrator(user) {
  return ['admin', 'developer'].includes(user.rol);
}

/** Avisos que esta persona puede leer o eliminar. */
function getOwnAudiences(user) {
  return [
    ...getSharedAudiences(user),
    { audience: 'personal', recipientUserId: user._id },
  ];
}

function getPeriodKey({ year, month }) {
  return `${year}-${String(month).padStart(2, '0')}`;
}

/** Ids de los pendientes que ve esta persona en el período (los construye notificationUtils). */
function getPendingGroupIds(user, period) {
  const key = getPeriodKey(period);
  const scope = user.rol === 'consultor' ? `consultant:${user._id}` : 'global';
  return [
    `pending_files:${scope}:${key}`,
    `pending_schedule:${scope}:${key}`,
    ...(user.rol === 'consultor' ? [] : [`pending_authorization:admin:${key}`]),
  ];
}

/** Lo que cabe en la campana: pendientes resumidos, procesos en curso, lo reciente y lo que falta leer. */
function buildPanel(feed, items) {
  const notices = items
    .filter((item) => ['personal', 'system', 'activity'].includes(item.category))
    .sort((left, right) => new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime());
  const visible = notices
    .filter((item, index) => index < RECENT_PANEL_NOTIFICATIONS || !item.read || item.needsAction)
    .slice(0, MAX_PANEL_NOTIFICATIONS);
  return {
    counts: feed.counts,
    pending: items
      .filter((item) => item.category === 'reminder')
      .map(({ relatedItems, ...item }) => item),
    processes: items.filter((item) => item.category === 'process'),
    items: visible,
    hasMore: notices.length > visible.length,
  };
}

/** Perfil visible de quien provocó cada aviso, para su avatar. */
async function getActorProfiles(announcements) {
  const ids = [...new Set(announcements
    .filter(({ actorName, createdBy }) => actorName && createdBy)
    .map(({ createdBy }) => String(createdBy)))];
  if (!ids.length) return new Map();
  const people = await User.find({ _id: { $in: ids } }).select(PROFILE_FIELDS).lean();
  return new Map(people.map((person) => [String(person._id), getUserProfile(person)]));
}

/** Nombres de agencias que ya no están en la lista del usuario (por ejemplo, las que dejó de atender). */
async function getAgencyNames(agencies, announcements) {
  const names = new Map(agencies.map((agency) => [String(agency._id), agency.nombre]));
  const missing = [...new Set(announcements
    .filter((item) => item.agencyId && !item.agencyName && !names.has(String(item.agencyId)))
    .map((item) => String(item.agencyId)))];
  if (missing.length) {
    const others = await Agency.find({ _id: { $in: missing } }).select('_id nombre').lean();
    others.forEach((agency) => names.set(String(agency._id), agency.nombre));
  }
  return names;
}

/** Recordatorios que acaban de salir: la campana los anuncia una vez y no los guarda. */
async function getMoments(userId, now) {
  const moments = await Notification.find({
    audience: 'personal',
    recipientUserId: userId,
    notificationType: { $in: MOMENTARY_TYPES },
    createdAt: { $gte: new Date(now.getTime() - MOMENTARY_WINDOW_MS) },
    // La cuenta regresiva ya se ve en pantalla: sus avisos son solo para el dispositivo.
    countdown: { $ne: true },
    readBy: { $ne: userId },
  }).sort({ createdAt: -1 }).lean();
  return moments.map((notification) => serializeAnnouncement(notification, userId, { now }));
}

function streamNotificationEvents(req, res) {
  res.status(200);
  res.set({
    'Cache-Control': 'no-cache, no-transform',
    Connection: 'keep-alive',
    'Content-Type': 'text/event-stream; charset=utf-8',
    'X-Accel-Buffering': 'no',
  });
  res.flushHeaders?.();
  if (res.write('retry: 3000\n\n') === false) {
    res.destroy();
    return;
  }

  let closed = false;
  const cleanup = () => {
    if (closed) return;
    closed = true;
    clearInterval(heartbeat);
    unsubscribe();
  };
  const writeEvent = (event) => {
    if (closed || res.destroyed) return;
    if (res.write(event) === false) res.destroy();
  };
  const sendChange = (change) => {
    if (isChangeForUser(change, req.user)) writeEvent('event: change\ndata: {}\n\n');
  };
  const unsubscribe = subscribeToNotificationChanges(sendChange);
  const heartbeat = setInterval(() => {
    writeEvent(': keep-alive\n\n');
  }, 20000);
  heartbeat.unref?.();

  res.once('close', cleanup);
}

async function getNotifications(req, res, next) {
  try {
    const userId = req.user._id;
    const isAdmin = isAdministrator(req.user);
    const isConsultant = req.user.rol === 'consultor';
    const now = new Date();
    const period = getMexicoPeriod(now);
    const agenciesPromise = isAdmin || isConsultant
      ? Agency.find({
        status: 'activa',
        ...(isConsultant ? getAgencyConsultantFilter(userId) : {}),
      })
        .select('_id nombre status archivos reviewPeriods consultantId auxiliaryConsultantId')
        .lean()
      : Promise.resolve([]);
    const [agencies, monthlyRecords, announcements, refreshJobs, mailJobs, erickFolderJobs, activity, moments, countdowns] = await Promise.all([
      agenciesPromise,
      isAdmin || isConsultant
        ? AgencyMonthlyFiles.find({ period: getPeriodKey(period) }).select('agencyId archivos').lean()
        : [],
      Notification.find({
        expiresAt: { $gt: now },
        notificationType: { $nin: MOMENTARY_TYPES },
        $or: [
          ...getSharedAudiences(req.user).map((shared) => ({
            ...shared,
            // Un aviso retirado o vencido ya no se ve; se conserva en Avisos globales.
            visibleUntil: { $not: { $lte: now } },
            // Quien se incorpora no recibe de golpe los avisos anteriores a su llegada.
            ...(req.user.createdAt ? { createdAt: { $gte: req.user.createdAt } } : {}),
          })),
          { audience: 'personal', recipientUserId: userId },
        ],
      }).sort({ createdAt: -1 }).limit(MAX_FEED_NOTIFICATIONS).lean(),
      AgencyRefreshJob.find({
        ...(isAdmin ? {} : { owner: userId }),
        $or: [
          { status: { $in: ACTIVE_STATUSES } },
          { updatedAt: { $gte: new Date(now.getTime() - RECENT_COMPLETION_DAYS * 86400000) } },
        ],
      }).select('ownerEmail jobType status year month total completed currentName createdAt updatedAt')
        .sort({ updatedAt: -1 }).limit(30).lean(),
      MailJob.find({
        ...(isAdmin ? {} : { owner: userId }),
        $or: [
          { status: { $in: ACTIVE_STATUSES } },
          { updatedAt: { $gte: new Date(now.getTime() - RECENT_COMPLETION_DAYS * 86400000) } },
        ],
      }).select('ownerEmail status year month total completed currentName templateName createdAt updatedAt')
        .sort({ updatedAt: -1 }).limit(30).lean(),
      isAdmin
        ? ErickFolderJob.find({
          $or: [
            { status: { $in: ACTIVE_STATUSES } },
            { updatedAt: { $gte: new Date(now.getTime() - RECENT_COMPLETION_DAYS * 86400000) } },
          ],
        }).select('period status total completed createdAt updatedAt').sort({ updatedAt: -1 }).limit(10).lean()
        : [],
      isAdmin ? getTeamActivity(req.user, now) : [],
      req.query?.view === 'panel' ? getMoments(userId, now) : [],
      req.query?.view === 'quick' ? [] : getVisitCountdowns(userId, now),
    ]);
    const agencyIds = agencies.map((agency) => agency._id);
    const inspections = agencyIds.length
      ? await AgencyMonthlyInspection.find({
        period: getPeriodKey(period),
        agencyId: { $in: agencyIds },
        visitStatus: { $ne: 'completed' },
      }).select('agencyId authorizationStatus visitStatus scheduleStatus scheduleReason calendarEventId')
        .lean()
      : [];
    const eventIds = inspections.map((inspection) => inspection.calendarEventId).filter(Boolean);
    const calendarEvents = eventIds.length
      ? await CalendarEvent.find({
        _id: { $in: eventIds },
        agencyId: { $in: agencyIds },
        type: 'agency_visit',
      }).select('_id agencyId startAt authorized').lean()
      : [];
    const consultantIds = isAdmin
      ? [...new Set(agencies.flatMap((agency) => [
        agency.consultantId,
        agency.auxiliaryConsultantId,
      ]).filter(Boolean).map(String))]
      : [];
    const consultants = consultantIds.length
      ? await User.find({ _id: { $in: consultantIds } }).select('_id nombre').lean()
      : [];
    const consultantNames = new Map(consultants.map((consultant) => [
      String(consultant._id),
      consultant.nombre,
    ]));
    const agenciesWithConsultants = agencies.map((agency) => ({
      ...agency,
      consultantNames: [
        consultantNames.get(String(agency.consultantId)),
        consultantNames.get(String(agency.auxiliaryConsultantId)),
      ].filter(Boolean),
    }));

    const filesByAgency = new Map(monthlyRecords.map((record) => [
      String(record.agencyId),
      record.archivos || {},
    ]));
    // Lo que la persona eliminó no vuelve a aparecer; los pendientes del mes no se pueden eliminar.
    const hiddenIds = new Set(req.user.quickViewHiddenNotifications || []);
    const keptAnnouncements = announcements.filter(({ _id }) => !hiddenIds.has(String(_id)));
    const visibleAnnouncements = isConsultant
      ? keptAnnouncements.filter((item) => item.audience === 'personal'
        ? String(item.recipientUserId) === String(userId)
        // Los avisos globales también son para consultores; antes solo les llegaba el push.
        : item.notificationType === 'announcement'
          || (item.agencyId
            && agencies.some((agency) => String(agency._id) === String(item.agencyId))))
      : keptAnnouncements;
    const feed = buildNotificationFeed({
      agencies: agenciesWithConsultants.map((agency) => ({
        ...agency,
        archivos: filesByAgency.get(String(agency._id)) || {},
      })),
      inspections,
      calendarEvents,
      announcements: visibleAnnouncements,
      agencyNames: await getAgencyNames(agencies, visibleAnnouncements),
      actorProfiles: await getActorProfiles(visibleAnnouncements),
      activity,
      refreshJobs: isConsultant ? [] : refreshJobs,
      mailJobs: isConsultant ? [] : mailJobs,
      erickFolderJobs,
      userId,
      period,
      scope: isConsultant ? 'consultant' : 'global',
      now,
    });
    const readIds = new Set(req.user.readNotificationIds || []);
    const items = feed.items.filter((item) => item.category !== 'process' || !hiddenIds.has(item.id)).map((item) => (
      item.category === 'reminder' && readIds.has(item.id)
        ? { ...item, read: true }
        : item
    ));
    const isUnread = (item) => UNREAD_CATEGORIES.includes(item.category) && !item.read;
    const periodInfo = { ...period, label: `${String(period.month).padStart(2, '0')}/${period.year}` };
    if (req.query?.view === 'panel') {
      return res.json({
        ...buildPanel(feed, items),
        // La propia cuenta regresiva anuncia que ya es hora: repetirlo sobra.
        moments: moments.filter(({ type, threadKey }) => (
          !type.startsWith('visit_started') || !countdowns.some(({ id }) => threadKey === `visit:${id}`)
        )),
        countdowns,
        unreadCount: items.filter(isUnread).length,
        period: periodInfo,
      });
    }
    const visibleItems = req.query?.view === 'quick'
      ? [
        ...items.filter((item) => !item.read && !hiddenIds.has(item.id)),
        ...items
          .filter((item) => item.read && !hiddenIds.has(item.id))
          .sort((left, right) => new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime())
          .slice(0, 3),
      ]
      : items;

    return res.json({
      ...feed,
      items: visibleItems,
      countdowns,
      unreadCount: items.filter(isUnread).length,
      period: periodInfo,
    });
  } catch (error) {
    return next(error);
  }
}

async function markNotificationRead(req, res, next) {
  try {
    const notificationId = req.params.id;
    const markAsRead = (filter) => Notification.updateMany(
      filter,
      { $addToSet: { readBy: req.user._id } },
      { timestamps: false },
    );
    if (REMINDER_ID_PATTERN.test(notificationId) || PENDING_GROUP_ID_PATTERN.test(notificationId)) {
      await User.updateOne(
        { _id: req.user._id },
        { $addToSet: { readNotificationIds: notificationId } },
      );
      publishNotificationChange({ userId: req.user._id });
      return res.json({ success: true });
    }
    if (ACTIVITY_ID_PATTERN.test(notificationId)) {
      await User.updateOne(
        { _id: req.user._id, readNotificationIds: { $ne: notificationId } },
        { $push: { readNotificationIds: { $each: [notificationId], $slice: -MAX_READ_IDS } } },
      );
      publishNotificationChange({ userId: req.user._id });
      return res.json({ success: true });
    }
    const groupFilter = getGroupFilter(notificationId, req.user._id);
    if (groupFilter) {
      await markAsRead(groupFilter);
      publishNotificationChange({ userId: req.user._id });
      return res.json({ success: true });
    }
    if (!mongoose.isValidObjectId(notificationId)) {
      return res.status(404).json({ message: 'No se encontró la notificación.' });
    }
    const notification = await Notification.findOneAndUpdate(
      {
        _id: notificationId,
        $or: getOwnAudiences(req.user),
      },
      { $addToSet: { readBy: req.user._id } },
      { new: true, timestamps: false },
    );
    if (!notification) return res.status(404).json({ message: 'No se encontró la notificación.' });
    if (notification.threadKey) {
      // Al leer el último aviso de una visita, los anteriores también quedan atendidos.
      await markAsRead({
        audience: 'personal', recipientUserId: req.user._id, threadKey: notification.threadKey,
      });
    }
    publishNotificationChange({ userId: req.user._id });
    return res.json({ success: true });
  } catch (error) {
    return next(error);
  }
}

/** Lo que se elimina junto con un aviso: los de su grupo o los anteriores sobre la misma visita. */
async function getRelatedFilter(notificationId, userId) {
  const groupFilter = getGroupFilter(notificationId, userId);
  if (groupFilter || !mongoose.isValidObjectId(notificationId)) return groupFilter;
  const own = { audience: 'personal', recipientUserId: userId };
  const notification = await Notification.findOne({ _id: notificationId, ...own }).select('threadKey').lean();
  return notification?.threadKey ? { ...own, threadKey: notification.threadKey } : null;
}

/** Elimina un aviso para quien lo pide; los demás lo siguen viendo. */
async function hideNotificationFromQuickView(req, res, next) {
  try {
    const notificationId = req.params.id;
    const groupFilter = await getRelatedFilter(notificationId, req.user._id);
    if (!groupFilter && !isQuickViewNotificationId(notificationId)) {
      return res.status(404).json({ message: 'No se encontró la notificación.' });
    }
    const hiddenIds = req.user.quickViewHiddenNotifications || [];
    const requestedIds = groupFilter
      ? (await Notification.find(groupFilter).select('_id').lean()).map(({ _id }) => String(_id))
      : [notificationId];
    const newIds = requestedIds.filter((id) => !hiddenIds.includes(id));
    if (!newIds.length) return res.json({ success: true });
    const exceedsLimit = hiddenIds.length + newIds.length > MAX_QUICK_VIEW_HIDDEN_NOTIFICATIONS;
    await User.updateOne(
      { _id: req.user._id },
      exceedsLimit
        // Los más antiguos ya caducaron o salieron de la lista: se olvidan para dar lugar.
        ? { $set: { quickViewHiddenNotifications: [...hiddenIds, ...newIds].slice(-MAX_QUICK_VIEW_HIDDEN_NOTIFICATIONS) } }
        : { $addToSet: { quickViewHiddenNotifications: groupFilter ? { $each: newIds } : notificationId } },
    );
    if (groupFilter || mongoose.isValidObjectId(notificationId)) {
      // Lo eliminado cuenta como leído: así tampoco suena si su push estaba por salir.
      await Notification.updateMany(
        groupFilter || { _id: notificationId, $or: getOwnAudiences(req.user) },
        { $addToSet: { readBy: req.user._id } },
        { timestamps: false },
      );
    }
    publishNotificationChange({ userId: req.user._id });
    return res.json({ success: true });
  } catch (error) {
    return next(error);
  }
}

/** Deja en cero lo pendiente de leer: avisos, pendientes del mes y actividad del equipo. */
async function markAllNotificationsRead(req, res, next) {
  try {
    const now = new Date();
    const [result] = await Promise.all([
      Notification.updateMany(
        {
          readBy: { $ne: req.user._id },
          $or: getOwnAudiences(req.user),
        },
        { $addToSet: { readBy: req.user._id } },
        { timestamps: false },
      ),
      User.updateOne(
        { _id: req.user._id },
        {
          $set: { activityReadAt: now },
          $addToSet: { readNotificationIds: { $each: getPendingGroupIds(req.user, getMexicoPeriod(now)) } },
        },
      ),
    ]);
    publishNotificationChange({ userId: req.user._id });
    return res.json({ success: true, updated: result.modifiedCount });
  } catch (error) {
    return next(error);
  }
}

module.exports = {
  getNotifications,
  hideNotificationFromQuickView,
  markAllNotificationsRead,
  markNotificationRead,
  streamNotificationEvents,
};
