'use strict';

const mongoose = require('mongoose');
const Agency = require('../models/Agency');
const AgencyHistory = require('../models/AgencyHistory');
const MailLog = require('../models/Maillog');
const { success } = require('../utils/response');

const MAIL_STATUS_LABELS = {
  sent: 'Enviado',
  failed: 'Fallido',
  unknown: 'Resultado incierto',
  cancelled: 'No enviado',
};

function serializeMailHistoryEntry(log, recipient, index) {
  const sentAt = recipient.sentAt || null;
  const createdAt = sentAt || log.updatedAt || log.createdAt;
  const templateName = log.templateName || log.templateKey || 'Correo sin plantilla';
  const statusLabel = MAIL_STATUS_LABELS[recipient.status] || 'Desconocido';
  const period = log.year && log.month
    ? `${log.year}-${String(log.month).padStart(2, '0')}`
    : '';
  return {
    id: `mail-${log._id}-${index}`,
    action: 'mail_delivery',
    summary: `Correo ${statusLabel.toLocaleLowerCase('es-MX')}: ${templateName}`,
    details: {
      period,
      templateKey: log.templateKey || '',
      templateName,
      subject: String(log.asuntoResuelto || '')
        .replace(/\[SUCURSAL\]/g, recipient.agencyName || 'Sucursal'),
      recipientEmail: recipient.correo || '',
      status: recipient.status || 'unknown',
      statusLabel,
      error: recipient.error || '',
      sentAt,
      timestampIsApproximate: recipient.status === 'sent' && !sentAt,
      attachedFiles: (recipient.attachedFiles || []).map((file) => ({
        code: file.code || '',
        nombre: file.nombre || '',
      })),
    },
    actor: {
      name: log.sentBy || 'Correo',
      email: log.sentBy || '',
    },
    createdAt,
  };
}

async function getAgencyHistory(req, res, next) {
  if (!mongoose.isValidObjectId(req.params.id)) {
    return res.status(400).json({ success: false, message: 'Invalid agency ID' });
  }
  try {
    if (!await Agency.exists({ _id: req.params.id })) {
      return res.status(404).json({ success: false, message: 'Agency not found' });
    }
    const [entries, mailLogs] = await Promise.all([
      AgencyHistory.find({ agencyId: req.params.id })
        .sort({ createdAt: -1, _id: -1 })
        .limit(100)
        .populate('actorId', 'nombre correo')
        .lean(),
      MailLog.find({ 'recipients.agencyId': req.params.id })
        .sort({ updatedAt: -1, createdAt: -1 })
        .limit(100)
        .select('sentBy templateKey templateName year month asuntoResuelto recipients.agencyId recipients.agencyName recipients.correo recipients.status recipients.sentAt recipients.error recipients.attachedFiles createdAt updatedAt')
        .lean(),
    ]);
    const agencyMailEntries = mailLogs.flatMap((log) => (
      (log.recipients || [])
        .map((recipient, index) => ({ recipient, index }))
        .filter(({ recipient }) => String(recipient.agencyId) === String(req.params.id))
        .map(({ recipient, index }) => serializeMailHistoryEntry(log, recipient, index))
    ));
    const history = [
      ...entries.map((entry) => ({
        id: String(entry._id),
        action: entry.action,
        summary: entry.summary,
        details: entry.details,
        actor: entry.actorId ? {
          id: String(entry.actorId._id),
          name: entry.actorId.nombre || entry.actorName || '',
          email: entry.actorId.correo || entry.actorEmail || '',
        } : {
          name: entry.actorName || '',
          email: entry.actorEmail || '',
        },
        createdAt: entry.createdAt,
      })),
      ...agencyMailEntries,
    ].sort((left, right) => new Date(right.createdAt).getTime() - new Date(left.createdAt).getTime())
      .slice(0, 100);
    return success(res, {
      history,
    }, 'Agency history fetched');
  } catch (error) {
    return next(error);
  }
}

module.exports = { getAgencyHistory };
