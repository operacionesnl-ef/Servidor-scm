'use strict';

const mongoose = require('mongoose');

const environmentControlConfigSchema = new mongoose.Schema({
  key: { type: String, required: true, unique: true, default: 'medio_ambiente' },
  rootFolderId: { type: String, trim: true, default: '' },
  rootFolderName: { type: String, trim: true, default: '' },
  rootUrl: { type: String, trim: true, default: '' },
  configuredBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  configuredAt: { type: Date, default: null },
}, { timestamps: true, versionKey: false });

module.exports = mongoose.model('EnvironmentControlConfig', environmentControlConfigSchema);
