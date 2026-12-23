'use strict';

const { notifyUser } = require('./consultantNotifications');
const { listNames } = require('../utils/notificationCatalog');

const MAX_ERROR_LENGTH = 300;

function describe(label, results) {
  return results.length
    ? `${label} (${results.length}): ${listNames(results.map(({ agencyName }) => agencyName)) || 'sin nombre'}.`
    : '';
}

function getReason(job) {
  return job.error ? `Motivo: ${job.error.slice(0, MAX_ERROR_LENGTH)}` : '';
}

function buildMailNotice(job, period) {
  const withStatus = (status) => (job.results || []).filter((result) => result.status === status);
  const sent = withStatus('sent').length;
  const unknown = withStatus('unknown');
  const cancelled = withStatus('cancelled');
  if (sent === job.total) {
    return {
      type: 'process_completed',
      title: job.total === 1 ? `Correo enviado (${period})` : `Se enviaron los ${job.total} correos (${period})`,
      details: [`Plantilla: ${job.templateName}.`],
    };
  }
  return {
    type: sent || unknown.length ? 'process_issues' : 'process_failed',
    title: sent
      ? `Se enviaron ${sent} de ${job.total} correos (${period})`
      : unknown.length
        ? `No se pudo confirmar el envío de correos (${period})`
        : `No se envió ningún correo (${period})`,
    details: [
      `Plantilla: ${job.templateName}.`,
      describe('Fallaron', withStatus('failed')),
      describe('Sin confirmar, revisa Elementos enviados en Gmail', unknown),
      describe('Quedaron sin enviar', cancelled),
      cancelled.length ? getReason(job) : '',
    ],
  };
}

function buildAgencyNotice(job, period) {
  const name = job.jobType === 'integrity' ? 'Verificación de archivos' : 'Actualización de archivos';
  const processed = `${job.completed} de ${job.total} agencias procesadas.`;
  if (job.status === 'failed') {
    return {
      type: 'process_failed',
      title: `${name} detenida (${period})`,
      details: [processed, getReason(job)],
    };
  }
  const withStatus = (status) => (job.results || []).filter((result) => result.status === status);
  const hasIssues = job.status === 'completed_with_issues';
  return {
    type: hasIssues ? 'process_issues' : 'process_completed',
    title: `${name} terminada${hasIssues ? ' con pendientes' : ''} (${period})`,
    details: [
      processed,
      describe('No se pudieron revisar', withStatus('failed')),
      describe('Requieren atención', withStatus('issues')),
    ],
  };
}

function buildProcessNotice(kind, job) {
  const period = `${String(job.month).padStart(2, '0')}/${job.year}`;
  const { type, title, details } = (kind === 'mail' ? buildMailNotice : buildAgencyNotice)(job, period);
  return {
    title,
    message: details.filter(Boolean).join(' '),
    notificationType: type,
    actionUrl: kind === 'mail' ? '/historial-correos' : '/dashboard',
  };
}

/** Avisa solo a quien inició el proceso; antes el resultado de cada trabajo le llegaba a todos. */
function notifyProcessFinished(kind, job) {
  return notifyUser({
    ...buildProcessNotice(kind, job),
    userId: job.owner,
    threadKey: `process:${job._id}`,
    idempotencyKey: `process:${job._id}:${job.status}:${Date.now()}`,
  });
}

module.exports = { buildProcessNotice, notifyProcessFinished };
