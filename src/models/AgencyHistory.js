'use strict';

const mongoose = require('mongoose');

const agencyHistorySchema = new mongoose.Schema({
  agencyId: { type: mongoose.Schema.Types.ObjectId, ref: 'Agency', required: true },
  actorId: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  actorName: { type: String, trim: true },
  actorEmail: { type: String, lowercase: true, trim: true },
  action: { type: String, required: true, trim: true },
  summary: { type: String, required: true, trim: true, maxlength: 240 },
  details: { type: mongoose.Schema.Types.Mixed, default: null },
  // Identifica un hecho que solo se registra una vez (p. ej. la creación de un archivo).
  eventKey: { type: String, trim: true, maxlength: 200 },
}, { timestamps: true });

agencyHistorySchema.index({ agencyId: 1, createdAt: -1 });
agencyHistorySchema.index({ actorId: 1, createdAt: -1 });
agencyHistorySchema.index(
  { eventKey: 1 },
  { unique: true, partialFilterExpression: { eventKey: { $type: 'string' } } },
);

module.exports = mongoose.model('AgencyHistory', agencyHistorySchema);
