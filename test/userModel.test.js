const assert = require('node:assert/strict');
const { test } = require('node:test');
const User = require('../src/models/User');
const { getUserProfile } = require('../src/utils/userProfile');

test('user role defaults to user and only accepts supported roles', () => {
  const user = new User({ nombre: 'Test', correo: 'test@example.com' });
  assert.equal(user.rol, 'user');

  const rolePath = User.schema.path('rol');
  assert.deepEqual(rolePath.enumValues, ['developer', 'admin', 'user', 'consultor', 'organizador']);
  assert.equal(new User({
    nombre: 'Organizador',
    correo: 'organizador@example.com',
    rol: 'organizador',
  }).validateSync(), undefined);
  assert.equal(new User({ rol: 'owner' }).validateSync().errors.rol.kind, 'enum');
});

test('the profile color defaults to blue, respects the previous field and only accepts six-digit hex values', () => {
  const user = new User({ nombre: 'Consultor', correo: 'consultor@example.com' });
  assert.deepEqual(getUserProfile(user), { color: '#2563eb' });
  user.color = '#0055aa'; // cuenta anterior a `perfil`
  assert.deepEqual(getUserProfile(user), { color: '#0055aa' });
  user.set('perfil.color', '#AA0055');
  assert.deepEqual(getUserProfile(user), { color: '#aa0055' });
  assert.equal(new User({
    nombre: 'Consultora',
    correo: 'consultora@example.com',
    perfil: { color: '#AABBCC' },
  }).validateSync(), undefined);
  assert.ok(new User({
    nombre: 'Color inválido',
    correo: 'color@example.com',
    perfil: { color: 'blue' },
  }).validateSync().errors['perfil.color']);
});