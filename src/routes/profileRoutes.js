const express = require('express');
const requireAuth = require('../middlewares/requireAuth');
const { closeOtherSessions, getProfile, updateProfile } = require('../controllers/profileController');

const router = express.Router();

router.use(requireAuth);
router.get('/', getProfile);
router.patch('/', updateProfile);
router.delete('/sessions', closeOtherSessions);

module.exports = router;
