'use strict';

const mongoose = require('mongoose');

const driveWatchChannelSchema = new mongoose.Schema({
  channelId: { type: String, required: true, unique: true },
  resourceId: { type: String, default: '' },
  tokenHash: { type: String, required: true, select: false },
  expiration: { type: Date, default: null },
  status: {
    type: String,
    enum: ['provisioning', 'active', 'retiring', 'stopped'],
    default: 'provisioning',
    index: true,
  },
}, { timestamps: true, versionKey: false });

driveWatchChannelSchema.index({ expiration: 1, status: 1 });

module.exports = mongoose.model('DriveWatchChannel', driveWatchChannelSchema);
