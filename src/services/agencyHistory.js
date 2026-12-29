'use strict';

const AgencyHistory = require('../models/AgencyHistory');
const { publishNotificationChange } = require('./notificationEvents');

async function recordAgencyHistory({
  agencyId, actor, action, summary, details = null, eventKey,
}) {
  if (!agencyId || !actor?._id || !action || !summary) {
    throw new Error('Agency history requires an agency, actor, action and summary.');
  }
  const entry = await AgencyHistory.create({
    agencyId,
    actorId: actor._id,
    actorName: actor.nombre,
    actorEmail: actor.correo,
    action,
    summary,
    details,
    ...(eventKey ? { eventKey } : {}),
  });
  publishNotificationChange({ admins: true });
  return entry;
}

module.exports = { recordAgencyHistory };
