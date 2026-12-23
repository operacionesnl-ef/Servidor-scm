'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const ServerEvent = require('../src/models/ServerEvent');
const {
  buildActivityFilter,
  decodeCursor,
  mergeSameAction,
  parseActivityFilters,
  serializeActivityEntry,
} = require('../src/services/activityFeed');
const { describeActivity, isRoutineRead } = require('../src/utils/activityCatalog');
const { getEventLabel, getEventLevel } = require('../src/utils/serverEventCatalog');
const { logServerEvent } = require('../src/utils/serverLogger');

test('requests are described by what the person did', () => {
  const id = '507f1f77bcf86cd799439011';
  const cases = [
    ['DELETE', `/api/agencies/${id}`, 'agencias', 'eliminacion', 'Eliminó una agencia'],
    ['DELETE', `/api/agencies/tags/${id}`, 'agencias', 'eliminacion', 'Eliminó una etiqueta'],
    ['DELETE', `/api/calendar/events/${id}`, 'visitas', 'eliminacion', 'Eliminó una actividad del calendario'],
    ['GET', '/api/admin/exports/database', 'exportaciones', 'exportacion', 'Descargó la base de datos completa'],
    ['POST', '/api/auth/google', 'sesiones', 'sesion', 'Inició sesión'],
    ['GET', '/api/agencies', 'agencias', 'consulta', 'Consultó agencias'],
  ];
  for (const [method, path, module, type, label] of cases) {
    assert.deepEqual(describeActivity(method, path), { module, type, label });
  }
  assert.equal(isRoutineRead('GET', 'consulta'), true);
  assert.equal(isRoutineRead('GET', 'exportacion'), false);
});

test('records saved before this change are still described', () => {
  const entry = serializeActivityEntry({
    accion: 'DELETE /api/templates/reporte', detalle: { statusCode: 500 },
  });
  assert.equal(entry.label, 'Eliminó una plantilla');
  assert.equal(entry.module, 'plantillas');
  assert.equal(entry.outcome, 'error');
});

test('filters reject invalid values and treat dates as Mexico City days', () => {
  for (const query of [{ userId: 'x' }, { from: 'ayer' }, { outcome: 'mal' }, { level: 'alto' }, { module: '$ne' }]) {
    assert.ok(parseActivityFilters(query).error, JSON.stringify(query));
  }
  const { filters } = parseActivityFilters({ from: '2026-12-01', to: '2026-12-01', q: 'a.b(' });
  assert.equal(filters.from.toISOString(), '2026-12-01T06:00:00.000Z');
  assert.equal(filters.to.toISOString(), '2026-12-02T05:59:59.999Z');
  assert.ok(filters.q.test('A.B('));
  assert.deepEqual(buildActivityFilter({}), {});
});

test('malformed cursors are rejected', () => {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  assert.deepEqual(decodeCursor(undefined), {});
  assert.deepEqual(decodeCursor(encode({ activity: '507f1f77bcf86cd799439011' })), { activity: '507f1f77bcf86cd799439011' });
  for (const value of ['zzz', encode({ otra: '507f1f77bcf86cd799439011' }), encode({ activity: 'x' }), encode(null)]) {
    assert.equal(decodeCursor(value), null);
  }
});

test('a request and the history it wrote are one movement; other changes stay separate', () => {
  const at = (seconds) => new Date(Date.UTC(2026, 11, 23, 12, 0, seconds));
  const actor = { id: 'ana' };
  const history = (label, seconds, values) => ({ source: 'history', label, at: at(seconds), agencyId: 'a1', actor, ...values });
  const request = { source: 'activity', label: 'Editó una agencia', at: at(10), durationMs: 500, outcome: 'ok', agencyId: 'a1', actor };
  const merged = mergeSameAction([
    request,
    history('Se actualizó el teléfono', 10),
    history('Cambio anterior', 5),
    history('Otra persona', 10, { actor: { id: 'beto' } }),
    history('Otra agencia', 10, { agencyId: 'a2' }),
  ]);
  assert.deepEqual(merged.map(({ label }) => label), ['Editó una agencia', 'Cambio anterior', 'Otra persona', 'Otra agencia']);
  assert.equal(merged[0].summary, 'Se actualizó el teléfono');
});

test('any event type is stored with its level, category and cause', async () => {
  const originalCreate = ServerEvent.create;
  const saved = [];
  ServerEvent.create = async (event) => {
    assert.equal(new ServerEvent(event).validateSync(), undefined);
    saved.push(event);
  };
  try {
    await logServerEvent('agency_refresh_failed', { error: 'Sesión vencida', token: 'secreto', intentos: 2 });
    await logServerEvent('evento_futuro', {});
  } finally {
    ServerEvent.create = originalCreate;
  }
  assert.equal(saved[0].level, 'error');
  assert.equal(saved[0].message, 'Sesión vencida');
  assert.equal(saved[0].details.intentos, 2);
  assert.doesNotMatch(JSON.stringify(saved[0]), /secreto/);
  assert.equal(saved[1].e, 'evento_futuro');
  assert.equal(getEventLevel('agency_refresh_failed'), 'error');
  assert.notEqual(getEventLabel('agency_refresh_failed'), 'agency_refresh_failed');
});
