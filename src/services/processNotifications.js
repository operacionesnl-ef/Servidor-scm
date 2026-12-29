'use strict';

const { notifyUser } = require('./consultantNotifications');
const { listNames } = require('../utils/notificationCatalog');

const MAX_ERROR_LENGTH = 300;
const MAX_LINKED_AGENCIES = 40;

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

/** Una frase por motivo, con cada agencia y sus formatos: «ALTA DELICIAS (ANX, FOR)». */
function describeFailures(failures) {
  const byReason = new Map();
  failures.forEach(({ agencyName, code, name, error }) => {
    const agencies = byReason.get(error) || new Map();
    const label = agencyName || name || 'Archivo sin nombre';
    agencies.set(label, [...(agencies.get(label) || []), ...(agencyName ? [code || name] : [])]);
    byReason.set(error, agencies);
  });
  return [...byReason].map(([error, agencies]) => {
    const names = [...agencies].map(([label, files]) => (files.length ? `${label} (${files.join(', ')})` : label));
    return `Con problemas: ${names.join('; ')}. Motivo: ${error}`;
  });
}

function buildErickNotice(job, period) {
  if (job.status === 'failed') {
    return { type: 'process_failed', title: `No se generó la Carpeta Erick (${period})`, details: [getReason(job)] };
  }
  const failures = job.failures || [];
  const agencyIds = [...new Set(failures.map(({ agencyId }) => agencyId).filter(Boolean))].slice(0, MAX_LINKED_AGENCIES);
  return {
    type: failures.length ? 'process_issues' : 'process_completed',
    title: `Carpeta Erick generada${failures.length ? ' con pendientes' : ''} (${period})`,
    details: [
      `${job.copied + job.replaced + job.unchanged} archivos en la carpeta.`,
      ...describeFailures(failures),
    ],
    // Archivos abre en el período del proceso y solo con las agencias por revisar.
    actionUrl: `/archivos?${new URLSearchParams({
      periodo: job.period, ...(agencyIds.length ? { agencia: agencyIds.join(',') } : {}),
    })}`,
  };
}

const NOTICES = {
  mail: { build: buildMailNotice, actionUrl: '/historial-correos' },
  agency: { build: buildAgencyNotice, actionUrl: '/dashboard' },
  erick: { build: buildErickNotice, actionUrl: '/archivos' },
};

function buildProcessNotice(kind, job) {
  const [year, month] = job.period ? job.period.split('-') : [job.year, String(job.month).padStart(2, '0')];
  const { build, actionUrl } = NOTICES[kind] || NOTICES.agency;
  const { type, title, details, actionUrl: ownUrl } = build(job, `${month}/${year}`);
  return {
    title,
    message: details.filter(Boolean).join(' '),
    notificationType: type,
    actionUrl: ownUrl || actionUrl,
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
