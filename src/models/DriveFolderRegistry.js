'use strict';

const mongoose = require('mongoose');

const driveFolderRegistrySchema = new mongoose.Schema({
  folderId: { type: String, required: true, unique: true },
  agencyId: { type: mongoose.Schema.Types.ObjectId, ref: 'Agency', default: null, index: true },
  rootFolderId: { type: String, default: '' },
  parentFolderId: { type: String, default: '' },
  name: { type: String, default: '' },
  folderPath: { type: [String], default: [] },
  ancestorFolderIds: { type: [String], default: [] },
  isActive: { type: Boolean, default: true },
  lastSeenAt: { type: Date, default: Date.now },
}, { timestamps: true, versionKey: false });

module.exports = mongoose.model('DriveFolderRegistry', driveFolderRegistrySchema);
