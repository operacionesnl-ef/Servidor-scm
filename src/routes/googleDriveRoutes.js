'use strict';

const express = require('express');
const requireAuth = require('../middlewares/requireAuth');
const requireAdminOrDeveloper = require('../middlewares/requireAdminOrDeveloper');
const {
  completeGoogleDriveAuthorization,
  getGoogleDriveStatus,
  startGoogleDriveAuthorization,
} = require('../controllers/googleDriveController');
const {
  getAutomaticRefreshStatus,
  getDriveSyncEvents,
  getDriveSyncStatus,
  initializeDriveWatch,
  requestDriveSync,
  renewDriveWatch,
} = require('../controllers/driveSyncController');

const router = express.Router();

router.use(requireAuth, requireAdminOrDeveloper);
router.get('/auth', startGoogleDriveAuthorization);
router.get('/callback', completeGoogleDriveAuthorization);
router.get('/status', getGoogleDriveStatus);
router.post('/watch/initialize', initializeDriveWatch);
router.post('/watch/renew', renewDriveWatch);
router.get('/watch/status', getDriveSyncStatus);
router.post('/watch/sync', requestDriveSync);
router.get('/automatic-refresh/status', getAutomaticRefreshStatus);
router.get('/automatic-refresh/events', getDriveSyncEvents);

module.exports = router;
