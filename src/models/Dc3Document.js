'use strict';

const mongoose = require('mongoose');

const dc3VersionSchema = new mongoose.Schema({
  jobId: { type: mongoose.Schema.Types.ObjectId, ref: 'Dc3Job', required: true },
  version: { type: Number, required: true, min: 1 },
  status: {
    type: String,
    enum: ['pending', 'processing', 'uploading', 'completed', 'failed', 'retry', 'cancelled'],
    required: true,
  },
  snapshot: { type: mongoose.Schema.Types.Mixed, required: true },
  file: {
    name: { type: String, default: '' },
    driveFileId: { type: String, default: '' },
    driveUrl: { type: String, default: '' },
  },
  requestedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  reason: { type: String, default: '' },
  requestedAt: { type: Date, required: true },
  generatedAt: { type: Date, default: null },
  error: { type: String, default: '' },
}, { _id: false });

const dc3DocumentSchema = new mongoose.Schema({
  registroId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'RegistroFormulario',
    required: true,
    unique: true,
  },
  formularioId: { type: mongoose.Schema.Types.ObjectId, ref: 'Formulario', required: true, index: true },
  currentVersion: { type: Number, min: 0, default: 0 },
  nextVersion: { type: Number, min: 0, default: 0 },
  currentFile: {
    name: { type: String, default: '' },
    driveFileId: { type: String, default: '' },
    driveUrl: { type: String, default: '' },
  },
  versions: { type: [dc3VersionSchema], default: [] },
}, { timestamps: true, versionKey: false, collection: 'dc3_documentos' });

module.exports = mongoose.model('Dc3Document', dc3DocumentSchema);
