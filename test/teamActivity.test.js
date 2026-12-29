'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { buildConsultantActivity, buildTeamActivity } = require('../src/services/teamActivity');

const people = new Map([
  ['ana', { _id: 'ana', nombre: 'Ana Ríos', color: '#0055aa' }],
  ['carlos', { _id: 'carlos', nombre: 'Carlos Ruiz' }],
]);
const agencyNames = new Map(['a1', 'a2', 'a3', 'a4'].map((id) => [id, `Agencia ${id.slice(1)}`]));
let lastId = 0;
const id = () => { lastId += 1; return String(lastId).padStart(24, '0'); };
const history = (action, agencyId, details = {}, values = {}) => ({
  _id: id(), action, agencyId, details, actorId: 'ana', actorName: 'Ana', createdAt: new Date('2026-12-15T18:00:00Z'), ...values,
});
const movement = (modulo, descripcion, values = {}) => ({
  _id: id(), modulo, descripcion, usuario: 'carlos', usuarioNombre: 'Carlos', fecha: new Date('2026-12-15T19:00:00Z'), ...values,
});
const build = (values) => buildTeamActivity({ history: [], movements: [], people, agencyNames, ...values });
const sentences = (items) => items.map(({ title }) => title);

test('each action says who did it, to which agency and the detail that matters', () => {
  const items = build({
    history: [
      history('monthly_visit_scheduled', 'a1', { startAt: '2026-12-18T16:00:00Z' }),
      history('monthly_authorization_updated', 'a1', { from: 'pending', to: 'authorized' }),
      history('monthly_authorization_updated', 'a2', { from: 'pending', to: 'unauthorized' }),
      history('agency_updated', 'a1', { changes: [{ label: 'Correo' }, { label: 'Gerente' }] }),
      history('agency_updated', 'a2', { period: '2026-12', changes: [{ label: 'FOR' }] }),
      history('agency_deleted', 'gone', { name: 'Agencia Vieja' }),
      history('agency_personalization_updated', 'a1'),
    ],
  });
  assert.deepEqual(sentences(items), [
    'Ana Ríos programó la visita a Agencia 1',
    'Ana Ríos autorizó la visita a Agencia 1',
    'Ana Ríos no autorizó la visita a Agencia 2',
    'Ana Ríos actualizó los datos de Agencia 1',
    'Ana Ríos actualizó los archivos de Agencia 2',
    'Ana Ríos eliminó la agencia Agencia Vieja',
  ]);
  assert.match(items[0].detail, /18 dic 2026, 10:00/);
  assert.equal(items[3].detail, 'Cambió: Correo y Gerente');
  assert.equal(items[0].actorPerfil.color, '#0055aa');
  assert.equal(items[4].actionUrl, '/agencias/a2?tab=files');
  assert.equal(items[5].actionUrl, undefined);
});

test('three or more agencies on the same day become one line and newer work makes it unread again', () => {
  const visits = ['a1', 'a2', 'a3'].map((agencyId, index) => history('monthly_visit_completed', agencyId, {}, {
    createdAt: new Date(Date.UTC(2026, 11, 15, 18, index)),
  }));
  const [group, ...others] = build({ history: visits });
  assert.equal(others.length, 0);
  assert.equal(group.title, 'Ana Ríos realizó 3 visitas');
  assert.equal(group.detail, 'Agencia 3, Agencia 2 y Agencia 1');
  assert.equal(group.id, `activities:${visits[2]._id}`);
  assert.equal(group.agencyId, undefined);
  assert.equal(group.relatedItems.length, 3);

  const readIds = new Set([group.id]);
  assert.equal(build({ history: visits, readIds })[0].read, true);
  const later = history('monthly_visit_completed', 'a4', {}, { createdAt: new Date('2026-12-15T20:00:00Z') });
  assert.equal(build({ history: [...visits, later], readIds })[0].read, false);
  assert.equal(build({ history: visits, readSince: new Date('2026-12-16T00:00:00Z') })[0].read, true);
});

test('a deleted group does not come back with the next action, only the new one shows', () => {
  const visits = ['a1', 'a2', 'a3'].map((agencyId, index) => history('monthly_visit_completed', agencyId, {}, {
    createdAt: new Date(Date.UTC(2026, 11, 15, 18, index)),
  }));
  const hiddenIds = new Set([build({ history: visits })[0].id]);
  assert.deepEqual(build({ history: visits, hiddenIds }), []);
  const later = history('monthly_visit_completed', 'a4', {}, { createdAt: new Date('2026-12-15T20:00:00Z') });
  assert.deepEqual(sentences(build({ history: [...visits, later], hiddenIds })), ['Ana Ríos realizó la visita a Agencia 4']);
  const single = build({ history: [visits[0], visits[1]] })[0];
  assert.deepEqual(sentences(build({ history: [visits[0], visits[1]], hiddenIds: new Set([single.id]) })), ['Ana Ríos realizó la visita a Agencia 1']);
});

test('the dashboard keeps every consultant entry, including created files and unknown actions', () => {
  const agencyId = { _id: 'a1', nombre: 'Agencia 1' };
  const entry = (action, details, values) => history(action, agencyId, details, { actorId: people.get('ana'), ...values });
  const items = buildConsultantActivity([
    entry('agency_file_created', { fileCode: 'REV', period: '2026-12' }),
    entry('agency_file_created', { fileCode: 'RP', period: '2026-12' }),
    entry('monthly_visit_completed'),
    entry('monthly_visit_completed'),
    entry('monthly_visit_completed'),
    entry('otra_accion', null, { summary: 'Algo nuevo' }),
    entry('agency_deleted', { name: 'Agencia Vieja' }, { agencyId: null }),
  ]);
  assert.deepEqual(sentences(items), [
    'Ana Ríos creó el archivo REV de Agencia 1',
    'Ana Ríos creó la Bitácora RP de Agencia 1',
    ...Array(3).fill('Ana Ríos realizó la visita a Agencia 1'),
    'Ana Ríos hizo un cambio en Agencia 1',
    'Ana Ríos eliminó la agencia Agencia Vieja',
  ]);
  assert.equal(items[0].detail, 'Período 12/2026');
  assert.equal(items[0].actionUrl, '/agencias/a1?tab=files');
  assert.equal(items[5].detail, 'Algo nuevo');
  assert.equal(items[6].actionUrl, undefined);
  assert.ok(items.every(({ read }) => read));
});

test('repeated edits of the same agency count once a day', () => {
  const items = build({
    history: Array.from({ length: 5 }, () => history('agency_updated', 'a1', { changes: [{ label: 'Correo' }] })),
  });
  assert.deepEqual(sentences(items), ['Ana Ríos actualizó los datos de Agencia 1']);
});

test('movements name what was touched and leave out the noise of capturing a report', () => {
  const report = { accion: 'PUT /api/rep/64b000000000000000000001', agencyId: 'a1' };
  const items = build({
    movements: [
      movement('usuarios', 'Creó un usuario: Luis Mora'),
      movement('reportes', 'Editó un reporte', { ...report, detalle: { input: { status: 'draft' } } }),
      movement('reportes', 'Editó un reporte', { ...report, detalle: { input: { status: 'completed' } } }),
      movement('reportes', 'Subió una foto a un reporte', report),
      movement('reportes', 'Creó un reporte', { accion: 'POST /api/for-aud-amb', agencyId: 'a2' }),
      movement('notificaciones', 'Publicó un aviso global'),
      ...['A', 'B', 'C'].map((name) => movement('plantillas', `Editó una plantilla: ${name}`)),
    ],
  });
  assert.deepEqual(sentences(items), [
    'Carlos Ruiz creó un usuario: Luis Mora',
    'Carlos Ruiz terminó un reporte REP de Agencia 1',
    'Carlos Ruiz creó un reporte FOR de Agencia 2',
    'Carlos Ruiz editó una plantilla 3 veces',
  ]);
  assert.equal(items[0].actionUrl, '/control-usuarios');
  assert.equal(items[3].detail, 'A, B y C');
});
