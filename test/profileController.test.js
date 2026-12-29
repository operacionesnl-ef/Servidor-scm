'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const ActivityLog = require('../src/models/ActivityLog');
const Agency = require('../src/models/Agency');
const AgencyHistory = require('../src/models/AgencyHistory');
const AuthSession = require('../src/models/AuthSession');
const Subscription = require('../src/models/Subscription');
const User = require('../src/models/User');
const { closeOtherSessions, getProfile, updateProfile } = require('../src/controllers/profileController');
const { createAuthSession } = require('../src/services/authSessionService');
const { describeDevice } = require('../src/utils/deviceName');

const CHROME = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Safari/537.36';

function response() {
  return {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

function listQuery(items) {
  return {
    select() { return this; }, sort() { return this; }, limit() { return this; }, lean: async () => items,
  };
}

function createUser(values = {}) {
  const user = new User({ nombre: 'Carlos Ruiz', correo: 'carlos@example.test', rol: 'consultor', ...values });
  user.save = async () => { user.saved = true; };
  return user;
}

test('the profile shows the account, open sessions and only what the person did', async (t) => {
  const user = createUser({ telefono: '81 1234 5678', mutedPushTopics: ['agencias'], color: '#0055aa' });
  const sessions = [
    { _id: new mongoose.Types.ObjectId(), device: 'Chrome en Windows', createdAt: new Date(), lastActivityAt: new Date() },
    { _id: new mongoose.Types.ObjectId(), createdAt: new Date(), lastActivityAt: new Date() },
  ];
  const agencyId = new mongoose.Types.ObjectId();
  let sessionFilter;
  let historyFilter;
  t.mock.method(AuthSession, 'find', (filter) => { sessionFilter = filter; return listQuery(sessions); });
  t.mock.method(Agency, 'countDocuments', async ({ consultantId }) => (consultantId ? 7 : 1));
  t.mock.method(Agency, 'find', () => listQuery([{ _id: agencyId, nombre: 'Norte' }]));
  t.mock.method(Subscription, 'countDocuments', async () => 2);
  t.mock.method(ActivityLog, 'find', () => listQuery([]));
  t.mock.method(User, 'find', () => listQuery([user]));
  t.mock.method(AgencyHistory, 'find', (filter) => {
    historyFilter = filter;
    return listQuery([{
      _id: new mongoose.Types.ObjectId(), agencyId, actorId: user._id, action: 'monthly_visit_completed', details: {}, createdAt: new Date(),
    }]);
  });

  const res = response();
  await getProfile({ user, authSession: sessions[0] }, res, assert.fail);
  const { account, agencies, devices, activity } = res.body.data;
  assert.equal(account.telefono, '81 1234 5678');
  assert.equal(account.autenticacion, undefined);
  assert.deepEqual(account.perfil, { color: '#0055aa' });
  // Los consultores no eligen temas de avisos.
  assert.deepEqual(account.pushTopics, []);
  assert.deepEqual(agencies, { principal: 7, auxiliary: 1 });
  assert.equal(devices, 2);
  assert.deepEqual(res.body.data.sessions.map(({ device, current }) => [device, current]), [['Chrome en Windows', true], ['', false]]);
  assert.equal(sessionFilter.userEmail, user.correo);
  assert.equal(sessionFilter.userIdString, String(user._id));
  assert.equal(historyFilter.actorId, user._id);
  assert.equal(activity[0].title, 'Carlos Ruiz realizó la visita a Norte');
  assert.equal(activity[0].read, true);
});

test('each person only changes their own phone, profile and device notices', async () => {
  const user = createUser({ rol: 'admin' });
  const update = async (body) => {
    const res = response();
    user.saved = false;
    await updateProfile({ user, body }, res, assert.fail);
    return res;
  };

  for (const body of [{ rol: 'developer' }, { nombre: 'Otro' }, { correo: 'x@x.test' }, { color: '#000000' }, { perfil: null }, { perfil: {} }, { perfil: { color: 'red' } }, { perfil: { color: '#000000', rol: 'developer' } }, { telefono: '81', rol: 'admin' }, {}, null]) {
    assert.equal((await update(body)).statusCode, 400);
    assert.equal(user.saved, false);
  }
  assert.equal(user.rol, 'admin');
  assert.equal((await update({ telefono: 'abc' })).statusCode, 400);
  assert.equal((await update({ mutedPushTopics: ['visitas'] })).statusCode, 400);

  const res = await update({ telefono: ' +52 81 1234 5678 ', mutedPushTopics: ['procesos'], perfil: { color: '#AA0055' } });
  assert.deepEqual(res.body.data.perfil, { color: '#aa0055' });
  assert.equal(res.body.data.telefono, '+52 81 1234 5678');
  assert.equal(res.body.data.pushTopics[0].enabled, false);
  assert.equal(user.saved, true);
  assert.equal((await update({ telefono: '' })).body.data.telefono, '');

  user.save = async () => { throw Object.assign(new Error('duplicate'), { code: 11000 }); };
  assert.equal((await update({ telefono: '8112345678' })).statusCode, 409);
});

test('a gradient background is validated, kept next to the color and removable', async () => {
  const user = createUser();
  const update = async (perfil) => {
    const res = response();
    await updateProfile({ user, body: { perfil } }, res, assert.fail);
    return res;
  };
  const color = '#c2410c';
  const fondo = { tipo: 'gradiente', colores: ['#C2410C', '#be185d'], angulo: 135 };
  const saved = { ...fondo, colores: ['#c2410c', '#be185d'] };

  for (const invalid of [
    'url(x)', {}, { ...fondo, tipo: 'css' }, { ...fondo, colores: ['#c2410c'] }, { ...fondo, colores: ['#c2410c', 'red'] },
    { ...fondo, colores: Array(5).fill('#c2410c') }, { ...fondo, angulo: 400 }, { ...fondo, angulo: '135' },
  ]) assert.equal((await update({ color, fondo: invalid })).statusCode, 400);
  assert.equal(user.perfil.fondo, undefined);

  assert.deepEqual((await update({ color, fondo })).body.data.perfil, { color, fondo: saved });
  assert.equal(user.validateSync(), undefined);
  assert.deepEqual((await update({ color: '#000000' })).body.data.perfil, { color: '#000000', fondo: saved });
  assert.deepEqual((await update({ color, fondo: null })).body.data.perfil, { color });
});

test('closing the other sessions keeps the current one', async (t) => {
  const user = createUser();
  const remove = t.mock.method(AuthSession, 'deleteMany', async () => ({ deletedCount: 3 }));
  const res = response();
  await closeOtherSessions({ user, authSession: { _id: 'actual' } }, res, assert.fail);
  assert.equal(res.body.data.closed, 3);
  assert.deepEqual(remove.mock.calls[0].arguments[0], {
    userEmail: user.correo, userIdString: String(user._id), _id: { $ne: 'actual' },
  });
});

test('a session remembers only the browser and system it was opened from', async (t) => {
  const create = t.mock.method(AuthSession, 'create', async () => ({}));
  await createAuthSession('ana@example.test', 'u1', CHROME);
  await createAuthSession('ana@example.test', 'u1');
  assert.equal(create.mock.calls[0].arguments[0].device, 'Chrome en Windows');
  assert.equal('device' in create.mock.calls[1].arguments[0], false);
  assert.equal(describeDevice(`${CHROME} Edg/143.0.0.0`), 'Edge en Windows');
  assert.equal(describeDevice('Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 Version/19.0 Mobile/15E148 Safari/604.1'), 'Safari en iPhone');
  assert.equal(describeDevice('curl/8.0'), '');
});
