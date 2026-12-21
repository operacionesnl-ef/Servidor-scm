'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const {
  requestMetricsMiddleware,
  getRequestMetricsSnapshot,
  normalizeEndpoint,
  resetRequestMetricsForTests,
} = require('../src/services/requestMetrics');

function createFakeResponse() {
  const res = new EventEmitter();
  res.statusCode = 200;
  res.writableFinished = false;
  res.written = [];
  res.write = (chunk) => { res.written.push(chunk); return true; };
  res.end = (chunk) => {
    if (chunk) res.written.push(chunk);
    res.writableFinished = true;
    res.emit('finish');
    res.emit('close');
    return res;
  };
  return res;
}

test('normalizeEndpoint collapses ids and numbers and keeps four segments', () => {
  assert.equal(
    normalizeEndpoint('GET', '/api/agencies/65f0c0ffee0123456789abcd/files/2026/10?x=1'),
    'GET /api/agencies/:id/files',
  );
  assert.equal(normalizeEndpoint('POST', '/api/a/b/c/d/e'), 'POST /api/a/b/c');
  assert.equal(normalizeEndpoint('GET', '/'), 'GET /');
});

test('middleware counts requests, bytes in/out, status classes and endpoints', async () => {
  resetRequestMetricsForTests();

  const ok = createFakeResponse();
  requestMetricsMiddleware(
    { method: 'POST', originalUrl: '/api/x/123', url: '/api/x/123', headers: { 'content-length': '10' } },
    ok,
    () => {
      ok.write('héllo');
      ok.end(Buffer.from('1234'));
    },
  );

  const failed = createFakeResponse();
  requestMetricsMiddleware(
    { method: 'GET', originalUrl: '/api/x/999', url: '/api/x/999', headers: {} },
    failed,
    () => {
      failed.statusCode = 500;
      failed.end();
    },
  );

  const snapshot = getRequestMetricsSnapshot();
  assert.equal(snapshot.totals.requests, 2);
  assert.equal(snapshot.totals.inFlight, 0);
  assert.equal(snapshot.totals.responses2xx, 1);
  assert.equal(snapshot.totals.responses5xx, 1);
  assert.equal(snapshot.totals.bytesIn, 10);
  // 'héllo' ocupa 6 bytes en UTF-8 y el buffer 4.
  assert.equal(snapshot.totals.bytesOut, 10);
  assert.equal(snapshot.recent.errorRatePercent, 50);
  assert.equal(snapshot.series.length, 60);
  assert.equal(snapshot.series[59].requests, 2);
  assert.equal(snapshot.endpoints[0].requests, 1);
  assert.equal(snapshot.endpoints.find((endpoint) => endpoint.route === 'POST /api/x/:n').bytesOut, 10);
  assert.equal(snapshot.latency.sampleSize, 2);
});

test('aborted connections are counted separately from completed responses', () => {
  resetRequestMetricsForTests();
  const res = createFakeResponse();
  requestMetricsMiddleware({ method: 'GET', originalUrl: '/api/slow', url: '/api/slow', headers: {} }, res, () => {
    res.emit('close');
  });

  const snapshot = getRequestMetricsSnapshot();
  assert.equal(snapshot.totals.aborted, 1);
  assert.equal(snapshot.totals.requests, 1);
  assert.equal(snapshot.totals.responses2xx, 0);
});
