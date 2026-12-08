'use strict';

const mongoose = require('mongoose');

const driveWatchStateSchema = new mongoose.Schema({
  _id: { type: String, default: 'primary' },
  pageToken: { type: String, default: '' },
  status: {
    type: String,
    enum: ['uninitialized', 'configuration_required', 'active', 'reauthorization_required', 'error'],
    default: 'uninitialized',
  },
  initialSyncComplete: { type: Boolean, default: false },
  bootstrapAttemptAt: { type: Date, default: null },
  fullResyncRequired: { type: Boolean, default: false },
  bootstrapErrors: {
    type: [{
      agencyId: { type: String, required: true },
      agencyName: { type: String, default: '' },
      folderId: { type: String, required: true },
      message: { type: String, required: true },
      at: { type: Date, default: Date.now },
    }],
    default: [],
  },
  pendingChanges: { type: Boolean, default: false },
  notificationCount: { type: Number, default: 0 },
  renewRequested: { type: Boolean, default: false },
  lastNotificationAt: { type: Date, default: null },
  lastProcessedAt: { type: Date, default: null },
  lastError: { type: String, default: '' },
  leaseOwner: { type: String, default: '' },
  leaseExpiresAt: { type: Date, default: null },
}, { timestamps: true, versionKey: false });

module.exports = mongoose.model('DriveWatchState', driveWatchStateSchema);
