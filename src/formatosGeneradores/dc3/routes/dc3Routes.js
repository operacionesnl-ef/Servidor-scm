'use strict';

const express = require('express');
const requireAuth = require('../../../middlewares/requireAuth');
const {
  generateBulk,
  generateFromExcel,
  generateIndividual,
  getCourses,
  getDc3,
  getDetail,
  getDrive,
  getStats,
  getVersions,
  getWorkerStatus,
  prioritizeExcelQueue,
  cancelExcelBatch,
  receiveDc3Excel,
  retry,
} = require('../controllers/dc3Controller');

const router = express.Router();
const requireDc3Admin = (req, res, next) => {
  if (!['admin', 'developer'].includes(req.user?.rol)) {
    return res.status(403).json({ success: false, message: 'Se requiere acceso de administrador o developer.' });
  }
  return next();
};

router.use(requireAuth, requireDc3Admin);
router.get('/stats', getStats);
router.get('/worker-status', getWorkerStatus);
router.get('/courses', getCourses);
router.get('/jobs/:jobId/drive', getDrive);
router.post('/jobs/batches/:batchId/cancel', cancelExcelBatch);
router.post('/jobs/prioritize-excel', prioritizeExcelQueue);
router.post('/jobs/:jobId/retry', retry);
router.get('/registrations/:id/versions', getVersions);
router.get('/registrations/:id', getDetail);
router.post('/generate-excel', receiveDc3Excel, generateFromExcel);
router.post('/generate-bulk', generateBulk);
router.post('/generate/:inscripcionId', generateIndividual);
router.get('/', getDc3);

module.exports = router;
