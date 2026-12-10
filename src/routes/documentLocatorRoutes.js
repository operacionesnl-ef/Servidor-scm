'use strict';

const express = require('express');
const requireAuth = require('../middlewares/requireAuth');
const requireDeveloper = require('../middlewares/requireDeveloper');
const {
  createDiscovery,
  downloadProbeReport,
  getAssignment,
  getConfiguration,
  getJob,
  listAssignments,
  updateApplicability,
  updateConfiguration,
  updateFolders,
} = require('../controllers/documentLocatorController');

const router = express.Router();
const requireDocumentAdmin = (req, res, next) => {
  if (!['admin', 'developer'].includes(req.user?.rol)) {
    return res.status(403).json({ success: false, message: 'Se requiere acceso de administrador o developer.' });
  }
  return next();
};

router.use(requireAuth, requireDocumentAdmin);

router.get('/configuracion', requireDeveloper, getConfiguration);
router.put('/configuracion', requireDeveloper, updateConfiguration);
router.post('/sondeos', requireDeveloper, downloadProbeReport);
router.post('/descubrimientos', createDiscovery);
router.get('/trabajos/:jobId', getJob);
router.get('/asignaciones', listAssignments);
router.get('/asignaciones/:agencyId', getAssignment);
router.put('/asignaciones/:agencyId/carpetas', requireDeveloper, updateFolders);
router.put('/asignaciones/:agencyId/aplicabilidad', requireDeveloper, updateApplicability);

module.exports = router;
