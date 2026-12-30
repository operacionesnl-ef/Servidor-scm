'use strict';

const CalendarEvent = require('../models/CalendarEvent');
const AgencyMonthlyInspection = require('../models/AgencyMonthlyInspection');
const Notification = require('../models/Notification');
const { createConsultantNotification } = require('./consultantNotifications');
const { getAgencyConsultants } = require('../utils/agencyConsultants');
const { ensureMonthlyInspections } = require('./agencyMonthlyInspectionReminders');
const { dispatchMonthlyReportReminders } = require('./monthlyReportReminderWorker');
const {
  getCountdownMinutes, getCountdownSteps, isAttending, needsConfirmation,
} = require('./visitCountdown');
const { logEvent } = require('../utils/consoleLogger');
const { trackWorkerRun } = require('../utils/workerStatus');

const CALENDAR_REMINDER_POLL_MS = 60 * 1000;
const INSPECTION_CHECK_INTERVAL_MS = 15 * 60 * 1000;
const MAX_REMINDER_MINUTES = 525600;
// "Tu visita comienza ahora" todavía sirve si el servidor tardó unos minutos en revisarlo.
const VISIT_START_GRACE_MS = 5 * 60 * 1000;
const RECENT_NOTICE_MS = 30 * 60 * 1000;
// La cuenta regresiva sí se anuncia aunque la visita se haya programado hace poco.
const RECENT_NOTICE_BEFORE_COUNTDOWN_MS = 3 * 60 * 1000;
const VISIT_DATE_NOTICES = [
  'visit_scheduled', 'visit_changed', 'visit_authorized', 'visit_changed_authorized',
].flatMap((type) => [type, `${type}_auxiliary`]).concat('visit_attendance_confirmation');
let workerPromise = null;
let pollTimer = null;
let lastInspectionCheckAt = 0;

function getDispatchKey(event, userId, minutesBefore) {
  return `${event.startAt.getTime()}:${userId}:${minutesBefore}`;
}

function formatTimeUntilVisit(startAt, now) {
  const minutes = Math.max(1, Math.ceil((startAt.getTime() - now.getTime()) / 60_000));
  if (minutes < 60) return `${minutes} ${minutes === 1 ? 'minuto' : 'minutos'}`;

  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  const hourLabel = `${hours} ${hours === 1 ? 'hora' : 'horas'}`;
  return remainingMinutes
    ? `${hourLabel} y ${remainingMinutes} ${remainingMinutes === 1 ? 'minuto' : 'minutos'}`
    : hourLabel;
}

function getVisitThreadKey(eventId) {
  return `visit:${eventId}`;
}

/** Al programar o mover una visita ya se avisó con su fecha: repetirla minutos después sobra. */
function wasJustNotified(event, userId, now, windowMs) {
  return Notification.exists({
    recipientUserId: userId,
    threadKey: getVisitThreadKey(event._id),
    notificationType: { $in: VISIT_DATE_NOTICES },
    createdAt: { $gte: new Date(now.getTime() - windowMs) },
  });
}

function buildReminder(event, { role, agencyName, minutesBefore, attendanceStatus, now }) {
  const isVisit = event.type === 'agency_visit';
  if (isVisit && minutesBefore === 0) {
    const time = event.startAt.toLocaleTimeString('es-MX', {
      hour: 'numeric', minute: '2-digit', timeZone: 'America/Mexico_City',
    });
    return {
      title: `Tu visita comienza ahora: ${agencyName}`,
      message: `Es momento de tu visita a ${agencyName}, programada a las ${time}.`,
      notificationType: 'visit_started',
    };
  }

  const visitDate = event.startAt.toLocaleString('es-MX', {
    dateStyle: 'medium',
    timeStyle: 'short',
    timeZone: 'America/Mexico_City',
  });
  if (needsConfirmation(role, attendanceStatus)) {
    return {
      title: `Confirmación pendiente: ${agencyName}`,
      message: `${agencyName} tiene una visita programada para el ${visitDate}. Confirma en Inspecciones si asistirás tú o el consultor principal.`,
      notificationType: 'visit_attendance_confirmation',
    };
  }

  const timeUntil = formatTimeUntilVisit(event.startAt, now);
  if (!isVisit) {
    return {
      title: minutesBefore ? `En ${timeUntil}: ${agencyName}` : `Comienza ahora: ${agencyName}`,
      message: `${agencyName} está programado para el ${visitDate}.`,
      notificationType: 'calendar_reminder',
    };
  }
  const isVisitToday = event.startAt.toLocaleDateString('es-MX', {
    timeZone: 'America/Mexico_City',
  }) === now.toLocaleDateString('es-MX', { timeZone: 'America/Mexico_City' });
  return {
    title: `Visita en ${timeUntil}: ${agencyName}`,
    message: isVisitToday
      ? `Tienes que ir a ${agencyName}; tienes una visita hoy en ${timeUntil}.`
      : `Tienes que ir a ${agencyName}; tu visita está programada para el ${visitDate} (en ${timeUntil}).`,
    notificationType: role === 'auxiliary' ? 'visit_reminder_auxiliary' : 'visit_reminder',
  };
}

async function dispatchOneReminder(event, recipient, minutesBefore, now, attendanceStatus) {
  const userId = recipient.id;
  const dispatchKey = getDispatchKey(event, userId, minutesBefore);
  const claimed = await CalendarEvent.updateOne(
    {
      _id: event._id,
      authorized: true,
      consultantId: event.consultantId,
      startAt: event.startAt,
      'reminders.enabled': true,
      // El inicio (0) y los pasos de la cuenta regresiva no están en la lista que eligió el usuario.
      ...(event.reminders.minutesBefore?.includes(minutesBefore) ? { 'reminders.minutesBefore': minutesBefore } : {}),
      reminderDispatchKeys: { $ne: dispatchKey },
    },
    { $addToSet: { reminderDispatchKeys: dispatchKey } },
  );
  if (!claimed.modifiedCount) return false;

  try {
    const isCountdown = minutesBefore > 0 && minutesBefore <= getCountdownMinutes(event)
      && !needsConfirmation(recipient.role, attendanceStatus);
    const recentMs = isCountdown ? RECENT_NOTICE_BEFORE_COUNTDOWN_MS : RECENT_NOTICE_MS;
    if (minutesBefore > 0 && await wasJustNotified(event, userId, now, recentMs)) return false;
    // El primer aviso suena; los siguientes solo actualizan los minutos que faltan.
    const isStep = isCountdown && !event.reminders.minutesBefore.includes(minutesBefore)
      && wasReminded(event, userId);
    const agency = event.agencyId && typeof event.agencyId === 'object' ? event.agencyId : null;
    const notification = await createConsultantNotification({
      ...buildReminder(event, {
        role: recipient.role,
        agencyName: agency?.nombre || event.title || 'tu evento',
        minutesBefore,
        attendanceStatus,
        now,
      }),
      consultantId: userId,
      actionUrl: agency
        ? `/agencias/${agency._id}?tab=inspections`
        : '/calendario',
      agencyId: agency?._id || null,
      agencyName: agency?.nombre,
      eventAt: event.startAt,
      countdown: isCountdown,
      silent: isStep,
      threadKey: getVisitThreadKey(event._id),
      idempotencyKey: `calendar-reminder:${event._id}:${minutesBefore}:${event.startAt.getTime()}:${userId}`,
    });
    if (notification) return true;
    await CalendarEvent.updateOne(
      { _id: event._id },
      { $pull: { reminderDispatchKeys: dispatchKey } },
    );
    return false;
  } catch (error) {
    await CalendarEvent.updateOne(
      { _id: event._id },
      { $pull: { reminderDispatchKeys: dispatchKey } },
    );
    throw error;
  }
}

/** Ya se le avisó de esta visita dentro de la cuenta regresiva. */
function wasReminded(event, userId) {
  const prefix = `${event.startAt.getTime()}:${userId}:`;
  return (event.reminderDispatchKeys || []).some((key) => {
    const minutes = key.startsWith(prefix) ? Number(key.slice(prefix.length)) : 0;
    return minutes > 0 && minutes <= getCountdownMinutes(event);
  });
}

/** Recordatorio que toca ahora. Si vencieron varios (servidor detenido), basta el más próximo. */
function getDueOffset(event, now, { countsDown }) {
  const offsets = event.reminders?.minutesBefore || [];
  const steps = countsDown ? getCountdownSteps(event) : [];
  const due = (event.type === 'agency_visit' ? [...offsets, ...steps, 0] : offsets).filter((minutes) => (
    event.startAt.getTime() - minutes * 60 * 1000 <= now.getTime()
  ));
  return due.length ? Math.min(...due) : null;
}

async function dispatchCalendarReminders(now = new Date()) {
  const latestStartAt = new Date(now.getTime() + MAX_REMINDER_MINUTES * 60 * 1000);
  const events = await CalendarEvent.find({
    authorized: true,
    consultantId: { $ne: null },
    'reminders.enabled': true,
    startAt: { $gt: new Date(now.getTime() - VISIT_START_GRACE_MS), $lte: latestStartAt },
  })
    .populate('agencyId', 'nombre consultantId auxiliaryConsultantId')
    .select('_id title type startAt consultantId reminders agencyId reminderDispatchKeys')
    .lean();

  const agencyVisitIds = events
    .filter((event) => event.type === 'agency_visit')
    .map((event) => event._id);
  const inspectionRecords = agencyVisitIds.length
    ? await AgencyMonthlyInspection.find({ calendarEventId: { $in: agencyVisitIds } })
      .select('calendarEventId attendanceStatus visitStatus')
      .lean()
    : [];
  const inspectionByEventId = new Map(inspectionRecords.map((record) => [
    String(record.calendarEventId),
    record,
  ]));
  let dispatched = 0;
  for (const event of events) {
    const recipients = event.type === 'agency_visit'
      ? getAgencyConsultants(event.agencyId)
      : event.consultantId ? [{ id: String(event.consultantId), role: 'principal' }] : [];
    const { attendanceStatus, visitStatus } = inspectionByEventId.get(String(event._id)) || {};
    if (visitStatus === 'completed') continue;
    for (const recipient of recipients) {
      if (!isAttending(recipient.role, attendanceStatus)) continue;
      const minutesBefore = getDueOffset(event, now, {
        countsDown: !needsConfirmation(recipient.role, attendanceStatus),
      });
      if (minutesBefore === null) continue;
      try {
        if (await dispatchOneReminder(event, recipient, minutesBefore, now, attendanceStatus)) {
          dispatched += 1;
        }
      } catch (error) {
        // Se reintenta en la siguiente vuelta; las demás visitas no esperan por esta.
        logEvent('calendar_reminder_failed', { eventId: String(event._id), message: error.message });
      }
    }
  }
  return { events: events.length, dispatched };
}

function ensureMonthlyInspectionsIfDue(now = Date.now()) {
  if (now - lastInspectionCheckAt < INSPECTION_CHECK_INTERVAL_MS) return null;
  lastInspectionCheckAt = now;
  return ensureMonthlyInspections();
}

function runCalendarReminderWorker() {
  if (workerPromise) return workerPromise;
  workerPromise = Promise.all([
    trackWorkerRun('visit_reminders', () => dispatchCalendarReminders()),
    ensureMonthlyInspectionsIfDue(),
    trackWorkerRun('monthly_digest', () => dispatchMonthlyReportReminders()),
  ])
    .catch((error) => {
      logEvent('calendar_reminder_worker_failed', { message: error.message });
    })
    .finally(() => { workerPromise = null; });
  return workerPromise;
}

function startCalendarReminderWorker() {
  if (pollTimer) return pollTimer;
  void runCalendarReminderWorker();
  pollTimer = setInterval(runCalendarReminderWorker, CALENDAR_REMINDER_POLL_MS);
  pollTimer.unref?.();
  return pollTimer;
}

module.exports = {
  CALENDAR_REMINDER_POLL_MS,
  dispatchCalendarReminders,
  startCalendarReminderWorker,
};
