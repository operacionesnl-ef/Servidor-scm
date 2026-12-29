'use strict';

const Agency = require('../models/Agency');
const AgencyMonthlyFiles = require('../models/AgencyMonthlyFiles');
const AgencyMonthlyInspection = require('../models/AgencyMonthlyInspection');
const Subscription = require('../models/Subscription');
const User = require('../models/User');
const pushNotificationService = require('./pushNotificationService');
const { getAgencyConsultants } = require('../utils/agencyConsultants');
const { getMexicoPeriod, getMissingCurrentReportCodes } = require('../utils/notificationUtils');
const { isDaytime } = require('../utils/pushSchedule');
const { isTopicMuted } = require('../utils/notificationCatalog');

const CHECK_INTERVAL_MS = 15 * 60 * 1000;
const RECIPIENT_ROLES = ['admin', 'developer', 'consultor'];
const MONTHS = [
  'enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio',
  'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre',
];
let lastCheckedPeriod = '';
let lastCheckedAt = 0;
let dispatchPromise = null;

function getPeriodKey(now) {
  const { year, month } = getMexicoPeriod(now);
  return {
    year,
    month,
    key: `${year}-${String(month).padStart(2, '0')}`,
  };
}

function addCount(counts, key, field) {
  const current = counts.get(key) || { files: 0, visits: 0 };
  counts.set(key, { ...current, [field]: current[field] + 1 });
}

function buildDigest({ files, visits }, period) {
  const parts = [
    files ? `${files} agencia${files === 1 ? '' : 's'} con archivos por actualizar` : '',
    visits ? `${visits} visita${visits === 1 ? '' : 's'} por realizar` : '',
  ].filter(Boolean);
  return {
    title: `Pendientes de ${MONTHS[period.month - 1]}`,
    body: `Tienes ${parts.join(' y ')}.`,
    url: '/notificaciones',
    tag: `agency-reminder-${period.key}`,
    type: 'pending_files',
  };
}

async function dispatchForPeriod(now, period) {
  const [agencies, monthlyRecords, completedVisits, users] = await Promise.all([
    Agency.find({ status: 'activa' })
      .select('_id nombre consultantId auxiliaryConsultantId status archivos reviewPeriods')
      .lean(),
    AgencyMonthlyFiles.find({ period: period.key })
      .select('agencyId archivos')
      .lean(),
    AgencyMonthlyInspection.distinct('agencyId', { period: period.key, visitStatus: 'completed' }),
    User.find({ status: 'activo', rol: { $in: RECIPIENT_ROLES } })
      .select('_id rol lastPushReminderPeriod mutedPushTopics')
      .lean(),
  ]);
  const filesByAgency = new Map(monthlyRecords.map((record) => [
    String(record.agencyId),
    record.archivos || {},
  ]));
  const visitedAgencyIds = new Set(completedVisits.map(String));
  const countsByConsultant = new Map();
  let globalMissingCount = 0;

  for (const agency of agencies) {
    const agencyWithPeriodFiles = {
      ...agency,
      archivos: filesByAgency.get(String(agency._id)) || {},
    };
    const isMissingFiles = getMissingCurrentReportCodes(
      agencyWithPeriodFiles, period.year, period.month,
    ).length > 0;
    if (isMissingFiles) globalMissingCount += 1;
    for (const { id } of getAgencyConsultants(agency)) {
      if (isMissingFiles) addCount(countsByConsultant, id, 'files');
      if (!visitedAgencyIds.has(String(agency._id))) addCount(countsByConsultant, id, 'visits');
    }
  }

  let sent = 0;
  for (const user of users) {
    const userId = user._id;
    const counts = user.rol === 'consultor'
      ? countsByConsultant.get(String(userId)) || { files: 0, visits: 0 }
      : { files: globalMissingCount, visits: 0 };
    if ((!counts.files && !counts.visits) || user.lastPushReminderPeriod === period.key) continue;
    if (isTopicMuted(user, 'pendientes')) continue;
    if (!await Subscription.exists({ userId })) continue;

    const claimed = await User.findOneAndUpdate(
      { _id: userId, lastPushReminderPeriod: { $ne: period.key } },
      { $set: { lastPushReminderPeriod: period.key } },
      { new: true },
    );
    if (!claimed) continue;

    try {
      const result = await pushNotificationService.sendPushToUser(userId, buildDigest(counts, period));
      if (result.sent) {
        sent += 1;
      } else {
        await User.updateOne(
          { _id: userId, lastPushReminderPeriod: period.key },
          { $unset: { lastPushReminderPeriod: 1 } },
        );
      }
    } catch (error) {
      await User.updateOne(
        { _id: userId, lastPushReminderPeriod: period.key },
        { $unset: { lastPushReminderPeriod: 1 } },
      );
      throw error;
    }
  }

  return { sent, period: period.key, pendingAgencies: globalMissingCount };
}

/** Un solo recordatorio al mes por persona, con todo lo pendiente y siempre de día. */
function dispatchMonthlyReportReminders(now = new Date()) {
  const period = getPeriodKey(now);
  if (!isDaytime(now)) return Promise.resolve({ sent: 0, period: period.key, skipped: true });
  if (
    lastCheckedPeriod === period.key
    && now.getTime() - lastCheckedAt < CHECK_INTERVAL_MS
  ) {
    return Promise.resolve({ sent: 0, period: period.key, skipped: true });
  }
  if (dispatchPromise) return dispatchPromise;

  dispatchPromise = dispatchForPeriod(now, period)
    .then((result) => {
      lastCheckedPeriod = period.key;
      lastCheckedAt = now.getTime();
      return result;
    })
    .finally(() => { dispatchPromise = null; });
  return dispatchPromise;
}

module.exports = {
  CHECK_INTERVAL_MS,
  dispatchMonthlyReportReminders,
};
