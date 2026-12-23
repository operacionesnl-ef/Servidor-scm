'use strict';

const express = require('express');
const requireAuth = require('../middlewares/requireAuth');
const { deleteSubscription, saveSubscription, sendTestPush } = require('../controllers/pushController');

const router = express.Router();

router.post('/save-subscription', requireAuth, saveSubscription);
router.post('/delete-subscription', requireAuth, deleteSubscription);
router.post('/send-to-user', requireAuth, sendTestPush);

module.exports = router;
