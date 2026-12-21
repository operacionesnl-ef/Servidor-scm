'use strict';

const mongoose = require('mongoose');

const folderAssignmentSchema = new mongoose.Schema({
  folderId: { type: String, trim: true, default: '' },
  folderName: { type: String, trim: true, default: '' },
  path: { type: String, trim: true, default: '' },
  source: { type: String, enum: ['discovery', 'manual'], default: 'discovery' },
  assignedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  assignedAt: { type: Date, default: null },
}, { _id: false });

const annualWorkbookSchema = new mongoose.Schema({
  year: { type: Number, min: 1900, max: 2100, required: true },
  fileId: { type: String, trim: true, required: true },
  fileName: { type: String, trim: true, default: '' },
  path: { type: String, trim: true, default: '' },
  webViewLink: { type: String, trim: true, default: '' },
  parentFolderId: { type: String, trim: true, default: '' },
  mimeType: { type: String, trim: true, default: '' },
  driveModifiedTime: { type: Date, default: null },
  driveVersion: { type: String, trim: true, default: '' },
  lastSystemUpdateAt: { type: Date, default: null },
  status: { type: String, enum: ['available', 'missing', 'needs_review'], default: 'available' },
}, { _id: false });

const manifestFileSchema = new mongoose.Schema({
  fileId: { type: String, trim: true, required: true },
  fileName: { type: String, trim: true, default: '' },
  path: { type: String, trim: true, default: '' },
  webViewLink: { type: String, trim: true, default: '' },
  mimeType: { type: String, trim: true, default: '' },
  sizeBytes: { type: Number, min: 0, default: null },
  folio: { type: String, trim: true, default: '' },
  manifestDate: { type: Date, default: null },
  driveModifiedTime: { type: Date, default: null },
  status: { type: String, enum: ['available', 'not_located', 'needs_review'], default: 'available' },
}, { _id: false });

const manifestPeriodSchema = new mongoose.Schema({
  period: { type: String, required: true, match: /^\d{4}-(0[1-9]|1[0-2])$/ },
  folderId: { type: String, trim: true, default: '' },
  files: { type: [manifestFileSchema], default: [] },
}, { _id: false });

// Marca manual del usuario: el soporte ya se capturó en la bitácora RP.
const supportCaptureSchema = new mongoose.Schema({
  fileId: { type: String, trim: true, required: true },
  folio: { type: String, trim: true, default: '' },
  period: { type: String, trim: true, default: '' },
  capturedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  capturedByName: { type: String, trim: true, default: '' },
  capturedAt: { type: Date, default: null },
}, { _id: false });

const assignmentHistorySchema = new mongoose.Schema({
  actor: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  action: { type: String, required: true, trim: true },
  at: { type: Date, default: Date.now },
  details: { type: mongoose.Schema.Types.Mixed, default: {} },
}, { _id: false });

const documentAgencyAssignmentSchema = new mongoose.Schema({
  agencyId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'Agency',
    required: true,
    unique: true,
  },
  documentModules: {
    rp: { type: String, enum: ['pending', 'enable', 'disable'], default: 'pending' },
    rme: { type: String, enum: ['pending', 'enable', 'disable'], default: 'pending' },
  },
  rmeStart: {
    date: { type: String, default: '' },
    source: { type: String, enum: ['', 'detected', 'manual'], default: '' },
    updatedAt: { type: Date, default: null },
  },
  folders: {
    excelBitacoras: { type: folderAssignmentSchema, default: () => ({}) },
    pdfSoporte: { type: folderAssignmentSchema, default: () => ({}) },
  },
  documents: {
    rp: {
      annualWorkbooks: { type: [annualWorkbookSchema], default: [] },
      manifestsByPeriod: { type: [manifestPeriodSchema], default: [] },
      supportCaptures: { type: [supportCaptureSchema], default: [] },
      lastEngineRunAt: { type: Date, default: null },
      lastEngineRunId: { type: mongoose.Schema.Types.ObjectId, ref: 'DocumentSearchRun', default: null },
    },
    rme: {
      annualWorkbooks: { type: [annualWorkbookSchema], default: [] },
    },
  },
  discovery: {
    status: {
      type: String,
      enum: ['pending', 'matched', 'ambiguous', 'missing', 'needs_review', 'error'],
      default: 'pending',
    },
    lastCheckedAt: { type: Date, default: null },
    lastJobId: { type: mongoose.Schema.Types.ObjectId, ref: 'DocumentDiscoveryJob', default: null },
    notes: { type: [String], default: [] },
  },
  history: { type: [assignmentHistorySchema], default: [] },
}, { timestamps: true, versionKey: false });

documentAgencyAssignmentSchema.index({ 'folders.excelBitacoras.folderId': 1 });
documentAgencyAssignmentSchema.index({ 'folders.pdfSoporte.folderId': 1 });
documentAgencyAssignmentSchema.index({ 'documents.rp.annualWorkbooks.fileId': 1 });
documentAgencyAssignmentSchema.index({ 'documents.rme.annualWorkbooks.fileId': 1 });
documentAgencyAssignmentSchema.index({ 'documents.rp.manifestsByPeriod.files.fileId': 1 });

module.exports = mongoose.model('DocumentAgencyAssignment', documentAgencyAssignmentSchema);
