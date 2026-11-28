'use strict';

const mongoose = require('mongoose');

const dc3WorkerStateSchema = new mongoose.Schema({
  _id: { type: String, default: 'dc3-global' },
  enabled: { type: Boolean, default: true },
  owner: { type: String, default: '' },
  leaseExpiresAt: { type: Date, default: null },
  status: { type: String, enum: ['starting', 'idle', 'processing', 'paused', 'stopped'], default: 'starting' },
  currentJobId: { type: mongoose.Schema.Types.ObjectId, ref: 'Dc3Job', default: null },
  lastHeartbeatAt: { type: Date, default: null },
  lastJobAt: { type: Date, default: null },
  lastError: { type: String, maxlength: 500, default: '' },
  resourceMetrics: { type: mongoose.Schema.Types.Mixed, default: null },
}, { timestamps: true, versionKey: false, collection: 'dc3_worker_state' });

module.exports = mongoose.model('Dc3WorkerState', dc3WorkerStateSchema);
