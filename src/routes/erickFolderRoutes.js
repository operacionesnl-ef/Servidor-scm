'use strict';

const express = require('express');
const requireAuth = require('../middlewares/requireAuth');
const controller = require('../controllers/erickFolderController');

const router = express.Router();

router.use(requireAuth, (req, res, next) => {
  if (!['admin', 'developer'].includes(req.user?.rol)) {
    return res.status(403).json({ success: false, message: 'Se requiere acceso de administrador o developer.' });
  }
  return next();
});

router.get('/resumen', controller.getSummary);
router.post('/trabajos', controller.startJob);
router.get('/trabajos/activo', controller.getActiveJob);
router.get('/trabajos/:id', controller.getJob);

module.exports = router;
