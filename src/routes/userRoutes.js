const express = require('express');
const router = express.Router();
const requireAuth = require('../middlewares/requireAuth');
const requireAdministration = require('../middlewares/requireAdministration');
const {
	getUsers,
	getUserActivity,
	createUser,
	updateUser,
	deactivateUser,
} = require('../controllers/userController');

router.use(requireAuth, requireAdministration);
router.get('/', getUsers);
router.get('/:id/activity', getUserActivity);
router.post('/', createUser);
router.put('/:id', updateUser);
router.patch('/:id', updateUser);
router.delete('/:id', deactivateUser);

module.exports = router;
