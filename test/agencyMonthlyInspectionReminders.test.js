'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const Agency = require('../src/models/Agency');
const AgencyMonthlyInspection = require('../src/models/AgencyMonthlyInspection');
const Notification = require('../src/models/Notification');
const pushNotificationService = require('../src/services/pushNotificationService');
const { ensureMonthlyInspections } = require('../src/services/agencyMonthlyInspectionReminders');

test('monthly inspections are opened once per agency-period and without sending notices', async (t) => {
  const agencies = [{ _id: new mongoose.Types.ObjectId() }, { _id: new mongoose.Types.ObjectId() }];
  const existing = [agencies[0]._id];
  const push = t.mock.method(pushNotificationService, 'sendPushToUser', async () => ({}));
  const save = t.mock.method(Notification, 'findOneAndUpdate', async () => ({}));
  t.mock.method(Agency, 'find', () => ({ select() { return this; }, lean: async () => agencies }));
  t.mock.method(AgencyMonthlyInspection, 'distinct', async () => existing);
  t.mock.method(AgencyMonthlyInspection, 'updateOne', async ({ agencyId }) => { existing.push(agencyId); });

  const now = new Date('2026-10-14T16:00:00-06:00');
  assert.deepEqual(await ensureMonthlyInspections(now), { agencies: 2, created: 1, period: '2026-10' });
  assert.deepEqual(await ensureMonthlyInspections(now), { agencies: 2, created: 0, period: '2026-10' });
  assert.equal(push.mock.callCount() + save.mock.callCount(), 0);
});
