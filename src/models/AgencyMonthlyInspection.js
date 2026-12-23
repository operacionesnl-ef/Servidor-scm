'use strict';

const mongoose = require('mongoose');
const { publishPendingChange } = require('../services/notificationEvents');

const agencyMonthlyInspectionSchema = new mongoose.Schema({
  agencyId: { type: mongoose.Schema.Types.ObjectId, ref: 'Agency', required: true },
  period: {
    type: String,
    required: true,
    match: /^\d{4}-(0[1-9]|1[0-2])$/,
  },
  authorizationStatus: {
    type: String,
    enum: ['pending', 'authorized', 'unauthorized'],
    default: 'pending',
  },
  visitStatus: {
    type: String,
    enum: ['pending', 'scheduled', 'completed'],
    default: 'pending',
  },
  scheduleStatus: {
    type: String,
    enum: ['pending', 'scheduled', 'unscheduled'],
    default: 'pending',
  },
  scheduleReason: { type: String, trim: true, maxlength: 500, default: '' },
  scheduleGenerationId: {
    type: mongoose.Schema.Types.ObjectId,
    ref: 'MonthlyScheduleGeneration',
    default: null,
  },
  attendanceStatus: {
    type: String,
    enum: ['pending', 'primary', 'auxiliary'],
    default: null,
  },
  attendanceConfirmedBy: { type: mongoose.Schema.Types.ObjectId, ref: 'User', default: null },
  attendanceConfirmedAt: { type: Date, default: null },
  calendarEventId: { type: mongoose.Schema.Types.ObjectId, ref: 'CalendarEvent', default: null },
}, { timestamps: true });

agencyMonthlyInspectionSchema.index({ agencyId: 1, period: 1 }, { unique: true });
agencyMonthlyInspectionSchema.index({ period: 1, visitStatus: 1 });
agencyMonthlyInspectionSchema.post('save', publishPendingChange);
agencyMonthlyInspectionSchema.post('findOneAndUpdate', publishPendingChange);
agencyMonthlyInspectionSchema.post('updateOne', publishPendingChange);
agencyMonthlyInspectionSchema.post('updateMany', publishPendingChange);
agencyMonthlyInspectionSchema.post('deleteOne', publishPendingChange);
agencyMonthlyInspectionSchema.post('findOneAndDelete', publishPendingChange);

module.exports = mongoose.model('AgencyMonthlyInspection', agencyMonthlyInspectionSchema);
