const mongoose = require('mongoose');
const { publishNotificationChange } = require('../services/notificationEvents');

const recipientInspectionVisitSchema = new mongoose.Schema({
  agencyId: { type: mongoose.Schema.Types.ObjectId, ref: 'Agency' },
  calendarEventId: { type: mongoose.Schema.Types.ObjectId, ref: 'CalendarEvent' },
  period: String,
  startAt: Date,
  endAt: Date,
}, { _id: false });

const jobRecipientSchema = new mongoose.Schema({
  agencyId: { type: String, required: true },
  agencyName: { type: String, required: true },
  correo: { type: String, required: true, lowercase: true, trim: true },
  consultantName: { type: String, default: '' },
  cc: { type: [String], default: [] },
  cco: { type: [String], default: [] },
  inspectionVisit: { type: recipientInspectionVisitSchema, default: undefined },
  inspectionVisitKey: { type: String, default: undefined },
  attachments: {
    type: [{
      code: String,
      driveId: { type: String, required: true },
      nombre: String,
      optional: { type: Boolean, default: false },
    }],
    default: [],
  },
}, { _id: false });

const jobResultSchema = new mongoose.Schema({
  agencyId: { type: String, required: true },
  agencyName: { type: String, required: true },
  correo: { type: String, required: true },
  cc: { type: [String], default: [] },
  cco: { type: [String], default: [] },
  status: {
    type: String,
    enum: ['pending', 'preparing', 'sending', 'sent', 'failed', 'unknown', 'cancelled'],
    required: true,
  },
  retryable: { type: Boolean, default: false },
  gmailMessageId: String,
  sentAt: Date,
  error: String,
  attachedFiles: {
    type: [{ code: String, driveId: String, nombre: String }],
    default: [],
  },
}, { _id: false });

const inspectionVisitSchema = new mongoose.Schema({
  agencyId: { type: mongoose.Schema.Types.ObjectId, ref: 'Agency', required: true },
  period: { type: String, required: true },
  calendarEventId: { type: mongoose.Schema.Types.ObjectId, ref: 'CalendarEvent', required: true },
  startAt: { type: Date, required: true },
  endAt: { type: Date, required: true },
}, { _id: false });

const mailJobSchema = new mongoose.Schema({
  owner: { type: mongoose.Schema.Types.ObjectId, ref: 'User', required: true, index: true },
  ownerEmail: { type: String, required: true, lowercase: true, trim: true },
  status: {
    type: String,
    enum: ['queued', 'processing', 'completed', 'failed'],
    default: 'queued',
    index: true,
  },
  templateKey: { type: String, required: true },
  templateName: { type: String, required: true },
  year: { type: Number, required: true },
  month: { type: Number, required: true },
  subject: { type: String, required: true },
  message: { type: String, required: true },
  globalAttachments: { type: [{ driveId: String, nombre: String }], default: [] },
  inspectionVisit: { type: inspectionVisitSchema, default: undefined },
  inspectionVisitKey: { type: String, default: undefined },
  recipients: { type: [jobRecipientSchema], required: true },
  results: { type: [jobResultSchema], default: [] },
  total: { type: Number, required: true },
  completed: { type: Number, default: 0 },
  currentIndex: { type: Number, default: 0 },
  currentName: { type: String, default: '' },
  encryptedGoogleAccessToken: { type: String, required: false, select: false },
  error: { type: String, default: '' },
  logError: { type: String, default: '' },
  mailLogId: { type: mongoose.Schema.Types.ObjectId, ref: 'MailLog' },
  expiresAt: { type: Date, default: null },
}, { timestamps: true });

mailJobSchema.index({ status: 1, createdAt: 1 });
mailJobSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
mailJobSchema.index({ inspectionVisitKey: 1 }, { unique: true, sparse: true });
mailJobSchema.index({ 'recipients.inspectionVisitKey': 1 }, { unique: true, sparse: true });

mailJobSchema.post('save', publishNotificationChange);
mailJobSchema.post('findOneAndUpdate', publishNotificationChange);
mailJobSchema.post('updateOne', publishNotificationChange);
mailJobSchema.post('updateMany', publishNotificationChange);

module.exports = mongoose.model('MailJob', mailJobSchema);