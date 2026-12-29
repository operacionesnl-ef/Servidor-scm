require('dotenv').config();
const express = require('express');
const cors = require('cors');
const mongoose = require('mongoose');
const webpush = require('web-push');
const connectDB = require('./config/db');
const routes = require('./routes');
const auditActivity = require('./middlewares/auditActivity');
const notFound = require('./middlewares/notFound');
const errorHandler = require('./middlewares/errorHandler');
const { startMailJobWorker } = require('./services/mailJobWorker');
const { startAgencyRefreshJobWorker } = require('./services/agencyRefreshJobWorker');
const { startDocumentDiscoveryWorker } = require('./services/documentDiscoveryWorker');
const { startDocumentSearchWorker } = require('./services/documentSearchWorker');
const { startDriveSyncWorker } = require('./services/automaticRefreshWorker');
const { startActivityLogCleanupWorker } = require('./services/activityLogCleanupWorker');
const { startCalendarReminderWorker } = require('./services/calendarReminderWorker');
const { startForReportExcelWorker } = require('./formatosGeneradores/for/services/forReportExcelWorker');
const { startRepExcelWorker } = require('./formatosGeneradores/rep/services/repExcelWorker');
const { startRepAnxWorker } = require('./formatosGeneradores/rep/services/repAnxWorker');
const { startRevExcelWorker } = require('./formatosGeneradores/rev/services/revExcelWorker');
const { startRmeBitacoraWorker } = require('./formatosGeneradores/bitacoras/rmeBitacoraWorker');
const { startRmeAutoScheduler } = require('./formatosGeneradores/bitacoras/rmeAutoScheduler');
const { startGenerationQueue } = require('./formatosGeneradores/services/generationQueue');
const { startDc3Worker } = require('./formatosGeneradores/dc3/services/dc3Worker');
const { logServerEvent } = require('./utils/serverLogger');
const { logStartup } = require('./utils/consoleLogger');
const { getHealth } = require('./controllers/healthController');
const { startResourceMonitor } = require('./services/resourceMonitor');
const { requestMetricsMiddleware } = require('./services/requestMetrics');
const { allowedOrigins } = require('./config/security');
const { startNotificationDelivery } = require('./services/notificationDelivery');
const { startAnnouncementScheduler } = require('./services/announcements');
const pushRoutes = require('./routes/pushRoutes');

const app = express();
const PORT = process.env.PORT || 3000;
app.set('trust proxy', 1);

// ====== Medición de tráfico (antes de CORS para contar también preflights) ======
app.use(requestMetricsMiddleware);

// ====== CORS + parsers ======
app.use(cors({
  origin: allowedOrigins,
  credentials: true,
  exposedHeaders: ['Content-Disposition', 'X-Drive-Version', 'X-Drive-Checksum'],
}));
app.use(express.json({ limit: '1mb' }));
app.use(express.urlencoded({ extended: true }));

// ====== HEALTH (sin auth) ======
app.get('/health', getHealth);

// ====== WEB PUSH config ======
const vapidKeys = {
  publicKey: process.env.VAPID_PUBLIC_KEY,
  privateKey: process.env.VAPID_PRIVATE_KEY,
};

if (!vapidKeys.publicKey || !vapidKeys.privateKey) {
  console.warn('[Push] Faltan VAPID_PUBLIC_KEY o VAPID_PRIVATE_KEY en el .env');
} else {
  webpush.setVapidDetails(
    process.env.VAPID_CONTACT || 'mailto:admin@tudominio.com',
    vapidKeys.publicKey,
    vapidKeys.privateKey
  );
  console.log('[Push] VAPID configurado correctamente');
}

// ====== RUTAS PUSH (antes de la auditoría y de los permisos por rol) ======
app.use('/api', pushRoutes);

// ====== AUDITORÍA + RUTAS GENERALES ======
app.use(auditActivity);
app.use('/api', routes);

// ====== ROOT ======
app.get('/', (req, res) => {
  const memoryUsage = process.memoryUsage();
  const databaseConnected = mongoose.connection.readyState === 1;
  res.json({
    status: databaseConnected ? 'ok' : 'degraded',
    uptimeSeconds: Math.floor(process.uptime()),
    pid: process.pid,
    database: databaseConnected ? 'connected' : 'disconnected',
    memory: {
      rssBytes: memoryUsage.rss,
      heapUsedBytes: memoryUsage.heapUsed,
    },
  });
});

// ====== 404 + errores ======
app.use(notFound);
app.use(errorHandler);

// ====== ARRANQUE ======
connectDB().then(async () => {
  startResourceMonitor();
  await startMailJobWorker();
  await startAgencyRefreshJobWorker();
  await startDocumentDiscoveryWorker();
  await startDocumentSearchWorker();
  await startForReportExcelWorker();
  await startRepExcelWorker();
  await startRepAnxWorker();
  await startRevExcelWorker();
  await startRmeBitacoraWorker();
  await startGenerationQueue();
  startRmeAutoScheduler();
  await startDc3Worker();
  startActivityLogCleanupWorker();
  startCalendarReminderWorker();
  startAnnouncementScheduler();
  // Sin claves VAPID ningún envío puede salir: los avisos quedan solo en el centro.
  if (vapidKeys.publicKey && vapidKeys.privateKey) startNotificationDelivery();

  app.listen(PORT, async () => {
    await startDriveSyncWorker();
    await logServerEvent('server_started');
    logStartup({
      port: PORT,
      pid: process.pid,
      database: mongoose.connection.readyState === 1 ? 'connected' : 'disconnected',
    });
  });
});