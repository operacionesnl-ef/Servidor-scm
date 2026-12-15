'use strict';

const AgencyHistory = require('../models/AgencyHistory');

async function recordAgencyHistory({ agencyId, actor, action, summary, details = null }) {
  if (!agencyId || !actor?._id || !action || !summary) {
    throw new Error('Agency history requires an agency, actor, action and summary.');
  }
  return AgencyHistory.create({
    agencyId,
    actorId: actor._id,
    actorName: actor.nombre,
    actorEmail: actor.correo,
    action,
    summary,
    details,
  });
}

async function recordGeneratedAgencyFile({
  agencyId,
  actorId,
  fileCode,
  fileName,
  period,
  reportId,
}) {
  if (!actorId) {
    throw new Error('Generated agency file history requires an attributed user.');
  }
  return recordAgencyHistory({
    agencyId,
    actor: { _id: actorId },
    action: 'agency_file_created',
    summary: `Se generó el archivo ${fileCode} de la agencia`,
    details: { fileCode, fileName, period, reportId },
  });
}

module.exports = { recordAgencyHistory, recordGeneratedAgencyFile };
