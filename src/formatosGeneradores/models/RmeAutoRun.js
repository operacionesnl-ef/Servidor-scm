'use strict';

const mongoose = require('mongoose');

const agencyOutcomeSchema = new mongoose.Schema({
  agencyId: { type: mongoose.Schema.Types.ObjectId, ref: 'Agency', required: true },
  agencyName: { type: String, default: '' },
  status: { type: String, enum: ['queued', 'skipped', 'error'], required: true },
  jobId: { type: mongoose.Schema.Types.ObjectId, default: null },
  reason: { type: String, default: '' },
}, { _id: false });

/**
 * Una corrida automática de generación RME. `runKey` es único: insertar la
 * clave es lo que "reclama" el periodo, así que nunca se dispara dos veces
 * aunque haya varias instancias del servidor o se reinicie el proceso.
 */
const rmeAutoRunSchema = new mongoose.Schema({
  runKey: { type: String, required: true, unique: true },
  trigger: { type: String, enum: ['monthly', 'scheduled', 'manual'], required: true },
  cutoffDate: { type: String, default: '' },
  scheduledFor: { type: Date, required: true },
  year: { type: Number, required: true },
  month: { type: Number, required: true },
  status: { type: String, enum: ['running', 'completed', 'error'], default: 'running' },
  startedAt: { type: Date, default: Date.now },
  finishedAt: { type: Date, default: null },
  totals: {
    agencies: { type: Number, default: 0 },
    queued: { type: Number, default: 0 },
    skipped: { type: Number, default: 0 },
    errors: { type: Number, default: 0 },
  },
  outcomes: { type: [agencyOutcomeSchema], default: [] },
  error: { type: String, default: '' },
}, { timestamps: true, versionKey: false });

rmeAutoRunSchema.index({ scheduledFor: -1 });

module.exports = mongoose.models.RmeAutoRun || mongoose.model('RmeAutoRun', rmeAutoRunSchema);
