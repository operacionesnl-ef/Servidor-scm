'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const User = require('../src/models/User');
const requireAdministration = require('../src/middlewares/requireAdministration');
const { createUser, updateUser, deactivateUser } = require('../src/controllers/userController');

const ID = '507f1f77bcf86cd799439011';
const response = () => ({
  statusCode: 200,
  status(code) { this.statusCode = code; return this; },
  json(body) { this.body = body; return this; },
});
const fail = (error) => { throw error; };

function mockUser(t, rol) {
  const user = {
    _id: ID, nombre: 'Ana', correo: 'ana@example.com', rol, status: 'activo', saved: false,
    async save() { this.saved = true; },
  };
  t.mock.method(User, 'findById', async () => user);
  t.mock.method(User, 'countDocuments', async () => 2);
  return user;
}

const request = (rol, body) => ({ params: { id: ID }, user: { _id: 'actor', rol }, body });

test('user administration admits admin and developer, not organizador', () => {
  for (const [rol, allowed] of [['admin', true], ['developer', true], ['organizador', false], ['user', false]]) {
    const res = response();
    let proceeded = false;
    requireAdministration({ user: { rol } }, res, () => { proceeded = true; });
    assert.equal(proceeded, allowed, rol);
  }
});

test('an admin cannot create a developer', async (t) => {
  const create = t.mock.method(User, 'create', async () => assert.fail('must not create'));
  const res = response();
  await createUser(request('admin', { nombre: 'Ana', correo: 'ana@example.com', rol: 'developer' }), res, fail);
  assert.equal(res.statusCode, 403);
  assert.equal(create.mock.callCount(), 0);
});

test('an admin cannot promote to developer', async (t) => {
  const user = mockUser(t, 'user');
  const res = response();
  await updateUser(request('admin', { rol: 'developer' }), res, fail);
  assert.equal(res.statusCode, 403);
  assert.equal(user.saved, false);
});

test('an admin cannot edit or deactivate a developer', async (t) => {
  const user = mockUser(t, 'developer');
  for (const [action, body] of [[updateUser, { correo: 'otro@example.com' }], [updateUser, { rol: 'user' }], [deactivateUser]]) {
    const res = response();
    await action(request('admin', body), res, fail);
    assert.equal(res.statusCode, 403);
  }
  assert.equal(user.saved, false);
});

test('an admin still manages other accounts and a developer manages developers', async (t) => {
  for (const [actor, target] of [['admin', 'user'], ['developer', 'developer']]) {
    const user = mockUser(t, target);
    const res = response();
    await deactivateUser(request(actor), res, fail);
    assert.equal(res.statusCode, 200);
    assert.equal(user.status, 'inactivo');
    t.mock.restoreAll();
  }
});
