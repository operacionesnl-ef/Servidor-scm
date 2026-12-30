'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Notification = require('../src/models/Notification');
const User = require('../src/models/User');
const pushNotificationService = require('../src/services/pushNotificationService');
const { createConsultantNotification, notifyConsultant } = require('../src/services/consultantNotifications');
const { deliverDuePushes } = require('../src/services/notificationDelivery');

const MINUTE = 60 * 1000;
// 12:00 en México
const NOON = new Date('2026-12-22T18:00:00.000Z');
const after = (minutes, from = NOON) => new Date(from.getTime() + minutes * MINUTE);

const getValue = (item, path) => path.split('.').reduce((value, key) => value?.[key], item);
const toValue = (value) => (value instanceof Date ? value.getTime() : value);
const OPERATORS = {
  $ne: (value, expected) => value !== expected,
  $exists: (value, expected) => (value !== undefined) === expected,
  $in: (value, expected) => expected.includes(value),
  $lt: (value, expected) => value !== undefined && toValue(value) < toValue(expected),
  $lte: (value, expected) => value !== undefined && toValue(value) <= toValue(expected),
  $gt: (value, expected) => value !== undefined && toValue(value) > toValue(expected),
};

function matches(item, filter) {
  return Object.entries(filter).every(([path, expected]) => {
    if (path === '$or') return expected.some((option) => matches(item, option));
    const value = getValue(item, path);
    if (!expected || typeof expected !== 'object' || expected instanceof Date) return value === expected;
    return Object.entries(expected).every(([operator, operand]) => OPERATORS[operator](value, operand));
  });
}

function setValue(item, path, value) {
  const keys = path.split('.');
  const last = keys.pop();
  const target = keys.reduce((current, key) => { current[key] ||= {}; return current[key]; }, item);
  if (value === undefined) delete target[last];
  else target[last] = value;
}

/** Colección de avisos en memoria, con las consultas que usa la cola. */
function useQueue(t, { isActive = true } = {}) {
  const items = [];
  const deliveries = [];
  const queue = {
    items,
    deliveries,
    result: { total: 1, sent: 1, retry: false },
    add(type, values = {}) {
      const dueAt = values.dueAt || NOON;
      items.push({
        _id: `n${items.length + 1}`, recipientUserId: 'u1', notificationType: type, title: `${type} ${items.length + 1}`,
        message: 'Detalle.', actionUrl: '/agencias/1', readBy: [], createdAt: dueAt, ...values,
        push: { status: 'pending', attempts: 0, dueAt },
      });
      return items.at(-1);
    },
    getStatuses: () => items.map(({ push }) => push.reason || push.status),
  };
  const query = (found) => ({
    select() { return this; },
    sort(order) {
      const [[path, direction]] = Object.entries(order);
      found.sort((left, right) => direction * (toValue(getValue(left, path)) - toValue(getValue(right, path))));
      return this;
    },
    lean: async () => structuredClone(found),
  });
  t.mock.method(Notification, 'distinct', async (path, filter) => (
    [...new Set(items.filter((item) => matches(item, filter)).map((item) => getValue(item, path)))]
  ));
  t.mock.method(Notification, 'find', (filter) => query(items.filter((item) => matches(item, filter))));
  t.mock.method(Notification, 'findOne', (filter) => {
    const result = query(items.filter((item) => matches(item, filter)));
    return { ...result, select() { return this; }, sort(order) { result.sort(order); return this; }, lean: async () => (await result.lean())[0] || null };
  });
  t.mock.method(Notification, 'updateMany', async (filter, { $set = {}, $unset = {} }) => {
    items.filter((item) => matches(item, filter)).forEach((item) => {
      Object.entries($set).forEach(([path, value]) => setValue(item, path, value));
      Object.keys($unset).forEach((path) => setValue(item, path, undefined));
    });
  });
  t.mock.method(User, 'findOne', () => ({
    select() { return this; }, lean: async () => (isActive ? { _id: 'u1', rol: queue.rol || 'consultor', mutedPushTopics: queue.mutedTopics } : null),
  }));
  t.mock.method(pushNotificationService, 'sendPushToUser', async (userId, push) => {
    deliveries.push(push);
    return queue.result;
  });
  return queue;
}

test('notices that arrive in a burst leave as one push and are never sent twice', async (t) => {
  const queue = useQueue(t);
  ['Norte', 'Sur', 'Centro', 'Valle'].forEach((agencyName) => queue.add('agency_assigned', { agencyName }));
  await Promise.all([deliverDuePushes(NOON), deliverDuePushes(NOON)]);
  await deliverDuePushes(after(30));
  assert.equal(queue.deliveries.length, 1);
  assert.equal(queue.deliveries[0].title, 'Te asignaron 4 agencias');
  assert.equal(queue.deliveries[0].body, 'Norte, Sur, Centro y 1 más.');
  assert.deepEqual(queue.getStatuses(), ['sent', 'sent', 'sent', 'sent']);
});

test('many different notices are summarized in a single push', async (t) => {
  const queue = useQueue(t);
  ['agency_assigned', 'visit_scheduled', 'visit_authorized'].forEach((type) => {
    queue.add(type);
    queue.add(type);
  });
  await deliverDuePushes(NOON);
  assert.equal(queue.deliveries.length, 1);
  assert.equal(queue.deliveries[0].title, 'Tienes 6 avisos nuevos');
  assert.equal(queue.deliveries[0].url, '/notificaciones');
});

test('non-urgent notices wait ten minutes between pushes and until morning; urgent ones do not', async (t) => {
  const queue = useQueue(t);
  queue.add('agency_assigned');
  await deliverDuePushes(NOON);
  queue.add('visit_scheduled', { dueAt: after(1) });
  queue.add('visit_reminder', { dueAt: after(1), eventAt: after(16) });
  await deliverDuePushes(after(1));
  assert.deepEqual(queue.deliveries.map(({ type }) => type), ['agency_assigned', 'visit_reminder']);
  // El recordatorio se borra solo: al abrirlo no se intenta marcar como leído.
  assert.deepEqual(queue.deliveries.map(({ id }) => id), ['n1', undefined]);
  assert.equal(queue.items[1].push.dueAt.toISOString(), after(10).toISOString());
  await deliverDuePushes(after(10)); // el recordatorio salió hace 9 minutos
  assert.equal(queue.deliveries.length, 2);
  await deliverDuePushes(after(11));
  assert.equal(queue.deliveries.at(-1).type, 'visit_scheduled');

  const night = new Date('2026-12-23T05:00:00.000Z'); // 23:00
  queue.add('visit_authorized', { dueAt: night });
  await deliverDuePushes(night);
  assert.equal(queue.deliveries.length, 3);
  assert.equal(queue.items[3].push.dueAt.toISOString(), '2026-12-23T14:00:00.000Z');
});

test('countdown steps update the device in silence and do not hold back other notices', async (t) => {
  const queue = useQueue(t);
  const visit = { eventAt: after(30), threadKey: 'visit:1', countdown: true };
  queue.add('visit_reminder', visit);
  await deliverDuePushes(NOON);
  queue.add('visit_reminder', { ...visit, dueAt: after(5), silent: true });
  await deliverDuePushes(after(5));
  const [first, step] = queue.deliveries;
  assert.deepEqual([first.until, first.silent, first.ttl], [after(30).getTime(), undefined, 30 * 60]);
  assert.deepEqual([step.until, step.silent, step.ttl, step.tag], [after(30).getTime(), true, 5 * 60, first.tag]);
  queue.add('visit_scheduled', { dueAt: after(11) });
  await deliverDuePushes(after(11)); // el paso silencioso de hace 6 minutos no cuenta
  assert.equal(queue.deliveries.at(-1).type, 'visit_scheduled');
});

test('read, replaced and outdated notices do not ring', async (t) => {
  const queue = useQueue(t);
  queue.add('visit_scheduled', { readBy: ['u1'] });
  queue.add('visit_scheduled', { threadKey: 'visit:1', createdAt: after(-5) });
  queue.add('visit_changed', { threadKey: 'visit:1' });
  queue.add('visit_reminder', { eventAt: after(-1) });
  await deliverDuePushes(NOON);
  assert.deepEqual(queue.deliveries.map(({ type, tag }) => [type, tag]), [['visit_changed', 'visit:1']]);
  assert.deepEqual(queue.getStatuses(), ['read', 'superseded', 'sent', 'expired']);
});

test('a failed push is retried later and finally given up', async (t) => {
  const queue = useQueue(t);
  queue.result = { total: 1, sent: 0, retry: true };
  const item = queue.add('process_failed');
  await deliverDuePushes(NOON);
  assert.equal(item.push.status, 'pending');
  assert.equal(item.push.dueAt.toISOString(), after(1).toISOString());
  await deliverDuePushes(after(1));
  await deliverDuePushes(after(6));
  await deliverDuePushes(after(21));
  await deliverDuePushes(after(60));
  assert.equal(queue.deliveries.length, 4);
  assert.equal(item.push.status, 'failed');
  assert.equal(item.push.dueAt, undefined);
});

test('an interrupted push is taken over when its reservation ends', async (t) => {
  const queue = useQueue(t);
  const item = queue.add('process_failed');
  Object.assign(item.push, { status: 'sending', claim: 'otro-proceso', dueAt: after(2) });
  await deliverDuePushes(after(1));
  assert.equal(queue.deliveries.length, 0);
  await deliverDuePushes(after(2));
  assert.equal(queue.deliveries.length, 1);
});

test('people without devices or without access receive nothing', async (t) => {
  const queue = useQueue(t);
  queue.result = { total: 0, sent: 0, retry: false };
  queue.add('visit_scheduled');
  await deliverDuePushes(NOON);
  assert.deepEqual(queue.getStatuses(), ['no_device']);
  User.findOne.mock.mockImplementation(() => ({ select() { return this; }, lean: async () => null }));
  queue.add('visit_scheduled');
  await deliverDuePushes(NOON);
  assert.deepEqual(queue.getStatuses(), ['no_device', 'inactive_user']);
});

test('a muted topic stays silent on the device and does not hold back the rest', async (t) => {
  const queue = useQueue(t);
  queue.rol = 'admin';
  queue.mutedTopics = ['procesos', 'visitas'];
  queue.add('process_failed');
  queue.add('visit_cancelled'); // ya no es un tema que pueda elegir: no se queda apagado
  await deliverDuePushes(NOON);
  assert.deepEqual(queue.getStatuses(), ['muted', 'sent']);
  assert.equal(queue.deliveries.length, 1);
});

test('only relevant notices are queued for the device, and never for whoever caused them', async (t) => {
  const saved = [];
  t.mock.method(Notification, 'findOneAndUpdate', async (_filter, update) => {
    saved.push(update.$setOnInsert);
    return update.$setOnInsert;
  });
  const payload = { consultantId: 'u1', title: 'Aviso', message: 'Detalle.', actor: { _id: 'admin' } };
  await createConsultantNotification({ ...payload, notificationType: 'visit_scheduled', idempotencyKey: 'a' });
  await createConsultantNotification({ ...payload, notificationType: 'agency_updated', idempotencyKey: 'b' });
  assert.equal(await notifyConsultant({
    ...payload, notificationType: 'visit_scheduled', idempotencyKey: 'c', actor: { _id: 'u1' },
  }), null);
  assert.deepEqual(saved.map(({ push }) => push?.status), ['pending', undefined]);
});
