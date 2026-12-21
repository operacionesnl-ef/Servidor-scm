'use strict';

const mongoose = require('mongoose');

const documentDiscoveryJobSchema = new mongoose.Schema({
  type: { type: String, enum: ['discovery'], required: true, index: true },
  status: {
    type: String,
    enum: ['queued', 'processing', 'completed', 'completed_with_issues', 'failed'],
    default: 'queued',
    index: true,
  },
  owner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  roots: {
    excelBitacoras: { type: String, default: '' },
    pdfSoporte: { type: String, default: '' },
  },
  progress: {
    currentRoot: { type: String, default: '' },
    scannedItems: { type: Number, default: 0 },
    assignmentsProcessed: { type: Number, default: 0 },
    errors: { type: Number, default: 0 },
    truncated: { type: Boolean, default: false },
  },
  summary: {
    folders: { type: Number, default: 0 },
    files: { type: Number, default: 0 },
    agenciesMatched: { type: Number, default: 0 },
    agenciesAmbiguous: { type: Number, default: 0 },
    agenciesMissing: { type: Number, default: 0 },
    assignmentsUpdated: { type: Number, default: 0 },
  },
  error: { type: String, default: '' },
  startedAt: { type: Date, default: null },
  completedAt: { type: Date, default: null },
}, { timestamps: true, versionKey: false });

documentDiscoveryJobSchema.index({ status: 1, createdAt: 1 });

module.exports = mongoose.model('DocumentDiscoveryJob', documentDiscoveryJobSchema);
