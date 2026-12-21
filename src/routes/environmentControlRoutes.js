'use strict';

const express = require('express');
const requireAuth = require('../middlewares/requireAuth');
const requireDeveloper = require('../middlewares/requireDeveloper');
const controller = require('../controllers/environmentControlController');

const router = express.Router();

router.use(requireAuth, (req, res, next) => {
  if (!['admin', 'developer'].includes(req.user?.rol)) {
    return res.status(403).json({ success: false, message: 'Se requiere acceso de administrador o developer.' });
  }
  return next();
});

router.get('/configuracion', controller.getConfiguration);
router.put('/configuracion', requireDeveloper, controller.updateConfiguration);
router.post('/sondeos', requireDeveloper, controller.startScan);
router.get('/sondeos/ultimo', controller.getLatestScan);
router.get('/sondeos/:id', controller.getScan);
router.get('/sondeos/:id/reporte', controller.downloadRawReport);
router.post('/excel', controller.generateWorkbook);

module.exports = router;
