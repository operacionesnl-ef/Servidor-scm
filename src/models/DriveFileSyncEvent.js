'use strict';

const mongoose = require('mongoose');

const driveFileSyncEventSchema = new mongoose.Schema({
  eventKey: { type: String, required: true, unique: true },
  fileId: { type: String, required: true, index: true },
  agencyId: { type: mongoose.Schema.Types.ObjectId, ref: 'Agency', default: null, index: true },
  previousAgencyId: { type: mongoose.Schema.Types.ObjectId, ref: 'Agency', default: null },
  eventType: { type: String, required: true },
  periodYear: { type: Number, default: null },
  periodMonth: { type: Number, default: null },
  previousPeriodYear: { type: Number, default: null },
  previousPeriodMonth: { type: Number, default: null },
  previousParents: { type: [String], default: [] },
  currentParents: { type: [String], default: [] },
  driveModifiedTime: { type: Date, default: null },
  detectedAt: { type: Date, default: Date.now },
  processedAt: { type: Date, default: null },
  result: { type: String, default: '' },
  error: { type: String, default: '' },
}, { timestamps: true, versionKey: false });

module.exports = mongoose.model('DriveFileSyncEvent', driveFileSyncEventSchema);
