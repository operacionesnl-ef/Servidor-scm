'use strict';

const {
  GROUPED_TYPES,
  MIN_GROUP_SIZE,
  getBaseType,
  getNotificationInfo,
  listNames,
} = require('./notificationCatalog');
const { DAY_MS, MEXICO_OFFSET_MS, getMexicoDay } = require('./pushSchedule');

const GROUP_ID_PATTERN = /^group:([a-z_]+):(\d{4}-\d{2}-\d{2})$/;

/** Filtro de Mongo con los avisos que forman un grupo, o null si el id no es de un grupo. */
function getGroupFilter(id, userId) {
  const [, type, day] = GROUP_ID_PATTERN.exec(id) || [];
  if (!type || !Object.hasOwn(GROUPED_TYPES, type)) return null;
  const start = new Date(`${day}T00:00:00.000Z`).getTime() + MEXICO_OFFSET_MS;
  if (Number.isNaN(start)) return null;
  return {
    audience: 'personal',
    recipientUserId: userId,
    notificationType: { $in: [type, `${type}_auxiliary`] },
    createdAt: { $gte: new Date(start), $lt: new Date(start + DAY_MS) },
  };
}

function createGroup(type, day, items, agencyCount) {
  const { title, actionUrl, action, noun } = GROUPED_TYPES[type];
  const { topic, icon } = getNotificationInfo(type);
  const [latest] = [...items].sort((left, right) => new Date(right.createdAt) - new Date(left.createdAt));
  const actors = [...new Set(items.map(({ actorName }) => actorName).filter(Boolean))];
  const names = listNames(items.map(({ agencyName }) => agencyName));
  const unread = items.filter(({ read }) => !read);
  return {
    id: `group:${type}:${day}`,
    groupKey: `group:${type}:${day}`,
    category: 'personal',
    type,
    notificationType: type,
    topic,
    icon,
    actionLabel: actionUrl === '/calendario' ? 'Ver calendario' : 'Ver agencias',
    priority: Math.min(...items.map(({ priority }) => priority)),
    status: 'active',
    scope: 'personal',
    title: title(agencyCount),
    summary: `${names || 'Abre el aviso para ver cuáles son'}.${actors.length === 1 ? ` Lo hizo ${actors[0]}.` : ''}`,
    ...(actors.length === 1 ? { actorName: actors[0], actorPerfil: latest.actorPerfil } : {}),
    ...(actors.length === 1 && action
      ? { action, subject: `${agencyCount} ${noun}`, detail: names } : {}),
    createdAt: latest.createdAt,
    updatedAt: latest.updatedAt || latest.createdAt,
    severity: latest.severity,
    ...(items.some(({ needsAction }) => needsAction) ? { needsAction: true } : {}),
    read: !unread.length,
    persistent: false,
    actionUrl,
    itemCount: agencyCount,
    unreadItemCount: unread.length,
    relatedItems: items.map((item) => ({
      id: item.id,
      agencyId: item.agencyId,
      name: item.agencyName || 'Agencia',
      summary: item.detail || item.summary,
      actionUrl: item.actionUrl,
      createdAt: item.createdAt,
      ...(item.visitStartAt ? { startAt: item.visitStartAt } : {}),
      read: item.read,
    })),
  };
}

/**
 * Deja un solo aviso por hilo: el más reciente, con los anteriores en `history`. Si una visita se
 * programó, se movió y se canceló, lo que importa es que se canceló.
 */
function collapseThreads(items) {
  const newestFirst = [...items].sort((left, right) => new Date(right.createdAt) - new Date(left.createdAt));
  const threads = new Map();
  for (const item of newestFirst) {
    if (!item.threadKey) continue;
    if (!threads.has(item.threadKey)) threads.set(item.threadKey, []);
    threads.get(item.threadKey).push(item);
  }
  return items.flatMap((item) => {
    const thread = threads.get(item.threadKey);
    if (!thread || thread.length === 1) return [item];
    if (thread[0] !== item) return [];
    return [{
      ...item,
      history: thread.slice(1).map(({ id, title, summary, createdAt }) => ({ id, title, summary, createdAt })),
    }];
  });
}

/**
 * Une los avisos repetidos del mismo día ("Te asignaron 12 agencias"). Se calcula al leer:
 * los avisos guardados no cambian y el id del grupo es el mismo aunque lleguen más.
 */
function groupAnnouncements(items) {
  const groups = new Map();
  for (const item of items) {
    const type = getBaseType(item.type);
    if (item.category !== 'personal' || !Object.hasOwn(GROUPED_TYPES, type)) continue;
    const day = getMexicoDay(item.createdAt);
    const key = `${type}:${day}`;
    if (!groups.has(key)) groups.set(key, { type, day, items: [] });
    groups.get(key).items.push(item);
  }

  const grouped = new Map();
  for (const { type, day, items: members } of groups.values()) {
    // Dos cambios a la misma agencia no cuentan como dos agencias.
    const agencies = new Set(members.map(({ agencyId, id }) => agencyId || id));
    if (agencies.size < MIN_GROUP_SIZE) continue;
    const group = createGroup(type, day, members, agencies.size);
    members.forEach((member) => grouped.set(member, group));
  }
  return [...new Set(items.map((item) => grouped.get(item) || item))];
}

module.exports = { GROUP_ID_PATTERN, collapseThreads, getGroupFilter, getMexicoDay, groupAnnouncements };
