'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const mongoose = require('mongoose');
const MailJob = require('../src/models/MailJob');
const {
  getInspectionVisitEmailKey,
  getInspectionVisitEmailState,
} = require('../src/utils/inspectionVisitEmail');
const {
  assertInspectionVisitCurrent,
} = require('../src/services/mailJobWorker');
const AgencyMonthlyInspection = require('../src/models/AgencyMonthlyInspection');
const CalendarEvent = require('../src/models/CalendarEvent');
const { createMailJob } = require('../src/controllers/mailJobController');

const visit = {
  agencyId: 'agency-1',
  period: '2026-11',
  calendarEventId: 'event-1',
  startAt: '2026-11-25T18:00:00.000Z',
  endAt: '2026-11-25T19:30:00.000Z',
};

test('inspection email keys change when the period or scheduled time changes', () => {
  const original = getInspectionVisitEmailKey(visit);
  assert.equal(getInspectionVisitEmailKey({ ...visit }), original);
  assert.notEqual(getInspectionVisitEmailKey({ ...visit, period: '2026-12' }), original);
  assert.notEqual(
    getInspectionVisitEmailKey({ ...visit, startAt: '2026-11-26T18:00:00.000Z' }),
    original,
  );
  assert.notEqual(
    getInspectionVisitEmailKey({ ...visit, endAt: '2026-11-25T20:00:00.000Z' }),
    original,
  );
});

test('mail jobs use a sparse unique index for global visit-email locking', () => {
  const index = MailJob.schema.indexes().find(([keys]) => keys.inspectionVisitKey);
  assert.deepEqual(index[0], { inspectionVisitKey: 1 });
  assert.equal(index[1].unique, true);
  assert.equal(index[1].sparse, true);
});

test('inspection email state distinguishes sent, processing, resumable failure, and uncertainty', () => {
  assert.equal(getInspectionVisitEmailState(null, 'agency-1').status, 'pending');
  assert.equal(getInspectionVisitEmailState({
    _id: 'job-1',
    status: 'processing',
    results: [],
  }, 'agency-1').status, 'processing');
  assert.equal(getInspectionVisitEmailState({
    _id: 'job-1',
    status: 'completed',
    results: [{ agencyId: 'agency-1', status: 'sent' }],
  }, 'agency-1').status, 'sent');

  const retryable = getInspectionVisitEmailState({
    _id: 'job-1',
    status: 'failed',
    results: [{ agencyId: 'agency-1', status: 'failed', retryable: true }],
  }, 'agency-1');
  assert.equal(retryable.status, 'failed');
  assert.equal(retryable.canResume, true);

  const uncertain = getInspectionVisitEmailState({
    _id: 'job-1',
    status: 'failed',
    results: [{ agencyId: 'agency-1', status: 'unknown', retryable: false }],
  }, 'agency-1');
  assert.equal(uncertain.status, 'unknown');
  assert.equal(uncertain.canResume, false);
});

test('worker refuses to send a visit email if its appointment was changed', async () => {
  const originals = {
    inspectionFindOne: AgencyMonthlyInspection.findOne,
    eventFindOne: CalendarEvent.findOne,
  };
  const currentEvent = {
    _id: visit.calendarEventId,
    startAt: '2026-11-26T18:00:00.000Z',
    endAt: visit.endAt,
  };
  AgencyMonthlyInspection.findOne = () => ({
    select: () => ({ lean: async () => ({ _id: 'record-1' }) }),
  });
  CalendarEvent.findOne = () => ({
    select: () => ({ lean: async () => currentEvent }),
  });

  try {
    await assert.rejects(
      assertInspectionVisitCurrent({
        inspectionVisit: visit,
        inspectionVisitKey: getInspectionVisitEmailKey(visit),
      }),
      /La fecha de la visita cambió/,
    );
  } finally {
    AgencyMonthlyInspection.findOne = originals.inspectionFindOne;
    CalendarEvent.findOne = originals.eventFindOne;
  }
});

test('mail-job endpoint rejects an already claimed visit before creating another job', async () => {
  const originals = {
    inspectionFindOne: AgencyMonthlyInspection.findOne,
    eventFindOne: CalendarEvent.findOne,
    mailJobExists: MailJob.exists,
    mailJobCreate: MailJob.create,
  };
  const agencyId = new mongoose.Types.ObjectId();
  const eventId = new mongoose.Types.ObjectId();
  const startAt = new Date(visit.startAt);
  const endAt = new Date(visit.endAt);
  const event = { _id: eventId, startAt, endAt };
  let mailJobCreateCalled = false;
  AgencyMonthlyInspection.findOne = () => ({
    select: () => ({ lean: async () => ({ _id: 'inspection-1' }) }),
  });
  CalendarEvent.findOne = () => ({
    select: () => ({ lean: async () => event }),
  });
  MailJob.exists = async (filter) => (
    filter.inspectionVisitKey ? { _id: 'existing-job' } : false
  );
  MailJob.create = async () => {
    mailJobCreateCalled = true;
    throw new Error('A duplicate visit must not create another job.');
  };

  const response = {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
  try {
    await createMailJob({
      body: {
        agencyIds: [String(agencyId)],
        templateKey: 'visit-test',
        subject: 'Visita',
        message: 'Mensaje',
        year: 2026,
        month: 11,
        googleAccessToken: 'google-token',
        inspectionVisit: {
          calendarEventId: String(eventId),
          startAt: startAt.toISOString(),
          endAt: endAt.toISOString(),
        },
      },
      user: {
        _id: new mongoose.Types.ObjectId(),
        correo: 'admin@example.com',
        rol: 'admin',
      },
    }, response, (error) => { throw error; });

    assert.equal(response.statusCode, 409);
    assert.match(response.body.message, /Ya existe un envío para esta fecha de visita/);
    assert.equal(mailJobCreateCalled, false);
  } finally {
    AgencyMonthlyInspection.findOne = originals.inspectionFindOne;
    CalendarEvent.findOne = originals.eventFindOne;
    MailJob.exists = originals.mailJobExists;
    MailJob.create = originals.mailJobCreate;
  }
});
