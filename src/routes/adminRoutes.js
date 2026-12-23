'use strict';

const express = require('express');
const requireAuth = require('../middlewares/requireAuth');
const requireAdminOrDeveloper = require('../middlewares/requireAdminOrDeveloper');
const requireAdministration = require('../middlewares/requireAdministration');
const requireDeveloper = require('../middlewares/requireDeveloper');
const {
  runRmeAutoScheduleNow,
  getRmeAutoSchedule,
  updateRmeAutoSchedule,
  getDashboard,
  getGenerationJobs,
  getSystemMetrics,
  getSystemServices,
  getDatabaseOverview,
  getSettingsOverview,
  getExportCollections,
  exportCollection,
  exportFullDatabase,
} = require('../controllers/adminController');

const router = express.Router();

router.use(requireAuth, requireAdminOrDeveloper);
router.get('/dashboard', getDashboard);
router.get('/system', getSystemMetrics);
router.get('/system/services', getSystemServices);
router.get('/database', getDatabaseOverview);
// Las carpetas raíz solo las ve y edita un developer, igual que en sus rutas originales.
router.get('/settings', requireDeveloper, getSettingsOverview);
router.get('/generation-jobs', getGenerationJobs);
router.get('/rme-auto-schedule', getRmeAutoSchedule);
router.put('/rme-auto-schedule', updateRmeAutoSchedule);
router.post('/rme-auto-schedule/run', runRmeAutoScheduleNow);
// Ni completa ni por tabla: el rol Organizador no puede descargar la base.
router.use('/exports', requireAdministration);
router.get('/exports', getExportCollections);
router.get('/exports/database', exportFullDatabase);
router.get('/exports/:collection', exportCollection);

module.exports = router;
