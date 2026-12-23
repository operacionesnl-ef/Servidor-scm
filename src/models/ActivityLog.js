const mongoose = require('mongoose');
const { getActivityLogExpiryDate } = require('../utils/activityLogRetention');

const activityLogSchema = new mongoose.Schema(
  {
    usuario: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
    usuarioNombre: { type: String, trim: true },
    usuarioCorreo: { type: String, lowercase: true, trim: true },
    accion: { type: String, required: true, trim: true },
    // Qué hizo la persona, en lenguaje claro. Los registros anteriores se describen al consultarlos.
    descripcion: { type: String, trim: true, maxlength: 240 },
    modulo: { type: String, trim: true, maxlength: 40 },
    tipo: { type: String, trim: true, maxlength: 20 },
    resultado: { type: String, enum: ['ok', 'rechazado', 'error'] },
    duracionMs: { type: Number, min: 0 },
    agencyId: { type: mongoose.Schema.Types.ObjectId, ref: 'Agency' },
    coalesceKey: { type: String },
    detalle: { type: mongoose.Schema.Types.Mixed, default: null },
    fecha: { type: Date, default: Date.now },
    ultimaFecha: { type: Date, default: Date.now },
    veces: { type: Number, default: 1 },
    ip: { type: String },
    expiresAt: {
      type: Date,
      default: getActivityLogExpiryDate,
    },
  },
  { timestamps: false }
);

activityLogSchema.index({ usuario: 1, _id: -1 });
activityLogSchema.index({ usuario: 1, accion: 1, coalesceKey: 1, ultimaFecha: -1 });
activityLogSchema.index({ modulo: 1, _id: -1 });
activityLogSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model('ActivityLog', activityLogSchema);
