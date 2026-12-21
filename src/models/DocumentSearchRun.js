'use strict';

const mongoose = require('mongoose');

const documentSearchRunSchema = new mongoose.Schema({
  status: {
    type: String,
    enum: ['queued', 'processing', 'completed', 'completed_with_issues', 'failed'],
    default: 'queued',
    index: true,
  },
  mode: { type: String, enum: ['execute'], required: true },
  owner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  roots: {
    excelBitacoras: { type: String, default: '' },
    pdfSoporte: { type: String, default: '' },
  },
  progress: {
    currentRoot: { type: String, default: '' },
    scannedItems: { type: Number, default: 0 },
    errors: { type: Number, default: 0 },
    truncated: { type: Boolean, default: false },
  },
  summary: {
    scannedFiles: { type: Number, default: 0 },
    ignored: { type: Number, default: 0 },
    assigned: { type: Number, default: 0 },
    pendingReview: { type: Number, default: 0 },
    duplicatePdfs: { type: Number, default: 0 },
    replacedWorkbooks: { type: Number, default: 0 },
    bitacorasAssigned: { type: Number, default: 0 },
    pdfsAssigned: { type: Number, default: 0 },
    relationsUpdated: { type: Number, default: 0 },
    relationsErrors: { type: Number, default: 0 },
    reviewErrors: { type: Number, default: 0 },
  },
  error: { type: String, default: '' },
  startedAt: { type: Date, default: null },
  completedAt: { type: Date, default: null },
}, { timestamps: true, versionKey: false });

documentSearchRunSchema.index({ status: 1, createdAt: 1 });

module.exports = mongoose.model('DocumentSearchRun', documentSearchRunSchema);
