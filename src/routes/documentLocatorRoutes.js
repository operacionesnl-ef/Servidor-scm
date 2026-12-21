'use strict';

const express = require('express');
const requireAuth = require('../middlewares/requireAuth');
const requireDeveloper = require('../middlewares/requireDeveloper');
const {
  ensureAgencyRpBitacoraMonth,
  getAgencyRpBitacoraMonth,
  listAgencyRpBitacoraYears,
  saveAgencyRpBitacoraMonth,
  updateAgencyRpSupportCapture,
} = require('../formatosGeneradores/bitacoras/rpBitacoraController');
const {
  generateAgencyRme,
  getAgencyRmeMonth,
  listAgencyRmeBitacoras,
  previewAgencyRmePlan,
} = require('../formatosGeneradores/bitacoras/rmeBitacoraController');
const {
  createDiscovery,
  createSearchRun,
  downloadProbeReport,
  downloadSearchPreviewReport,
  downloadSearchReport,
  getAgencyDocumentPdfPreview,
  getAgencyDocumentWorkbookPreview,
  saveAgencyDocumentWorkbook,
  getAgencyExplorerWorkspace,
  getAssignment,
  getConfiguration,
  getJob,
  getSearchRun,
  listAssignments,
  updateRmeStart,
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
router.post('/motor-busqueda', requireDeveloper, createSearchRun);
router.post('/motor-busqueda/sondeo', requireDeveloper, downloadSearchPreviewReport);
router.get('/motor-busqueda/:runId', requireDeveloper, getSearchRun);
router.get('/motor-busqueda/:runId/reporte', requireDeveloper, downloadSearchReport);
router.get('/asignaciones', listAssignments);
router.get('/asignaciones/:agencyId/explorador', getAgencyExplorerWorkspace);
router.get('/asignaciones/:agencyId/archivos/:fileId/preview', getAgencyDocumentPdfPreview);
router.get('/asignaciones/:agencyId/workbooks/:fileId', getAgencyDocumentWorkbookPreview);
router.get('/asignaciones/:agencyId/rp-bitacoras', listAgencyRpBitacoraYears);
router.post(
  '/asignaciones/:agencyId/rp-bitacoras/:year/:month/ensure',
  ensureAgencyRpBitacoraMonth,
);
router.get(
  '/asignaciones/:agencyId/rp-bitacoras/:year/:month',
  getAgencyRpBitacoraMonth,
);
router.put(
  '/asignaciones/:agencyId/rp-bitacoras/:year/:month',
  saveAgencyRpBitacoraMonth,
);
router.put('/asignaciones/:agencyId/rp-soportes/:fileId/captura', updateAgencyRpSupportCapture);
router.get('/asignaciones/:agencyId/rme-bitacoras', listAgencyRmeBitacoras);
router.post('/asignaciones/:agencyId/rme-bitacoras/:year/plan', previewAgencyRmePlan);
router.post('/asignaciones/:agencyId/rme-bitacoras/:year/generate', generateAgencyRme);
router.get('/asignaciones/:agencyId/rme-bitacoras/:year/:month', getAgencyRmeMonth);
router.put(
  '/asignaciones/:agencyId/workbooks/:fileId',
  express.raw({ type: '*/*', limit: '5mb' }),
  saveAgencyDocumentWorkbook,
);
router.get('/asignaciones/:agencyId', getAssignment);
router.put('/asignaciones/:agencyId/carpetas', requireDeveloper, updateFolders);
router.put('/asignaciones/:agencyId/aplicabilidad', requireDeveloper, updateApplicability);
router.put('/asignaciones/:agencyId/rme-inicio', requireDeveloper, updateRmeStart);

module.exports = router;
