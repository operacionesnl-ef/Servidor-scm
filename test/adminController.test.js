'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const mongoose = require('mongoose');
const RmeAutoRun = require('../src/formatosGeneradores/models/RmeAutoRun');
const RmeAutoSettings = require('../src/formatosGeneradores/models/RmeAutoSettings');
const Agency = require('../src/models/Agency');
const AgencyHistory = require('../src/models/AgencyHistory');
const MailLog = require('../src/models/Maillog');
const User = require('../src/models/User');
const AuthSession = require('../src/models/AuthSession');
const GenerationJob = require('../src/formatosGeneradores/models/GenerationJob');
const {
  getDashboard,
  getGenerationJobs,
  getSystemMetrics,
  exportCollection,
  exportFullDatabase,
} = require('../src/controllers/adminController');

function createResponse() {
  return {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

test('dashboard summarizes agency totals and mail for the selected period', async () => {
  const originalAgencyFind = Agency.find;
  const originalMailFind = MailLog.find;
  const originalUserFind = User.find;
  const originalAgencyHistoryFind = AgencyHistory.find;
  let mailFilter;

  Agency.find = () => ({
    select() {
      return {
        lean: async () => [{ status: 'activa' }, { status: 'inactiva' }],
      };
    },
  });
  MailLog.find = (filter) => {
    mailFilter = filter;
    return {
      select() {
        return {
          lean: async () => [{
            totalEnviados: 1,
            totalFallidos: 1,
          }],
        };
      },
    };
  };
  User.find = (filter) => {
    assert.deepEqual(filter, { rol: 'consultor' });
    return {
      select() {
        return { lean: async () => [{ _id: 'consultant-1' }] };
      },
    };
  };
  AgencyHistory.find = (filter) => {
    assert.deepEqual(filter, { actorId: { $in: ['consultant-1'] } });
    const query = {
      sort() { return query; },
      limit() { return query; },
      populate() { return query; },
      lean: async () => [{
        _id: 'activity-1',
        actorId: { _id: 'consultant-1', nombre: 'Consultora Uno', perfil: { color: '#0055aa' } },
        actorName: 'Consultora Uno',
        action: 'monthly_visit_completed',
        summary: 'Visita mensual marcada como realizada',
        agencyId: { _id: 'agency-1', nombre: 'Agencia Norte' },
        createdAt: new Date('2026-10-10T18:00:00.000Z'),
      }],
    };
    return query;
  };

  try {
    const response = createResponse();
    await getDashboard({ query: { year: '2026', month: '10' } }, response, (error) => { throw error; });

    assert.equal(response.statusCode, 200);
    assert.equal(response.body.period.start.toISOString(), '2026-10-01T00:00:00.000Z');
    assert.equal(response.body.agencies.total, 2);
    assert.equal(response.body.agencies.active, 1);
    assert.equal(response.body.mail.sent, 1);
    assert.equal(response.body.mail.failed, 1);
    assert.equal(response.body.integrityVerification, undefined);
    assert.equal(response.body.agencies.missingEmailList, undefined);
    const [activity, ...others] = response.body.recentConsultantActivity;
    assert.equal(others.length, 0);
    assert.equal(activity.title, 'Consultora Uno realizó la visita a Agencia Norte');
    assert.equal(activity.actorPerfil.color, '#0055aa');
    assert.equal(activity.actionUrl, '/agencias/agency-1?tab=inspections');
    assert.equal(activity.read, true);
    assert.deepEqual(activity.createdAt, new Date('2026-10-10T18:00:00.000Z'));
    assert.deepEqual(mailFilter.$or[0], { year: 2026, month: 10 });
    assert.deepEqual(mailFilter.$or[1], {
      year: { $exists: false },
      month: { $exists: false },
      createdAt: {
        $gte: new Date('2026-10-01T00:00:00.000Z'),
        $lt: new Date('2026-11-01T00:00:00.000Z'),
      },
    });
  } finally {
    Agency.find = originalAgencyFind;
    MailLog.find = originalMailFind;
    User.find = originalUserFind;
    AgencyHistory.find = originalAgencyHistoryFind;
  }
});

test('dashboard rejects invalid calendar filters', async () => {
  const response = createResponse();
  await getDashboard({ query: { year: '2026', month: '13' } }, response, () => {
    assert.fail('invalid filter should not reach error handler');
  });
  assert.equal(response.statusCode, 400);
  assert.match(response.body.message, /month/);
});

test('system metrics compare MongoDB storage to the configured limit', async () => {
  const originalDb = mongoose.connection.db;
  const originalStorageLimit = process.env.STORAGE_LIMIT_BYTES;
  mongoose.connection.db = {
    stats: async () => ({
      collections: 5,
      objects: 20,
      dataSize: 400,
      storageSize: 512,
      indexSize: 128,
    }),
  };
  process.env.STORAGE_LIMIT_BYTES = '1024';

  try {
    const response = createResponse();
    await getSystemMetrics({}, response, (error) => { throw error; });
    assert.equal(response.body.database.storageUsagePercentage, 50);
    assert.equal(response.body.database.storageLimitBytes, 1024);
    assert.equal(response.body.process.nodeVersion, process.version);
    assert.ok(response.body.resources.memory);
    assert.ok(response.body.resources.disk.totalBytes > 0);
    assert.ok(response.body.resources.cpu.cores > 0);
    assert.equal(typeof response.body.resources.complexJobs.paused, 'boolean');
  } finally {
    mongoose.connection.db = originalDb;
    if (originalStorageLimit === undefined) delete process.env.STORAGE_LIMIT_BYTES;
    else process.env.STORAGE_LIMIT_BYTES = originalStorageLimit;
  }
});

test('JSON exports use mongoimport-compatible Extended JSON and omit sensitive user fields', async () => {
  const originalFind = User.collection.find;
  let projection;
  const objectId = new mongoose.Types.ObjectId();
  const createdAt = new Date('2026-10-03T00:00:00.000Z');
  const cursor = {
    async *[Symbol.asyncIterator]() {
      yield {
        _id: objectId,
        nombre: 'Ana',
        createdAt,
        autenticacion: { proveedor: 'local', passwordHash: 'must-not-export' },
        tokenUnico: 'must-not-export-either',
      };
    },
    close: async () => {},
  };
  User.collection.find = (_filter, options) => {
    projection = options.projection;
    return cursor;
  };
  const chunks = [];
  const response = {
    headersSent: false,
    attachment(filename) { this.filename = filename; return this; },
    type(contentType) { this.contentType = contentType; return this; },
    write(chunk) { this.headersSent = true; chunks.push(chunk); return true; },
    end(chunk = '') { chunks.push(chunk); },
    destroy(error) { throw error; },
  };

  try {
    await exportCollection(
      { params: { collection: User.collection.name }, query: { format: 'json' } },
      response,
      (error) => { throw error; }
    );
    const lines = chunks.join('').trimEnd().split('\n');
    assert.equal(lines.length, 1);
    const exported = mongoose.mongo.BSON.EJSON.parse(lines[0]);
    assert.equal(projection['autenticacion.passwordHash'], 0);
    assert.equal(projection.tokenUnico, 0);
    assert.equal(exported.nombre, 'Ana');
    assert.ok(exported._id.equals(objectId));
    assert.equal(exported.createdAt.toISOString(), createdAt.toISOString());
    assert.equal(exported.autenticacion.passwordHash, undefined);
    assert.equal(exported.tokenUnico, undefined);
    assert.match(lines[0], /"\$oid"/);
    assert.match(lines[0], /"\$date"/);
    assert.match(response.filename, /\.json$/);
  } finally {
    User.collection.find = originalFind;
  }
});

test('full database export includes every non-system collection as JSON in a dated ZIP', async () => {
  const originalDb = mongoose.connection.db;
  const database = {
    listCollections: () => ({
      toArray: async () => [{ name: 'archive_test' }, { name: 'system.views' }],
    }),
    collection: (name) => {
      assert.equal(name, 'archive_test');
      return {
        find: (_filter, options) => {
          assert.deepEqual(options.projection, {});
          return { toArray: async () => [{ _id: 'record-1', value: 'preserved' }] };
        },
      };
    },
  };
  mongoose.connection.db = database;
  const response = {
    attachment(filename) { this.filename = filename; return this; },
    type(contentType) { this.contentType = contentType; return this; },
    send(body) { this.body = body; return this; },
  };

  try {
    await exportFullDatabase({}, response, (error) => { throw error; });
    const JSZip = require('jszip');
    const archive = await JSZip.loadAsync(response.body);
    const contents = await archive.file('archive_test.json').async('string');
    assert.match(response.filename, /^database-\d{4}-\d{2}-\d{2}\.zip$/);
    assert.equal(response.contentType, 'application/zip');
    assert.deepEqual(contents.trimEnd().split('\n').map((line) => JSON.parse(line)), [
      { _id: 'record-1', value: 'preserved' },
    ]);
    assert.equal(archive.file('system.views.json'), null);
  } finally {
    mongoose.connection.db = originalDb;
  }
});

test('JSON exports never include authentication session token hashes', async () => {
  const originalFind = AuthSession.collection.find;
  let projection;
  AuthSession.collection.find = (_filter, options) => {
    projection = options.projection;
    return {
      async *[Symbol.asyncIterator]() {
        yield {
          userId: 'user-1',
          tokenHash: 'session-secret-hash',
        };
      },
      close: async () => {},
    };
  };
  const chunks = [];
  const response = {
    headersSent: false,
    attachment() { return this; },
    type() { return this; },
    write(chunk) { this.headersSent = true; chunks.push(chunk); return true; },
    end(chunk = '') { chunks.push(chunk); },
    destroy(error) { throw error; },
  };

  try {
    await exportCollection(
      { params: { collection: AuthSession.collection.name }, query: { format: 'json' } },
      response,
      (error) => { throw error; }
    );
    const exported = mongoose.mongo.BSON.EJSON.parse(chunks.join('').trim());
    assert.equal(projection.tokenHash, 0);
    assert.equal(exported.tokenHash, undefined);
  } finally {
    AuthSession.collection.find = originalFind;
  }
});

test('generation jobs report worker state, counts per type and RME jobs with their agency', async (t) => {
  const agencyId = '64b000000000000000000001';
  let jobFilter;
  t.mock.method(GenerationJob, 'aggregate', async () => [
    { _id: { type: 'RME', status: 'queued' }, count: 2, oldestQueuedAt: new Date('2026-03-01'), lastFinishedAt: null },
    { _id: { type: 'RME', status: 'ready' }, count: 5, oldestQueuedAt: null, lastFinishedAt: new Date('2026-03-02') },
    { _id: { type: 'REV', status: 'failed' }, count: 1, oldestQueuedAt: null, lastFinishedAt: new Date('2026-03-03') },
  ]);
  t.mock.method(GenerationJob, 'find', (filter) => {
    jobFilter = filter;
    return {
      sort: () => ({
        limit: () => ({
          lean: async () => [{
            _id: 'job-1',
            type: 'RME',
            entityId: agencyId,
            reportId: `rme:${agencyId}:2026`,
            revision: 2026,
            status: 'ready',
            step: 'completed',
            attempts: 1,
            result: { status: 'created', appendedRows: 11, createdMonths: [1, 2, 3], plan: { big: true } },
          }],
        }),
      }),
    };
  });
  t.mock.method(Agency, 'find', () => ({
    select: () => ({ lean: async () => [{ _id: agencyId, nombre: 'HONDA Nuevo Laredo' }] }),
  }));
  t.mock.method(RmeAutoSettings, 'findById', () => ({ lean: async () => null }));
  t.mock.method(RmeAutoRun, 'findOne', () => ({ sort: () => ({ lean: async () => null }) }));
  const res = createResponse();
  await getGenerationJobs({ query: { type: 'rme', limit: '5' } }, res, assert.ifError);

  assert.deepEqual(jobFilter, { type: 'RME' });
  assert.equal(typeof res.body.queue.running, 'boolean');
  assert.equal(typeof res.body.queue.paused, 'boolean');
  const rme = res.body.summary.find((item) => item.type === 'RME');
  assert.equal(rme.queued, 2);
  assert.equal(rme.ready, 5);
  assert.deepEqual(res.body.summary.map((item) => item.type), ['REV', 'RME']);
  assert.equal(res.body.jobs[0].agencyName, 'HONDA Nuevo Laredo');
  assert.equal(res.body.jobs[0].year, 2026);
  assert.deepEqual(res.body.jobs[0].result, { status: 'created', appendedRows: 11, createdMonths: [1, 2, 3] });
});
