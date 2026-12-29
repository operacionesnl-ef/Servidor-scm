'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const Agency = require('../src/models/Agency');
const AgencyMonthlyFiles = require('../src/models/AgencyMonthlyFiles');
const ErickFolderJob = require('../src/models/ErickFolderJob');
const Notification = require('../src/models/Notification');
const ServerEvent = require('../src/models/ServerEvent');
const { startJob } = require('../src/controllers/erickFolderController');

const lean = (value) => {
  const query = { select: () => query, sort: () => query, lean: async () => value };
  return query;
};

test('whoever starts it gets a notification in the bell when the process ends', async (t) => {
  const previous = { ...process.env };
  t.after(() => { process.env = previous; });
  process.env.GOOGLE_DRIVE_ROOT_FOLDER_ID = 'root';
  // Sin autorización de Drive el proceso falla enseguida, sin salir a la red.
  delete process.env.GOOGLE_OAUTH_REFRESH_TOKEN;
  delete process.env.GOOGLE_DRIVE_REFRESH_TOKEN;

  const stored = { _id: 'b'.repeat(24), failures: [] };
  t.mock.method(Agency, 'find', () => lean([]));
  t.mock.method(AgencyMonthlyFiles, 'find', () => lean([]));
  t.mock.method(ServerEvent, 'create', async () => ({}));
  t.mock.method(ErickFolderJob, 'findOneAndUpdate', () => lean(null));
  t.mock.method(ErickFolderJob, 'create', async (values) => Object.assign(stored, values, { status: 'processing' }));
  t.mock.method(ErickFolderJob, 'updateOne', async (_filter, { $set }) => Object.assign(stored, $set));
  t.mock.method(ErickFolderJob, 'findById', () => lean(stored));
  const notice = new Promise((resolve) => {
    t.mock.method(Notification, 'findOneAndUpdate', async (_filter, { $setOnInsert }) => {
      resolve($setOnInsert);
      return $setOnInsert;
    });
  });

  const res = { status(code) { this.code = code; return this; }, json(body) { this.body = body; return this; } };
  await startJob({ body: { period: '2026-10' }, user: { _id: 'a'.repeat(24) } }, res, assert.ifError);
  assert.equal(res.code, 202);

  const saved = await notice;
  assert.equal(saved.audience, 'personal');
  assert.equal(saved.recipientUserId, 'a'.repeat(24));
  assert.equal(saved.notificationType, 'process_failed');
  assert.equal(saved.title, 'No se generó la Carpeta Erick (10/2026)');
  assert.match(saved.message, /Google Drive aún no está autorizado/);
});
