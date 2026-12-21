'use strict';

const mongoose = require('mongoose');

const documentFileReviewSchema = new mongoose.Schema({
  driveId: { type: String, required: true, unique: true },
  name: { type: String, default: '' },
  path: { type: String, default: '' },
  type: { type: String, enum: ['excelBitacoras', 'pdfSoporte'], required: true },
  status: { type: String, enum: ['pending', 'duplicate', 'replaced', 'resolved'], required: true },
  reason: { type: String, default: '' },
  candidates: { type: [mongoose.Schema.Types.Mixed], default: [] },
  datosDetectados: { type: mongoose.Schema.Types.Mixed, default: {} },
  ejecucionId: { type: mongoose.Schema.Types.ObjectId, ref: 'DocumentSearchRun', required: true },
  fechaDeteccion: { type: Date, default: Date.now },
  fechaRevision: { type: Date, default: null },
}, { timestamps: true, versionKey: false, collection: 'archivos_revision_motor' });

documentFileReviewSchema.index({ status: 1, type: 1 });

module.exports = mongoose.model('DocumentFileReview', documentFileReviewSchema);
