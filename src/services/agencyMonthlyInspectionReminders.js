'use strict';

const Agency = require('../models/Agency');
const AgencyMonthlyInspection = require('../models/AgencyMonthlyInspection');
const { getMexicoPeriod } = require('../utils/notificationUtils');

function getPeriodKey(now) {
  const { year, month } = getMexicoPeriod(now);
  return `${year}-${String(month).padStart(2, '0')}`;
}

/** Abre el registro de inspección del mes de cada agencia activa con consultor. No envía avisos. */
async function ensureMonthlyInspections(now = new Date()) {
  const period = getPeriodKey(now);
  const [agencies, existing] = await Promise.all([
    Agency.find({ status: 'activa', consultantId: { $ne: null } }).select('_id').lean(),
    AgencyMonthlyInspection.distinct('agencyId', { period }),
  ]);
  const existingIds = new Set(existing.map(String));
  const missing = agencies.filter(({ _id }) => !existingIds.has(String(_id)));
  for (const { _id } of missing) {
    await AgencyMonthlyInspection.updateOne(
      { agencyId: _id, period },
      { $setOnInsert: { authorizationStatus: 'pending', visitStatus: 'pending' } },
      { upsert: true, setDefaultsOnInsert: true },
    );
  }
  return { agencies: agencies.length, created: missing.length, period };
}

module.exports = { ensureMonthlyInspections };
