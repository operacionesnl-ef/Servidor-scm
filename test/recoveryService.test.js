'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const ActivityLog = require('../src/models/ActivityLog');
const { RECOVERABLE, restoreRecovery, saveRecovery, summarizeRecovery } = require('../src/services/recoveryService');

const actor = { _id: new mongoose.Types.ObjectId(), nombre: 'Ana', correo: 'ana@example.com' };

/** Sustituye métodos del driver y los devuelve a su lugar al terminar. */
async function withCollections(replacements, run) {
  const originals = replacements.map(([model, method]) => [model, method, Object.hasOwn(model.collection, method), model.collection[method]]);
  replacements.forEach(([model, method, replacement]) => { model.collection[method] = replacement; });
  try {
    await run();
  } finally {
    originals.forEach(([model, method, own, original]) => {
      if (own) model.collection[method] = original;
      else delete model.collection[method];
    });
  }
}

const cursor = (documents) => ({ toArray: async () => documents });

test('deleting an agency backs up the raw record and every dependent table', async () => {
  const id = new mongoose.Types.ObjectId();
  const snapshot = { _id: id, nombre: 'Norte', reviewPeriods: { ambiental: { intervalMonths: 2 } }, campoAnterior: 1 };
  let saved;
  await withCollections([
    [RECOVERABLE.Agency.model, 'findOne', async () => snapshot],
    ...RECOVERABLE.Agency.related.map(({ name, model, field }) => [model, 'find', (filter) => {
      assert.deepEqual(filter, { [field]: id });
      return cursor(name === 'CalendarEvent' ? [{ _id: 1 }, { _id: 2 }] : []);
    }]),
    [ActivityLog, 'insertOne', async (entry) => { saved = entry; return { insertedId: 'log-id' }; }],
  ], async () => {
    const req = { user: actor, method: 'DELETE', baseUrl: '/api/agencies', path: `/${id}` };
    await saveRecovery(req, 'Agency', id, { subject: 'Norte', agencyId: id });
    assert.equal(req.auditLogId, 'log-id');
  });
  const { recovery } = saved.detalle;
  assert.deepEqual(recovery.snapshot, snapshot);
  assert.equal(recovery.related.CalendarEvent.length, 2);
  assert.deepEqual(Object.keys(recovery.related), RECOVERABLE.Agency.related.map(({ name }) => name));
  assert.deepEqual(summarizeRecovery(recovery).related, { CalendarEvent: 2 });
});

test('nothing can be deleted when the backup does not fit', async () => {
  const id = new mongoose.Types.ObjectId();
  await withCollections([
    [RECOVERABLE.Template.model, 'findOne', async () => ({ _id: id, mensaje: 'x'.repeat(13 * 1024 * 1024) })],
    [ActivityLog, 'insertOne', async () => assert.fail('no debe guardarse')],
  ], () => assert.rejects(
    saveRecovery({ user: actor }, 'Template', id),
    { name: 'RecoveryError', statusCode: 409 },
  ));
});

test('a failed restoration releases the backup so it can be tried again', async () => {
  const id = new mongoose.Types.ObjectId();
  const updates = [];
  const recovery = { version: 2, entity: 'Template', snapshot: { _id: id, key: 'a' }, related: {}, links: {} };
  await withCollections([
    [ActivityLog, 'findOneAndUpdate', async () => ({ _id: 'log-id', detalle: { recovery } })],
    [ActivityLog, 'updateOne', async (...args) => { updates.push(args); }],
    [RECOVERABLE.Template.model, 'insertOne', async () => { throw Object.assign(new Error('duplicado'), { code: 11000 }); }],
    [RECOVERABLE.Template.model, 'findOne', async () => null],
  ], () => assert.rejects(restoreRecovery('log-id', actor), { code: 11000 }));
  assert.ok(Object.hasOwn(updates[0][1].$unset, 'detalle.recovery.restoredAt'));
});

test('a backup is restored only once', async () => {
  await withCollections([
    [ActivityLog, 'findOneAndUpdate', async () => null],
  ], () => assert.rejects(restoreRecovery('log-id', actor), { name: 'RecoveryError', statusCode: 409 }));
});
