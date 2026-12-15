'use strict';

const { test, beforeEach, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const Agency = require('../src/models/Agency');
const AgencyMonthlyInspection = require('../src/models/AgencyMonthlyInspection');
const AgencyMonthlyFiles = require('../src/models/AgencyMonthlyFiles');
const AgencyNote = require('../src/models/AgencyNote');
const MailJob = require('../src/models/MailJob');
const MailLog = require('../src/models/Maillog');
const AgencyPersonalization = require('../src/models/AgencyPersonalization');
const CalendarEvent = require('../src/models/CalendarEvent');
const SentEmail = require('../src/models/SentEmail');
const User = require('../src/models/User');
const AgencyHistory = require('../src/models/AgencyHistory');
const Notification = require('../src/models/Notification');
const Subscription = require('../src/models/Subscription');
const { deleteAgency } = require('../src/controllers/agencyController');
const {
  scheduleMonthlyVisit,
  getMonthlyInspectionOverview,
  updateMonthlyAuthorization,
  updateMonthlyVisitStatus,
} = require('../src/controllers/agencyMonthlyInspectionController');
const { appendAgencyNote } = require('../src/controllers/agencyNoteController');
const { createAgency, validateAgencyInput } = require('../src/controllers/agencyController');
const pushNotificationService = require('../src/services/pushNotificationService');
const { dispatchMonthlyInspectionReminders } = require('../src/services/agencyMonthlyInspectionReminders');
const { localDateTimeToUtc } = require('../src/services/monthlyRecalendarization');

const originalAgencyHistoryCreate = AgencyHistory.create;
beforeEach(() => { AgencyHistory.create = async (entry) => entry; });
afterEach(() => { AgencyHistory.create = originalAgencyHistoryCreate; });

function response() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

test('agency input keeps folder references but rejects file slots outside monthly records', () => {
  const minimal = validateAgencyInput({
    nombre: 'Agencia Nueva',
    entidadFederativa: 'Nuevo León',
    status: 'activa',
  }, false);
  assert.deepEqual(minimal.errors, {});
  assert.deepEqual(minimal.value, {
    nombre: 'Agencia Nueva',
    entidadFederativa: 'Nuevo León',
    status: 'activa',
  });

  test('only administrators can assign or remove the agency responsible consultant', async () => {
    const res = response();
    await createAgency({
      user: { _id: new mongoose.Types.ObjectId(), rol: 'consultor' },
      body: {
        nombre: 'Agencia Norte',
        entidadFederativa: 'Nuevo León',
        consultantId: new mongoose.Types.ObjectId().toString(),
      },
    }, res, (error) => { throw error; });
    assert.equal(res.statusCode, 403);
  });

  const legacy = validateAgencyInput({
    nombre: 'Agencia Legacy',
    entidadFederativa: 'Nuevo León',
    correo: 'LEGACY@example.com',
    archivos: {
      carpetaPrincipal: 'drive-root',
      carpetaBase: 'drive-base',
    },
  }, false);
  assert.deepEqual(legacy.errors, {});
  assert.equal(legacy.value.correo, 'legacy@example.com');
  assert.deepEqual(legacy.value.archivos, {
    carpetaPrincipal: 'drive-root',
    carpetaBase: 'drive-base',
  });
  const fileSlot = validateAgencyInput({
    nombre: 'Agencia Legacy',
    entidadFederativa: 'Nuevo León',
    archivos: { archivo1: { nombre: 'ANX.pdf', ruta: 'drive-file-id' } },
  }, false);
  assert.ok(fileSlot.errors['archivos.archivo1']);
  assert.equal(Agency.schema.path('archivos.archivo1'), undefined);
  assert.equal(AgencyMonthlyFiles.schema.path('archivos.archivo1'), undefined);
  assert.equal(Agency.schema.path('consultantId').options.ref, 'User');
  assert.equal(Agency.schema.path('correo').isRequired, false);
});

test('monthly inspection schema constrains period, authorization and completion states', () => {
  const base = {
    agencyId: new mongoose.Types.ObjectId(),
    period: '2026-10',
  };
  const valid = new AgencyMonthlyInspection(base);
  assert.equal(valid.authorizationStatus, 'pending');
  assert.equal(valid.visitStatus, 'pending');
  assert.equal(valid.scheduleStatus, 'pending');
  assert.equal(valid.validateSync(), undefined);

  valid.period = '2026-13';
  valid.authorizationStatus = 'approved';
  valid.visitStatus = 'done';
  const errors = valid.validateSync().errors;
  assert.ok(errors.period);
  assert.ok(errors.authorizationStatus);
  assert.ok(errors.visitStatus);
  assert.ok(AgencyMonthlyInspection.schema.indexes()
    .some(([index, options]) => index.agencyId === 1 && index.period === 1 && options.unique));
});

test('monthly authorization reports when its linked calendar event cannot be synchronized', async () => {
  const originals = {
    agencyFindById: Agency.findById,
    inspectionFindOne: AgencyMonthlyInspection.findOne,
    inspectionFindOneAndUpdate: AgencyMonthlyInspection.findOneAndUpdate,
    calendarUpdateOne: CalendarEvent.updateOne,
    startSession: mongoose.startSession,
  };
  const agencyId = new mongoose.Types.ObjectId();
  const eventId = new mongoose.Types.ObjectId();
  const userId = new mongoose.Types.ObjectId();
  const record = {
    _id: new mongoose.Types.ObjectId(),
    agencyId,
    period: '2026-10',
    authorizationStatus: 'authorized',
    visitStatus: 'scheduled',
    calendarEventId: eventId,
    updatedAt: new Date(),
  };
  const session = {
    withTransaction: async (operation) => operation(),
    endSession: async () => {},
  };
  mongoose.startSession = async () => session;
  Agency.findById = () => ({
    select: async () => ({ _id: agencyId, nombre: 'Agencia Norte' }),
  });
  AgencyMonthlyInspection.findOne = () => ({
    session(value) {
      assert.equal(value, session);
      return this;
    },
    select() { return this; },
    lean: async () => ({ authorizationStatus: 'authorized', calendarEventId: eventId }),
  });
  AgencyMonthlyInspection.findOneAndUpdate = async (_filter, _update, options) => {
    assert.equal(options.session, session);
    return record;
  };
  CalendarEvent.updateOne = async (_filter, _update, options) => {
    assert.equal(options.session, session);
    return { matchedCount: 0 };
  };

  try {
    const res = response();
    await updateMonthlyAuthorization({
      params: { id: String(agencyId), period: '2026-10' },
      user: { _id: userId, rol: 'admin' },
      body: { authorizationStatus: 'authorized' },
    }, res, (error) => { throw error; });

    assert.equal(res.statusCode, 409);
    assert.equal(res.body.code, 'MONTHLY_VISIT_CALENDAR_SYNC_FAILED');
  } finally {
    Agency.findById = originals.agencyFindById;
    AgencyMonthlyInspection.findOne = originals.inspectionFindOne;
    AgencyMonthlyInspection.findOneAndUpdate = originals.inspectionFindOneAndUpdate;
    CalendarEvent.updateOne = originals.calendarUpdateOne;
    mongoose.startSession = originals.startSession;
  }
});

test('monthly authorization updates its linked event in the same transaction', async () => {
  const originals = {
    agencyFindById: Agency.findById,
    inspectionFindOne: AgencyMonthlyInspection.findOne,
    inspectionFindOneAndUpdate: AgencyMonthlyInspection.findOneAndUpdate,
    calendarUpdateOne: CalendarEvent.updateOne,
    startSession: mongoose.startSession,
  };
  const agencyId = new mongoose.Types.ObjectId();
  const eventId = new mongoose.Types.ObjectId();
  const userId = new mongoose.Types.ObjectId();
  const record = {
    _id: new mongoose.Types.ObjectId(),
    agencyId,
    period: '2026-10',
    authorizationStatus: 'authorized',
    visitStatus: 'scheduled',
    calendarEventId: eventId,
    updatedAt: new Date(),
  };
  const session = {
    withTransaction: async (operation) => operation(),
    endSession: async () => {},
  };
  let eventUpdate;
  mongoose.startSession = async () => session;
  Agency.findById = () => ({
    select: async () => ({ _id: agencyId, nombre: 'Agencia Norte' }),
  });
  AgencyMonthlyInspection.findOne = () => ({
    session(value) {
      assert.equal(value, session);
      return this;
    },
    select() { return this; },
    lean: async () => ({ authorizationStatus: 'authorized', calendarEventId: eventId }),
  });
  AgencyMonthlyInspection.findOneAndUpdate = async (_filter, _update, options) => {
    assert.equal(options.session, session);
    return record;
  };
  CalendarEvent.updateOne = async (filter, update, options) => {
    assert.equal(options.session, session);
    eventUpdate = { filter, update };
    return { matchedCount: 1 };
  };

  try {
    const res = response();
    await updateMonthlyAuthorization({
      params: { id: String(agencyId), period: '2026-10' },
      user: { _id: userId, rol: 'admin' },
      body: { authorizationStatus: 'authorized' },
    }, res, (error) => { throw error; });

    assert.equal(res.statusCode, 200);
    assert.equal(res.body.data.authorizationStatus, 'authorized');
    assert.deepEqual(eventUpdate, {
      filter: { _id: eventId, agencyId, type: 'agency_visit' },
      update: { $set: { authorized: true, updatedBy: userId } },
    });
  } finally {
    Agency.findById = originals.agencyFindById;
    AgencyMonthlyInspection.findOne = originals.inspectionFindOne;
    AgencyMonthlyInspection.findOneAndUpdate = originals.inspectionFindOneAndUpdate;
    CalendarEvent.updateOne = originals.calendarUpdateOne;
    mongoose.startSession = originals.startSession;
  }
});

test('appended agency note always uses the authenticated author and cannot be edited here', async () => {
  const originalExists = Agency.exists;
  const originalCreate = AgencyNote.create;
  const noteId = new mongoose.Types.ObjectId();
  let persisted;
  Agency.exists = async () => true;
  AgencyNote.create = async (input) => {
    persisted = input;
    return { _id: noteId, text: input.text, createdAt: new Date('2026-10-14T00:00:00Z') };
  };
  try {
    const authorId = new mongoose.Types.ObjectId();
    const res = response();
    await appendAgencyNote({
      params: { id: new mongoose.Types.ObjectId().toString() },
      user: { _id: authorId, nombre: 'Consultor' },
      body: { text: '   Se revisó documentación.   ' },
    }, res, (error) => { throw error; });
    assert.deepEqual(persisted.authorId, authorId);
    assert.equal(persisted.text, 'Se revisó documentación.');
    assert.equal(res.statusCode, 201);
    assert.equal(res.body.data.text, 'Se revisó documentación.');
  } finally {
    Agency.exists = originalExists;
    AgencyNote.create = originalCreate;
  }
});

test('monthly visit uses agency consultant relation and creates exactly one calendar event link', async () => {
  const originals = {
    agencyFindById: Agency.findById,
    inspectionUpdateOne: AgencyMonthlyInspection.updateOne,
    inspectionFindOneAndUpdate: AgencyMonthlyInspection.findOneAndUpdate,
    inspectionFindOne: AgencyMonthlyInspection.findOne,
    inspectionFindById: AgencyMonthlyInspection.findById,
    calendarExists: CalendarEvent.exists,
    calendarFind: CalendarEvent.find,
    calendarCreate: CalendarEvent.create,
    notificationFindOneAndUpdate: Notification.findOneAndUpdate,
    subscriptionExists: Subscription.exists,
  };
  const agencyId = new mongoose.Types.ObjectId();
  const consultantId = new mongoose.Types.ObjectId();
  const recordId = new mongoose.Types.ObjectId();
  let createdEvent;
  let createdNotification;
  let reserveCount = 0;
  Agency.findById = () => ({ select: async () => ({
    _id: agencyId,
    nombre: 'Agencia Norte',
    consultantId,
    status: 'activa',
  }) });
  AgencyMonthlyInspection.updateOne = async () => {
    reserveCount += 1;
    return { modifiedCount: 1 };
  };
  AgencyMonthlyInspection.findOneAndUpdate = async () => ({
    _id: recordId,
    agencyId,
    period: '2026-10',
    authorizationStatus: 'authorized',
    visitStatus: 'scheduled',
    calendarEventId: null,
  });
  AgencyMonthlyInspection.findOne = async () => ({
    _id: recordId,
    agencyId,
    period: '2026-10',
    authorizationStatus: 'authorized',
    visitStatus: 'scheduled',
    calendarEventId: null,
    createdAt: new Date(),
    updatedAt: new Date(),
  });
  AgencyMonthlyInspection.findById = () => ({
    lean: async () => ({
      _id: recordId,
      agencyId,
      period: '2026-10',
      authorizationStatus: 'authorized',
      visitStatus: 'scheduled',
      calendarEventId: createdEvent?._id,
    }),
  });
  CalendarEvent.exists = async () => false;
  CalendarEvent.find = () => ({
    select() { return this; },
    lean: async () => [],
  });
  CalendarEvent.create = async (input) => {
    createdEvent = input;
    return input;
  };
  Notification.findOneAndUpdate = async (_filter, update) => {
    createdNotification = update.$setOnInsert;
    return { _id: new mongoose.Types.ObjectId(), ...createdNotification };
  };
  Subscription.exists = async () => false;
  try {
    const res = response();
    await scheduleMonthlyVisit({
      params: { id: String(agencyId), period: '2026-10' },
      user: { _id: new mongoose.Types.ObjectId() },
      body: {
        startAt: '2026-10-20T10:00:00-06:00',
        endAt: '2026-10-20T11:00:00-06:00',
      },
    }, res, (error) => { throw error; });
    assert.equal(res.statusCode, 201);
    assert.deepEqual(createdEvent.agencyId, agencyId);
    assert.deepEqual(createdEvent.consultantId, consultantId);
    assert.equal(createdEvent.type, 'agency_visit');
    assert.equal(createdEvent.authorized, true);
    assert.equal(res.body.data.record.calendarEventId, String(createdEvent._id));
    assert.equal(createdNotification.audience, 'personal');
    assert.equal(String(createdNotification.recipientUserId), String(consultantId));
    assert.equal(createdNotification.notificationType, 'visit_scheduled');
    assert.equal(createdNotification.actionUrl, `/agencias/${agencyId}?tab=inspections`);
    assert.equal(reserveCount, 2);
  } finally {
    Agency.findById = originals.agencyFindById;
    AgencyMonthlyInspection.updateOne = originals.inspectionUpdateOne;
    AgencyMonthlyInspection.findOneAndUpdate = originals.inspectionFindOneAndUpdate;
    AgencyMonthlyInspection.findOne = originals.inspectionFindOne;
    AgencyMonthlyInspection.findById = originals.inspectionFindById;
    CalendarEvent.exists = originals.calendarExists;
    CalendarEvent.find = originals.calendarFind;
    CalendarEvent.create = originals.calendarCreate;
    Notification.findOneAndUpdate = originals.notificationFindOneAndUpdate;
    Subscription.exists = originals.subscriptionExists;
  }
});

test('allows rescheduling a completed inspection when its linked calendar event is gone', async () => {
  const originals = {
    agencyFindById: Agency.findById,
    inspectionFindOneAndUpdate: AgencyMonthlyInspection.findOneAndUpdate,
    inspectionUpdateOne: AgencyMonthlyInspection.updateOne,
    inspectionFindById: AgencyMonthlyInspection.findById,
    calendarExists: CalendarEvent.exists,
    calendarFind: CalendarEvent.find,
    calendarCreate: CalendarEvent.create,
  };
  const agencyId = new mongoose.Types.ObjectId();
  const recordId = new mongoose.Types.ObjectId();
  const staleEventId = new mongoose.Types.ObjectId();
  const record = {
    _id: recordId,
    agencyId,
    period: '2026-10',
    authorizationStatus: 'pending',
    visitStatus: 'completed',
    scheduleStatus: 'scheduled',
    calendarEventId: staleEventId,
    attendanceStatus: 'pending',
    createdAt: new Date(),
    updatedAt: new Date(),
  };
  let createdEvent;
  Agency.findById = () => ({
    select: async () => ({
      _id: agencyId,
      nombre: 'Agencia Norte',
      consultantId: new mongoose.Types.ObjectId(),
    }),
  });
  AgencyMonthlyInspection.findOneAndUpdate = async () => record;
  AgencyMonthlyInspection.updateOne = async (_filter, update) => {
    Object.assign(record, update.$set);
    return { modifiedCount: 1 };
  };
  AgencyMonthlyInspection.findById = () => ({ lean: async () => record });
  CalendarEvent.exists = async () => false;
  CalendarEvent.find = () => ({
    select() { return this; },
    lean: async () => [],
  });
  CalendarEvent.create = async (input) => {
    createdEvent = input;
    return input;
  };
  try {
    const res = response();
    await scheduleMonthlyVisit({
      params: { id: String(agencyId), period: '2026-10' },
      user: { _id: new mongoose.Types.ObjectId() },
      body: {
        startAt: '2026-10-20T10:00:00-06:00',
        endAt: '2026-10-20T11:00:00-06:00',
      },
    }, res, (error) => { throw error; });
    assert.equal(res.statusCode, 201);
    assert.equal(record.visitStatus, 'scheduled');
    assert.equal(record.scheduleStatus, 'scheduled');
    assert.equal(res.body.data.record.visitStatus, 'scheduled');
    assert.equal(res.body.data.record.calendarEventId, String(createdEvent._id));
  } finally {
    Agency.findById = originals.agencyFindById;
    AgencyMonthlyInspection.findOneAndUpdate = originals.inspectionFindOneAndUpdate;
    AgencyMonthlyInspection.updateOne = originals.inspectionUpdateOne;
    AgencyMonthlyInspection.findById = originals.inspectionFindById;
    CalendarEvent.exists = originals.calendarExists;
    CalendarEvent.find = originals.calendarFind;
    CalendarEvent.create = originals.calendarCreate;
  }
});

test('still blocks rescheduling a completed visit while its calendar event exists', async () => {
  const originals = {
    agencyFindById: Agency.findById,
    inspectionFindOneAndUpdate: AgencyMonthlyInspection.findOneAndUpdate,
    calendarExists: CalendarEvent.exists,
  };
  const agencyId = new mongoose.Types.ObjectId();
  const eventId = new mongoose.Types.ObjectId();
  const record = {
    _id: new mongoose.Types.ObjectId(),
    agencyId,
    period: '2026-10',
    authorizationStatus: 'authorized',
    visitStatus: 'completed',
    calendarEventId: eventId,
  };
  Agency.findById = () => ({
    select: async () => ({
      _id: agencyId,
      nombre: 'Agencia Norte',
      consultantId: new mongoose.Types.ObjectId(),
    }),
  });
  AgencyMonthlyInspection.findOneAndUpdate = async () => record;
  CalendarEvent.exists = async () => true;
  try {
    const res = response();
    await scheduleMonthlyVisit({
      params: { id: String(agencyId), period: '2026-10' },
      user: { _id: new mongoose.Types.ObjectId() },
      body: {
        startAt: '2026-10-20T10:00:00-06:00',
        endAt: '2026-10-20T11:00:00-06:00',
      },
    }, res, (error) => { throw error; });

    assert.equal(res.statusCode, 409);
    assert.equal(res.body.code, 'MONTHLY_VISIT_ALREADY_COMPLETED');
    assert.equal(record.visitStatus, 'completed');
  } finally {
    Agency.findById = originals.agencyFindById;
    AgencyMonthlyInspection.findOneAndUpdate = originals.inspectionFindOneAndUpdate;
    CalendarEvent.exists = originals.calendarExists;
  }
});

test('monthly visits can be scheduled after 17:00 regardless of authorization status', async () => {
  const originals = {
    agencyFindById: Agency.findById,
    inspectionFindOneAndUpdate: AgencyMonthlyInspection.findOneAndUpdate,
    inspectionUpdateOne: AgencyMonthlyInspection.updateOne,
    inspectionFindById: AgencyMonthlyInspection.findById,
    calendarFind: CalendarEvent.find,
    calendarCreate: CalendarEvent.create,
  };
  const agencyId = new mongoose.Types.ObjectId();
  const record = {
    _id: new mongoose.Types.ObjectId(),
    agencyId,
    period: '2026-10',
    calendarEventId: null,
    authorizationStatus: 'unauthorized',
    visitStatus: 'pending',
    scheduleStatus: 'pending',
  };
  let createdEvent;
  Agency.findById = () => ({
    select: async () => ({
      _id: agencyId,
      nombre: 'Agencia Norte',
      consultantId: new mongoose.Types.ObjectId(),
    }),
  });
  AgencyMonthlyInspection.findOneAndUpdate = async () => record;
  AgencyMonthlyInspection.updateOne = async (_filter, update) => {
    Object.assign(record, update.$set);
    return { modifiedCount: 1 };
  };
  AgencyMonthlyInspection.findById = () => ({ lean: async () => record });
  CalendarEvent.find = () => ({
    select() { return this; },
    lean: async () => [],
  });
  CalendarEvent.create = async (input) => {
    createdEvent = input;
    return input;
  };

  try {
    const res = response();
    await scheduleMonthlyVisit({
      params: { id: String(agencyId), period: '2026-10' },
      user: { _id: new mongoose.Types.ObjectId() },
      body: {
        startAt: '2026-10-20T18:00:00-06:00',
        endAt: '2026-10-20T19:00:00-06:00',
      },
    }, res, (error) => { throw error; });
    assert.equal(res.statusCode, 201);
    assert.equal(createdEvent.startAt.toISOString(), '2026-10-21T00:00:00.000Z');
    assert.equal(record.visitStatus, 'scheduled');
    assert.equal(record.scheduleStatus, 'scheduled');
    assert.equal(record.authorizationStatus, 'unauthorized');
    assert.equal(createdEvent.authorized, false);
    assert.equal(res.body.data.record.authorizationStatus, 'unauthorized');
  } finally {
    Agency.findById = originals.agencyFindById;
    AgencyMonthlyInspection.findOneAndUpdate = originals.inspectionFindOneAndUpdate;
    AgencyMonthlyInspection.updateOne = originals.inspectionUpdateOne;
    AgencyMonthlyInspection.findById = originals.inspectionFindById;
    CalendarEvent.find = originals.calendarFind;
    CalendarEvent.create = originals.calendarCreate;
  }
});

test('monthly visit rejects a Saturday appointment before 09:00 on the backend', async () => {
  const originals = {
    agencyFindById: Agency.findById,
    inspectionFindOneAndUpdate: AgencyMonthlyInspection.findOneAndUpdate,
    calendarCreate: CalendarEvent.create,
  };
  const agencyId = new mongoose.Types.ObjectId();
  let createdEvent = false;
  Agency.findById = () => ({
    select: async () => ({
      _id: agencyId,
      nombre: 'Agencia Norte',
      consultantId: new mongoose.Types.ObjectId(),
    }),
  });
  AgencyMonthlyInspection.findOneAndUpdate = async () => ({
    _id: new mongoose.Types.ObjectId(),
    agencyId,
    period: '2026-10',
    authorizationStatus: 'pending',
    visitStatus: 'pending',
    calendarEventId: null,
  });
  CalendarEvent.create = async () => {
    createdEvent = true;
  };

  try {
    const res = response();
    await scheduleMonthlyVisit({
      params: { id: String(agencyId), period: '2026-10' },
      user: { _id: new mongoose.Types.ObjectId() },
      body: {
        startAt: '2026-10-03T14:00:00-06:00',
        endAt: '2026-10-03T15:00:00-06:00',
      },
    }, res, (error) => { throw error; });
    assert.equal(res.statusCode, 400);
    assert.match(res.body.errors.startAt, /sábados.*entre 09:00 y 12:00/i);
    assert.equal(createdEvent, false);
  } finally {
    Agency.findById = originals.agencyFindById;
    AgencyMonthlyInspection.findOneAndUpdate = originals.inspectionFindOneAndUpdate;
    CalendarEvent.create = originals.calendarCreate;
  }
});

test('monthly visit conflict returns the nearest available time', async () => {
  const originals = {
    agencyFindById: Agency.findById,
    inspectionFindOneAndUpdate: AgencyMonthlyInspection.findOneAndUpdate,
    calendarFind: CalendarEvent.find,
  };
  const agencyId = new mongoose.Types.ObjectId();
  const consultantId = new mongoose.Types.ObjectId();
  Agency.findById = () => ({
    select: async () => ({
      _id: agencyId,
      nombre: 'Agencia Norte',
      consultantId,
    }),
  });
  AgencyMonthlyInspection.findOneAndUpdate = async () => ({
    _id: new mongoose.Types.ObjectId(),
    agencyId,
    period: '2026-10',
    authorizationStatus: 'pending',
    visitStatus: 'pending',
    calendarEventId: null,
  });
  CalendarEvent.find = () => ({
    select() { return this; },
    lean: async () => [{
      _id: new mongoose.Types.ObjectId(),
      title: 'Visita existente',
      startAt: localDateTimeToUtc({ year: 2026, month: 10, day: 3, hour: 9 }),
      endAt: localDateTimeToUtc({ year: 2026, month: 10, day: 3, hour: 10 }),
    }],
  });

  try {
    const res = response();
    await scheduleMonthlyVisit({
      params: { id: String(agencyId), period: '2026-10' },
      user: { _id: new mongoose.Types.ObjectId() },
      body: {
        startAt: localDateTimeToUtc({
          year: 2026, month: 10, day: 3, hour: 10, minute: 10,
        }).toISOString(),
        endAt: localDateTimeToUtc({
          year: 2026, month: 10, day: 3, hour: 11, minute: 10,
        }).toISOString(),
      },
    }, res, (error) => { throw error; });
    assert.equal(res.statusCode, 409);
    assert.match(res.body.message, /fecha más próxima disponible/i);
    assert.match(res.body.message, /10:15/);
    assert.ok(res.body.suggestedStartAt);
    assert.ok(res.body.suggestedEndAt);
  } finally {
    Agency.findById = originals.agencyFindById;
    AgencyMonthlyInspection.findOneAndUpdate = originals.inspectionFindOneAndUpdate;
    CalendarEvent.find = originals.calendarFind;
  }
});

test('monthly visit cannot be marked complete without a linked calendar event', async () => {
  const originalFindOne = AgencyMonthlyInspection.findOne;
  const userId = new mongoose.Types.ObjectId();
  AgencyMonthlyInspection.findOne = async () => ({
    calendarEventId: null,
    visitStatus: 'scheduled',
  });
  try {
    const res = response();
    await updateMonthlyVisitStatus({
      params: { id: new mongoose.Types.ObjectId().toString(), period: '2026-10' },
      user: { _id: userId, rol: 'admin' },
      body: { status: 'completed' },
    }, res, (error) => { throw error; });
    assert.equal(res.statusCode, 400);
    assert.match(res.body.errors.status, /linked calendar visit/i);
  } finally {
    AgencyMonthlyInspection.findOne = originalFindOne;
  }
});

test('monthly visit completion is persisted only against its linked calendar event', async () => {
  const originals = {
    inspectionFindOne: AgencyMonthlyInspection.findOne,
    calendarExists: CalendarEvent.exists,
  };
  const eventId = new mongoose.Types.ObjectId();
  let saved = false;
  const record = {
    agencyId: new mongoose.Types.ObjectId(),
    calendarEventId: eventId,
    visitStatus: 'scheduled',
    save: async function save() { saved = true; },
  };
  AgencyMonthlyInspection.findOne = async () => record;
  CalendarEvent.exists = async (query) => query._id.equals(eventId);
  try {
    const res = response();
    await updateMonthlyVisitStatus({
      params: { id: new mongoose.Types.ObjectId().toString(), period: '2026-10' },
      user: { _id: new mongoose.Types.ObjectId(), rol: 'admin' },
      body: { status: 'completed' },
    }, res, (error) => { throw error; });
    assert.equal(saved, true);
    assert.equal(record.visitStatus, 'completed');
    assert.equal(res.body.data.visitStatus, 'completed');
  } finally {
    AgencyMonthlyInspection.findOne = originals.inspectionFindOne;
    CalendarEvent.exists = originals.calendarExists;
  }
});

test('monthly inspection overview flags missing calendar links and pending confirmations', async () => {
  const originals = {
    agencyFind: Agency.find,
    inspectionFind: AgencyMonthlyInspection.find,
    calendarFind: CalendarEvent.find,
    mailJobFind: MailJob.find,
    mailLogFind: MailLog.find,
  };
  const scheduledAgencyId = new mongoose.Types.ObjectId();
  const missingEventAgencyId = new mongoose.Types.ObjectId();
  const completedAgencyId = new mongoose.Types.ObjectId();
  const scheduledEventId = new mongoose.Types.ObjectId();
  const missingEventId = new mongoose.Types.ObjectId();
  const completedEventId = new mongoose.Types.ObjectId();
  const sentAt = new Date('2026-10-12T18:00:00.000Z');
  Agency.find = () => ({
    select() {
      return this;
    },
    lean: async () => [
      { _id: scheduledAgencyId, nombre: 'Agencia programada' },
      { _id: missingEventAgencyId, nombre: 'Agencia sin evento' },
      { _id: completedAgencyId, nombre: 'Agencia completada' },
    ],
  });
  AgencyMonthlyInspection.find = () => ({
    select() {
      return this;
    },
    lean: async () => [
      {
        agencyId: scheduledAgencyId,
        authorizationStatus: 'authorized',
        visitStatus: 'scheduled',
        calendarEventId: scheduledEventId,
      },
      {
        agencyId: missingEventAgencyId,
        authorizationStatus: 'pending',
        visitStatus: 'scheduled',
        calendarEventId: missingEventId,
      },
      {
        agencyId: completedAgencyId,
        authorizationStatus: 'authorized',
        visitStatus: 'completed',
        calendarEventId: completedEventId,
      },
    ],
  });
  CalendarEvent.find = (query) => ({
    select() {
      return this;
    },
    lean: async () => [
      {
        _id: scheduledEventId,
        agencyId: scheduledAgencyId,
        startAt: new Date('2026-10-12T18:00:00.000Z'),
        endAt: new Date('2026-10-12T19:00:00.000Z'),
      },
      {
        _id: completedEventId,
        agencyId: completedAgencyId,
        startAt: new Date('2026-10-13T18:00:00.000Z'),
        endAt: new Date('2026-10-13T19:00:00.000Z'),
      },
    ].filter((event) => query._id.$in.some((id) => id.equals(event._id))),
  });
  MailJob.find = () => ({
    select() {
      return this;
    },
    lean: async () => [],
  });
  MailLog.find = (filter) => {
    assert.equal(filter.year, 2026);
    assert.equal(filter.month, 10);
    assert.equal(filter.templateName, 'Recorrido Mensual de Seguridad');
    return {
      select() {
        return this;
      },
      lean: async () => [{
        _id: new mongoose.Types.ObjectId(),
        templateKey: 'visit-monthly',
        templateName: 'Recorrido Mensual de Seguridad',
        recipients: [{
          agencyId: scheduledAgencyId,
          status: 'sent',
        }],
        createdAt: sentAt,
        updatedAt: sentAt,
      }],
    };
  };
  try {
    const res = response();
    await getMonthlyInspectionOverview({
      params: { period: '2026-10' },
    }, res, (error) => { throw error; });
    assert.equal(res.body.data.period, '2026-10');
    assert.deepEqual(res.body.data.agencies.map((agency) => [
      agency.authorizationStatus,
      agency.visitStatus,
      agency.calendarEventExists,
    ]), [
      ['authorized', 'scheduled', true],
      ['pending', 'scheduled', false],
      ['authorized', 'completed', true],
    ]);
    assert.deepEqual(res.body.data.agencies[0].periodVisitEmail, {
      templateKey: 'visit-monthly',
      templateName: 'Recorrido Mensual de Seguridad',
      sentAt,
      timestampIsApproximate: true,
    });
    assert.equal(res.body.data.agencies[1].periodVisitEmail, null);
  } finally {
    Agency.find = originals.agencyFind;
    AgencyMonthlyInspection.find = originals.inspectionFind;
    CalendarEvent.find = originals.calendarFind;
    MailJob.find = originals.mailJobFind;
    MailLog.find = originals.mailLogFind;
  }
});

test('deleting an agency also removes its calendar and monthly inspection records', async () => {
  const originals = {
    agencyFindById: Agency.findById,
    sentEmailExists: SentEmail.exists,
    eventDeleteMany: CalendarEvent.deleteMany,
    inspectionDeleteMany: AgencyMonthlyInspection.deleteMany,
    monthlyFilesDeleteMany: AgencyMonthlyFiles.deleteMany,
    noteDeleteMany: AgencyNote.deleteMany,
    personalizationDeleteMany: AgencyPersonalization.deleteMany,
  };
  const agencyId = new mongoose.Types.ObjectId();
  const deleted = [];
  const agency = {
    _id: agencyId,
    toObject: () => ({ _id: agencyId }),
    deleteOne: async () => { deleted.push('agency'); },
  };
  Agency.findById = async () => agency;
  SentEmail.exists = async () => false;
  CalendarEvent.deleteMany = async (query) => {
    deleted.push('events');
    assert.equal(String(query.agencyId), String(agencyId));
  };
  AgencyMonthlyInspection.deleteMany = async () => { deleted.push('inspections'); };
  AgencyMonthlyFiles.deleteMany = async () => { deleted.push('monthly-files'); };
  AgencyNote.deleteMany = async () => { deleted.push('notes'); };
  AgencyPersonalization.deleteMany = async () => { deleted.push('personalization'); };

  try {
    const res = response();
    await deleteAgency({
      params: { id: String(agencyId) },
      user: { _id: new mongoose.Types.ObjectId() },
    }, res, (error) => { throw error; });
    assert.equal(res.statusCode, 200);
    assert.deepEqual(new Set(deleted), new Set(['events', 'inspections', 'monthly-files', 'notes', 'personalization', 'agency']));
  } finally {
    Agency.findById = originals.agencyFindById;
    SentEmail.exists = originals.sentEmailExists;
    CalendarEvent.deleteMany = originals.eventDeleteMany;
    AgencyMonthlyInspection.deleteMany = originals.inspectionDeleteMany;
    AgencyMonthlyFiles.deleteMany = originals.monthlyFilesDeleteMany;
    AgencyNote.deleteMany = originals.noteDeleteMany;
    AgencyPersonalization.deleteMany = originals.personalizationDeleteMany;
  }
});

test('monthly pending reminders send once per agency-period across repeated worker runs', async () => {
  const originals = {
    agencyFind: Agency.find,
    inspectionUpdateOne: AgencyMonthlyInspection.updateOne,
    inspectionFindOneAndUpdate: AgencyMonthlyInspection.findOneAndUpdate,
    userExists: User.exists,
    push: pushNotificationService.sendPushToUser,
  };
  const agency = {
    _id: new mongoose.Types.ObjectId(),
    nombre: 'Agencia Sur',
    consultantId: new mongoose.Types.ObjectId(),
  };
  const claimed = new Set();
  let pushes = 0;
  Agency.find = () => ({ select() { return this; }, lean: async () => [agency] });
  AgencyMonthlyInspection.updateOne = async () => ({ modifiedCount: 1 });
  AgencyMonthlyInspection.findOneAndUpdate = async (filter) => {
    const key = `${filter.agencyId}:${filter.period}`;
    if (claimed.has(key)) return null;
    claimed.add(key);
    return { _id: new mongoose.Types.ObjectId() };
  };
  User.exists = async () => true;
  pushNotificationService.sendPushToUser = async () => {
    pushes += 1;
    return { total: 1, sent: 1 };
  };
  try {
    const now = new Date('2026-10-14T16:00:00-06:00');
    const first = await dispatchMonthlyInspectionReminders(now);
    const second = await dispatchMonthlyInspectionReminders(now);
    assert.equal(first.dispatched, 1);
    assert.equal(second.dispatched, 0);
    assert.equal(pushes, 1);
    assert.equal(first.period, '2026-10');
  } finally {
    Agency.find = originals.agencyFind;
    AgencyMonthlyInspection.updateOne = originals.inspectionUpdateOne;
    AgencyMonthlyInspection.findOneAndUpdate = originals.inspectionFindOneAndUpdate;
    User.exists = originals.userExists;
    pushNotificationService.sendPushToUser = originals.push;
  }
});
