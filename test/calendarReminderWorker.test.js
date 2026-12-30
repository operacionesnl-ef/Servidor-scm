'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const CalendarEvent = require('../src/models/CalendarEvent');
const AgencyMonthlyInspection = require('../src/models/AgencyMonthlyInspection');
const Notification = require('../src/models/Notification');
const { dispatchCalendarReminders } = require('../src/services/calendarReminderWorker');

function listQuery(events) {
  return {
    populate() { return this; },
    select() { return this; },
    lean: async () => events,
  };
}

function dueEvent(now) {
  const consultantId = new mongoose.Types.ObjectId();
  return {
    _id: new mongoose.Types.ObjectId(),
    title: 'Revisar documentos',
    type: 'agency_visit',
    agencyId: {
      _id: new mongoose.Types.ObjectId(),
      nombre: 'Agencia Norte',
      consultantId,
    },
    consultantId,
    startAt: new Date(now.getTime() + 10 * 60 * 1000),
    reminders: { enabled: true, minutesBefore: [15] },
  };
}

test('calendar reminder worker claims and dispatches an assigned reminder only once', async () => {
  const originalFind = CalendarEvent.find;
  const originalUpdateOne = CalendarEvent.updateOne;
  const originalInspectionFind = AgencyMonthlyInspection.find;
  const originalNotificationFindOneAndUpdate = Notification.findOneAndUpdate;
  const originalNotificationExists = Notification.exists;
  const now = new Date('2026-10-14T16:00:00Z');
  const event = dueEvent(now);
  const claimedKeys = new Set();
  let persistedNotification;

  CalendarEvent.find = () => listQuery([event]);
  AgencyMonthlyInspection.find = () => listQuery([]);
  CalendarEvent.updateOne = async (filter, update) => {
    if (update.$addToSet) {
      const key = update.$addToSet.reminderDispatchKeys;
      if (claimedKeys.has(key)) return { modifiedCount: 0 };
      claimedKeys.add(key);
      return { modifiedCount: 1 };
    }
    claimedKeys.delete(update.$pull.reminderDispatchKeys);
    return { modifiedCount: 1 };
  };
  Notification.exists = async () => null;
  Notification.findOneAndUpdate = async (_filter, update) => {
    persistedNotification = update.$setOnInsert;
    return { _id: new mongoose.Types.ObjectId(), ...persistedNotification };
  };

  try {
    const first = await dispatchCalendarReminders(now);
    const second = await dispatchCalendarReminders(now);
    assert.equal(first.dispatched, 1);
    assert.equal(second.dispatched, 0);
    assert.equal(persistedNotification.push.status, 'pending');
    assert.equal(persistedNotification.threadKey, `visit:${event._id}`);
    assert.equal(claimedKeys.size, 1);
    assert.equal(persistedNotification.audience, 'personal');
    assert.equal(persistedNotification.notificationType, 'visit_reminder');
    assert.match(persistedNotification.message, /Agencia Norte/);
    assert.match(persistedNotification.message, /visita hoy en 10 minutos/);
    assert.match(persistedNotification.actionUrl, /tab=inspections/);
    // Es momentáneo: se borra solo en cuanto deja de servir para reintentar el push.
    assert.ok(persistedNotification.expiresAt.getTime() - Date.now() <= 30 * 60 * 1000);
  } finally {
    CalendarEvent.find = originalFind;
    CalendarEvent.updateOne = originalUpdateOne;
    AgencyMonthlyInspection.find = originalInspectionFind;
    Notification.findOneAndUpdate = originalNotificationFindOneAndUpdate;
    Notification.exists = originalNotificationExists;
  }
});

test('calendar reminder worker sends an auxiliary-specific confirmation reminder to both assignments', async () => {
  const originalFind = CalendarEvent.find;
  const originalUpdateOne = CalendarEvent.updateOne;
  const originalInspectionFind = AgencyMonthlyInspection.find;
  const originalNotificationFindOneAndUpdate = Notification.findOneAndUpdate;
  const originalNotificationExists = Notification.exists;
  const now = new Date('2026-10-14T16:00:00Z');
  const event = dueEvent(now);
  const auxiliaryId = new mongoose.Types.ObjectId();
  event.agencyId.auxiliaryConsultantId = auxiliaryId;
  const claimedKeys = new Set();
  const notifications = [];

  CalendarEvent.find = () => listQuery([event]);
  AgencyMonthlyInspection.find = () => listQuery([{
    calendarEventId: event._id,
    attendanceStatus: 'pending',
  }]);
  CalendarEvent.updateOne = async (_filter, update) => {
    if (update.$addToSet) {
      const key = update.$addToSet.reminderDispatchKeys;
      if (claimedKeys.has(key)) return { modifiedCount: 0 };
      claimedKeys.add(key);
      return { modifiedCount: 1 };
    }
    claimedKeys.delete(update.$pull.reminderDispatchKeys);
    return { modifiedCount: 1 };
  };
  Notification.exists = async () => null;
  Notification.findOneAndUpdate = async (_filter, update) => {
    notifications.push(update.$setOnInsert);
    return { _id: new mongoose.Types.ObjectId(), ...update.$setOnInsert };
  };

  try {
    const result = await dispatchCalendarReminders(now);
    const auxiliaryNotice = notifications.find((notice) => (
      String(notice.recipientUserId) === String(auxiliaryId)
    ));
    assert.equal(result.dispatched, 2);
    assert.deepEqual(new Set(notifications.map(({ recipientUserId }) => recipientUserId)), new Set([
      String(event.consultantId),
      String(auxiliaryId),
    ]));
    assert.match(auxiliaryNotice.title, /Confirmación pendiente/);
    assert.match(auxiliaryNotice.message, /confirma.*asistirás tú o el consultor principal/i);
    assert.notEqual(notifications[0].idempotencyKey, notifications[1].idempotencyKey);
  } finally {
    CalendarEvent.find = originalFind;
    CalendarEvent.updateOne = originalUpdateOne;
    AgencyMonthlyInspection.find = originalInspectionFind;
    Notification.findOneAndUpdate = originalNotificationFindOneAndUpdate;
    Notification.exists = originalNotificationExists;
  }
});

/** Ejecuta el recordatorio sobre un evento y devuelve los avisos que habría guardado. */
async function getReminders(t, { event, now, inspection, justNotified = false }) {
  const saved = [];
  const claimedKeys = new Set();
  t.mock.method(CalendarEvent, 'find', () => listQuery([event]));
  t.mock.method(AgencyMonthlyInspection, 'find', () => listQuery(inspection ? [inspection] : []));
  t.mock.method(Notification, 'exists', async () => justNotified);
  t.mock.method(CalendarEvent, 'updateOne', async (_filter, { $addToSet }) => {
    if (claimedKeys.has($addToSet.reminderDispatchKeys)) return { modifiedCount: 0 };
    claimedKeys.add($addToSet.reminderDispatchKeys);
    return { modifiedCount: 1 };
  });
  t.mock.method(Notification, 'findOneAndUpdate', async (_filter, update) => {
    saved.push(update.$setOnInsert);
    return update.$setOnInsert;
  });
  await dispatchCalendarReminders(now);
  await dispatchCalendarReminders(now);
  return saved;
}

test('a visit announces its start once, even if only earlier reminders were chosen', async (t) => {
  const now = new Date('2026-10-14T16:00:00Z');
  const event = dueEvent(now);
  event.startAt = new Date(now.getTime() - 60 * 1000);
  const [started, ...rest] = await getReminders(t, { event, now });
  assert.equal(rest.length, 0);
  assert.equal(started.notificationType, 'visit_started');
  assert.equal(started.title, 'Tu visita comienza ahora: Agencia Norte');
});

test('nobody is reminded of a visit that is done or that someone else will attend', async (t) => {
  const now = new Date('2026-10-14T16:00:00Z');
  const event = dueEvent(now);
  event.agencyId.auxiliaryConsultantId = new mongoose.Types.ObjectId();
  const inspection = { calendarEventId: event._id, attendanceStatus: 'auxiliary' };
  const [reminder, ...rest] = await getReminders(t, { event, now, inspection });
  assert.equal(rest.length, 0);
  assert.equal(String(reminder.recipientUserId), String(event.agencyId.auxiliaryConsultantId));
  assert.deepEqual(await getReminders(t, {
    event, now, inspection: { ...inspection, visitStatus: 'completed' },
  }), []);
});

test('the countdown rings once, goes down in silence every five minutes and ends with the start', async (t) => {
  const start = new Date('2026-10-14T16:00:00Z');
  const event = dueEvent(start);
  event.startAt = start;
  event.reminders.minutesBefore = [30];
  event.reminderDispatchKeys = [];
  const saved = [];
  t.mock.method(CalendarEvent, 'find', () => listQuery([event]));
  t.mock.method(AgencyMonthlyInspection, 'find', () => listQuery([]));
  t.mock.method(Notification, 'exists', async () => null);
  t.mock.method(CalendarEvent, 'updateOne', async (_filter, { $addToSet }) => {
    const key = $addToSet.reminderDispatchKeys;
    if (event.reminderDispatchKeys.includes(key)) return { modifiedCount: 0 };
    event.reminderDispatchKeys = [...event.reminderDispatchKeys, key];
    return { modifiedCount: 1 };
  });
  t.mock.method(Notification, 'findOneAndUpdate', async (_filter, update) => {
    saved.push(update.$setOnInsert);
    return update.$setOnInsert;
  });
  for (let minutes = 40; minutes >= -2; minutes -= 1) {
    await dispatchCalendarReminders(new Date(start.getTime() - minutes * 60_000));
  }
  assert.deepEqual(saved.map(({ title }) => title), [
    ...[30, 25, 20, 15, 10, 5].map((minutes) => `Visita en ${minutes} minutos: Agencia Norte`),
    'Tu visita comienza ahora: Agencia Norte',
  ]);
  assert.deepEqual(saved.map(({ silent }) => Boolean(silent)), [false, true, true, true, true, true, false]);
  assert.deepEqual(saved.map(({ countdown }) => Boolean(countdown)), [true, true, true, true, true, true, false]);
});

test('an auxiliary who has not confirmed is asked once, not at every step', async (t) => {
  const start = new Date('2026-10-14T16:00:00Z');
  const event = dueEvent(start);
  event.startAt = start;
  const auxiliaryId = new mongoose.Types.ObjectId();
  event.agencyId.auxiliaryConsultantId = auxiliaryId;
  const inspection = { calendarEventId: event._id, attendanceStatus: 'pending' };
  const isForAuxiliary = ({ recipientUserId }) => String(recipientUserId) === String(auxiliaryId);
  const at = (minutes) => new Date(start.getTime() - minutes * 60_000);
  event.reminders.minutesBefore = [30];
  const early = (await getReminders(t, { event, now: at(30), inspection })).filter(isForAuxiliary);
  const later = (await getReminders(t, { event, now: at(20), inspection })).filter(isForAuxiliary);
  assert.equal(early.length, 1);
  assert.equal(later[0].idempotencyKey, early[0].idempotencyKey);
});

test('a visit scheduled minutes ago is not repeated as a reminder', async (t) => {
  const now = new Date('2026-10-14T16:00:00Z');
  assert.deepEqual(await getReminders(t, { event: dueEvent(now), now, justNotified: true }), []);
});
