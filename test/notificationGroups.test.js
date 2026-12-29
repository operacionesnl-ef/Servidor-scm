'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const Notification = require('../src/models/Notification');
const User = require('../src/models/User');
const {
  hideNotificationFromQuickView,
  markNotificationRead,
} = require('../src/controllers/notificationController');
const { buildGroupedPush } = require('../src/services/notificationDelivery');
const { buildProcessNotice } = require('../src/services/processNotifications');
const { listNames } = require('../src/utils/notificationCatalog');
const { getGroupFilter } = require('../src/utils/notificationGroups');
const { buildNotificationFeed } = require('../src/utils/notificationUtils');

const userId = new mongoose.Types.ObjectId();

function notice(index, values = {}) {
  return {
    _id: new mongoose.Types.ObjectId(),
    title: `Te asignaron Agencia ${index}`,
    message: 'Ana te asignó como consultor principal.',
    audience: 'personal',
    recipientUserId: userId,
    notificationType: 'agency_assigned',
    severity: 'medium',
    agencyId: new mongoose.Types.ObjectId(),
    agencyName: `Agencia ${index}`,
    actorName: 'Ana',
    readBy: [],
    createdAt: new Date(Date.UTC(2026, 11, 22, 18, index)),
    ...values,
  };
}

function feed(announcements, values = {}) {
  return buildNotificationFeed({
    agencies: [],
    announcements,
    refreshJobs: [],
    mailJobs: [],
    userId,
    period: { year: 2026, month: 12 },
    now: new Date('2026-12-23T18:00:00.000Z'),
    ...values,
  });
}

function response() {
  return {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

test('a notice says who did what, and keeps asking until it is answered', () => {
  const eventAt = new Date('2026-12-28T16:00:00.000Z');
  const request = notice(1, {
    notificationType: 'visit_attendance_confirmation_auxiliary', detail: '28 dic 2026, 10:00', eventAt, createdBy: 'ana', readBy: [userId],
  });
  const colors = { actorProfiles: new Map([['ana', { color: '#0055aa' }]]) };
  const [item] = feed([request], colors).items;
  assert.equal(`${item.actorName} ${item.action} ${item.subject}`, 'Ana te pide confirmar quién irá a Agencia 1');
  assert.equal(item.detail, '28 dic 2026, 10:00');
  assert.equal(item.actorPerfil.color, '#0055aa');
  assert.equal(item.needsAction, true);
  assert.equal(feed([{ ...request, resolvedAt: new Date() }]).items[0].needsAction, undefined);
  assert.equal(feed([{ ...request, eventAt: new Date('2026-12-20T16:00:00.000Z') }]).items[0].needsAction, undefined);
  // Un aviso anterior a este formato se muestra con su título y su mensaje.
  assert.equal(feed([notice(2)]).items[0].action, undefined);

  const [group] = feed([1, 2, 3].map((index) => notice(index, { notificationType: 'visit_scheduled', detail: 'x' }))).items;
  assert.equal(`${group.actorName} ${group.action} ${group.subject}`, 'Ana programó 3 visitas');
  assert.equal(group.detail, 'Agencia 1, Agencia 2 y Agencia 3');
});

test('three or more assignments of the same day become one notice with a stable id', () => {
  const notices = [1, 2, 3, 4, 5].map((index) => notice(index));
  notices[0].notificationType = 'agency_assigned_auxiliary';
  const result = feed(notices);
  assert.equal(result.items.length, 1);
  const [group] = result.items;
  assert.equal(group.id, 'group:agency_assigned:2026-12-22');
  assert.equal(group.title, 'Te asignaron 5 agencias');
  assert.equal(group.summary, 'Agencia 1, Agencia 2, Agencia 3 y 2 más. Lo hizo Ana.');
  assert.equal(group.itemCount, 5);
  assert.equal(group.relatedItems.length, 5);
  assert.equal(group.read, false);
  assert.equal(result.unreadCount, 1);
  assert.equal(result.counts.unreadPersonal, 1);

  assert.equal(feed([...notices, notice(6)]).items[0].id, group.id);
  notices.forEach((item) => { item.readBy = [userId]; });
  const allRead = feed(notices);
  assert.equal(allRead.items[0].id, group.id);
  assert.equal(allRead.items[0].read, true);
  assert.equal(allRead.unreadCount, 0);
});

test('few notices, other days and repeated changes to one agency are not grouped', () => {
  assert.equal(feed([notice(1), notice(2)]).items.length, 2);
  // 05:59 UTC todavía es el día anterior en México.
  assert.equal(feed([
    notice(1, { createdAt: new Date('2026-12-22T05:59:00.000Z') }),
    notice(2), notice(3),
  ]).items.length, 3);
  const agencyId = new mongoose.Types.ObjectId();
  const repeated = [1, 2, 3].map((index) => notice(index, { agencyId, notificationType: 'agency_updated' }));
  assert.equal(feed(repeated).items.length, 3);
});

test('notices about the same visit collapse into the latest one', () => {
  const thread = { threadKey: 'visit:1', agencyId: new mongoose.Types.ObjectId(), readBy: [userId] };
  const result = feed([
    notice(1, { ...thread, title: 'programada', notificationType: 'visit_scheduled' }),
    notice(2, { ...thread, title: 'cambió', notificationType: 'visit_changed' }),
    notice(3, { ...thread, title: 'cancelada', notificationType: 'visit_cancelled', readBy: [] }),
    notice(4, { title: 'otra', threadKey: 'visit:2', notificationType: 'visit_scheduled' }),
  ]);
  assert.deepEqual(result.items.map(({ title }) => title).sort(), ['cancelada', 'otra']);
  const cancelled = result.items.find(({ title }) => title === 'cancelada');
  assert.deepEqual(cancelled.history.map(({ title }) => title), ['cambió', 'programada']);
  assert.equal(result.unreadCount, 2);
});

test('read notices and past visits stop competing with pending ones', () => {
  const visit = (values) => notice(1, { notificationType: 'calendar_reminder', ...values });
  const items = feed([
    visit({ title: 'pasada', eventAt: new Date('2026-12-20T18:00:00.000Z') }),
    visit({ title: 'leída', readBy: [userId], eventAt: new Date('2026-12-28T18:00:00.000Z') }),
    visit({ title: 'próxima', eventAt: new Date('2026-12-28T18:00:00.000Z') }),
  ]).items;
  assert.equal(items[0].title, 'próxima');
  assert.equal(items[0].priority, 1);
  assert.equal(items.find(({ title }) => title === 'pasada').status, 'past');
  assert.deepEqual(items.slice(1).map(({ priority }) => priority), [4, 4]);
});

test('a finished process appears once for its owner and stays visible for administrators', () => {
  const jobId = new mongoose.Types.ObjectId();
  const job = {
    _id: jobId, status: 'completed_with_issues', total: 5, completed: 5, createdAt: new Date('2026-12-23T17:00:00.000Z'),
  };
  const result = notice(1, {
    notificationType: 'process_issues', idempotencyKey: `process:${jobId}:completed_with_issues:1`, agencyId: null,
  });
  const owner = feed([result], { refreshJobs: [job] });
  assert.equal(owner.items.length, 1);
  assert.equal(owner.items[0].processId, String(jobId));
  assert.equal(feed([], { refreshJobs: [job] }).items.length, 1);
  assert.equal(feed([result], { refreshJobs: [{ ...job, status: 'processing' }] }).items.length, 2);
});

test('group ids only resolve to notices of the authenticated user', () => {
  const filter = getGroupFilter('group:agency_assigned:2026-12-22', userId);
  assert.equal(filter.recipientUserId, userId);
  assert.equal(filter.createdAt.$gte.toISOString(), '2026-12-22T06:00:00.000Z');
  assert.equal(filter.createdAt.$lt.toISOString(), '2026-12-23T06:00:00.000Z');
  for (const id of ['group:visit_reminder:2026-12-22', 'group:agency_assigned:2026-99-99', 'group:constructor:2026-12-22']) {
    assert.equal(getGroupFilter(id, userId), null, id);
  }
});

test('reading and hiding a group applies to each of its notices', async () => {
  const originals = { updateMany: Notification.updateMany, find: Notification.find, updateOne: User.updateOne };
  const ids = [new mongoose.Types.ObjectId(), new mongoose.Types.ObjectId()];
  const calls = [];
  Notification.updateMany = async (...args) => { calls.push(args); };
  Notification.find = () => ({ select() { return this; }, lean: async () => ids.map((_id) => ({ _id })) });
  User.updateOne = async (...args) => { calls.push(args); };
  const req = {
    params: { id: 'group:agency_assigned:2026-12-22' },
    user: { _id: userId, quickViewHiddenNotifications: [String(ids[0])] },
  };
  try {
    const read = response();
    await markNotificationRead(req, read, assert.fail);
    assert.equal(read.statusCode, 200);
    assert.equal(calls[0][0].recipientUserId, userId);
    assert.deepEqual(calls[0][1], { $addToSet: { readBy: userId } });
    const hidden = response();
    await hideNotificationFromQuickView(req, hidden, assert.fail);
    assert.equal(hidden.statusCode, 200);
    assert.deepEqual(calls[1][1], { $addToSet: { quickViewHiddenNotifications: { $each: [String(ids[1])] } } });
  } finally {
    Notification.updateMany = originals.updateMany;
    Notification.find = originals.find;
    User.updateOne = originals.updateOne;
  }
});

test('a burst of assignments is delivered as one push', () => {
  const entry = (name) => ({ agencyName: name, push: { title: `Te asignaron ${name}`, body: 'x', url: '/agencias/1', tag: 'a' } });
  assert.equal(buildGroupedPush('u1', 'agency_assigned', [entry('Norte')]).title, 'Te asignaron Norte');
  const push = buildGroupedPush('u1', 'agency_assigned', [entry('Norte'), entry('Sur')]);
  assert.equal(push.title, 'Te asignaron 2 agencias');
  assert.equal(push.body, 'Norte y Sur.');
  assert.equal(push.url, '/notificaciones');
});

test('process notices say what finished, what failed and where', () => {
  const base = { year: 2026, month: 12, total: 3, completed: 3, templateName: 'Reporte mensual' };
  const result = (status, agencyName) => ({ status, agencyName });
  const partial = buildProcessNotice('mail', {
    ...base, status: 'failed', results: [result('sent', 'A'), result('failed', 'B'), result('cancelled', 'C')], error: 'Se cortó la conexión.',
  });
  assert.equal(partial.title, 'Se enviaron 1 de 3 correos (12/2026)');
  assert.equal(partial.notificationType, 'process_issues');
  assert.match(partial.message, /Fallaron \(1\): B\./);
  assert.match(partial.message, /Quedaron sin enviar \(1\): C\. Motivo: Se cortó la conexión\./);
  const sent = buildProcessNotice('mail', { ...base, status: 'completed', results: ['A', 'B', 'C'].map((name) => result('sent', name)) });
  assert.equal(sent.notificationType, 'process_completed');
  const none = buildProcessNotice('mail', { ...base, status: 'failed', results: ['A', 'B', 'C'].map((name) => result('failed', name)) });
  assert.equal(none.notificationType, 'process_failed');

  const refresh = buildProcessNotice('refresh', {
    ...base, jobType: 'refresh', status: 'completed_with_issues', results: [result('updated', 'A'), result('issues', 'B'), result('failed', 'C')],
  });
  assert.equal(refresh.title, 'Actualización de archivos terminada con pendientes (12/2026)');
  assert.match(refresh.message, /No se pudieron revisar \(1\): C\. Requieren atención \(1\): B\./);
  const stopped = buildProcessNotice('refresh', { ...base, jobType: 'integrity', status: 'failed', completed: 1, error: 'Sesión vencida.' });
  assert.equal(stopped.notificationType, 'process_failed');
  assert.match(stopped.message, /1 de 3 agencias procesadas\. Motivo: Sesión vencida\./);
});

test('name lists stay short', () => {
  assert.equal(listNames([]), '');
  assert.equal(listNames(['A', 'A']), 'A');
  assert.equal(listNames(['A', 'B', 'C']), 'A, B y C');
  assert.equal(listNames(['A', 'B', 'C', 'D', 'E']), 'A, B, C y 2 más');
});
