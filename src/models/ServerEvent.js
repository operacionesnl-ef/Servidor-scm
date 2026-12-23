const mongoose = require('mongoose');

const retentionDaysValue = Number(process.env.SERVER_EVENT_RETENTION_DAYS || 180);
const retentionDays = Number.isInteger(retentionDaysValue) && retentionDaysValue > 0
  ? retentionDaysValue
  : 180;

const serverEventSchema = new mongoose.Schema({
  // Sin enum a propósito: con una lista cerrada, cada evento nuevo se descartaba en silencio.
  e: { type: String, required: true, trim: true, maxlength: 80 },
  u: { type: mongoose.Schema.Types.ObjectId, ref: 'User' },
  j: { type: mongoose.Schema.Types.ObjectId },
  s: { type: String },
  c: { type: Number },
  n: { type: Number },
  level: { type: String, enum: ['info', 'warning', 'error'], default: 'info' },
  category: { type: String, trim: true, maxlength: 40 },
  message: { type: String, trim: true, maxlength: 1000 },
  agencyId: { type: mongoose.Schema.Types.ObjectId, ref: 'Agency' },
  details: { type: mongoose.Schema.Types.Mixed },
  at: { type: Date, default: Date.now },
  expiresAt: {
    type: Date,
    default: () => new Date(Date.now() + retentionDays * 24 * 60 * 60 * 1000),
  },
}, { versionKey: false });

serverEventSchema.index({ u: 1, _id: -1 });
serverEventSchema.index({ level: 1, _id: -1 });
serverEventSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });

module.exports = mongoose.model('ServerEvent', serverEventSchema);
