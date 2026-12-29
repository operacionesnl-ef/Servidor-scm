'use strict';

const mongoose = require('mongoose');
const ActivityLog = require('../models/ActivityLog');
const Agency = require('../models/Agency');
const AgencyHistory = require('../models/AgencyHistory');
const User = require('../models/User');
const { PROFILE_FIELDS, getUserProfile } = require('../utils/userProfile');
const { getMexicoDay, DAY_MS } = require('../utils/pushSchedule');
const { formatVisitDate, listNames } = require('../utils/notificationCatalog');

/*
 * Lo que hizo el resto del equipo, para administradores, y lo propio, para el perfil. Se lee de los historiales que ya existen
 * (AgencyHistory y ActivityLog): aquí no se guarda nada.
 */
const RECENT_DAYS = 14;
// Pasado este tiempo deja de contar como pendiente de ver aunque no se haya abierto.
const UNREAD_DAYS = 3;
const MAX_RECORDS = 200;
const MIN_GROUP_SIZE = 3;

const visitDate = ({ startAt, period }) => {
  if (startAt) return formatVisitDate(startAt);
  return period ? `Período ${period.split('-').reverse().join('/')}` : '';
};
const isVisit = ({ type }) => type === 'agency_visit';
const visits = 'visitas';
const agencies = 'agencias';

/** Qué se muestra de cada acción del historial de una agencia. Lo que no está aquí no se anuncia. */
const HISTORY_ACTIONS = {
  monthly_visit_scheduled: () => ({ topic: visits, icon: 'calendar-plus', action: 'programó la visita a', grouped: ['programó', visits] }),
  monthly_visit_completed: () => ({ topic: visits, icon: 'calendar-check', action: 'realizó la visita a', grouped: ['realizó', visits] }),
  monthly_visit_attendance_confirmed: ({ attendanceStatus }) => ({
    topic: visits,
    icon: 'user-check',
    action: 'confirmó la asistencia a',
    grouped: ['confirmó la asistencia a', visits],
    detail: `Irá el consultor ${attendanceStatus === 'auxiliary' ? 'auxiliar' : 'principal'}`,
  }),
  monthly_authorization_updated: ({ to }) => ({
    authorized: { topic: visits, icon: 'calendar-check', action: 'autorizó la visita a', grouped: ['autorizó', visits] },
    unauthorized: { topic: visits, icon: 'calendar-x', action: 'no autorizó la visita a', grouped: ['no autorizó', visits] },
  }[to] || { topic: visits, icon: 'shield-question', action: 'dejó por autorizar la visita a', grouped: ['dejó por autorizar', visits] }),
  calendar_event_created: (details) => (isVisit(details)
    ? { topic: visits, icon: 'calendar-plus', action: 'programó la visita a', grouped: ['programó', visits] }
    : { topic: visits, icon: 'calendar-plus', action: 'agendó una actividad en', grouped: ['agendó actividades en', agencies] }),
  calendar_event_series_created: () => ({ topic: visits, icon: 'calendar-plus', action: 'programó varias fechas en', grouped: ['programó varias fechas en', agencies] }),
  calendar_event_updated: (details) => (isVisit(details)
    ? { topic: visits, icon: 'calendar-clock', action: 'cambió la visita a', grouped: ['cambió', visits] }
    : { topic: visits, icon: 'calendar-clock', action: 'cambió una actividad en', grouped: ['cambió actividades en', agencies] }),
  calendar_event_deleted: (details) => (isVisit(details)
    ? { topic: visits, icon: 'calendar-x', action: 'canceló la visita a', grouped: ['canceló', visits] }
    : { topic: visits, icon: 'calendar-x', action: 'eliminó una actividad en', grouped: ['eliminó actividades en', agencies] }),
  agency_created: () => ({ topic: agencies, icon: 'building-plus', action: 'creó la agencia', grouped: ['creó', agencies] }),
  agency_deleted: () => ({ topic: agencies, icon: 'building-minus', action: 'eliminó la agencia', grouped: ['eliminó', agencies] }),
  agency_updated: ({ period, changes }) => (period
    ? { topic: 'archivos', icon: 'file-check', action: 'actualizó los archivos de', grouped: ['actualizó los archivos de', agencies], tab: 'files' }
    : {
      topic: agencies,
      icon: 'building-pen',
      action: 'actualizó los datos de',
      grouped: ['actualizó los datos de', agencies],
      detail: changes?.length ? `Cambió: ${listNames(changes.map(({ label }) => String(label || '')))}` : '',
    }),
  agency_note_added: () => ({ topic: agencies, icon: 'note', action: 'agregó una nota en', grouped: ['agregó notas en', agencies] }),
  agency_note_deleted: () => ({ topic: agencies, icon: 'note', action: 'eliminó una nota de', grouped: ['eliminó notas de', agencies] }),
  record_restored: () => ({ topic: agencies, icon: 'building-pen', action: 'recuperó un registro de', grouped: ['recuperó registros de', agencies] }),
};

/** Lo que no se anuncia al equipo, pero sí cuenta como trabajo del consultor en el dashboard. */
const CONSULTANT_ACTIONS = {
  agency_file_created: ({ fileCode }) => ({
    topic: 'archivos',
    icon: 'file-check',
    action: `creó ${{ RP: 'la Bitácora RP', RME: 'la Bitácora RME' }[fileCode] || `el archivo ${fileCode}`} de`,
    tab: 'files',
  }),
  agency_personalization_updated: () => ({ topic: agencies, icon: 'building-pen', action: 'cambió las etiquetas o preferencias de' }),
};

const TOPIC_ACTION_LABELS = {
  visitas: 'Ver visita', agencias: 'Ver agencia', archivos: 'Ver archivos', reportes: 'Ver agencia',
};
const REPORT_NAMES = { 'for-aud-amb': 'FOR', rep: 'REP', rev: 'REV' };
const MOVEMENT_MODULES = {
  reportes: { topic: 'reportes', icon: 'file-text' },
  dc3: { topic: 'constancias', icon: 'file-text', actionUrl: '/dc3' },
  correos: { topic: 'correos', icon: 'mail', actionUrl: '/historial-correos' },
  plantillas: { topic: 'correos', icon: 'mail', actionUrl: '/templates' },
  usuarios: { topic: 'usuarios', icon: 'users', actionUrl: '/control-usuarios' },
  formularios: { topic: 'formularios', icon: 'file-text', actionUrl: '/formularios' },
};
// Guardados parciales, fotos y documentos: un reporte en captura dejaría decenas al día.
const HIDDEN_MOVEMENT = /^(Editó un reporte|Generó un documento|Subió una foto|Quitó una foto|Actualizó su perfil|Trabajó en el flyer|Reintentó)/;

function describeHistory({ action, details, summary }, actions = HISTORY_ACTIONS) {
  const describe = actions[action];
  if (!describe) return null;
  const { tab, ...info } = describe(details || {});
  const target = tab || (info.topic === visits ? 'inspections' : '');
  return {
    detail: visitDate(details || {}),
    ...info,
    query: target ? `?tab=${target}` : '',
    summary,
  };
}

function describeMovement({ modulo, descripcion = '', accion = '', detalle, agencyId: hasAgency }) {
  const info = MOVEMENT_MODULES[modulo];
  if (!info) return null;
  if (modulo === 'reportes') {
    const name = REPORT_NAMES[accion.split('/')[2]];
    const isFinished = detalle?.input?.status === 'completed';
    if (!isFinished && HIDDEN_MOVEMENT.test(descripcion)) return null;
    const verb = isFinished ? 'terminó' : 'creó';
    return {
      ...info,
      ...(isFinished ? { icon: 'file-check' } : {}),
      action: `${verb} un reporte ${name}${hasAgency ? ' de' : ''}`,
      grouped: [`${verb} reportes ${name} de`, agencies],
    };
  }
  if (HIDDEN_MOVEMENT.test(descripcion)) return null;
  const [label, ...subject] = descripcion.split(': ');
  return {
    ...info,
    action: `${label.charAt(0).toLocaleLowerCase('es-MX')}${label.slice(1)}${subject.length ? ':' : ''}`,
    subject: subject.join(': '),
  };
}

function toItem(record, info, { actor, actorPerfil, agencyName, readIds, readSince }) {
  const id = `activity:${record._id}`;
  const createdAt = record.createdAt || record.fecha;
  const agencyId = record.agencyId ? String(record.agencyId) : '';
  const subject = info.subject ?? agencyName;
  return {
    id,
    category: 'activity',
    type: 'team_activity',
    notificationType: 'team_activity',
    topic: info.topic,
    icon: info.icon,
    actionLabel: TOPIC_ACTION_LABELS[info.topic] || 'Abrir',
    priority: 4,
    status: 'active',
    scope: 'admin',
    title: [actor.nombre, info.action, subject].filter(Boolean).join(' '),
    summary: info.detail || '',
    actorId: String(actor._id),
    actorName: actor.nombre,
    ...(actorPerfil ? { actorPerfil } : {}),
    action: info.action,
    subject,
    detail: info.detail || '',
    createdAt,
    updatedAt: createdAt,
    severity: 'low',
    read: createdAt <= readSince || readIds.has(id),
    persistent: false,
    ...(info.actionUrl ? { actionUrl: info.actionUrl } : {}),
    ...(!info.actionUrl && agencyId && agencyName && !/^eliminó la agencia/.test(info.action)
      ? { actionUrl: `/agencias/${agencyId}${info.query || ''}` } : {}),
    ...(agencyId ? { agencyId } : {}),
    ...(agencyName ? { agencyName } : {}),
  };
}

function toGroup(entries) {
  const [{ item: newest, info }] = entries;
  // Usuarios, plantillas o formularios: "creó una plantilla: A" y lo demás en el detalle.
  const [action, noun] = info.grouped || [info.action.replace(/:$/, ''), ''];
  const subject = noun ? `${entries.length} ${noun}` : `${entries.length} veces`;
  const summary = listNames(entries.map(({ item }) => item.agencyName || item.subject));
  const { agencyId, agencyName, ...shared } = newest;
  return {
    ...shared,
    id: `activities:${newest.id.split(':')[1]}`,
    title: `${newest.actorName} ${action} ${subject}`,
    action,
    subject,
    summary,
    detail: summary,
    actionLabel: info.actionUrl ? 'Abrir' : info.topic === visits ? 'Ver calendario' : 'Ver agencias',
    actionUrl: info.actionUrl || (info.topic === visits ? '/calendario' : '/agencias'),
    itemCount: entries.length,
    relatedItems: entries.map(({ item }) => ({
      id: item.id,
      agencyId: item.agencyId,
      name: item.agencyName || item.subject || 'Sin nombre',
      summary: item.detail,
      actionUrl: item.actionUrl,
      createdAt: item.createdAt,
      read: item.read,
    })),
  };
}

/**
 * Una línea por persona, acción y agencia al día; tres agencias o más se juntan en una sola.
 * El id de un grupo es el de lo más reciente: si después hace algo más, vuelve a contar como nuevo,
 * y lo que ya se eliminó (ese y los anteriores) no regresa con él.
 */
function buildTeamActivity({
  history, movements, people, agencyNames, readIds = new Set(), hiddenIds = new Set(), readSince = new Date(0),
}) {
  const groups = new Map();
  const seen = new Set();
  const records = [
    ...history.map((record) => ({ record, actorId: record.actorId, info: describeHistory(record) })),
    ...movements.map((record) => ({ record, actorId: record.usuario, info: describeMovement(record) })),
  ]
    .filter(({ info }) => info)
    .sort((left, right) => (
      (right.record.createdAt || right.record.fecha) - (left.record.createdAt || left.record.fecha)
    ));

  for (const { record, actorId, info } of records) {
    const person = people.get(String(actorId));
    const actor = person || { _id: actorId, nombre: record.actorName || record.usuarioNombre };
    if (!actor.nombre) continue;
    const agencyName = record.details?.name || agencyNames.get(String(record.agencyId)) || '';
    const item = toItem(record, info, {
      actor, actorPerfil: person && getUserProfile(person), agencyName, readIds, readSince,
    });
    const key = `${item.actorId}|${info.action}|${getMexicoDay(item.createdAt)}`;
    const repeatedKey = `${key}|${item.agencyId || ''}|${item.subject || ''}`;
    if (seen.has(repeatedKey)) continue;
    seen.add(repeatedKey);
    groups.set(key, [...(groups.get(key) || []), { item, info }]);
  }

  return [...groups.values()].flatMap((all) => {
    const getGroupId = ({ item }) => `activities:${item.id.split(':')[1]}`;
    const removedAt = all.findIndex((entry) => hiddenIds.has(getGroupId(entry)));
    const entries = (removedAt < 0 ? all : all.slice(0, removedAt)).filter(({ item }) => !hiddenIds.has(item.id));
    if (entries.length < MIN_GROUP_SIZE) return entries.map(({ item }) => item);
    const isRead = entries[0].item.read || readIds.has(getGroupId(entries[0]));
    return [toGroup(isRead ? entries.map((entry) => ({ ...entry, item: { ...entry.item, read: true } })) : entries)];
  });
}

async function getActivity(actor, now) {
  const since = { $gt: mongoose.Types.ObjectId.createFromTime(Math.floor((now.getTime() - RECENT_DAYS * DAY_MS) / 1000)) };
  const [history, movements] = await Promise.all([
    AgencyHistory.find({ _id: since, actorId: actor, action: { $in: Object.keys(HISTORY_ACTIONS) } })
      .select('agencyId actorId actorName action summary details createdAt')
      .sort({ _id: -1 })
      .limit(MAX_RECORDS)
      .lean(),
    ActivityLog.find({
      modulo: { $in: Object.keys(MOVEMENT_MODULES) },
      _id: since,
      usuario: actor,
      tipo: { $in: ['creacion', 'edicion', 'eliminacion'] },
      resultado: 'ok',
      $or: [{ descripcion: { $not: HIDDEN_MOVEMENT } }, { 'detalle.input.status': 'completed' }],
    })
      .select('usuario usuarioNombre agencyId modulo accion descripcion detalle.input.status fecha')
      .sort({ _id: -1 })
      .limit(MAX_RECORDS)
      .lean(),
  ]);
  if (!history.length && !movements.length) return null;

  const [people, agencyList] = await Promise.all([
    User.find({
      _id: { $in: [...new Set([...history.map(({ actorId }) => String(actorId)), ...movements.map(({ usuario }) => String(usuario))])] },
    }).select(`nombre ${PROFILE_FIELDS}`).lean(),
    Agency.find({
      _id: { $in: [...new Set([...history, ...movements].map(({ agencyId }) => agencyId && String(agencyId)).filter(Boolean))] },
    }).select('nombre').lean(),
  ]);
  return {
    history,
    movements,
    people: new Map(people.map((person) => [String(person._id), person])),
    agencyNames: new Map(agencyList.map(({ _id, nombre }) => [String(_id), nombre])),
  };
}

/** Lo que hicieron las demás personas. */
async function getTeamActivity(user, now = new Date()) {
  const activity = await getActivity({ $ne: user._id }, now);
  if (!activity) return [];
  const unreadSince = now.getTime() - UNREAD_DAYS * DAY_MS;
  return buildTeamActivity({
    ...activity,
    readIds: new Set(user.readNotificationIds || []),
    hiddenIds: new Set(user.quickViewHiddenNotifications || []),
    readSince: new Date(Math.max(unreadSince, new Date(user.activityReadAt || 0).getTime())),
  });
}

/** Lo último que hizo la propia persona, para su perfil. */
async function getOwnActivity(user, limit, now = new Date()) {
  const activity = await getActivity(user._id, now);
  if (!activity) return [];
  // Lo propio nunca es una novedad.
  return buildTeamActivity({ ...activity, readSince: Infinity }).slice(0, limit);
}

/**
 * Entradas de AgencyHistory, con `actorId` y `agencyId` ya poblados, en el mismo formato que los avisos.
 * Una por entrada y sin agrupar; una acción desconocida se muestra con su resumen.
 */
function buildConsultantActivity(entries) {
  return entries.flatMap((entry) => {
    const { actorId: person, agencyId: agency } = entry;
    const actor = { _id: person?._id || '', nombre: person?.nombre || entry.actorName };
    if (!actor.nombre) return [];
    const info = describeHistory(entry, { ...HISTORY_ACTIONS, ...CONSULTANT_ACTIONS })
      || { topic: agencies, icon: 'building-pen', action: 'hizo un cambio en', detail: entry.summary };
    return [toItem({ ...entry, agencyId: agency?._id }, info, {
      actor,
      actorPerfil: person && getUserProfile(person),
      agencyName: agency?.nombre || entry.details?.name || '',
      readIds: new Set(),
      readSince: Infinity,
    })];
  });
}

module.exports = { buildConsultantActivity, buildTeamActivity, getOwnActivity, getTeamActivity };
