const express = require('express');
const router = express.Router();

const authRoutes = require('./authRoutes');
const agencyRoutes = require('./agencyRoutes');
const activityRoutes = require('./activityRoutes');
const gmailRoutes = require('./gmailRoutes');
const mailJobRoutes = require('./mailJobRoutes');
const maillogRoutes = require('./maillogRoutes');
const userRoutes = require('./userRoutes');
const templateRoutes = require('./templateRoutes');
const formularioRoutes = require('./formularioRoutes');
const publicFormRoutes = require('./publicFormRoutes');
const notificationRoutes = require('./notificationRoutes');
const profileRoutes = require('./profileRoutes');
const adminRoutes = require('./adminRoutes');
const documentLocatorRoutes = require('./documentLocatorRoutes');
const environmentControlRoutes = require('./environmentControlRoutes');
const erickFolderRoutes = require('./erickFolderRoutes');
const calendarRoutes = require('./calendarRoutes');
const googleDriveRoutes = require('./googleDriveRoutes');
const forReportRoutes = require('../formatosGeneradores/for/routes/forReportRoutes');
const repRoutes = require('../formatosGeneradores/rep/routes/repRoutes');
const revRoutes = require('../formatosGeneradores/rev/routes/revRoutes');
const dc3Routes = require('../formatosGeneradores/dc3/routes/dc3Routes');
const requireAuth = require('../middlewares/requireAuth');
const { handleDriveWatchNotification } = require('../controllers/driveSyncController');

const denyConsultor = (req, res, next) => {
  if (req.user?.rol === 'consultor') {
    return res.status(403).json({ success: false, message: 'Tu rol no tiene acceso a esta sección.' });
  }
  return next();
};

router.use('/auth', authRoutes);
router.use('/publico/formularios', publicFormRoutes);
router.post('/google-drive/watch/notifications', handleDriveWatchNotification);
router.use(requireAuth, (req, res, next) => {
  const isOrganizer = req.user?.rol === 'organizador';
  const path = req.path;
  const canUpdateOrganizerNotification = isOrganizer
    && req.method === 'PATCH'
    && /^\/notifications\/(?:read|quick\/[^/]+\/hide|[^/]+\/read)$/.test(path);
  const canManageOwnProfile = (req.method === 'PATCH' && path === '/profile')
    || (req.method === 'DELETE' && path === '/profile/sessions');
  const canAddOrganizerAgencyNote = isOrganizer
    && req.method === 'POST'
    && /^\/agencies\/[a-f\d]{24}\/notes$/.test(path);
  const canManageOrganizerFlyer = isOrganizer
    && req.method === 'POST'
    && /^\/formularios\/(?:flyer\/fondo|[a-f\d]{24}\/flyer\/(?:guardar|fondos\/seleccionar))$/i.test(path);
  if (isOrganizer
    && !['GET', 'HEAD', 'OPTIONS'].includes(req.method)
    && !canUpdateOrganizerNotification
    && !canManageOwnProfile
    && !canAddOrganizerAgencyNote
    && !canManageOrganizerFlyer) {
    return res.status(403).json({
      success: false,
      message: 'El rol Organizador solo tiene permisos de lectura.',
    });
  }
  return next();
});
router.use('/templates', requireAuth, denyConsultor, templateRoutes);
router.use('/formularios', formularioRoutes);
router.use('/agencies', agencyRoutes);
router.use('/activity', requireAuth, denyConsultor, activityRoutes);
router.use('/gmail', requireAuth, denyConsultor, gmailRoutes);
router.use('/mail-jobs', requireAuth, denyConsultor, mailJobRoutes);
router.use('/maillogs', requireAuth, denyConsultor, maillogRoutes);
router.use('/users', requireAuth, denyConsultor, userRoutes);
router.use('/notifications', notificationRoutes);
router.use('/profile', profileRoutes);
router.use('/admin/documentos', documentLocatorRoutes);
router.use('/admin/medio-ambiente', environmentControlRoutes);
router.use('/admin/carpeta-erick', erickFolderRoutes);
router.use('/admin', requireAuth, denyConsultor, adminRoutes);
router.use('/calendar', calendarRoutes);
router.use('/google-drive', googleDriveRoutes);
router.use('/for-aud-amb', forReportRoutes);
router.use('/rep', repRoutes);
router.use('/rev', revRoutes);
router.use('/dc3', dc3Routes);

module.exports = router;
