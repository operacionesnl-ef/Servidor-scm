'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const webpush = require('web-push');
const CalendarEvent = require('../src/models/CalendarEvent');
const Notification = require('../src/models/Notification');
const ScheduledNotice = require('../src/models/ScheduledNotice');
const Subscription = require('../src/models/Subscription');
const User = require('../src/models/User');
const {
  publishGlobalNotification, setScheduledNoticeStatus, withdrawAnnouncement,
} = require('../src/controllers/announcementController');
const { getAnnouncementOverview } = require('../src/services/announcementOverview');
const { dispatchScheduledNotices, validateAnnouncement, validateSchedule } = require('../src/services/announcements');
const { isChangeForUser } = require('../src/services/notificationEvents');
const { getSharedAudiences, isRecipient } = require('../src/utils/notificationAudience');
const { getNextRun } = require('../src/utils/noticeSchedule');

const NOW = new Date('2026-12-28T18:00:00Z');
const newId = () => new mongoose.Types.ObjectId();
const content = { title: 'Corte', message: 'Hoy a las 22:00' };

function query(result) {
  return {
    select() { return this; }, sort() { return this; }, limit() { return this; }, lean: async () => result,
  };
}

function response() {
  return {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

test('repeated notices keep their Mexico City day and hour', () => {
  const next = (repeat, startAt, after, endsAt) => (
    getNextRun({ repeat, startAt: new Date(startAt), endsAt }, new Date(after))?.toISOString() ?? null
  );
  assert.equal(next('none', '2026-12-28T15:00:00Z', '2026-12-28T14:00:00Z'), '2026-12-28T15:00:00.000Z');
  assert.equal(next('none', '2026-12-28T15:00:00Z', '2026-12-28T15:00:00Z'), null);
  assert.equal(next('daily', '2026-12-01T15:00:00Z', '2026-12-28T15:00:00Z'), '2026-12-29T15:00:00.000Z');
  // Viernes a las 20:00 de México es ya sábado en UTC: cuenta como viernes.
  assert.equal(next('weekdays', '2026-12-24T02:00:00Z', '2026-12-25T02:00:00Z'), '2026-12-26T02:00:00.000Z');
  assert.equal(next('weekdays', '2026-12-24T02:00:00Z', '2026-12-26T02:00:00Z'), '2026-12-29T02:00:00.000Z');
  assert.equal(next('weekly', '2026-12-07T15:00:00Z', '2026-12-28T15:00:00Z'), '2027-01-04T15:00:00.000Z');
  // El 31 pasa al último día de los meses cortos y vuelve al 31.
  assert.equal(next('monthly', '2027-01-31T15:00:00Z', '2027-01-31T15:00:00Z'), '2027-02-28T15:00:00.000Z');
  assert.equal(next('monthly', '2027-01-31T15:00:00Z', '2027-02-28T15:00:00Z'), '2027-03-31T15:00:00.000Z');
  assert.equal(next('monthly', '2020-01-31T15:00:00Z', '2027-02-28T15:00:00Z'), '2027-03-31T15:00:00.000Z');
  assert.equal(next('daily', '2026-12-01T15:00:00Z', '2026-12-28T15:00:00Z', '2026-12-29T14:00:00Z'), null);
});

test('content, recipients and dates are validated', () => {
  const invalid = [
    {}, { ...content, audience: 'personal' }, { ...content, audience: 'targeted' },
    { ...content, audience: 'targeted', roles: ['jefe'] }, { ...content, audience: 'targeted', userIds: [{ $ne: null }] },
    { ...content, actionUrl: 'https://otro.test' }, { ...content, actionUrl: '//otro.test' }, { ...content, actionUrl: '/\\otro.test' },
    { ...content, visibleDays: 0 }, { ...content, visibleDays: 181 }, { ...content, sendPush: 'si' },
  ];
  invalid.forEach((body) => assert.ok(validateAnnouncement(body).error, JSON.stringify(body)));

  const id = String(newId());
  const { value } = validateAnnouncement({ ...content, audience: 'targeted', roles: ['consultor', 'consultor'], userIds: [id] });
  assert.deepEqual(value.targetRoles, ['consultor']);
  assert.equal(String(value.targetUserIds[0]), id);
  // Con «todos» no se guardan destinatarios que hayan quedado elegidos.
  assert.deepEqual(validateAnnouncement({ ...content, roles: ['admin'] }).value.targetRoles, []);

  assert.ok(validateSchedule({ startAt: 'mañana' }, NOW).error);
  assert.ok(validateSchedule({ startAt: '2026-12-28T17:00:00Z' }, NOW).error);
  assert.ok(validateSchedule({ startAt: '2026-12-29T17:00:00Z', repeat: 'daily', endsAt: '2026-12-28T17:00:00Z' }, NOW).error);
  assert.equal(
    validateSchedule({ startAt: '2026-12-01T17:00:00Z', repeat: 'daily' }, NOW).value.nextRunAt.toISOString(),
    '2026-12-29T17:00:00.000Z',
  );
});

test('a targeted notice reaches only its roles and people', () => {
  const [ana, luis, eva] = [{ _id: newId(), rol: 'consultor' }, { _id: newId(), rol: 'user' }, { _id: newId(), rol: 'admin' }];
  const notice = { audience: 'targeted', targetRoles: ['consultor'], targetUserIds: [luis._id] };
  assert.deepEqual([ana, luis, eva].map((user) => isRecipient(user, notice)), [true, true, false]);
  assert.deepEqual(getSharedAudiences(luis)[1].$or, [{ targetRoles: 'user' }, { targetUserIds: luis._id }]);
  const change = { everyone: false, admins: false, userIds: new Set([String(luis._id)]), roles: new Set(['consultor']) };
  assert.deepEqual([ana, luis, eva].map((user) => isChangeForUser(change, user)), [true, true, false]);
});

test('publishing to chosen people sends push only to them', async (t) => {
  const userId = newId();
  let saved;
  let recipients;
  t.mock.method(Notification, 'create', async (values) => { saved = values; return { ...values, _id: newId() }; });
  const update = t.mock.method(Notification, 'updateOne', async () => ({}));
  t.mock.method(User, 'find', (filter) => { recipients = filter; return query([{ _id: userId }]); });
  t.mock.method(Subscription, 'find', () => query([{ _id: newId(), endpoint: 'https://push.test', keys: {} }]));
  const push = t.mock.method(webpush, 'sendNotification', async () => {});
  const publish = async (body) => {
    const res = response();
    await publishGlobalNotification({ user: { _id: newId(), nombre: 'Dev' }, body }, res, assert.ifError);
    return res;
  };

  const body = { ...content, audience: 'targeted', userIds: [String(userId)], actionUrl: '/calendario', visibleDays: 7 };
  const res = await publish(body);
  assert.equal(res.statusCode, 201);
  assert.deepEqual(recipients, { status: 'activo', $or: [{ rol: { $in: [] } }, { _id: { $in: [userId] } }] });
  assert.deepEqual(res.body.push, { total: 1, sent: 1 });
  assert.equal(JSON.parse(push.mock.calls[0].arguments[1]).url, '/calendario');
  assert.deepEqual(update.mock.calls[0].arguments[1], { $set: { devices: { total: 1, sent: 1 } } });
  assert.ok(Math.abs(saved.visibleUntil - Date.now() - 7 * 86400000) < 5000);

  assert.equal((await publish({ ...body, sendPush: false })).body.push, null);
  assert.equal(push.mock.callCount(), 1);
});

test('a due notice is published once and moves to its next turn', async (t) => {
  const nextRunAt = new Date('2026-12-26T15:00:00Z'); // Tres días sin servidor: sale uno solo.
  const daily = {
    _id: newId(), ...content, audience: 'all', sendPush: false, visibleDays: 1, repeat: 'daily', startAt: nextRunAt, nextRunAt, createdBy: newId(), createdByName: 'Dev', lastError: '',
  };
  const once = { ...daily, _id: newId(), repeat: 'none' };
  t.mock.method(ScheduledNotice, 'find', () => query([daily, once]));
  const updates = [];
  t.mock.method(ScheduledNotice, 'updateOne', async (filter, update) => { updates.push([filter, update]); return { modifiedCount: 1 }; });
  const create = t.mock.method(Notification, 'create', async (values) => ({ ...values, _id: newId() }));

  assert.deepEqual(await dispatchScheduledNotices(NOW), { due: 2, sent: 2 });
  assert.equal(create.mock.callCount(), 2);
  assert.equal(create.mock.calls[0].arguments[0].idempotencyKey, `scheduled-notice:${daily._id}:${nextRunAt.getTime()}`);
  assert.equal(updates[0][1].$set.nextRunAt.toISOString(), '2026-12-29T15:00:00.000Z');
  assert.equal(updates[0][1].$set.status, undefined);
  assert.equal(updates[1][1].$set.nextRunAt, null);
  assert.equal(updates[1][1].$set.status, 'finished');

  // Otro proceso ya la publicó: solo avanza.
  updates.length = 0;
  create.mock.mockImplementation(async () => { throw Object.assign(new Error('duplicada'), { code: 11000 }); });
  await dispatchScheduledNotices(NOW);
  assert.equal(updates[0][1].$inc.runs, 1);
});

test('scheduling, pausing, resuming and withdrawing', async (t) => {
  const create = t.mock.method(ScheduledNotice, 'create', async (values) => ({ _id: newId(), ...values }));
  const publish = t.mock.method(Notification, 'create', async () => { throw new Error('no debe publicarse'); });
  const startAt = new Date(Date.now() + 3600000).toISOString();
  const res = response();
  await publishGlobalNotification({ user: { _id: newId(), nombre: 'Dev' }, body: { ...content, startAt, repeat: 'weekly' } }, res, assert.ifError);
  assert.equal(res.statusCode, 201);
  assert.equal(res.body.scheduled.repeat, 'weekly');
  assert.equal(create.mock.callCount(), 1);
  assert.equal(publish.mock.callCount(), 0);

  const notice = { _id: newId(), ...content, repeat: 'daily', startAt: new Date('2026-01-01T15:00:00Z'), status: 'paused', save: async () => {} };
  t.mock.method(ScheduledNotice, 'findById', async () => notice);
  const change = async (status) => {
    const result = response();
    await setScheduledNoticeStatus({ params: { id: String(notice._id) }, body: { status } }, result, assert.ifError);
    return result;
  };
  assert.equal((await change('otro')).statusCode, 400);
  assert.equal((await change('active')).statusCode, 200);
  assert.ok(notice.nextRunAt > new Date());
  notice.repeat = 'none';
  assert.equal((await change('active')).statusCode, 409);

  let filter;
  t.mock.method(Notification, 'findOneAndUpdate', async (value) => { filter = value; return null; });
  const withdrawn = response();
  await withdrawAnnouncement({ params: { id: String(newId()) } }, withdrawn, assert.ifError);
  assert.equal(withdrawn.statusCode, 404);
  assert.deepEqual(filter.audience, { $ne: 'personal' }, 'personal notices cannot be withdrawn from here');
});

test('the overview tells who received and read each notice, and the state of automatic ones', async (t) => {
  const [ana, luis, late] = [
    { _id: newId(), nombre: 'Ana', rol: 'consultor', createdAt: new Date('2026-01-01'), lastPushReminderPeriod: '2026-12' },
    { _id: newId(), nombre: 'Luis', rol: 'admin', createdAt: new Date('2026-01-01') },
    { _id: newId(), nombre: 'Nuevo', rol: 'consultor', createdAt: NOW },
  ];
  const sentAt = new Date('2026-12-20T15:00:00Z');
  t.mock.method(User, 'find', () => query([ana, luis, late]));
  t.mock.method(Subscription, 'distinct', async () => [ana._id, luis._id]);
  t.mock.method(Notification, 'find', () => query([
    { _id: newId(), ...content, audience: 'targeted', targetRoles: ['consultor'], readBy: [ana._id, luis._id], createdAt: sentAt, visibleUntil: new Date('2026-12-21') },
    { _id: newId(), ...content, audience: 'all', readBy: [], createdAt: sentAt },
  ]));
  t.mock.method(ScheduledNotice, 'find', () => query([]));
  t.mock.method(Notification, 'aggregate', async () => [
    { _id: 'visit_scheduled', total: 3, read: 1, sent: 2, waiting: 0, skipped: 1, failed: 0, lastAt: sentAt },
    { _id: 'visit_scheduled_auxiliary', total: 1, read: 0, sent: 0, waiting: 1, skipped: 0, failed: 0, lastAt: NOW },
  ]);
  t.mock.method(CalendarEvent, 'countDocuments', async () => 4);
  t.mock.method(CalendarEvent, 'findOne', () => query({ startAt: NOW }));
  t.mock.method(Notification, 'countDocuments', async () => 1);

  const { users, sent, system } = await getAnnouncementOverview(NOW);
  assert.deepEqual(users.map(({ hasDevice }) => hasDevice), [true, true, false]);
  assert.deepEqual(sent.map(({ recipients, read, status }) => [recipients, read, status]), [[1, 1, 'expired'], [2, 0, 'visible']]);
  assert.deepEqual(system.types.map(({ label, total, waiting, lastAt }) => [label, total, waiting, lastAt]), [['Visita programada', 4, 1, NOW]]);
  const digest = system.automations.find(({ key }) => key === 'monthly_digest');
  assert.deepEqual([digest.sent, digest.total], [1, 2]);
});
