'use strict';

const assert = require('node:assert/strict');
const { test } = require('node:test');
const { formatEvent, formatRequest, progressBar } = require('../src/utils/consoleLogger');

test('renders job progress and status as a readable console event', () => {
  const output = formatEvent('mail_job.recipient', {
    timestamp: '2026-10-06T15:00:00.000Z',
    completed: 2,
    total: 4,
    agency: 'Agencia Norte',
    status: 'sent',
  }, false);

  assert.match(output, /INFO  Resultado de envío/);
  assert.match(output, /\[█████████░░░░░░░░░\] 50%/);
  assert.match(output, /estado: sent/);
  assert.match(output, /agencia: Agencia Norte/);
});

test('renders agency job progress with current agency and outcome', () => {
  const output = formatEvent('agency_job_progress', {
    timestamp: '2026-10-06T15:00:00.000Z',
    completed: 2,
    total: 4,
    agency: 'Agencia Norte',
    status: 'updated',
    jobId: 'job-123',
  }, false);

  assert.match(output, /Avance de proceso de agencias/);
  assert.match(output, /\[█████████░░░░░░░░░\] 50%/);
  assert.match(output, /estado: updated/);
  assert.match(output, /trabajo: job-123/);
  assert.match(output, /agencia: Agencia Norte/);
});

test('renders document search recovery progress and current Drive root', () => {
  const output = formatEvent('document_search_progress', {
    timestamp: '2026-10-06T15:00:00.000Z',
    runId: 'run-123',
    rootType: 'pdfSoporte',
    scannedItems: 500,
    files: 410,
    folders: 90,
    errors: 2,
  }, false);

  assert.match(output, /Avance de recuperación documental/);
  assert.match(output, /trabajo: run-123/);
  assert.match(output, /raíz: pdfSoporte/);
  assert.match(output, /elementos: 500/);
  assert.match(output, /archivos: 410/);
  assert.match(output, /carpetas: 90/);
  assert.match(output, /incidencias: 2/);
});

test('formats HTTP logs without ANSI escapes and safely flattens terminal controls', () => {
  const output = formatRequest({
    timestamp: '2026-10-06T15:00:00.000Z',
    method: 'GET',
    path: '/api/status\nFAKE ERROR',
    statusCode: 200,
    durationMs: 24,
    user: { correo: 'ana@example.com' },
    data: { token: '[redacted]' },
  }, false);

  assert.match(output, /GET/);
  assert.match(output, /200/);
  assert.match(output, /24 ms/);
  assert.match(output, /\/api\/status FAKE ERROR/);
  assert.doesNotMatch(output, /\u001b|\nFAKE ERROR/);
});

test('renders safe percentages for empty and bounded progress values', () => {
  assert.equal(progressBar(0, 0), '');
  assert.match(progressBar(-1, 10), /\[░{18}\] 0%/);
  assert.match(progressBar(11, 10), /\[█{18}\] 100%/);
});
