'use strict';

const mongoose = require('mongoose');

const driveFileSyncRegistrySchema = new mongoose.Schema({
  fileId: { type: String, required: true, unique: true },
  agencyId: { type: mongoose.Schema.Types.ObjectId, ref: 'Agency', default: null, index: true },
  rootFolderId: { type: String, default: '' },
  fileName: { type: String, default: '' },
  mimeType: { type: String, default: '' },
  size: { type: Number, default: null },
  parents: { type: [String], default: [] },
  ancestorFolderIds: { type: [String], default: [] },
  folderPath: { type: [String], default: [] },
  documentType: { type: String, default: '' },
  periodYear: { type: Number, default: null },
  periodMonth: { type: Number, default: null },
  driveModifiedTime: { type: Date, default: null },
  trashed: { type: Boolean, default: false },
  lastAction: { type: String, default: '' },
  lastDetectedAt: { type: Date, default: Date.now },
  lastProcessedAt: { type: Date, default: null },
}, { timestamps: true, versionKey: false });

driveFileSyncRegistrySchema.index({ agencyId: 1, periodYear: 1, periodMonth: 1 });
driveFileSyncRegistrySchema.index({ ancestorFolderIds: 1 });

module.exports = mongoose.model('DriveFileSyncRegistry', driveFileSyncRegistrySchema);
