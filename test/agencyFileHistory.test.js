'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const AgencyHistory = require('../src/models/AgencyHistory');
const User = require('../src/models/User');
const { getActorHistory } = require('../src/controllers/agencyHistoryController');
const { getReportPeriod, recordAgencyFileCreated } = require('../src/services/agencyFileHistory');

const agencyId = new mongoose.Types.ObjectId();
const userId = new mongoose.Types.ObjectId();

function mockHistory(t, { user = { _id: userId, nombre: 'Ana', correo: 'ana@example.com' } } = {}) {
  const created = [];
  t.mock.method(AgencyHistory, 'exists', async ({ eventKey }) => created.some((entry) => entry.eventKey === eventKey));
  t.mock.method(AgencyHistory, 'create', async (entry) => { created.push(entry); return entry; });
  t.mock.method(User, 'findById', () => ({ select: () => ({ lean: async () => user }) }));
  return created;
}

test('a generated file is recorded once, in the name of whoever requested it', async (t) => {
  const created = mockHistory(t);
  const file = {
    agencyId, userId, fileCode: 'REP', fileKey: 'REP-1', fileName: 'REP.xlsx', period: '2026-12',
  };
  await recordAgencyFileCreated(file);
  await recordAgencyFileCreated({ ...file, fileName: 'REP v2.xlsx' });

  assert.equal(created.length, 1);
  assert.equal(created[0].action, 'agency_file_created');
  assert.equal(created[0].summary, 'Se creó el archivo REP de 12/2026');
  assert.equal(created[0].actorName, 'Ana');
  assert.deepEqual(created[0].details, { period: '2026-12', fileCode: 'REP', fileName: 'REP.xlsx' });
  assert.equal(new AgencyHistory(created[0]).validateSync(), undefined);
});

test('the ANX of a report is a different file from its REP, and logbooks are named by year', async (t) => {
  const created = mockHistory(t);
  const actor = { _id: userId, nombre: 'Ana' };
  await recordAgencyFileCreated({ agencyId, actor, fileCode: 'REP', fileKey: 'REP-1', period: '2026-12' });
  await recordAgencyFileCreated({ agencyId, actor, fileCode: 'ANX', fileKey: 'REP-1', period: '2026-12' });
  await recordAgencyFileCreated({ agencyId, actor, fileCode: 'RP', fileKey: 'drive-1', period: '2026' });

  assert.deepEqual(created.map(({ summary }) => summary), [
    'Se creó el archivo REP de 12/2026',
    'Se creó el archivo ANX de 12/2026',
    'Se creó la Bitácora RP de 2026',
  ]);
});

test('automatic processes are not recorded and a history failure never reaches the generator', async (t) => {
  const created = mockHistory(t);
  await recordAgencyFileCreated({ agencyId, userId: null, fileCode: 'RME', fileKey: 'drive-1', period: '2026' });
  assert.equal(created.length, 0);

  for (const error of [Object.assign(new Error('duplicate'), { code: 11000 }), new Error('sin conexión')]) {
    AgencyHistory.create.mock.mockImplementation(async () => { throw error; });
    assert.equal(await recordAgencyFileCreated({ agencyId, userId, fileCode: 'FOR', fileKey: 'FOR-1' }), null);
  }
});

test('the period is the one the report belongs to', () => {
  assert.equal(getReportPeriod({ agencyPeriod: '2026-11', generalData: { inspectionDate: '2026-12-03' } }), '2026-11');
  assert.equal(getReportPeriod({ generalData: { inspectionDate: '2026-12-03' } }), '2026-12');
});

test('returns what a person did in any agency', async (t) => {
  const entryId = new mongoose.Types.ObjectId();
  t.mock.method(AgencyHistory, 'find', (filter) => {
    assert.deepEqual(filter, { actorId: String(userId) });
    const query = {
      sort: () => query,
      limit: () => query,
      populate: () => query,
      lean: async () => [{
        _id: entryId,
        action: 'agency_file_created',
        summary: 'Se creó el archivo REP de 12/2026',
        actorId: { _id: userId, nombre: 'Ana' },
        agencyId: { _id: agencyId, nombre: 'Norte' },
      }],
    };
    return query;
  });
  const res = {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
  const fail = (error) => { throw error; };
  await getActorHistory({ query: { actorId: String(userId) } }, res, fail);
  const [entry] = res.body.data.history;
  assert.equal(entry.agencyName, 'Norte');
  assert.equal(entry.agencyId, String(agencyId));
  assert.equal(entry.actor.name, 'Ana');

  await getActorHistory({ query: { actorId: { $ne: null } } }, res, fail);
  assert.equal(res.statusCode, 400);
});
