'use strict';

const mongoose = require('mongoose');
const { REPEATS } = require('../utils/noticeSchedule');

/** Aviso que sale después, una vez o de forma periódica. Cada salida crea su propio Notification. */
const scheduledNoticeSchema = new mongoose.Schema({
  title: { type: String, required: true, trim: true, maxlength: 160 },
  message: { type: String, required: true, trim: true, maxlength: 2000 },
  severity: { type: String, enum: ['low', 'medium', 'high'], default: 'low' },
  audience: { type: String, enum: ['all', 'admin', 'targeted'], default: 'all' },
  targetRoles: { type: [String], default: [] },
  targetUserIds: { type: [{ type: mongoose.Schema.Types.ObjectId, ref: 'User' }], default: [] },
  actionUrl: { type: String, trim: true, maxlength: 500, default: null },
  sendPush: { type: Boolean, default: true },
  visibleDays: { type: Number, min: 1, max: 180, default: 180 },
  repeat: { type: String, enum: REPEATS, default: 'none' },
  startAt: { type: Date, required: true },
  endsAt: { type: Date, default: null },
  status: { type: String, enum: ['active', 'paused', 'finished'], default: 'active' },
  // Solo existe mientras queda una salida pendiente.
  nextRunAt: { type: Date, default: null },
  lastRunAt: { type: Date },
  runs: { type: Number, default: 0 },
  lastError: { type: String, maxlength: 300, default: '' },
  createdBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true },
  createdByName: { type: String, trim: true, maxlength: 160 },
}, { timestamps: true });

scheduledNoticeSchema.index({ status: 1, nextRunAt: 1 });

module.exports = mongoose.model('ScheduledNotice', scheduledNoticeSchema);
