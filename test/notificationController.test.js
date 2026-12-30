'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const mongoose = require('mongoose');
const ActivityLog = require('../src/models/ActivityLog');
const Agency = require('../src/models/Agency');
const AgencyHistory = require('../src/models/AgencyHistory');
const AgencyMonthlyFiles = require('../src/models/AgencyMonthlyFiles');
const AgencyMonthlyInspection = require('../src/models/AgencyMonthlyInspection');
const AgencyRefreshJob = require('../src/models/AgencyRefreshJob');
const CalendarEvent = require('../src/models/CalendarEvent');
const ErickFolderJob = require('../src/models/ErickFolderJob');
const MailJob = require('../src/models/MailJob');
const Notification = require('../src/models/Notification');
const Subscription = require('../src/models/Subscription');
const GlobalSetting = require('../src/models/GlobalSetting');
const User = require('../src/models/User');
const webpush = require('web-push');
const { EventEmitter } = require('node:events');
const {
  getNotifications,
  hideNotificationFromQuickView,
  markAllNotificationsRead,
  markNotificationRead,
  streamNotificationEvents,
} = require('../src/controllers/notificationController');
const { publishGlobalNotification } = require('../src/controllers/announcementController');
const { getMexicoPeriod } = require('../src/utils/notificationUtils');
const { publishNotificationChange } = require('../src/services/notificationEvents');

function listQuery(items) {
  return {
    select() { return this; },
    sort() { return this; },
    limit() { return this; },
    lean: async () => items,
  };
}

function response() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(body) { this.body = body; return this; },
  };
}

test('notification feed limits process visibility to the authenticated user', async () => {
  const userId = new mongoose.Types.ObjectId();
  const originalMethods = {
    agencyFind: Agency.find,
    monthlyFilesFind: AgencyMonthlyFiles.find,
    globalSettingFindById: GlobalSetting.findById,
    notificationFind: Notification.find,
    refreshFind: AgencyRefreshJob.find,
    mailFind: MailJob.find,
    erickFind: ErickFolderJob.find,
  };
  let refreshFilter;
  let mailFilter;
  let notificationFilter;

  Agency.find = () => listQuery([]);
  AgencyMonthlyFiles.find = () => listQuery([]);
  GlobalSetting.findById = () => ({ lean: async () => ({ year: 2026, month: 8 }) });
  Notification.find = (filter) => {
    notificationFilter = filter;
    return listQuery([]);
  };
  AgencyRefreshJob.find = (filter) => {
    refreshFilter = filter;
    return listQuery([]);
  };
  ErickFolderJob.find = () => listQuery([]);
  MailJob.find = (filter) => {
    mailFilter = filter;
    return listQuery([]);
  };

  try {
    const res = response();
    await getNotifications({ user: { _id: userId, rol: 'user' } }, res, (error) => { throw error; });

    assert.deepEqual(refreshFilter.owner, userId);
    assert.deepEqual(mailFilter.owner, userId);
    assert.equal(notificationFilter.$or[0].audience, 'all');
    assert.equal(notificationFilter.$or[1].audience, 'targeted');
    assert.deepEqual(notificationFilter.$or[1].$or, [{ targetRoles: 'user' }, { targetUserIds: userId }]);
    assert.ok(notificationFilter.$or[1].visibleUntil.$not.$lte, 'withdrawn notices are left out');
    assert.deepEqual(notificationFilter.$or[2], { audience: 'personal', recipientUserId: userId });
    assert.equal(res.body.unreadCount, 0);
    const expectedPeriod = getMexicoPeriod(new Date());
    assert.deepEqual(
      { year: res.body.period.year, month: res.body.period.month },
      expectedPeriod,
    );
  } finally {
    Agency.find = originalMethods.agencyFind;
    AgencyMonthlyFiles.find = originalMethods.monthlyFilesFind;
    GlobalSetting.findById = originalMethods.globalSettingFindById;
    Notification.find = originalMethods.notificationFind;
    AgencyRefreshJob.find = originalMethods.refreshFind;
    MailJob.find = originalMethods.mailFind;
    ErickFolderJob.find = originalMethods.erickFind;
  }
});

test('notification feed exposes administrative process queries only to admin roles', async (t) => {
  t.mock.method(AgencyHistory, 'find', () => listQuery([]));
  t.mock.method(ActivityLog, 'find', () => listQuery([]));
  const originalMethods = {
    agencyFind: Agency.find,
    monthlyFilesFind: AgencyMonthlyFiles.find,
    globalSettingFindById: GlobalSetting.findById,
    notificationFind: Notification.find,
    refreshFind: AgencyRefreshJob.find,
    mailFind: MailJob.find,
    erickFind: ErickFolderJob.find,
  };
  let refreshFilter;
  let notificationFilter;

  Agency.find = () => listQuery([]);
  AgencyMonthlyFiles.find = () => listQuery([]);
  GlobalSetting.findById = () => ({ lean: async () => null });
  Notification.find = (filter) => {
    notificationFilter = filter;
    return listQuery([]);
  };
  AgencyRefreshJob.find = (filter) => {
    refreshFilter = filter;
    return listQuery([]);
  };
  MailJob.find = () => listQuery([]);
  ErickFolderJob.find = () => listQuery([]);

  try {
    const res = response();
    await getNotifications({ user: { _id: 'admin-id', rol: 'admin' } }, res, (error) => { throw error; });

    assert.equal(Object.hasOwn(refreshFilter, 'owner'), false);
    assert.deepEqual(notificationFilter.$or[0].audience, { $in: ['all', 'admin'] });
    assert.deepEqual(notificationFilter.$or[2], { audience: 'personal', recipientUserId: 'admin-id' });
  } finally {
    Agency.find = originalMethods.agencyFind;
    AgencyMonthlyFiles.find = originalMethods.monthlyFilesFind;
    GlobalSetting.findById = originalMethods.globalSettingFindById;
    Notification.find = originalMethods.notificationFind;
    AgencyRefreshJob.find = originalMethods.refreshFind;
    MailJob.find = originalMethods.mailFind;
    ErickFolderJob.find = originalMethods.erickFind;
  }
});

test('consultant feed includes only personal notices addressed to the authenticated consultant', async () => {
  const userId = new mongoose.Types.ObjectId();
  const otherUserId = new mongoose.Types.ObjectId();
  const agencyId = new mongoose.Types.ObjectId();
  const period = getMexicoPeriod(new Date());
  const originalMethods = {
    agencyFind: Agency.find,
    monthlyFilesFind: AgencyMonthlyFiles.find,
    inspectionFind: AgencyMonthlyInspection.find,
    calendarEventFind: CalendarEvent.find,
    globalSettingFindById: GlobalSetting.findById,
    notificationFind: Notification.find,
    refreshFind: AgencyRefreshJob.find,
    mailFind: MailJob.find,
    erickFind: ErickFolderJob.find,
  };
  const notices = [
    {
      _id: new mongoose.Types.ObjectId(),
      title: 'Visita programada',
      message: 'Tu visita está programada.',
      audience: 'personal',
      recipientUserId: userId,
      actionUrl: `/agencias/${agencyId}?tab=inspections`,
      agencyId,
      notificationType: 'visit_scheduled',
      readBy: [],
      createdAt: new Date(),
    },
    {
      _id: new mongoose.Types.ObjectId(),
      title: 'Otro consultor',
      message: 'Aviso privado.',
      audience: 'personal',
      recipientUserId: otherUserId,
      readBy: [],
      createdAt: new Date(),
    },
  ];
  Agency.find = () => listQuery([{ _id: agencyId, nombre: 'Agencia propia', status: 'activa', archivos: {} }]);
  AgencyMonthlyFiles.find = () => listQuery([{
    agencyId,
    archivos: Object.fromEntries(['archivo1', 'archivo2', 'archivo3', 'archivo4'].map((key) => [
      key,
      { driveId: `${key}-drive`, periodYear: period.year, periodMonth: period.month },
    ])),
  }]);
  AgencyMonthlyInspection.find = () => listQuery([]);
  CalendarEvent.find = () => listQuery([]);
  GlobalSetting.findById = () => ({ lean: async () => null });
  Notification.find = () => listQuery(notices);
  AgencyRefreshJob.find = () => listQuery([]);
  MailJob.find = () => listQuery([]);
  ErickFolderJob.find = () => listQuery([]);

  try {
    const res = response();
    await getNotifications({
      query: {},
      user: { _id: userId, rol: 'consultor', readNotificationIds: [], quickViewHiddenNotifications: [] },
    }, res, (error) => { throw error; });

    assert.deepEqual(res.body.items.map((item) => item.title), ['Visita programada']);
    assert.equal(res.body.items[0].category, 'personal');
    assert.equal(res.body.items[0].actionUrl, `/agencias/${agencyId}?tab=inspections`);
    assert.equal(res.body.unreadCount, 1);
  } finally {
    Agency.find = originalMethods.agencyFind;
    AgencyMonthlyFiles.find = originalMethods.monthlyFilesFind;
    AgencyMonthlyInspection.find = originalMethods.inspectionFind;
    CalendarEvent.find = originalMethods.calendarEventFind;
    GlobalSetting.findById = originalMethods.globalSettingFindById;
    Notification.find = originalMethods.notificationFind;
    AgencyRefreshJob.find = originalMethods.refreshFind;
    MailJob.find = originalMethods.mailFind;
    ErickFolderJob.find = originalMethods.erickFind;
  }
});

test('marking a personal notice read is scoped to its recipient', async () => {
  const originalFindOneAndUpdate = Notification.findOneAndUpdate;
  const userId = new mongoose.Types.ObjectId();
  const notificationId = new mongoose.Types.ObjectId();
  let updateFilter;
  Notification.findOneAndUpdate = async (filter) => {
    updateFilter = filter;
    return { _id: notificationId };
  };
  try {
    const res = response();
    await markNotificationRead({
      params: { id: String(notificationId) },
      user: { _id: userId, rol: 'consultor' },
    }, res, (error) => { throw error; });
    assert.deepEqual(updateFilter.$or[2], { audience: 'personal', recipientUserId: userId });
    assert.equal(res.statusCode, 200);
  } finally {
    Notification.findOneAndUpdate = originalFindOneAndUpdate;
  }
});

test('quick notification feed includes every unread item and only three visible read items', async () => {
  const originalMethods = {
    agencyFind: Agency.find,
    monthlyFilesFind: AgencyMonthlyFiles.find,
    globalSettingFindById: GlobalSetting.findById,
    notificationFind: Notification.find,
    refreshFind: AgencyRefreshJob.find,
    mailFind: MailJob.find,
    erickFind: ErickFolderJob.find,
  };
  const notices = [
    { _id: '507f1f77bcf86cd799439001', title: 'Unread 1', message: 'One', severity: 'low', readBy: [], createdAt: new Date('2026-10-06T00:00:00Z') },
    { _id: '507f1f77bcf86cd799439002', title: 'Unread 2', message: 'Two', severity: 'low', readBy: [], createdAt: new Date('2026-10-05T00:00:00Z') },
    ...Array.from({ length: 4 }, (_, index) => ({
      _id: `507f1f77bcf86cd79943900${index + 3}`,
      title: `Read ${index}`,
      message: 'Read notice',
      severity: 'low',
      readBy: ['user-id'],
      createdAt: new Date(Date.UTC(2026, 9, index + 1)),
    })),
  ];
  Agency.find = () => listQuery([]);
  AgencyMonthlyFiles.find = () => listQuery([]);
  GlobalSetting.findById = () => ({ lean: async () => null });
  Notification.find = () => listQuery(notices);
  AgencyRefreshJob.find = () => listQuery([]);
  MailJob.find = () => listQuery([]);
  ErickFolderJob.find = () => listQuery([]);

  try {
    const res = response();
    await getNotifications({
      query: { view: 'quick' },
      user: { _id: 'user-id', rol: 'user', readNotificationIds: [], quickViewHiddenNotifications: ['507f1f77bcf86cd799439001'] },
    }, res, (error) => { throw error; });

    assert.equal(res.body.items.length, 4);
    assert.equal(res.body.items.filter((item) => !item.read).length, 1);
    assert.equal(res.body.items.filter((item) => item.read).length, 3);
    assert.equal(res.body.items.some((item) => item.id === '507f1f77bcf86cd799439001'), false);
    // Lo eliminado ya no cuenta como pendiente de leer.
    assert.equal(res.body.unreadCount, 1);
  } finally {
    Agency.find = originalMethods.agencyFind;
    AgencyMonthlyFiles.find = originalMethods.monthlyFilesFind;
    GlobalSetting.findById = originalMethods.globalSettingFindById;
    Notification.find = originalMethods.notificationFind;
    AgencyRefreshJob.find = originalMethods.refreshFind;
    MailJob.find = originalMethods.mailFind;
    ErickFolderJob.find = originalMethods.erickFind;
  }
});

test('notification SSE broadcasts persisted changes without an initial redundant refresh', async () => {
  const req = new EventEmitter();
  const res = new EventEmitter();
  const writes = [];
  res.destroyed = false;
  res.status = () => res;
  res.set = () => res;
  res.flushHeaders = () => {};
  res.write = (value) => { writes.push(value); return true; };

  streamNotificationEvents(req, res);
  assert.equal(writes.some((event) => event.includes('event: change')), false);
  publishNotificationChange();
  await new Promise((resolve) => setTimeout(resolve, 1100));
  assert.equal(writes.filter((event) => event.includes('event: change')).length, 1);
  res.destroyed = true;
  res.emit('close');
});

test('notification SSE closes clients that cannot keep up with the stream', async () => {
  const res = new EventEmitter();
  let writeCount = 0;
  let destroyCount = 0;
  res.destroyed = false;
  res.status = () => res;
  res.set = () => res;
  res.flushHeaders = () => {};
  res.write = () => {
    writeCount += 1;
    return writeCount === 1;
  };
  res.destroy = () => {
    destroyCount += 1;
    res.destroyed = true;
    res.emit('close');
  };

  streamNotificationEvents({}, res);
  publishNotificationChange();
  await new Promise((resolve) => setTimeout(resolve, 1100));

  assert.equal(destroyCount, 1);
});

test('notification SSE only wakes up the people affected by the change', async () => {
  const open = (user) => {
    const res = new EventEmitter();
    res.writes = [];
    Object.assign(res, {
      destroyed: false, status: () => res, set: () => res, write: (value) => res.writes.push(value) > 0,
    });
    streamNotificationEvents({ user }, res);
    return res;
  };
  const streams = [
    open({ _id: 'u1', rol: 'consultor' }), open({ _id: 'u2', rol: 'consultor' }), open({ _id: 'u3', rol: 'admin' }),
  ];
  const countChanges = () => streams.map(({ writes }) => writes.filter((value) => value.includes('event: change')).length);
  publishNotificationChange({ userId: 'u1' });
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.deepEqual(countChanges(), [1, 0, 0]);
  publishNotificationChange({ admins: true });
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.deepEqual(countChanges(), [1, 0, 1]);
  streams.forEach((res) => res.emit('close'));
});

test('the bell counts everything unread and summarizes the pending groups', async (t) => {
  const user = {
    _id: new mongoose.Types.ObjectId(),
    rol: 'consultor',
    createdAt: new Date('2026-01-01T00:00:00Z'),
  };
  const notice = (title, createdAt, values = {}) => ({
    _id: new mongoose.Types.ObjectId(), title, message: 'Detalle', audience: 'personal', recipientUserId: user._id,
    notificationType: 'process_completed', severity: 'high', readBy: [], createdAt: new Date(createdAt), ...values,
  });
  let filter;
  let momentsFilter;
  const agency = { _id: new mongoose.Types.ObjectId(), nombre: 'Norte', status: 'activa', consultantId: user._id };
  const visit = {
    _id: new mongoose.Types.ObjectId(), type: 'agency_visit', agencyId: agency._id,
    startAt: new Date(Date.now() + 20 * 60_000), reminders: { enabled: true, minutesBefore: [30] },
  };
  t.mock.method(Agency, 'find', () => listQuery([agency]));
  t.mock.method(CalendarEvent, 'find', () => listQuery([visit]));
  t.mock.method(AgencyMonthlyFiles, 'find', () => listQuery([]));
  t.mock.method(AgencyMonthlyInspection, 'find', () => listQuery([]));
  t.mock.method(AgencyRefreshJob, 'find', () => listQuery([]));
  t.mock.method(MailJob, 'find', () => listQuery([]));
  t.mock.method(ErickFolderJob, 'find', () => listQuery([]));
  t.mock.method(Notification, 'find', (value) => {
    if (value.notificationType.$in) {
      momentsFilter = value;
      return listQuery([
        notice('Visita en 24 horas: Norte', new Date(), { notificationType: 'visit_reminder' }),
        notice('Tu visita comienza ahora: Norte', new Date(), { notificationType: 'visit_started', threadKey: `visit:${visit._id}` }),
      ]);
    }
    filter = value;
    return listQuery([
      notice('anterior', '2026-12-19T00:00:00Z'),
      notice('nueva', '2026-12-21T00:00:00Z'),
      notice('leída', '2026-12-22T00:00:00Z', { readBy: [user._id] }),
      ...Array.from({ length: 20 }, (_, index) => notice(`antigua ${index}`, '2026-11-01T00:00:00Z', { readBy: [user._id] })),
    ]);
  });

  const res = response();
  await getNotifications({ query: { view: 'panel' }, user }, res, assert.fail);
  assert.deepEqual(res.body.items.slice(0, 3).map(({ title }) => title), ['leída', 'nueva', 'anterior']);
  assert.equal(res.body.items.length, 20);
  assert.equal(res.body.hasMore, true);
  assert.equal(res.body.pending[0].type, 'pending_files');
  assert.equal(res.body.pending[0].itemCount, 1);
  assert.equal(res.body.pending[0].relatedItems, undefined);
  assert.equal(res.body.unreadCount, 3);
  // Los recordatorios con cuenta regresiva van aparte: ni en la lista ni en el contador.
  assert.deepEqual(res.body.moments.map(({ title }) => title), ['Visita en 24 horas: Norte']);
  assert.deepEqual(res.body.countdowns.map(({ id, agencyName, durationMs }) => [id, agencyName, durationMs]), [[String(visit._id), 'Norte', 30 * 60_000]]);
  assert.ok(Math.abs(res.body.countdowns[0].startsInMs - 20 * 60_000) < 5000);
  assert.ok(filter.notificationType.$nin.includes('visit_reminder_auxiliary'));
  assert.equal(momentsFilter.recipientUserId, user._id);
  assert.ok(Date.now() - momentsFilter.createdAt.$gte.getTime() < 2 * 60 * 1000);
  // Los avisos generales anteriores a su alta no le aparecen de golpe.
  assert.deepEqual(filter.$or[0].createdAt, { $gte: user.createdAt });
});

test('marking everything as read only changes the authenticated user', async (t) => {
  const updates = [];
  t.mock.method(User, 'updateOne', async (...args) => { updates.push(args); });
  const updateMany = t.mock.method(Notification, 'updateMany', async () => ({ modifiedCount: 4 }));
  const user = { _id: 'u1', rol: 'consultor' };

  const res = response();
  await markAllNotificationsRead({ user }, res, assert.fail);
  assert.equal(res.body.updated, 4);
  assert.deepEqual(updateMany.mock.calls[0].arguments[0].$or, [
    { audience: 'all' },
    { audience: 'targeted', $or: [{ targetRoles: 'consultor' }, { targetUserIds: 'u1' }] },
    { audience: 'personal', recipientUserId: 'u1' },
  ]);
  const { year, month } = getMexicoPeriod(new Date());
  const period = `${year}-${String(month).padStart(2, '0')}`;
  assert.deepEqual(updates[0][0], { _id: 'u1' });
  assert.ok(updates[0][1].$set.activityReadAt instanceof Date);
  assert.deepEqual(updates[0][1].$addToSet.readNotificationIds.$each, [
    `pending_files:consultant:u1:${period}`, `pending_schedule:consultant:u1:${period}`,
  ]);
});

test('administrators see what others did, can read it and it stops counting', async (t) => {
  const admin = { _id: new mongoose.Types.ObjectId(), rol: 'admin', createdAt: new Date('2026-01-01T00:00:00Z') };
  const actorId = new mongoose.Types.ObjectId();
  const agencyId = new mongoose.Types.ObjectId();
  const entry = {
    _id: new mongoose.Types.ObjectId(), agencyId, actorId, actorName: 'Carlos', action: 'monthly_visit_completed',
    details: { period: '2026-12' }, createdAt: new Date(),
  };
  let historyFilter;
  t.mock.method(Agency, 'find', (filter) => listQuery(filter._id ? [{ _id: agencyId, nombre: 'Norte' }] : []));
  t.mock.method(User, 'find', () => listQuery([{ _id: actorId, nombre: 'Carlos Ruiz', color: '#123456' }]));
  t.mock.method(AgencyMonthlyFiles, 'find', () => listQuery([]));
  t.mock.method(AgencyRefreshJob, 'find', () => listQuery([]));
  t.mock.method(MailJob, 'find', () => listQuery([]));
  t.mock.method(ErickFolderJob, 'find', () => listQuery([]));
  t.mock.method(Notification, 'find', () => listQuery([]));
  t.mock.method(ActivityLog, 'find', () => listQuery([]));
  t.mock.method(AgencyHistory, 'find', (filter) => {
    historyFilter = filter;
    return listQuery([entry]);
  });
  const update = t.mock.method(User, 'updateOne', async () => ({}));
  const load = async (user) => {
    const res = response();
    await getNotifications({ query: { view: 'panel' }, user }, res, assert.fail);
    return res.body;
  };

  const panel = await load(admin);
  const [item] = panel.items;
  assert.deepEqual(historyFilter.actorId, { $ne: admin._id });
  assert.equal(item.title, 'Carlos Ruiz realizó la visita a Norte');
  assert.equal(item.actorPerfil.color, '#123456');
  assert.equal(item.actionUrl, `/agencias/${agencyId}?tab=inspections`);
  assert.equal(panel.unreadCount, 1);

  const res = response();
  await markNotificationRead({ params: { id: item.id }, user: admin }, res, assert.fail);
  assert.equal(res.statusCode, 200);
  assert.deepEqual(update.mock.calls[0].arguments, [
    { _id: admin._id, readNotificationIds: { $ne: item.id } },
    { $push: { readNotificationIds: { $each: [item.id], $slice: -500 } } },
  ]);
  assert.equal((await load({ ...admin, readNotificationIds: [item.id] })).unreadCount, 0);
  const afterDeleting = await load({ ...admin, quickViewHiddenNotifications: [item.id] });
  assert.equal(afterDeleting.unreadCount, 0);
  assert.equal(afterDeleting.items.length, 0);
});

test('reading the latest notice of a visit also settles the previous ones', async (t) => {
  t.mock.method(Notification, 'findOneAndUpdate', async () => ({ threadKey: 'visit:1' }));
  const updateMany = t.mock.method(Notification, 'updateMany', async () => ({}));
  await markNotificationRead({
    params: { id: '507f1f77bcf86cd799439011' }, user: { _id: 'u1', rol: 'consultor' },
  }, response(), assert.fail);
  assert.deepEqual(updateMany.mock.calls[0].arguments[0], {
    audience: 'personal', recipientUserId: 'u1', threadKey: 'visit:1',
  });
});

test('deleting a notice removes it with the previous ones about the same visit, only for that person', async (t) => {
  const user = { _id: 'u1', rol: 'consultor', quickViewHiddenNotifications: [] };
  const own = { audience: 'personal', recipientUserId: 'u1', threadKey: 'visit:1' };
  t.mock.method(Notification, 'findOne', () => listQuery({ threadKey: 'visit:1' }));
  t.mock.method(Notification, 'find', () => listQuery([{ _id: 'anterior' }, { _id: '507f1f77bcf86cd799439011' }]));
  const update = t.mock.method(User, 'updateOne', async () => ({}));
  const markRead = t.mock.method(Notification, 'updateMany', async () => ({}));
  await hideNotificationFromQuickView({ params: { id: '507f1f77bcf86cd799439011' }, user }, response(), assert.fail);
  assert.deepEqual(update.mock.calls[0].arguments, [
    { _id: 'u1' }, { $addToSet: { quickViewHiddenNotifications: { $each: ['anterior', '507f1f77bcf86cd799439011'] } } },
  ]);
  assert.deepEqual(Notification.find.mock.calls[0].arguments[0], own);
  assert.deepEqual(markRead.mock.calls[0].arguments[0], own);
});

test('hiding more items than the limit forgets the oldest ones instead of failing', async (t) => {
  t.mock.method(Notification, 'findOne', () => listQuery(null));
  t.mock.method(Notification, 'updateMany', async () => ({}));
  const update = t.mock.method(User, 'updateOne', async () => ({}));
  const hidden = Array.from({ length: 1000 }, (_, index) => `reminder:2026-10:${String(index).padStart(24, '0')}`);
  const res = response();
  await hideNotificationFromQuickView({
    params: { id: '507f1f77bcf86cd799439011' }, user: { _id: 'u1', quickViewHiddenNotifications: hidden },
  }, res, assert.fail);
  assert.equal(res.statusCode, 200);
  const saved = update.mock.calls[0].arguments[1].$set.quickViewHiddenNotifications;
  assert.equal(saved.length, 1000);
  assert.equal(saved[0], hidden[1]);
  assert.equal(saved.at(-1), '507f1f77bcf86cd799439011');
});

test('hiding a quick-view item stores its id only on the authenticated user', async () => {
  const originalUpdate = User.updateOne;
  let update;
  User.updateOne = async (...args) => { update = args; return { modifiedCount: 1 }; };

  try {
    const res = response();
    await hideNotificationFromQuickView({
      params: { id: 'reminder:2026-10:507f1f77bcf86cd799439011' },
      user: { _id: 'user-id', quickViewHiddenNotifications: [] },
    }, res, (error) => { throw error; });
    assert.deepEqual(update, [
      { _id: 'user-id' },
      { $addToSet: { quickViewHiddenNotifications: 'reminder:2026-10:507f1f77bcf86cd799439011' } },
    ]);
    assert.equal(res.body.success, true);
  } finally {
    User.updateOne = originalUpdate;
  }
});

test('marking a synthetic reminder as read is stored per user', async () => {
  const originalUpdate = User.updateOne;
  let update;
  User.updateOne = async (...args) => { update = args; return { modifiedCount: 1 }; };

  try {
    const res = response();
    await markNotificationRead({
      params: { id: 'reminder:2026-10:507f1f77bcf86cd799439011' },
      user: { _id: 'user-id' },
    }, res, (error) => { throw error; });
    assert.deepEqual(update, [
      { _id: 'user-id' },
      { $addToSet: { readNotificationIds: 'reminder:2026-10:507f1f77bcf86cd799439011' } },
    ]);
    assert.equal(res.body.success, true);
  } finally {
    User.updateOne = originalUpdate;
  }
});

test('marking a grouped pending notification as read uses its stable group key', async () => {
  const originalUpdate = User.updateOne;
  let update;
  User.updateOne = async (...args) => { update = args; return { modifiedCount: 1 }; };

  try {
    const res = response();
    await markNotificationRead({
      params: { id: 'pending_files:global:2026-10' },
      user: { _id: 'user-id' },
    }, res, (error) => { throw error; });
    assert.deepEqual(update, [
      { _id: 'user-id' },
      { $addToSet: { readNotificationIds: 'pending_files:global:2026-10' } },
    ]);
    assert.equal(res.body.success, true);
  } finally {
    User.updateOne = originalUpdate;
  }
});

test('global announcement endpoint validates and persists developer notices', async (t) => {
  t.mock.method(Notification, 'updateOne', async () => ({ modifiedCount: 1 }));
  const originalCreate = Notification.create;
  const originalUserFind = User.find;
  const originalSubscriptionFind = Subscription.find;
  const originalSendNotification = webpush.sendNotification;
  let savedNotice;
  let recipientFilter;
  let subscriptionFilter;
  const deliveries = [];
  Notification.create = async (payload) => {
    savedNotice = payload;
    return {
      ...payload,
      _id: 'notice-id',
      createdAt: new Date('2026-10-05T12:00:00Z'),
    };
  };
  User.find = (filter) => {
    recipientFilter = filter;
    return listQuery([{ _id: 'active-user-id' }]);
  };
  Subscription.find = (filter) => {
    subscriptionFilter = filter;
    return listQuery([{
      _id: 'device-id',
      endpoint: 'https://push.example/device',
      expirationTime: null,
      keys: { p256dh: 'public-key', auth: 'auth-key' },
    }]);
  };
  webpush.sendNotification = async (subscription, payload) => {
    deliveries.push({ subscription, payload: JSON.parse(payload) });
  };

  try {
    const res = response();
    await publishGlobalNotification({
      user: { _id: 'developer-id' },
      body: { title: '  Mantenimiento  ', message: '  Hoy a las 22:00  ', severity: 'high', audience: 'all' },
    }, res, (error) => { throw error; });

    assert.equal(res.statusCode, 201);
    assert.equal(savedNotice.title, 'Mantenimiento');
    assert.equal(savedNotice.message, 'Hoy a las 22:00');
    assert.equal(savedNotice.createdBy, 'developer-id');
    assert.deepEqual(recipientFilter, { status: 'activo' });
    assert.deepEqual(subscriptionFilter, { userId: { $in: ['active-user-id'] } });
    assert.equal(res.body.push.sent, 1);
    assert.equal(res.body.push.total, 1);
    assert.deepEqual(deliveries[0].payload, {
      title: 'Mantenimiento',
      body: 'Hoy a las 22:00',
      url: '/notificaciones',
      tag: 'announcement-notice-id',
      inFeed: true,
    });

    const adminNotice = response();
    await publishGlobalNotification({
      user: { _id: 'developer-id' },
      body: { title: 'Solo admins', message: 'Mensaje interno.', severity: 'low', audience: 'admin' },
    }, adminNotice, (error) => { throw error; });
    assert.deepEqual(recipientFilter, {
      status: 'activo',
      rol: { $in: ['admin', 'developer'] },
    });

    const invalid = response();
    await publishGlobalNotification({
      user: { _id: 'developer-id' },
      body: { title: '', message: 'Contenido', severity: 'low', audience: 'all' },
    }, invalid, (error) => { throw error; });
    assert.equal(invalid.statusCode, 400);
  } finally {
    Notification.create = originalCreate;
    User.find = originalUserFind;
    Subscription.find = originalSubscriptionFind;
    webpush.sendNotification = originalSendNotification;
  }
});
