'use strict';

const express = require('express');
const requireAuth = require('../middlewares/requireAuth');
const requireAdminOrDeveloper = require('../middlewares/requireAdminOrDeveloper');
const {
  runRmeAutoScheduleNow,
  getRmeAutoSchedule,
  updateRmeAutoSchedule,
  getDashboard,
  getGenerationJobs,
  getSystemMetrics,
  getSystemServices,
  getExportCollections,
  exportCollection,
  exportFullDatabase,
} = require('../controllers/adminController');

const router = express.Router();

router.use(requireAuth, requireAdminOrDeveloper);
router.get('/dashboard', getDashboard);
router.get('/system', getSystemMetrics);
router.get('/system/services', getSystemServices);
router.get('/generation-jobs', getGenerationJobs);
router.get('/rme-auto-schedule', getRmeAutoSchedule);
router.put('/rme-auto-schedule', updateRmeAutoSchedule);
router.post('/rme-auto-schedule/run', runRmeAutoScheduleNow);
router.get('/exports', getExportCollections);
router.get('/exports/database', exportFullDatabase);
router.get('/exports/:collection', exportCollection);

module.exports = router;
