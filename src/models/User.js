const mongoose = require('mongoose');

const COLOR_PATTERN = /^#[0-9a-fA-F]{6}$/;

/** Lo que cada quien personaliza y ven los demás. Se lee con `getUserProfile` (utils/userProfile.js). */
const profileSchema = new mongoose.Schema({
  color: { type: String, lowercase: true, match: COLOR_PATTERN },
}, { _id: false });

const userSchema = new mongoose.Schema(
  {
    nombre: { type: String, required: true, trim: true },
    correo: { type: String, required: true, unique: true, lowercase: true, trim: true },
    telefono: { type: String, required: false, unique: true, sparse: true, trim: true },
    perfil: { type: profileSchema, default: () => ({}) },
    // Campo anterior a `perfil.color`: solo se lee, en cuentas que no han guardado uno nuevo.
    color: { type: String, match: COLOR_PATTERN },
    rol: {
      type: String,
      enum: ['developer', 'admin', 'user', 'consultor', 'organizador'],
      default: 'user',
    },
    status: {
      type: String,
      enum: ['activo', 'inactivo', 'suspendido'],
      default: 'activo',
    },
    autenticacion: {
      proveedor: { type: String, enum: ['local', 'google', 'microsoft'], default: 'local' },
      passwordHash: { type: String },
      ultimoAcceso: { type: Date },
    },
    // Campo heredado; la generación REV ahora se autoriza al consultor creador.
    canEditForReports: { type: Boolean, default: false },
    readNotificationIds: { type: [String], default: [] },
    quickViewHiddenNotifications: { type: [String], default: [] },
    // Hasta cuándo dio por vista la actividad del equipo (solo administradores).
    activityReadAt: { type: Date },
    // Temas que no quiere en sus dispositivos; en la campana aparecen igual.
    mutedPushTopics: { type: [String], default: [] },
    lastPushReminderPeriod: { type: String, default: '' },
    tokenUnico: { type: String, unique: true, sparse: true },
  },
  { timestamps: true }
);

module.exports = mongoose.model('User', userSchema);
