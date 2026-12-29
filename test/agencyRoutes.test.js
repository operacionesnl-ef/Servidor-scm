'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const agencyRoutes = require('../src/routes/agencyRoutes');

test('registers maintenance history before the per-agency history route', () => {
  const paths = agencyRoutes.stack
    .filter((layer) => layer.route)
    .map((layer) => layer.route.path);
  const maintenanceHistoryIndex = paths.indexOf('/maintenance/history');
  const agencyHistoryIndex = paths.indexOf('/:id/history');

  assert.notEqual(maintenanceHistoryIndex, -1);
  assert.notEqual(agencyHistoryIndex, -1);
  assert.ok(
    maintenanceHistoryIndex < agencyHistoryIndex,
    'the static maintenance route must not be handled as an agency ID',
  );
});

test('the history of a person is not handled as an agency ID and only admins can read it', () => {
  const routes = agencyRoutes.stack.filter((layer) => layer.route).map((layer) => layer.route);
  const index = routes.findIndex(({ path }) => path === '/history');
  assert.notEqual(index, -1);
  assert.ok(index < routes.findIndex(({ path }) => path === '/:id'));
  assert.equal(routes[index].stack[0].name, 'requireAdminOrDeveloper');
});
