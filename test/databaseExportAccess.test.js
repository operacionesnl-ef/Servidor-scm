'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const express = require('express');

// Las rutas reales con una sesión simulada; los controladores se sustituyen para no usar MongoDB.
let role;
const authPath = require.resolve('../src/middlewares/requireAuth');
require.cache[authPath] = {
  id: authPath,
  filename: authPath,
  loaded: true,
  exports: (req, res, next) => { req.user = { rol: role }; next(); },
};
const controllerPath = require.resolve('../src/controllers/adminController');
require.cache[controllerPath] = {
  id: controllerPath,
  filename: controllerPath,
  loaded: true,
  exports: new Proxy({}, { get: () => (req, res) => res.json({ ok: true }) }),
};
const adminRoutes = require('../src/routes/adminRoutes');

test('only administrators and developers can download the database', async () => {
  const app = express();
  app.use('/admin', adminRoutes);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => { server.once('listening', resolve); });
  const request = async (path) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/admin${path}`);
    await response.arrayBuffer();
    return response.status;
  };
  const exportsPaths = ['/exports', '/exports/', '/exports/database', '/EXPORTS/database', '/exports/users?format=csv'];
  try {
    for (const [currentRole, expected] of [
      ['developer', 200], ['admin', 200], ['organizador', 403], ['user', 403], ['consultor', 403],
    ]) {
      role = currentRole;
      for (const path of exportsPaths) assert.equal(await request(path), expected, `${currentRole} ${path}`);
    }
    // El resto del panel sigue disponible para el Organizador.
    role = 'organizador';
    for (const path of ['/dashboard', '/system', '/system/services', '/generation-jobs', '/database']) {
      assert.equal(await request(path), 200, path);
    }
  } finally {
    server.close();
    server.closeAllConnections();
  }
});
