'use strict';

const mongoose = require('mongoose');

const dc3JobSchema = new mongoose.Schema({
  source: { type: String, enum: ['registration', 'excel'], default: 'registration', index: true },
  registroId: { type: mongoose.Schema.Types.ObjectId, ref: 'RegistroFormulario', default: null, index: true },
  formularioId: { type: mongoose.Schema.Types.ObjectId, ref: 'Formulario', default: null, index: true },
  version: { type: Number, required: true, min: 1 },
  idempotencyKey: { type: String, required: true, unique: true },
  status: {
    type: String,
    enum: ['pending', 'processing', 'uploading', 'completed', 'failed', 'retry', 'cancelled'],
    default: 'pending',
    index: true,
  },
  priority: { type: Number, min: 0, max: 100, default: 0, index: true },
  snapshot: { type: mongoose.Schema.Types.Mixed, required: true },
  batchId: { type: String, default: '', index: true },
  batchPosition: { type: Number, min: 1, default: null },
  batchTotal: { type: Number, min: 1, default: null },
  folder: {
    year: { type: String, default: '' },
    month: { type: String, default: '' },
    course: { type: String, default: '' },
    state: { type: String, default: '' },
    brand: { type: String, default: '' },
    agency: { type: String, default: '' },
    city: { type: String, default: '' },
    driveFolderId: { type: String, default: '' },
  },
  file: {
    name: { type: String, default: '' },
    driveFileId: { type: String, default: '' },
    driveUrl: { type: String, default: '' },
  },
  requestedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  reason: { type: String, trim: true, maxlength: 300, default: '' },
  attempts: { type: Number, min: 0, default: 0 },
  maxAttempts: { type: Number, min: 1, default: 3 },
  nextAttemptAt: { type: Date, default: null },
  cancelRequestedAt: { type: Date, default: null },
  lock: {
    owner: { type: String, default: '' },
    expiresAt: { type: Date, default: null },
  },
  error: { type: String, maxlength: 1000, default: '' },
  templateVersion: { type: String, required: true, default: '1' },
  startedAt: { type: Date, default: null },
  completedAt: { type: Date, default: null },
}, { timestamps: true, versionKey: false, collection: 'generador_dc3' });

dc3JobSchema.index({ status: 1, nextAttemptAt: 1, createdAt: 1 });
dc3JobSchema.index({ registroId: 1, version: -1 });
dc3JobSchema.index({ 'file.driveFileId': 1 }, { sparse: true });

module.exports = mongoose.model('Dc3Job', dc3JobSchema);
