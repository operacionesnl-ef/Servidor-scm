'use strict';

const mongoose = require('mongoose');

const environmentControlJobSchema = new mongoose.Schema({
  status: {
    type: String,
    enum: ['processing', 'completed', 'failed'],
    default: 'processing',
    index: true,
  },
  owner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  rootFolderId: { type: String, required: true },
  rootFolderName: { type: String, default: '' },
  progress: {
    folders: { type: Number, default: 0 },
    files: { type: Number, default: 0 },
    errors: { type: Number, default: 0 },
  },
  summary: {
    brands: { type: Number, default: 0 },
    branches: { type: Number, default: 0 },
    categoryFolders: { type: Number, default: 0 },
    unmatchedFolders: { type: Number, default: 0 },
    truncated: { type: Boolean, default: false },
  },
  // Una fila por sucursal: { estado, marca, ciudad, sucursal, agencyId, values, details }
  rows: { type: [mongoose.Schema.Types.Mixed], default: [] },
  // Inventario crudo (CSV) comprimido con gzip.
  rawGz: { type: Buffer, default: null, select: false },
  error: { type: String, default: '' },
  startedAt: { type: Date, default: Date.now },
  completedAt: { type: Date, default: null },
}, { timestamps: true, versionKey: false });

environmentControlJobSchema.index({ status: 1, completedAt: -1 });

module.exports = mongoose.model('EnvironmentControlJob', environmentControlJobSchema);
