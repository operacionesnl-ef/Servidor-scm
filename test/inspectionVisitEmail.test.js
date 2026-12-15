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
  resolveRecipientText,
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
  const recipientIndex = MailJob.schema.indexes().find(([keys]) => keys['recipients.inspectionVisitKey']);
  assert.deepEqual(recipientIndex[0], { 'recipients.inspectionVisitKey': 1 });
  assert.equal(recipientIndex[1].unique, true);
  assert.equal(recipientIndex[1].sparse, true);

  const genericJob = new MailJob({
    owner: new mongoose.Types.ObjectId(),
    ownerEmail: 'admin@example.com',
    templateKey: 'general',
    templateName: 'General',
    year: 2026,
    month: 11,
    subject: 'General',
    message: 'General',
    recipients: [{
      agencyId: new mongoose.Types.ObjectId().toString(),
      agencyName: 'Agencia',
      correo: 'agencia@example.com',
    }],
    total: 1,
  });
  assert.equal(genericJob.recipients[0].inspectionVisit, undefined);
});

test('inspection email state distinguishes sent, processing, resumable failure, and uncertainty', () => {
  const sentAt = new Date('2026-11-25T18:00:00.000Z');
  assert.equal(getInspectionVisitEmailState(null, 'agency-1').status, 'pending');
  assert.equal(getInspectionVisitEmailState({
    _id: 'job-1',
    status: 'processing',
    results: [],
  }, 'agency-1').status, 'processing');
  assert.equal(getInspectionVisitEmailState({
    _id: 'job-1',
    status: 'completed',
    templateName: 'Aviso de recorrido mensual',
    results: [{ agencyId: 'agency-1', status: 'sent', sentAt }],
  }, 'agency-1').status, 'sent');
  assert.equal(getInspectionVisitEmailState({
    _id: 'job-1',
    status: 'completed',
    templateName: 'Aviso de recorrido mensual',
    results: [{ agencyId: 'agency-1', status: 'sent', sentAt }],
  }, 'agency-1').sentAt, sentAt);
  assert.equal(getInspectionVisitEmailState({
    _id: 'job-1',
    status: 'completed',
    templateName: 'Aviso de recorrido mensual',
    results: [{ agencyId: 'agency-1', status: 'sent' }],
  }, 'agency-1').templateName, 'Aviso de recorrido mensual');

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
    calendarEventFindOne: CalendarEvent.findOne,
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
    CalendarEvent.findOne = originals.calendarEventFindOne;
  }
});

test('bulk visit validation uses the recipient agency id when older jobs lack it inside visit details', async () => {
  const originals = {
    inspectionFindOne: AgencyMonthlyInspection.findOne,
    calendarEventFindOne: CalendarEvent.findOne,
  };
  const startAt = new Date(visit.startAt);
  const endAt = new Date(visit.endAt);
  let inspectionQuery;
  AgencyMonthlyInspection.findOne = (query) => {
    inspectionQuery = query;
    return {
      select: () => ({ lean: async () => ({ _id: 'inspection-1' }) }),
    };
  };
  CalendarEvent.findOne = () => ({
    select: () => ({ lean: async () => ({
      _id: visit.calendarEventId,
      startAt,
      endAt,
    }) }),
  });

  try {
    await assertInspectionVisitCurrent({
      inspectionVisitKey: getInspectionVisitEmailKey(visit),
    }, {
      agencyId: visit.agencyId,
      inspectionVisit: {
        period: visit.period,
        calendarEventId: visit.calendarEventId,
        startAt,
        endAt,
      },
      inspectionVisitKey: getInspectionVisitEmailKey(visit),
    });
    assert.equal(inspectionQuery.agencyId, visit.agencyId);
  } finally {
    AgencyMonthlyInspection.findOne = originals.inspectionFindOne;
    CalendarEvent.findOne = originals.calendarEventFindOne;
  }
});

test('worker resolves each recipient using its own scheduled visit details', () => {
  const job = { month: 11, year: 2026 };
  const first = resolveRecipientText(
    '{{SUCURSAL}} · {{CONSULTOR_PRINCIPAL}} · {{FECHA_RECORRIDO}} · {{HORA_INICIO}} · {{DURACION}}',
    job,
    {
      agencyName: 'Sucursal Norte',
      consultantName: 'Ana',
      inspectionVisitKey: getInspectionVisitEmailKey(visit),
      inspectionVisit: {
        startAt: '2026-11-25T18:00:00.000Z',
        endAt: '2026-11-25T19:30:00.000Z',
      },
    },
  );
  const second = resolveRecipientText(
    '{{SUCURSAL}} · {{CONSULTOR_PRINCIPAL}} · {{FECHA_RECORRIDO}} · {{HORA_INICIO}} · {{DURACION}}',
    job,
    {
      agencyName: 'Sucursal Sur',
      consultantName: 'Luis',
      inspectionVisitKey: getInspectionVisitEmailKey({
        ...visit,
        startAt: '2026-11-27T16:00:00.000Z',
        endAt: '2026-11-27T17:00:00.000Z',
      }),
      inspectionVisit: {
        startAt: '2026-11-27T16:00:00.000Z',
        endAt: '2026-11-27T17:00:00.000Z',
      },
    },
  );
  assert.match(first, /Sucursal Norte · Ana · .* · .* · 1 hora 30 minutos/);
  assert.match(second, /Sucursal Sur · Luis · .* · .* · 1 hora/);
  assert.notEqual(first, second);
});

test('generic recipient with an empty visit object is not treated as a scheduled visit', () => {
  const result = resolveRecipientText(
    'Reporte de {{MES}} para {{SUCURSAL}}',
    { month: 11, year: 2026 },
    {
      agencyName: 'Sucursal Norte',
      inspectionVisit: {},
    },
  );
  assert.equal(result, 'Reporte de Noviembre para Sucursal Norte');
});

test('mail-job endpoint rejects an already claimed visit before creating another job', async () => {
  const originals = {
    inspectionFind: AgencyMonthlyInspection.find,
    calendarEventFind: CalendarEvent.find,
    mailJobExists: MailJob.exists,
    mailJobCreate: MailJob.create,
  };
  const agencyId = new mongoose.Types.ObjectId();
  const eventId = new mongoose.Types.ObjectId();
  const startAt = new Date(visit.startAt);
  const endAt = new Date(visit.endAt);
  const event = { _id: eventId, startAt, endAt };
  let mailJobCreateCalled = false;
  AgencyMonthlyInspection.find = () => ({
    select: () => ({ lean: async () => [{
      _id: 'inspection-1',
      agencyId,
      calendarEventId: eventId,
    }] }),
  });
  CalendarEvent.find = () => ({
    select: () => ({ lean: async () => [{ ...event, agencyId }] }),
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
    AgencyMonthlyInspection.find = originals.inspectionFind;
    CalendarEvent.find = originals.calendarEventFind;
    MailJob.exists = originals.mailJobExists;
    MailJob.create = originals.mailJobCreate;
  }
});
