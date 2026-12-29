'use strict';

const { EventEmitter } = require('node:events');

const NOTICE_DELAY_MS = 300;
// Los datos que alimentan los pendientes cambian en ráfaga (una actualización masiva escribe
// cientos de registros): se anuncian espaciados para que no recarguen a todos cada segundo.
const PENDING_DELAY_MS = 1000;
const PENDING_INTERVAL_MS = 10 * 1000;

const events = new EventEmitter();
events.setMaxListeners(0);

let noticeChange = null;
let pendingScheduled = false;
let lastPendingAt = 0;

/**
 * Anuncia un aviso nuevo o un cambio de lectura.
 * target: { userId } solo a esa persona, { admins: true } a administradores,
 * { roles, userIds } a esos roles y personas; sin él, a todos.
 */
function publishNotificationChange(target) {
  const isScheduled = Boolean(noticeChange);
  noticeChange ||= { everyone: false, admins: false, userIds: new Set(), roles: new Set() };
  if (target?.userId) noticeChange.userIds.add(String(target.userId));
  else if (target?.admins) noticeChange.admins = true;
  else if (target?.roles || target?.userIds) {
    (target.roles || []).forEach((role) => noticeChange.roles.add(role));
    (target.userIds || []).forEach((id) => noticeChange.userIds.add(String(id)));
  }
  else noticeChange.everyone = true;
  if (isScheduled) return;
  const timer = setTimeout(() => {
    const change = noticeChange;
    noticeChange = null;
    events.emit('change', change);
  }, NOTICE_DELAY_MS);
  timer.unref?.();
}

/** Cambió un dato del que dependen los pendientes o el avance de un proceso. */
function publishPendingChange() {
  if (pendingScheduled) return;
  pendingScheduled = true;
  const delay = Math.max(PENDING_DELAY_MS, lastPendingAt + PENDING_INTERVAL_MS - Date.now());
  const timer = setTimeout(() => {
    pendingScheduled = false;
    lastPendingAt = Date.now();
    events.emit('change', { everyone: true });
  }, delay);
  timer.unref?.();
}

function isChangeForUser(change, user) {
  return change.everyone
    || change.userIds.has(String(user?._id))
    || Boolean(change.roles?.has(user?.rol))
    || (change.admins && ['admin', 'developer'].includes(user?.rol));
}

function subscribeToNotificationChanges(listener) {
  events.on('change', listener);
  return () => events.off('change', listener);
}

module.exports = {
  isChangeForUser,
  publishNotificationChange,
  publishPendingChange,
  subscribeToNotificationChanges,
};
