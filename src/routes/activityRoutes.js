const express = require('express');
const requireAuth = require('../middlewares/requireAuth');
const requireAdministration = require('../middlewares/requireAdministration');
const requireDeveloper = require('../middlewares/requireDeveloper');
const {
	getActivitySummary,
	getMovements,
	getServerLogs,
} = require('../controllers/serverLogController');
const {
	getActivity,
	getActivityById,
	getRecoverableActivity,
	getSystemActivity,
	restoreActivity,
} = require('../controllers/activityController');

const router = express.Router();

router.get('/', requireAuth, getActivity);
router.get('/system', requireAuth, getSystemActivity);
router.get('/server', requireAuth, requireDeveloper, getServerLogs);
// Muestra lo que hizo cada persona: el rol Organizador (solo lectura) no entra aquí.
router.get('/movements', requireAuth, requireAdministration, getMovements);
router.get('/summary', requireAuth, requireAdministration, getActivitySummary);
router.get('/recoverable', requireAuth, getRecoverableActivity);
router.get('/:id', requireAuth, getActivityById);
router.post('/:id/restore', requireAuth, restoreActivity);

module.exports = router;