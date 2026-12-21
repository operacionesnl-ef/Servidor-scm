'use strict';

const mongoose = require('mongoose');

const rootFolderSchema = new mongoose.Schema({
  folderId: { type: String, trim: true, default: '' },
  folderName: { type: String, trim: true, default: '' },
}, { _id: false });

const documentLocatorConfigSchema = new mongoose.Schema({
  key: { type: String, required: true, unique: true, default: 'rp_rme' },
  roots: {
    excelBitacoras: { type: rootFolderSchema, default: () => ({}) },
    pdfSoporte: { type: rootFolderSchema, default: () => ({}) },
  },
  configuredBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  configuredAt: { type: Date, default: null },
  lastDiscoveryAt: { type: Date, default: null },
}, { timestamps: true, versionKey: false });

module.exports = mongoose.model('DocumentLocatorConfig', documentLocatorConfigSchema);
