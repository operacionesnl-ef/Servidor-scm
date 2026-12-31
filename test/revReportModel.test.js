'use strict';

const assert = require('node:assert/strict');
const crypto = require('node:crypto');
const test = require('node:test');
const mongoose = require('mongoose');
const RevReport = require('../src/formatosGeneradores/rev/models/RevReport');
const controller = require('../src/formatosGeneradores/rev/controllers/revController');
const { canSavePeriod } = require('../src/utils/reportPeriodAccess');

function makeReport(extinguisher) {
  const userId = new mongoose.Types.ObjectId();
  return new RevReport({
    reportId: `REV-${crypto.randomUUID()}`,
    idempotencyKey: crypto.randomUUID(),
    agencyId: new mongoose.Types.ObjectId(),
    agencyNameSnapshot: 'Sucursal de prueba',
    generalData: { inspectionDate: '2026-11-05', responsible: 'Responsable' },
    extinguishers: Array.isArray(extinguisher) ? extinguisher : [extinguisher],
    createdBy: userId,
    updatedBy: userId,
  });
}

test('REV stores an exclusive type, numeric capacity and configured inspection choices', async () => {
  const report = makeReport({
    n: 1,
    pqs: '1',
    capacidad: 4.5,
    pintura: '2',
    manometro: 'NA',
    status: 'En buen estado',
    ubicacion: 'Show room',
  });

  await report.validate();
  assert.equal(report.extinguishers[0].capacidad, 4.5);
  assert.equal(report.extinguishers[0].ubicacion, 'Show room');
  assert.equal(report.extinguishers[0].observaciones, 'Sin Observaciones');

  report.extinguishers[0].status = 'Próximo a vencer';
  await report.validate();
  report.extinguishers[0].status = 'Vencido';
  await report.validate();
});

test('REV rejects multiple extinguisher types and accepts free-text locations', async () => {
  const multipleTypes = makeReport({ n: 1, pqs: '1', co2: '1' });
  await assert.rejects(multipleTypes.validate(), /Solo se puede seleccionar un tipo de extintor/);

  const freeTextLocation = makeReport({ n: 1, ubicacion: 'Pasillo norte, junto al acceso' });
  await freeTextLocation.validate();
  assert.equal(freeTextLocation.extinguishers[0].ubicacion, 'Pasillo norte, junto al acceso');
});

test('REV limits each report to 100 extinguishers', async () => {
  const report = makeReport(Array.from({ length: 101 }, (_, index) => ({ n: index + 1 })));
  await assert.rejects(report.validate(), /máximo de 100 extintores/);
});

test('only admin and developer can save REV reports for previous periods', () => {
  assert.equal(canSavePeriod({ rol: 'admin' }, '2026-10-01', '2026-11'), true);
  assert.equal(canSavePeriod({ rol: 'developer' }, '2026-10-01', '2026-11'), true);
  assert.equal(canSavePeriod({ rol: 'consultor' }, '2026-10-01', '2026-11'), false);
  assert.equal(canSavePeriod({ rol: 'consultor' }, '2026-11-01', '2026-11'), true);
});

test('all supported roles can save reports for the current period', () => {
  for (const rol of ['admin', 'developer', 'user', 'consultor', 'organizador']) {
    assert.equal(canSavePeriod({ rol }, '2026-11-01', '2026-11'), true, rol);
  }
});

test('allows every role to reach current-period REV updates', async () => {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Mexico_City',
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(new Date());
  const inspectionDate = `${parts.find(({ type }) => type === 'year')?.value}-${parts.find(({ type }) => type === 'month')?.value}-01`;

  for (const rol of ['user', 'organizador', 'consultor']) {
    const response = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      json(body) { this.body = body; return this; },
    };
    await controller.updateRevReport({
      user: { _id: new mongoose.Types.ObjectId(), rol },
      revReport: {
        revision: 3,
        generalData: { inspectionDate },
      },
      body: { expectedRevision: 2 },
    }, response, (error) => { throw error; });

    assert.equal(response.statusCode, 409, `${rol} should pass report edit authorization`);
  }
});

test('denies non-admin users from editing previous-period REV reports', async () => {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Mexico_City',
    year: 'numeric',
    month: '2-digit',
  }).formatToParts(new Date());
  const previousDate = new Date(Date.UTC(
    Number(parts.find(({ type }) => type === 'year')?.value),
    Number(parts.find(({ type }) => type === 'month')?.value) - 2,
    1,
  )).toISOString().slice(0, 10);
  const response = {
    statusCode: 200,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
  await controller.updateRevReport({
    user: { _id: new mongoose.Types.ObjectId(), rol: 'user' },
    revReport: {
      revision: 3,
      generalData: { inspectionDate: previousDate },
    },
    body: { expectedRevision: 2 },
  }, response, (error) => { throw error; });

  assert.equal(response.statusCode, 403);
});

test('allows only the consultant who created a REV to request its Excel', async () => {
  const creatorId = new mongoose.Types.ObjectId();
  const otherConsultantId = new mongoose.Types.ObjectId();
  const report = {
    createdBy: creatorId,
    revision: 3,
  };

  for (const [userId, expectedStatus] of [
    [creatorId, 409],
    [otherConsultantId, 403],
  ]) {
    const response = {
      statusCode: 200,
      status(code) { this.statusCode = code; return this; },
      json(body) { this.body = body; return this; },
    };
    await controller.queueRevExcel({
      body: { expectedRevision: 2 },
      revReport: report,
      user: { _id: userId, rol: 'consultor' },
    }, response, (error) => { throw error; });

    assert.equal(response.statusCode, expectedStatus);
  }
});
