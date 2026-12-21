'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const MailJob = require('../src/models/MailJob');
const MailLog = require('../src/models/Maillog');
const AgencyRefreshJob = require('../src/models/AgencyRefreshJob');
const AutomaticRefreshJob = require('../src/models/AutomaticRefreshJob');
const DriveWatchChannel = require('../src/models/DriveWatchChannel');
const DriveFileSyncEvent = require('../src/models/DriveFileSyncEvent');
const {
  getSystemMetrics,
  getSystemServices,
} = require('../src/controllers/adminController');

function createResponse() {
  return {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

test('system services summarize queues, drive automation and mail batches', async () => {
  const originals = {
    mailAggregate: MailJob.aggregate,
    mailLogCount: MailLog.countDocuments,
    agencyAggregate: AgencyRefreshJob.aggregate,
    autoAggregate: AutomaticRefreshJob.aggregate,
    channelFind: DriveWatchChannel.find,
    driveEventCount: DriveFileSyncEvent.countDocuments,
  };
  const expiration = new Date('2026-12-20T00:00:00.000Z');

  MailJob.aggregate = async () => [{ _id: 'pending', count: 3 }, { _id: 'failed', count: 1 }];
  MailLog.countDocuments = async (filter) => {
    assert.ok(filter.createdAt.$gte instanceof Date);
    return 7;
  };
  AgencyRefreshJob.aggregate = async () => [{ _id: 'queued', count: 2 }];
  AutomaticRefreshJob.aggregate = async () => [{ _id: 'completed', count: 9 }];
  DriveWatchChannel.find = () => {
    const query = {
      select() { return query; },
      sort() { return query; },
      limit() { return query; },
      lean: async () => [{ expiration }],
    };
    return query;
  };
  DriveFileSyncEvent.countDocuments = async () => 4;

  try {
    const response = createResponse();
    await getSystemServices({}, response, (error) => { throw error; });

    assert.deepEqual(response.body.mail.jobsByStatus, { pending: 3, failed: 1 });
    assert.equal(response.body.mail.batchesLast24h, 7);
    assert.equal(typeof response.body.mail.paused, 'boolean');
    assert.deepEqual(response.body.agencyRefresh.jobsByStatus, { queued: 2 });
    assert.deepEqual(response.body.driveAutomation.jobsByStatus, { completed: 9 });
    assert.equal(response.body.driveAutomation.eventsLast24h, 4);
    assert.deepEqual(response.body.driveAutomation.activeChannels, [{ expiration }]);
    assert.ok(Array.isArray(response.body.generationQueue.registeredTypes));
  } finally {
    MailJob.aggregate = originals.mailAggregate;
    MailLog.countDocuments = originals.mailLogCount;
    AgencyRefreshJob.aggregate = originals.agencyAggregate;
    AutomaticRefreshJob.aggregate = originals.autoAggregate;
    DriveWatchChannel.find = originals.channelFind;
    DriveFileSyncEvent.countDocuments = originals.driveEventCount;
  }
});

test('system metrics expose quotas with remaining storage and server telemetry', async () => {
  const originalDb = mongoose.connection.db;
  const originalStorageLimit = process.env.STORAGE_LIMIT_BYTES;
  mongoose.connection.db = {
    stats: async () => ({
      collections: 2,
      objects: 10,
      dataSize: 100,
      storageSize: 300,
      indexSize: 50,
      avgObjSize: 10,
    }),
  };
  process.env.STORAGE_LIMIT_BYTES = '1000';

  try {
    const response = createResponse();
    await getSystemMetrics({}, response, (error) => { throw error; });

    assert.equal(response.body.database.storageRemainingBytes, 700);
    assert.equal(response.body.database.storageUsagePercentage, 30);
    const storageQuota = response.body.quotas.find((quota) => quota.key === 'storage');
    assert.equal(storageQuota.remainingBytes, 700);
    assert.equal(storageQuota.source, 'STORAGE_LIMIT_BYTES');
    assert.deepEqual(response.body.quotas.map((quota) => quota.key), ['storage', 'jobMemory', 'disk']);
    // Sin conexión real, el servidor de Mongo se reporta como no disponible.
    assert.equal(response.body.database.server.available, false);
    assert.ok(response.body.traffic.series.length === 60);
    assert.equal(typeof response.body.process.eventLoop, 'object');
    assert.ok(response.body.process.cpu.percentOfCore >= 0);
    assert.ok(response.body.host.cpuCores > 0);
  } finally {
    mongoose.connection.db = originalDb;
    if (originalStorageLimit === undefined) delete process.env.STORAGE_LIMIT_BYTES;
    else process.env.STORAGE_LIMIT_BYTES = originalStorageLimit;
  }
});
