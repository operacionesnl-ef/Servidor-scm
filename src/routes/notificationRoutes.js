'use strict';

const express = require('express');
const requireAuth = require('../middlewares/requireAuth');
const requireDeveloper = require('../middlewares/requireDeveloper');
const {
  getNotifications,
  hideNotificationFromQuickView,
  markAllNotificationsRead,
  markNotificationRead,
  streamNotificationEvents,
} = require('../controllers/notificationController');
const {
  deleteScheduledNotice,
  getAnnouncements,
  getReaders,
  publishGlobalNotification,
  setScheduledNoticeStatus,
  updateScheduledNotice,
  withdrawAnnouncement,
} = require('../controllers/announcementController');

const router = express.Router();

router.use(requireAuth);
router.get('/events', streamNotificationEvents);
router.get('/', getNotifications);
router.patch('/read', markAllNotificationsRead);
router.patch('/quick/:id/hide', hideNotificationFromQuickView);
router.patch('/:id/read', markNotificationRead);

router.use('/broadcast', requireDeveloper);
router.get('/broadcast', getAnnouncements);
router.post('/broadcast', publishGlobalNotification);
router.put('/broadcast/scheduled/:id', updateScheduledNotice);
router.patch('/broadcast/scheduled/:id', setScheduledNoticeStatus);
router.delete('/broadcast/scheduled/:id', deleteScheduledNotice);
router.get('/broadcast/:id/readers', getReaders);
router.patch('/broadcast/:id/withdraw', withdrawAnnouncement);

module.exports = router;
