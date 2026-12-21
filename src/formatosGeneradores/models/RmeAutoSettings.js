'use strict';

const mongoose = require('mongoose');

const SETTINGS_ID = 'rme-auto';

/** Configuración única (editable desde el panel de admin) de la generación automática RME. */
const rmeAutoSettingsSchema = new mongoose.Schema({
  _id: { type: String, default: SETTINGS_ID },
  enabled: { type: Boolean, default: false },
  // Día del mes en que corre el proceso. También es la fecha de corte: se generan semanas hasta ese día.
  dayOfMonth: { type: Number, min: 1, max: 31, default: 15 },
  time: { type: String, match: /^([01]\d|2[0-3]):[0-5]\d$/, default: '08:00' },
  timeZone: { type: String, default: 'America/Mexico_City' },
  // Día de la semana de los registros cuando el libro es nuevo (0=domingo … 6=sábado).
  weekday: { type: Number, min: 0, max: 6, default: 2 },
  // Primera fecha de corte que se procesa (no corre periodos anteriores). Vacío = sin límite.
  startsOn: { type: String, match: /^(\d{4}-\d{2}-\d{2})?$/, default: '' },
  updatedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
}, { timestamps: true, versionKey: false });

module.exports = mongoose.models.RmeAutoSettings || mongoose.model('RmeAutoSettings', rmeAutoSettingsSchema);
module.exports.SETTINGS_ID = SETTINGS_ID;
