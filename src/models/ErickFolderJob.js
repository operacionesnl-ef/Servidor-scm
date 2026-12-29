'use strict';

const mongoose = require('mongoose');
const { publishPendingChange } = require('../services/notificationEvents');

/** Generación de la «Carpeta Erick»: copias de los archivos de un período (services/erickFolderService.js). */
const erickFolderJobSchema = new mongoose.Schema({
  owner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  period: { type: String, required: true, match: /^\d{4}-(0[1-9]|1[0-2])$/ },
  status: {
    type: String,
    enum: ['processing', 'completed', 'completed_with_issues', 'failed'],
    default: 'processing',
  },
  total: { type: Number, default: 0 },
  completed: { type: Number, default: 0 },
  copied: { type: Number, default: 0 },
  unchanged: { type: Number, default: 0 },
  replaced: { type: Number, default: 0 },
  failures: {
    type: [new mongoose.Schema({
      name: { type: String, default: '' },
      code: { type: String, default: '' },
      agencyId: { type: String, default: '' },
      agencyName: { type: String, default: '' },
      error: { type: String, default: '' },
    }, { _id: false })],
    default: [],
  },
  folderId: { type: String, default: '' },
  error: { type: String, default: '' },
  // Señal de vida: un trabajo que deja de actualizarla se interrumpió (reinicio del servidor).
  heartbeatAt: { type: Date, default: Date.now },
  completedAt: { type: Date, default: null },
}, { timestamps: true, versionKey: false });

// Un solo trabajo a la vez: dos simultáneos crearían carpetas y copias repetidas.
erickFolderJobSchema.index(
  { status: 1 },
  { unique: true, partialFilterExpression: { status: 'processing' } },
);
erickFolderJobSchema.index({ period: 1, createdAt: -1 });
// La campana muestra el avance.
erickFolderJobSchema.post('save', publishPendingChange);
erickFolderJobSchema.post('updateOne', publishPendingChange);
erickFolderJobSchema.post('findOneAndUpdate', publishPendingChange);

module.exports = mongoose.model('ErickFolderJob', erickFolderJobSchema);
