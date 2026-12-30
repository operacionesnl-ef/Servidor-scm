'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const webpush = require('web-push');
const Subscription = require('../src/models/Subscription');
const { deleteSubscription, saveSubscription, sendTestPush } = require('../src/controllers/pushController');
const { sendPushToUser } = require('../src/services/pushNotificationService');

const user = { _id: 'u1' };
const subscription = { endpoint: 'https://push.example/1', keys: { p256dh: 'a', auth: 'b' } };

async function call(handler, body) {
  const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(value) { this.body = value; return this; } };
  await handler({ user, body }, res);
  return res;
}

function useDevices(t, count, send) {
  const devices = Array.from({ length: count }, (_, index) => ({ _id: `d${index}`, ...subscription }));
  t.mock.method(Subscription, 'find', () => ({ lean: async () => devices }));
  t.mock.method(console, 'error', () => {});
  return t.mock.method(webpush, 'sendNotification', send);
}

test('a device belongs to whoever has the session open and only they can remove it', async (t) => {
  const save = t.mock.method(Subscription, 'findOneAndUpdate', async () => ({}));
  const remove = t.mock.method(Subscription, 'deleteOne', async () => ({}));
  assert.equal((await call(saveSubscription, { subscription })).statusCode, 201);
  assert.equal(save.mock.calls[0].arguments[1].userId, 'u1');
  for (const invalid of [undefined, { ...subscription, endpoint: 'http://push.example' }, { endpoint: subscription.endpoint }]) {
    assert.equal((await call(saveSubscription, { subscription: invalid })).statusCode, 400);
  }
  assert.equal((await call(deleteSubscription, { endpoint: subscription.endpoint })).statusCode, 200);
  assert.deepEqual(remove.mock.calls[0].arguments[0], { endpoint: subscription.endpoint, userId: 'u1' });
  assert.equal((await call(deleteSubscription, { endpoint: { $ne: null } })).statusCode, 400);
});

test('the test push reports what really happened', async (t) => {
  const send = useDevices(t, 2, async () => {});
  assert.equal((await call(sendTestPush, {})).body.message, 'Enviado a 2 de 2 dispositivos.');
  send.mock.mockImplementation(async () => { throw Object.assign(new Error('caído'), { statusCode: 500 }); });
  assert.equal((await call(sendTestPush, {})).statusCode, 502);
  t.mock.method(Subscription, 'find', () => ({ lean: async () => [] }));
  assert.equal((await call(sendTestPush, {})).statusCode, 404);
});

test('expired devices are removed and only temporary failures are retried', async (t) => {
  const remove = t.mock.method(Subscription, 'deleteOne', async () => ({}));
  const failWith = (statusCode) => async () => { throw Object.assign(new Error('fallo'), { statusCode }); };
  const send = useDevices(t, 1, failWith(410));
  const notice = { title: 'Aviso', body: 'Detalle', type: 'visit_reminder', id: 'n1' };
  assert.deepEqual(await sendPushToUser('u1', notice), { total: 0, sent: 0, retry: false });
  assert.equal(remove.mock.callCount(), 1);
  send.mock.mockImplementation(failWith(503));
  assert.deepEqual(await sendPushToUser('u1', notice), { total: 1, sent: 0, retry: true });
  send.mock.mockImplementation(failWith(400));
  assert.deepEqual(await sendPushToUser('u1', notice), { total: 1, sent: 0, retry: false });
  const payload = JSON.parse(send.mock.calls.at(-1).arguments[1]);
  assert.equal(payload.actionLabel, 'Ver visita');
  assert.equal(payload.id, 'n1');
  assert.equal(payload.momentary, true);
  assert.equal(send.mock.calls.at(-1).arguments[2].urgency, 'high');
});
