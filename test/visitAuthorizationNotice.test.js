'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const Agency = require('../src/models/Agency');
const AgencyHistory = require('../src/models/AgencyHistory');
const AgencyMonthlyInspection = require('../src/models/AgencyMonthlyInspection');
const CalendarEvent = require('../src/models/CalendarEvent');
const Notification = require('../src/models/Notification');
const User = require('../src/models/User');
const { updateMonthlyAuthorization } = require('../src/controllers/agencyMonthlyInspectionController');
const { updateCalendarEvent } = require('../src/controllers/calendarController');

// Martes y miércoles a las 10:00 en México
const OLD_DATE = new Date('2030-01-08T16:00:00.000Z');
const NEW_DATE = new Date('2030-01-09T16:00:00.000Z');
const HOUR = 60 * 60 * 1000;
const fail = (error) => { throw error; };

function query(value) {
  const result = {
    select: () => result, sort: () => result, limit: () => result, populate: () => result,
    lean: async () => value, then: (resolve, reject) => Promise.resolve(value).then(resolve, reject),
  };
  return result;
}

function response() {
  return {
    statusCode: 200,
    set() { return this; },
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

/** Una visita sin autorizar, con las dos operaciones que hace administración sobre ella. */
function useVisit(t, { withAuxiliary = false } = {}) {
  const principalId = new mongoose.Types.ObjectId();
  const auxiliaryId = withAuxiliary ? new mongoose.Types.ObjectId() : null;
  const agency = {
    _id: new mongoose.Types.ObjectId(), nombre: 'Norte', consultantId: principalId, auxiliaryConsultantId: auxiliaryId,
  };
  const event = new CalendarEvent({
    title: 'Visita', type: 'agency_visit', startAt: OLD_DATE, endAt: new Date(OLD_DATE.getTime() + HOUR),
    agencyId: agency._id, consultantId: principalId, authorized: false, createdBy: principalId, updatedBy: principalId,
  });
  event.updatedAt = new Date();
  event.save = async () => event;
  event.populate = async () => event;
  const record = {
    _id: new mongoose.Types.ObjectId(), agencyId: agency._id, period: '2030-01', authorizationStatus: 'pending',
    visitStatus: 'scheduled', calendarEventId: event._id, updatedAt: new Date(),
  };
  const notices = [];
  const user = { _id: new mongoose.Types.ObjectId(), nombre: 'Ana', rol: 'admin' };
  t.mock.method(Agency, 'findById', () => query(agency));
  t.mock.method(Agency, 'findOne', () => query(agency));
  t.mock.method(Agency, 'exists', async () => true);
  t.mock.method(User, 'exists', async () => true);
  t.mock.method(User, 'findOne', () => query({ _id: principalId }));
  t.mock.method(AgencyHistory, 'create', async (entry) => entry);
  t.mock.method(AgencyMonthlyInspection, 'findOne', () => query({ ...record }));
  t.mock.method(AgencyMonthlyInspection, 'updateOne', async () => ({}));
  t.mock.method(AgencyMonthlyInspection, 'findOneAndUpdate', async (_filter, { $set }) => Object.assign(record, $set));
  t.mock.method(CalendarEvent, 'find', () => query([]));
  t.mock.method(CalendarEvent, 'findOne', () => query(null));
  t.mock.method(CalendarEvent, 'findById', () => query(event));
  t.mock.method(CalendarEvent, 'findOneAndUpdate', async (_filter, { $set }) => {
    const before = event.toObject();
    event.set($set);
    return before;
  });
  t.mock.method(Notification, 'findOneAndUpdate', async (_filter, update) => {
    notices.push(update.$setOnInsert);
    return update.$setOnInsert;
  });
  return {
    event,
    notices,
    async update(body) {
      const res = response();
      await updateCalendarEvent({ params: { id: String(event._id) }, body, user }, res, fail);
      assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    },
    move(date) {
      return this.update({ startAt: date.toISOString(), endAt: new Date(date.getTime() + HOUR).toISOString() });
    },
    async authorize() {
      const res = response();
      await updateMonthlyAuthorization({
        params: { id: String(agency._id), period: '2030-01' }, body: { authorizationStatus: 'authorized' }, user,
      }, res, fail);
      assert.equal(res.statusCode, 200, JSON.stringify(res.body));
    },
  };
}

test('authorizing a visit that was moved tells the consultant the new and the previous date', async (t) => {
  const visit = useVisit(t);
  await visit.move(new Date(NEW_DATE.getTime() + 24 * HOUR));
  await visit.move(NEW_DATE);
  assert.equal(visit.notices.length, 0); // sin autorizar, el consultor todavía no la ve
  await visit.authorize();
  assert.equal(visit.notices.length, 1);
  const [notice] = visit.notices;
  assert.equal(notice.notificationType, 'visit_changed_authorized');
  assert.match(notice.detail, /^Nueva fecha: 9 ene 2030.* · Antes: 8 ene 2030/);
  assert.match(notice.message, /Ana cambió la fecha y autorizó/);
  assert.equal(visit.event.rescheduledFrom, null);

  // Ya autorizada, cada cambio se avisa por su cuenta.
  await visit.move(OLD_DATE);
  assert.equal(visit.notices[1].notificationType, 'visit_changed');
});

test('authorizing a visit that was not moved, or that went back to its date, only gives the date', async (t) => {
  const visit = useVisit(t);
  await visit.move(NEW_DATE);
  await visit.move(OLD_DATE);
  await visit.authorize();
  assert.equal(visit.notices[0].notificationType, 'visit_authorized');
  assert.match(visit.notices[0].detail, /^8 ene 2030/);
});

test('the change is also told when the visit is authorized from the calendar', async (t) => {
  const visit = useVisit(t);
  await visit.move(NEW_DATE);
  await visit.update({ authorized: true });
  assert.equal(visit.notices.length, 1);
  assert.equal(visit.notices[0].notificationType, 'visit_changed_authorized');
  assert.match(visit.notices[0].detail, /Antes: 8 ene 2030/);
});

test('the auxiliary is told the change and asked to confirm', async (t) => {
  const visit = useVisit(t, { withAuxiliary: true });
  await visit.move(NEW_DATE);
  await visit.authorize();
  const auxiliary = visit.notices.find(({ notificationType }) => notificationType === 'visit_attendance_confirmation');
  assert.equal(visit.notices.length, 2);
  assert.match(auxiliary.message, /Nueva fecha.*Confirma en Inspecciones/);
});
