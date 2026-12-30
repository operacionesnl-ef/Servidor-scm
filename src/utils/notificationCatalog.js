'use strict';

const HOUR = 60 * 60;
const DAY = 24 * HOUR;

/**
 * Presentación y entrega de cada tipo de aviso.
 * - priority: orden en el centro (0 = primero).
 * - push: false si solo se consulta en el centro, sin sonar en el dispositivo.
 * - urgency: 'high' sale sin esperar turno, también de noche; lo demás se junta y respeta el horario.
 * - delay: segundos que espera antes de salir, por si llega otro aviso de lo mismo.
 * - ttl: segundos que el aviso push sigue teniendo sentido.
 * - action: qué hizo la persona que lo provocó: "Ana [programó tu visita a] Agencia Norte".
 * - needsAction: la persona tiene que hacer algo; se muestra como botón.
 * - momentary: solo se anuncia al salir ("Visita en 10 minutos"). No entra en la lista ni en el
 *   contador, porque minutos después ya no es cierto.
 */
const DEFAULT_TYPE = {
  topic: 'sistema', icon: 'bell', actionLabel: 'Ver detalles', severity: 'medium', push: true, urgency: 'normal', delay: 20, ttl: 2 * DAY,
};
const TYPES = {
  announcement: { icon: 'megaphone' },
  visit_reminder: { topic: 'visitas', icon: 'alarm-clock', actionLabel: 'Ver visita', priority: 0, severity: 'high', urgency: 'high', delay: 0, momentary: true },
  visit_started: { topic: 'visitas', icon: 'alarm-clock', actionLabel: 'Ver visita', priority: 0, severity: 'high', urgency: 'high', delay: 0, ttl: HOUR / 2, momentary: true },
  calendar_reminder: { topic: 'visitas', icon: 'alarm-clock', actionLabel: 'Ver calendario', priority: 1, severity: 'high', urgency: 'high', delay: 0, momentary: true },
  visit_attendance_confirmation: { topic: 'visitas', icon: 'user-check', actionLabel: 'Confirmar asistencia', priority: 1, severity: 'high', urgency: 'high', action: 'te pide confirmar quién irá a', needsAction: true },
  visit_scheduled: { topic: 'visitas', icon: 'calendar-plus', actionLabel: 'Ver visita', priority: 1, action: 'programó tu visita a' },
  visit_changed: { topic: 'visitas', icon: 'calendar-clock', actionLabel: 'Ver visita', priority: 1, urgency: 'high', action: 'cambió tu visita a' },
  visit_changed_authorized: { topic: 'visitas', icon: 'calendar-clock', actionLabel: 'Ver visita', priority: 1, urgency: 'high', action: 'cambió la fecha y autorizó tu visita a' },
  visit_cancelled: { topic: 'visitas', icon: 'calendar-x', actionLabel: 'Ver agencia', priority: 1, severity: 'high', urgency: 'high', action: 'canceló tu visita a' },
  visit_authorized: { topic: 'visitas', icon: 'calendar-check', actionLabel: 'Ver visita', priority: 2, action: 'autorizó tu visita a' },
  visit_not_authorized: { topic: 'visitas', icon: 'calendar-x', actionLabel: 'Ver agencia', priority: 2, severity: 'high', action: 'no autorizó tu visita a' },
  visit_attendance_confirmed: { topic: 'visitas', icon: 'user-check', actionLabel: 'Ver visita', priority: 3, push: false, action: 'confirmó la asistencia a' },
  agency_assigned: { topic: 'agencias', icon: 'building-plus', actionLabel: 'Ver agencia', priority: 3, action: 'te asignó' },
  agency_unassigned: { topic: 'agencias', icon: 'building-minus', actionLabel: 'Ver mis agencias', priority: 3, push: false, action: 'quitó de tu cargo' },
  agency_updated: { topic: 'agencias', icon: 'building-pen', actionLabel: 'Ver agencia', severity: 'low', push: false, action: 'actualizó los datos de' },
  // Lo que falta ya va en el recordatorio mensual: un push por agencia sería una ráfaga.
  agency_files_missing: { topic: 'archivos', icon: 'file-warning', actionLabel: 'Ver archivos', priority: 3, push: false },
  agency_files_updated: { topic: 'archivos', icon: 'file-check', actionLabel: 'Ver archivos', severity: 'low', push: false },
  period_changed: { topic: 'archivos', icon: 'calendar-range', severity: 'low', push: false },
  process_completed: { topic: 'procesos', icon: 'circle-check', actionLabel: 'Ver resultado', severity: 'low' },
  process_issues: { topic: 'procesos', icon: 'triangle-alert', actionLabel: 'Revisar incidencias', priority: 1 },
  process_failed: { topic: 'procesos', icon: 'circle-x', actionLabel: 'Ver qué falló', priority: 0, severity: 'high', urgency: 'high', delay: 0 },
  pending_files: { topic: 'archivos', icon: 'file-warning', actionLabel: 'Ver pendientes', priority: 2 },
  pending_schedule: { topic: 'visitas', icon: 'calendar-plus', actionLabel: 'Ver pendientes', priority: 2 },
  pending_authorization: { topic: 'visitas', icon: 'shield-question', actionLabel: 'Ver pendientes', priority: 1 },
};

/** Valores de `notificationType` que solo se anuncian al salir. */
const MOMENTARY_TYPES = Object.keys(TYPES)
  .filter((type) => TYPES[type].momentary)
  .flatMap((type) => [type, `${type}_auxiliary`]);

/**
 * Avisos que suelen llegar en ráfaga: tres o más del mismo día se muestran como uno solo.
 * `action` y `noun` se usan cuando todos los provocó la misma persona: "Ana [programó] 5 [visitas]".
 */
const GROUPED_TYPES = {
  visit_scheduled: { title: (count) => `Se programaron ${count} visitas`, actionUrl: '/calendario', action: 'programó', noun: 'visitas' },
  visit_changed: { title: (count) => `Cambiaron ${count} visitas`, actionUrl: '/calendario', action: 'cambió', noun: 'visitas' },
  visit_cancelled: { title: (count) => `Se cancelaron ${count} visitas`, actionUrl: '/calendario', action: 'canceló', noun: 'visitas' },
  visit_attendance_confirmation: { title: (count) => `Confirma tu asistencia en ${count} visitas`, actionUrl: '/calendario', action: 'te pide confirmar la asistencia a', noun: 'visitas' },
  visit_authorized: { title: (count) => `Se autorizaron ${count} visitas`, actionUrl: '/calendario', action: 'autorizó', noun: 'visitas' },
  visit_not_authorized: { title: (count) => `No se autorizaron ${count} visitas`, actionUrl: '/agencias', action: 'no autorizó', noun: 'visitas' },
  visit_attendance_confirmed: { title: (count) => `Asistencia confirmada en ${count} visitas`, actionUrl: '/calendario', action: 'confirmó la asistencia a', noun: 'visitas' },
  agency_files_missing: { title: (count) => `Faltan archivos en ${count} agencias`, actionUrl: '/agencias' },
  agency_files_updated: { title: (count) => `Archivos completos en ${count} agencias`, actionUrl: '/agencias' },
  agency_assigned: { title: (count) => `Te asignaron ${count} agencias`, actionUrl: '/agencias', action: 'te asignó', noun: 'agencias' },
  agency_unassigned: { title: (count) => `${count} agencias ya no están a tu cargo`, actionUrl: '/agencias', action: 'quitó de tu cargo', noun: 'agencias' },
  agency_updated: { title: (count) => `Hubo cambios en ${count} de tus agencias`, actionUrl: '/agencias', action: 'actualizó los datos de', noun: 'agencias' },
};
const MIN_GROUP_SIZE = 3;

/**
 * Temas que cada quien puede apagar en sus dispositivos, según los avisos que recibe su rol.
 * Los consultores reciben siempre los suyos: no eligen temas.
 * Los avisos generales no se apagan: anuncian, por ejemplo, que el sistema no estará disponible.
 */
const PUSH_TOPICS_BY_ROLE = {
  admin: ['procesos', 'pendientes'],
  developer: ['procesos', 'pendientes'],
  user: ['procesos'],
};

function getPushTopics({ rol }) {
  return PUSH_TOPICS_BY_ROLE[rol] || [];
}

/** Solo cuenta lo que la persona puede elegir: si ya no tiene la opción, no queda apagado para siempre. */
function isTopicMuted(user, topic) {
  return getPushTopics(user).includes(topic) && Boolean(user.mutedPushTopics?.includes(topic));
}

function getBaseType(type) {
  return String(type || 'announcement').replace(/_auxiliary$/, '');
}

function getNotificationInfo(type) {
  return { ...DEFAULT_TYPE, ...TYPES[getBaseType(type)] };
}

function isAuxiliaryType(type) {
  return /_auxiliary$/.test(type || '');
}

/** "Agencia A, Agencia B, Agencia C y 9 más" */
function listNames(names, visible = 3) {
  const unique = [...new Set(names.filter(Boolean))];
  if (unique.length <= 1) return unique[0] || '';
  if (unique.length <= visible) return `${unique.slice(0, -1).join(', ')} y ${unique.at(-1)}`;
  return `${unique.slice(0, visible).join(', ')} y ${unique.length - visible} más`;
}

function formatVisitDate(value) {
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime())
    ? 'fecha no disponible'
    : date.toLocaleString('es-MX', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'America/Mexico_City' });
}

function getActorName(actor) {
  return actor?.nombre || actor?.name || 'Administración';
}

module.exports = {
  GROUPED_TYPES,
  MIN_GROUP_SIZE,
  MOMENTARY_TYPES,
  formatVisitDate,
  getActorName,
  getPushTopics,
  getBaseType,
  getNotificationInfo,
  isAuxiliaryType,
  isTopicMuted,
  listNames,
};
