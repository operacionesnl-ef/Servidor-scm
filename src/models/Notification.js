'use strict';

const mongoose = require('mongoose');
const { publishNotificationChange } = require('../services/notificationEvents');

const notificationSchema = new mongoose.Schema({
  title: { type: String, required: true, trim: true, maxlength: 160 },
  message: { type: String, required: true, trim: true, maxlength: 2000 },
  // Lo que acompaña a "Ana programó tu visita a Agencia Norte": fecha, período o cambios.
  detail: { type: String, trim: true, maxlength: 300 },
  // Cuándo se hizo lo que pedía el aviso (confirmar asistencia): deja de contar como pendiente.
  resolvedAt: { type: Date },
  severity: { type: String, enum: ['low', 'medium', 'high'], default: 'low' },
  audience: { type: String, enum: ['all', 'admin', 'targeted', 'personal'], default: 'all' },
  // Solo con 'targeted': basta tener uno de estos roles o ser una de estas personas.
  targetRoles: { type: [String], default: undefined },
  targetUserIds: { type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }], default: undefined },
  recipientUserId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  notificationType: { type: String, trim: true, maxlength: 60, default: null },
  actionUrl: { type: String, trim: true, maxlength: 500, default: null },
  idempotencyKey: { type: String, trim: true, maxlength: 200 },
  agencyId: { type: mongoose.Schema.Types.ObjectId, ref: 'Agency', default: null },
  // Quién, dónde y cuándo: se guardan aquí para mostrarlos sin consultar otras tablas.
  actorName: { type: String, trim: true, maxlength: 160 },
  agencyName: { type: String, trim: true, maxlength: 200 },
  eventAt: { type: Date },
  // Cuenta regresiva de una visita: se queda en el dispositivo hasta `eventAt`; los pasos no suenan.
  countdown: { type: Boolean },
  silent: { type: Boolean },
  // Avisos sobre lo mismo (una visita, una asignación): en el centro solo se ve el más reciente.
  threadKey: { type: String, trim: true, maxlength: 120 },
  // Entrega push. `dueAt` solo existe mientras queda algo por enviar.
  push: {
    type: new mongoose.Schema({
      status: { type: String, enum: ['pending', 'sending', 'sent', 'failed', 'skipped'], required: true },
      dueAt: { type: Date },
      attempts: { type: Number, default: 0 },
      claim: { type: String },
      sentAt: { type: Date },
      reason: { type: String, maxlength: 60 },
    }, { _id: false }),
    select: false,
  },
  // Avisos globales: dispositivos a los que se envió, aviso programado del que salió y hasta cuándo se ve.
  devices: { type: new mongoose.Schema({ total: Number, sent: Number }, { _id: false }), default: undefined },
  scheduledNoticeId: { type: mongoose.Schema.Types.ObjectId, ref: 'ScheduledNotice' },
  visibleUntil: { type: Date },
  withdrawnAt: { type: Date },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  readBy: { type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }], default: [] },
  expiresAt: {
    type: Date,
    default: () => new Date(Date.now() + 180 * 24 * 60 * 60 * 1000),
  },
}, { timestamps: true });

notificationSchema.index({ audience: 1, createdAt: -1 });
notificationSchema.index({ recipientUserId: 1, createdAt: -1 });
notificationSchema.index({ 'push.dueAt': 1 }, { sparse: true });
notificationSchema.index(
  { idempotencyKey: 1 },
  { unique: true, partialFilterExpression: { idempotencyKey: { $type: 'string' } } },
);
notificationSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

// Las lecturas y los avisos personales anuncian su cambio desde donde se hacen, solo a quien afectan.
notificationSchema.post('save', ({ audience, recipientUserId, targetRoles, targetUserIds }) => {
  if (audience === 'targeted') {
    publishNotificationChange({ roles: targetRoles, userIds: targetUserIds });
    return;
  }
  publishNotificationChange(audience === 'personal'
    ? { userId: recipientUserId }
    : { admins: audience === 'admin' });
});

module.exports = mongoose.model('Notification', notificationSchema);
