'use strict';

const mongoose = require('mongoose');

const candidateSchema = new mongoose.Schema({
  agencyId: { type: String, default: '' },
  nombre: { type: String, default: '' },
  similarityPercent: { type: Number, min: 0, max: 100, default: 0 },
}, { _id: false });

const documentSearchResultSchema = new mongoose.Schema({
  runId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'DocumentSearchRun',
    required: true,
    index: true,
  },
  driveId: { type: String, required: true },
  rootType: { type: String, enum: ['excelBitacoras', 'pdfSoporte'], required: true },
  fileType: { type: String, enum: ['', 'excelBitacoras', 'pdfSoporte'], default: '' },
  documentModule: { type: String, enum: ['', 'rp', 'rme'], default: '' },
  status: { type: String, enum: ['ignored', 'matched', 'pending_review', 'duplicate', 'replaced'], required: true },
  name: { type: String, default: '' },
  path: { type: String, default: '' },
  parentFolderId: { type: String, default: '' },
  mimeType: { type: String, default: '' },
  sizeBytes: { type: Number, default: null },
  driveModifiedTime: { type: Date, default: null },
  driveVersion: { type: String, default: '' },
  webViewLink: { type: String, default: '' },
  agencyId: { type: String, default: '' },
  agencyName: { type: String, default: '' },
  agencySimilarityPercent: { type: Number, min: 0, max: 100, default: 0 },
  period: { type: String, default: '' },
  year: { type: Number, default: null },
  folio: { type: String, default: '' },
  date: { type: String, default: null },
  reasons: { type: [String], default: [] },
  candidates: { type: [candidateSchema], default: [] },
}, { timestamps: true, versionKey: false, collection: 'document_search_results' });

documentSearchResultSchema.index({ runId: 1, driveId: 1 }, { unique: true });

module.exports = mongoose.model('DocumentSearchResult', documentSearchResultSchema);
