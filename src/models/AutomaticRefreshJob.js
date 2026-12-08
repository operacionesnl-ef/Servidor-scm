'use strict';

const mongoose = require('mongoose');

const automaticRefreshJobSchema = new mongoose.Schema({
  agencyId: { type: mongoose.Schema.Types.ObjectId, ref: 'Agency', required: true },
  year: { type: Number, required: true, min: 2020, max: 2040 },
  month: { type: Number, required: true, min: 1, max: 12 },
  source: { type: String, enum: ['drive_watch', 'bootstrap'], default: 'drive_watch' },
  status: {
    type: String,
    enum: ['queued', 'processing', 'completed', 'error'],
    default: 'queued',
    index: true,
  },
  attempts: { type: Number, default: 0 },
  dirty: { type: Boolean, default: false },
  firstQueuedAt: { type: Date, default: Date.now },
  lastChangeAt: { type: Date, default: Date.now },
  scheduledAt: { type: Date, default: Date.now },
  startedAt: { type: Date, default: null },
  completedAt: { type: Date, default: null },
  leaseOwner: { type: String, default: '' },
  lastError: { type: String, default: '' },
}, { timestamps: true, versionKey: false });

automaticRefreshJobSchema.index({ agencyId: 1, year: 1, month: 1 }, { unique: true });
automaticRefreshJobSchema.index({ status: 1, scheduledAt: 1 });

module.exports = mongoose.model('AutomaticRefreshJob', automaticRefreshJobSchema);
