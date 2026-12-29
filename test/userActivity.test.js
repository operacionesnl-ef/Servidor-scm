'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const ActivityLog = require('../src/models/ActivityLog');
const Agency = require('../src/models/Agency');
const AgencyHistory = require('../src/models/AgencyHistory');
const AuthSession = require('../src/models/AuthSession');
const User = require('../src/models/User');
const { getUserActivity } = require('../src/controllers/userController');
const { getUsersActivity, listUserActivity } = require('../src/services/userActivity');

const NOW = new Date('2026-12-28T18:00:00Z');
const minutesAgo = (minutes) => new Date(NOW.getTime() - minutes * 60_000);
const newId = () => new mongoose.Types.ObjectId();

function query(result) {
  return {
    select() { return this; }, sort() { return this; }, limit() { return this; }, where() { return this; }, lean: async () => result,
  };
}

function response() {
  return {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

const log = (usuario, at, values = {}) => ({
  _id: newId(), usuario, usuarioNombre: 'Ana', accion: 'PUT /api/agencies/1', descripcion: 'Editó una agencia', modulo: 'agencias', tipo: 'edicion', resultado: 'ok', duracionMs: 100, fecha: at, ...values,
});

test('each user gets their connection and last movement', async (t) => {
  const [online, away, never] = [newId(), newId(), newId()];
  const agencyId = newId();
  t.mock.method(AuthSession, 'find', () => query([
    { userIdString: String(online), lastActivityAt: minutesAgo(20) },
    { userIdString: String(online), lastActivityAt: minutesAgo(1) },
    { userIdString: String(away), lastActivityAt: minutesAgo(12) },
  ]));
  t.mock.method(ActivityLog, 'findOne', ({ usuario }) => query(
    usuario === never ? null : { ultimaFecha: minutesAgo(usuario === away ? 10 : 2) },
  ));
  t.mock.method(ActivityLog, 'find', ({ $and }) => {
    const { usuario } = $and.find((condition) => condition.usuario);
    return query(usuario === online ? [
      // Registro antiguo, sin módulo: se descarta al describirlo.
      log(usuario, minutesAgo(3), { accion: 'PATCH /api/notifications/read', descripcion: undefined, modulo: undefined }),
      log(usuario, minutesAgo(30), { agencyId }),
    ] : []);
  });
  t.mock.method(AgencyHistory, 'find', ({ actorId }) => query(actorId === online ? [
    { _id: newId(), actorId, actorName: 'Ana', agencyId, action: 'agency_updated', summary: 'Cambió el correo', createdAt: minutesAgo(30) },
  ] : []));
  t.mock.method(Agency, 'find', () => query([{ _id: agencyId, nombre: 'Norte' }]));

  const activity = await getUsersActivity([{ _id: online }, { _id: away }, { _id: never }], NOW);

  const first = activity.get(String(online));
  assert.equal(first.online, true);
  assert.deepEqual(first.lastSeenAt, minutesAgo(1));
  assert.equal(first.lastMovement.label, 'Editó una agencia');
  assert.equal(first.lastMovement.summary, 'Cambió el correo');
  assert.equal(first.lastMovement.agencyName, 'Norte');
  assert.deepEqual(activity.get(String(away)), { online: false, lastSeenAt: minutesAgo(10), lastMovement: null });
  assert.deepEqual(activity.get(String(never)), { online: false, lastSeenAt: null, lastMovement: null });
});

test('movements leave out sessions and system events; connections show only sessions', async (t) => {
  const userId = newId();
  const filters = [];
  t.mock.method(ActivityLog, 'find', (filter) => { filters.push(filter); return query([]); });
  const history = t.mock.method(AgencyHistory, 'find', () => query([]));

  await listUserActivity(userId, { view: 'movements', limit: 20, cursor: {} });
  assert.deepEqual(filters[0].$and[1], { modulo: { $nin: ['sesiones', 'notificaciones'] } });
  assert.equal(history.mock.callCount(), 1);

  await listUserActivity(userId, { view: 'connections', limit: 20, cursor: {} });
  assert.deepEqual(filters[1].$and[1], { modulo: 'sesiones' });
  assert.equal(history.mock.callCount(), 1);
});

test('the activity of a user is validated and includes open sessions in connections', async (t) => {
  const user = { _id: newId(), correo: 'ana@example.test' };
  t.mock.method(User, 'findById', (id) => query(String(id) === String(user._id) ? user : null));
  t.mock.method(ActivityLog, 'find', () => query([log(user._id, NOW, { descripcion: 'Inició sesión', modulo: 'sesiones', tipo: 'sesion' })]));
  t.mock.method(AgencyHistory, 'find', () => query([]));
  t.mock.method(AuthSession, 'find', () => query([{ _id: newId(), device: 'Chrome en Windows', createdAt: NOW, lastActivityAt: NOW, tokenHash: 'x' }]));
  const call = async (id, params = {}) => {
    const res = response();
    await getUserActivity({ params: { id: String(id) }, query: params }, res, assert.ifError);
    return res;
  };

  assert.equal((await call('x')).statusCode, 400);
  for (const params of [{ view: 'otra' }, { limit: '0' }, { limit: '101' }, { cursor: 'zzz' }]) {
    assert.equal((await call(user._id, params)).statusCode, 400, JSON.stringify(params));
  }
  assert.equal((await call(newId())).statusCode, 404);

  const { data } = (await call(user._id, { view: 'connections' })).body;
  assert.equal(data.items[0].label, 'Inició sesión');
  assert.equal(data.sessions[0].device, 'Chrome en Windows');
  assert.equal(data.sessions[0].tokenHash, undefined);
  assert.deepEqual((await call(user._id)).body.data.sessions, []);
});
