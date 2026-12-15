'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const Agency = require('../src/models/Agency');
const AgencyHistory = require('../src/models/AgencyHistory');
const MailLog = require('../src/models/Maillog');
const { getAgencyHistory } = require('../src/controllers/agencyHistoryController');

function response() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

test('returns the most recent agency history with actor and change details', async () => {
  const originals = { exists: Agency.exists, find: AgencyHistory.find, mailFind: MailLog.find };
  const agencyId = new mongoose.Types.ObjectId();
  const actorId = new mongoose.Types.ObjectId();
  const createdAt = new Date('2026-10-14T12:00:00.000Z');
  Agency.exists = async () => true;
  AgencyHistory.find = (filter) => {
    assert.equal(String(filter.agencyId), String(agencyId));
    return {
      sort() { return this; },
      limit(value) { assert.equal(value, 100); return this; },
      populate() { return this; },
      lean: async () => [{
        _id: new mongoose.Types.ObjectId(),
        action: 'agency_updated',
        summary: 'Se actualizaron nombre',
        details: { changes: [{ field: 'nombre', from: 'Norte', to: 'Centro' }] },
        actorId: { _id: actorId, nombre: 'Ana', correo: 'ana@example.com' },
        createdAt,
      }],
    };
  };
  MailLog.find = () => ({
    sort() { return this; },
    limit() { return this; },
    select() { return this; },
    lean: async () => [],
  });

  try {
    const res = response();
    await getAgencyHistory({ params: { id: String(agencyId) } }, res, (error) => { throw error; });
    assert.equal(res.statusCode, 200);
    assert.equal(res.body.data.history[0].actor.name, 'Ana');
    assert.equal(res.body.data.history[0].details.changes[0].to, 'Centro');
    assert.equal(res.body.data.history[0].createdAt, createdAt);
  } finally {
    Agency.exists = originals.exists;
    AgencyHistory.find = originals.find;
    MailLog.find = originals.mailFind;
  }
});

test('merges email results and exact recipient send times into agency history', async () => {
  const originals = { exists: Agency.exists, find: AgencyHistory.find, mailFind: MailLog.find };
  const agencyId = new mongoose.Types.ObjectId();
  const sentAt = new Date('2026-12-10T18:00:00.000Z');
  const batchCreatedAt = new Date('2026-12-10T17:55:00.000Z');
  Agency.exists = async () => true;
  AgencyHistory.find = () => ({
    sort() { return this; },
    limit() { return this; },
    populate() { return this; },
    lean: async () => [{
      _id: new mongoose.Types.ObjectId(),
      action: 'monthly_visit_completed',
      summary: 'Visita mensual marcada como realizada',
      details: { period: '2026-12' },
      actorId: { _id: new mongoose.Types.ObjectId(), nombre: 'Consultor', correo: 'consultor@example.com' },
      createdAt: new Date('2026-12-05T12:00:00.000Z'),
    }],
  });
  MailLog.find = (filter) => {
    assert.equal(filter['recipients.agencyId'], String(agencyId));
    return {
      sort() { return this; },
      limit(value) { assert.equal(value, 100); return this; },
      select() { return this; },
      lean: async () => [{
        _id: new mongoose.Types.ObjectId(),
        sentBy: 'ana@example.com',
        templateKey: 'visit-monthly',
        templateName: 'Recorrido Mensual de Seguridad',
        year: 2026,
        month: 12,
        asuntoResuelto: 'Recorrido mensual · [SUCURSAL]',
        recipients: [{
          agencyId,
          agencyName: 'Agencia Norte',
          correo: 'seguridad@example.com',
          status: 'sent',
          sentAt,
          attachedFiles: [{ code: 'REP', nombre: 'reporte.pdf' }],
        }],
        createdAt: batchCreatedAt,
        updatedAt: batchCreatedAt,
      }],
    };
  };

  try {
    const res = response();
    await getAgencyHistory({ params: { id: String(agencyId) } }, res, (error) => { throw error; });
    const [mailEntry, visitEntry] = res.body.data.history;
    assert.equal(res.body.data.history.length, 2);
    assert.match(mailEntry.summary, /Recorrido Mensual de Seguridad/);
    assert.equal(mailEntry.action, 'mail_delivery');
    assert.equal(mailEntry.details.recipientEmail, 'seguridad@example.com');
    assert.equal(mailEntry.details.subject, 'Recorrido mensual · Agencia Norte');
    assert.equal(mailEntry.details.sentAt, sentAt);
    assert.equal(mailEntry.details.timestampIsApproximate, false);
    assert.equal(mailEntry.actor.name, 'ana@example.com');
    assert.equal(mailEntry.createdAt, sentAt);
    assert.equal(visitEntry.action, 'monthly_visit_completed');
  } finally {
    Agency.exists = originals.exists;
    AgencyHistory.find = originals.find;
    MailLog.find = originals.mailFind;
  }
});
