'use strict';

const Agency = require('../models/Agency');
const AgencyMonthlyInspection = require('../models/AgencyMonthlyInspection');
const CalendarEvent = require('../models/CalendarEvent');
const { getAgencyConsultantFilter, getAgencyConsultants } = require('../utils/agencyConsultants');

const MINUTE_MS = 60 * 1000;
// Un recordatorio de más de una hora ("1 día antes") solo se anuncia; no se queda contando.
const MAX_COUNTDOWN_MINUTES = 60;
// Cada cuánto baja el aviso del dispositivo. Dentro de EFCORE baja solo, segundo a segundo.
const COUNTDOWN_STEP_MINUTES = 5;
// La pantalla las recibe con anticipación y las muestra a su hora, aunque no haya otra consulta.
const LOOKAHEAD_MS = 24 * 60 * MINUTE_MS;
// Lo mismo que tarda como máximo en salir su aviso de inicio, que la pantalla ya habrá anunciado.
const STARTED_GRACE_MS = 5 * MINUTE_MS;

/** Minutos antes de la visita en que empieza la cuenta regresiva; 0 si no lleva. */
function getCountdownMinutes(event) {
  if (event.type !== 'agency_visit' || !event.reminders?.enabled) return 0;
  return Math.max(0, ...(event.reminders.minutesBefore || []).filter((minutes) => minutes <= MAX_COUNTDOWN_MINUTES));
}

/** Avisos intermedios que actualizan el del dispositivo: con 30 minutos, 25, 20, 15, 10 y 5. */
function getCountdownSteps(event) {
  const steps = [];
  for (let minutes = COUNTDOWN_STEP_MINUTES; minutes < getCountdownMinutes(event); minutes += COUNTDOWN_STEP_MINUTES) {
    if (!event.reminders.minutesBefore.includes(minutes)) steps.push(minutes);
  }
  return steps;
}

/** Quien ya confirmó que irá la otra persona no necesita recordatorios de esa visita. */
function isAttending(role, attendanceStatus) {
  if (attendanceStatus === 'primary') return role === 'principal';
  if (attendanceStatus === 'auxiliary') return role === 'auxiliary';
  return true;
}

/** Al auxiliar que no ha confirmado se le pide confirmar, en lugar de contarle el tiempo. */
function needsConfirmation(role, attendanceStatus) {
  return role === 'auxiliary' && attendanceStatus === 'pending';
}

/**
 * Próximas visitas de la persona que llevan cuenta regresiva. Los tiempos van en milisegundos
 * que faltan, y no como hora, para que no dependan del reloj de su equipo.
 */
async function getVisitCountdowns(userId, now = new Date()) {
  const agencies = await Agency.find(getAgencyConsultantFilter(userId))
    .select('_id nombre consultantId auxiliaryConsultantId').lean();
  if (!agencies.length) return [];
  const agencyById = new Map(agencies.map((agency) => [String(agency._id), agency]));
  const events = (await CalendarEvent.find({
    type: 'agency_visit',
    agencyId: { $in: agencies.map(({ _id }) => _id) },
    authorized: true,
    consultantId: { $ne: null },
    'reminders.enabled': true,
    startAt: {
      $gt: new Date(now.getTime() - STARTED_GRACE_MS),
      $lte: new Date(now.getTime() + LOOKAHEAD_MS),
    },
  }).select('_id type agencyId startAt reminders').sort({ startAt: 1 }).lean())
    .filter((event) => getCountdownMinutes(event));
  if (!events.length) return [];
  const inspections = await AgencyMonthlyInspection.find({
    calendarEventId: { $in: events.map(({ _id }) => _id) },
  }).select('calendarEventId attendanceStatus visitStatus').lean();
  const inspectionByEvent = new Map(inspections.map((item) => [String(item.calendarEventId), item]));

  return events.flatMap((event) => {
    const agency = agencyById.get(String(event.agencyId));
    const { attendanceStatus, visitStatus } = inspectionByEvent.get(String(event._id)) || {};
    const role = getAgencyConsultants(agency).find(({ id }) => id === String(userId))?.role;
    if (visitStatus === 'completed' || !role
      || !isAttending(role, attendanceStatus) || needsConfirmation(role, attendanceStatus)) return [];
    return [{
      id: String(event._id),
      agencyName: agency.nombre,
      actionUrl: `/agencias/${agency._id}?tab=inspections`,
      startAt: event.startAt,
      startsInMs: event.startAt.getTime() - now.getTime(),
      durationMs: getCountdownMinutes(event) * MINUTE_MS,
    }];
  });
}

module.exports = {
  getCountdownMinutes, getCountdownSteps, getVisitCountdowns, isAttending, needsConfirmation,
};
