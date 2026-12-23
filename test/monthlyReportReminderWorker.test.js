'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const Agency = require('../src/models/Agency');
const AgencyMonthlyFiles = require('../src/models/AgencyMonthlyFiles');
const AgencyMonthlyInspection = require('../src/models/AgencyMonthlyInspection');
const Subscription = require('../src/models/Subscription');
const User = require('../src/models/User');
const pushNotificationService = require('../src/services/pushNotificationService');
const { dispatchMonthlyReportReminders } = require('../src/services/monthlyReportReminderWorker');

function listQuery(items) {
  return {
    select() { return this; },
    lean: async () => items,
  };
}

test('monthly report pushes are grouped per audience and dispatched once outside feed reads', async () => {
  const originalMethods = {
    agencyFind: Agency.find,
    monthlyFilesFind: AgencyMonthlyFiles.find,
    inspectionDistinct: AgencyMonthlyInspection.distinct,
    subscriptionExists: Subscription.exists,
    userFind: User.find,
    userFindOneAndUpdate: User.findOneAndUpdate,
    sendPushToUser: pushNotificationService.sendPushToUser,
  };
  const deliveries = [];

  Agency.find = () => listQuery([
    { _id: 'agency-1', status: 'activa', consultantId: 'consultant-1' },
    { _id: 'agency-2', status: 'activa', consultantId: 'consultant-1', auxiliaryConsultantId: 'consultant-2' },
  ]);
  AgencyMonthlyFiles.find = () => listQuery([]);
  AgencyMonthlyInspection.distinct = async () => ['agency-1'];
  User.find = () => listQuery([
    { _id: 'admin-1', rol: 'admin' },
    { _id: 'consultant-1', rol: 'consultor' },
    { _id: 'consultant-2', rol: 'consultor' },
    { _id: 'muted-admin', rol: 'admin', mutedPushTopics: ['pendientes'] },
  ]);
  Subscription.exists = async () => true;
  User.findOneAndUpdate = async () => ({ _id: 'claimed-user' });
  pushNotificationService.sendPushToUser = async (userId, payload) => {
    deliveries.push({ userId: String(userId), payload });
    return { sent: true };
  };

  try {
    const night = await dispatchMonthlyReportReminders(new Date('2026-10-15T09:00:00.000Z'));
    assert.equal(night.skipped, true);
    assert.equal(deliveries.length, 0);
    const now = new Date('2026-10-15T15:00:00.000Z');
    const result = await dispatchMonthlyReportReminders(now);
    const duplicate = await dispatchMonthlyReportReminders(now);

    assert.equal(result.pendingAgencies, 2);
    assert.equal(result.sent, 3);
    assert.equal(deliveries.length, 3);
    const getBody = (id) => deliveries.find(({ userId }) => userId === id).payload.body;
    assert.equal(getBody('consultant-1'), 'Tienes 2 agencias con archivos por actualizar y 1 visita por realizar.');
    assert.equal(getBody('consultant-2'), 'Tienes 1 agencia con archivos por actualizar y 1 visita por realizar.');
    assert.equal(getBody('admin-1'), 'Tienes 2 agencias con archivos por actualizar.');
    assert.equal(deliveries[0].payload.title, 'Pendientes de octubre');
    assert.equal(duplicate.skipped, true);
    assert.equal(deliveries[0].payload.url, '/notificaciones');
  } finally {
    Agency.find = originalMethods.agencyFind;
    AgencyMonthlyFiles.find = originalMethods.monthlyFilesFind;
    AgencyMonthlyInspection.distinct = originalMethods.inspectionDistinct;
    Subscription.exists = originalMethods.subscriptionExists;
    User.find = originalMethods.userFind;
    User.findOneAndUpdate = originalMethods.userFindOneAndUpdate;
    pushNotificationService.sendPushToUser = originalMethods.sendPushToUser;
  }
});
