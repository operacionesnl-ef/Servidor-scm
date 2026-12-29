const mongoose = require('mongoose');
const { google } = require('googleapis');
const Agency = require('../models/Agency');
const AgencyMonthlyInspection = require('../models/AgencyMonthlyInspection');
const AgencyMonthlyFiles = require('../models/AgencyMonthlyFiles');
const CalendarEvent = require('../models/CalendarEvent');
const MailJob = require('../models/MailJob');
const MailLog = require('../models/Maillog');
const Template = require('../models/Template');
const User = require('../models/User');
const { encryptGoogleToken } = require('../utils/mailJobCrypto');
const {
  getResumableRecipientIndexes,
  kickMailJobWorker,
} = require('../services/mailJobWorker');
const { logServerEvent } = require('../utils/serverLogger');
const { mergeEmailLists, normalizeEmailList } = require('../utils/emailList');
const { getFilePeriod } = require('../utils/agencyFileRefreshUtils');
const { getInspectionVisitEmailKey } = require('../utils/inspectionVisitEmail');
const { hasLinkedDriveFile, resolvePrincipalFile } = require('../utils/monthlyFileSources');

const CODE_TO_KEY = { ANX: 'archivo1', FOR: 'archivo2', REP: 'archivo3', REV: 'archivo4' };
// ANX es opcional para todas las agencias, lo tenga marcado o no la plantilla.
const ALWAYS_OPTIONAL_CODES = ['ANX'];
const EMAIL_PATTERN = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const REQUIRED_GMAIL_SCOPE = 'https://www.googleapis.com/auth/gmail.send';
const REQUIRED_DRIVE_SCOPE = 'https://www.googleapis.com/auth/drive';

function isValidOptionalAttachment(file, year, month) {
  if (!file?.driveId || !Number.isInteger(year) || !Number.isInteger(month)) return false;

  const period = Number.isInteger(file.periodYear) && Number.isInteger(file.periodMonth)
    ? { year: file.periodYear, month: file.periodMonth }
    : getFilePeriod({
      name: file.nombre,
      path: file.path,
      folderPath: file.pseudoPath,
    });
  return period?.year === year && period?.month === month;
}

function resolveAgencyAttachments(agency, template, year, month) {
  const optionalCodes = new Set([...ALWAYS_OPTIONAL_CODES, ...(template.archivosOpcionales || [])]);
  const attachments = [];

  for (const code of template.archivosIndividuales || []) {
    const key = CODE_TO_KEY[code];
    const slot = agency.archivos?.[key];
    const { source, file } = resolvePrincipalFile(key, slot, agency.fuentesPrincipales?.[key]);
    if (optionalCodes.has(code) && !isValidOptionalAttachment(file, year, month)) continue;
    if (!file) {
      if (source === 'system' && hasLinkedDriveFile(slot)) {
        throw new Error(`Falta el archivo ${code} para ${agency.nombre}: el principal es el del Sistema y no está generado. Genéralo o elige Google Drive en Archivos asociados. No se inició el envío.`);
      }
      throw new Error(`Falta el archivo ${code} para ${agency.nombre}. No se inició el envío.`);
    }
    attachments.push({
      code,
      driveId: file.driveId,
      nombre: file.nombre || `${code}.pdf`,
      ...(optionalCodes.has(code) ? { optional: true } : {}),
    });
  }

  return attachments;
}

function resolveAgencyMailRecipients(agency, template, inspectionMode) {
  const errors = {};
  if (inspectionMode) {
    const emails = normalizeEmailList(agency.correoInspeccion, 'correoInspeccion', errors);
    if (!emails.length && !Object.keys(errors).length) {
      errors.correoInspeccion = 'At least one inspection email address is required';
    }
    return { correo: emails.join(', '), cc: [], cco: [], errors };
  }

  const correo = String(agency.correo || '').trim().toLowerCase();
  if (!EMAIL_PATTERN.test(correo)) errors.correo = 'Must be a valid email address';
  const cc = mergeEmailLists([template.cc, agency.cc], 'cc', errors)
    .filter((email) => email !== correo);
  const cco = mergeEmailLists([template.cco, agency.cco], 'cco', errors)
    .filter((email) => email !== correo && !cc.includes(email));
  return { correo, cc, cco, errors };
}

function getInspectionRecipientUpdates(job, agencies) {
  const resumableIndexes = getResumableRecipientIndexes(job);
  const inspectionIndexes = resumableIndexes.filter((index) => (
    job.inspectionVisitKey || job.recipients[index]?.inspectionVisitKey
  ));
  if (!inspectionIndexes.length) return { updates: [], error: '' };

  const agenciesById = new Map(agencies.map((agency) => [String(agency._id), agency]));
  const updates = [];
  for (const index of inspectionIndexes) {
    const recipient = job.recipients[index];
    const agency = agenciesById.get(String(recipient.agencyId));
    if (!agency) {
      return { updates: [], error: 'No se pudieron cargar las agencias para reanudar el envío de inspección.' };
    }
    const resolved = resolveAgencyMailRecipients(agency, {}, true);
    if (Object.keys(resolved.errors).length) {
      return {
        updates: [],
        error: `Configura correos de inspección válidos para ${agency.nombre} antes de reanudar el envío.`,
      };
    }
    updates.push({ index, correo: resolved.correo, cc: resolved.cc, cco: resolved.cco });
  }
  return { updates, error: '' };
}

function serializeJob(job) {
  return {
    id: String(job._id),
    status: job.status,
    templateKey: job.templateKey,
    templateName: job.templateName,
    year: job.year,
    month: job.month,
    total: job.total,
    completed: job.completed,
    currentName: job.currentName,
    recipients: job.results,
    canResume: job.status === 'failed' && getResumableRecipientIndexes(job).length > 0,
    error: job.error,
    logError: job.logError,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
  };
}

async function createMailJob(req, res, next) {
  try {
    const {
      agencyIds, templateKey, subject, message, year, month, googleAccessToken,
      inspectionVisit, inspectionVisits,
    } = req.body || {};
    const hasInspectionVisits = Object.hasOwn(req.body || {}, 'inspectionVisits');
    const hasSingleInspectionVisit = inspectionVisit !== undefined;
    if (
      !Array.isArray(agencyIds) || agencyIds.length === 0 || agencyIds.length > 500 ||
      !agencyIds.every((id) => mongoose.isValidObjectId(id)) ||
      typeof templateKey !== 'string' || !templateKey.trim() ||
      typeof subject !== 'string' || !subject.trim() || /[\r\n]/.test(subject) ||
      typeof message !== 'string' || !message.trim() ||
      !Number.isInteger(Number(year)) || Number(year) < 1900 || Number(year) > 2100 ||
      !Number.isInteger(Number(month)) || Number(month) < 1 || Number(month) > 12 ||
      typeof googleAccessToken !== 'string' || !googleAccessToken.trim()
    ) {
      return res.status(400).json({ message: 'Selecciona destinatarios, plantilla, período y autorización válidos.' });
    }

    const validVisit = (value, requireAgencyId) => (
      value
      && typeof value === 'object'
      && !Array.isArray(value)
      && Object.keys(value).every((field) => (
        ['agencyId', 'calendarEventId', 'startAt', 'endAt'].includes(field)
      ))
      && (!requireAgencyId || mongoose.isValidObjectId(value.agencyId))
      && (!value.agencyId || mongoose.isValidObjectId(value.agencyId))
      && mongoose.isValidObjectId(value.calendarEventId)
      && typeof value.startAt === 'string'
      && typeof value.endAt === 'string'
      && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value.startAt)
      && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d{1,3})?)?(?:Z|[+-]\d{2}:\d{2})$/.test(value.endAt)
      && Number.isFinite(new Date(value.startAt).getTime())
      && Number.isFinite(new Date(value.endAt).getTime())
      && new Date(value.endAt) > new Date(value.startAt)
    );
    if (
      (hasInspectionVisits && hasSingleInspectionVisit)
      || (hasInspectionVisits && (
        !Array.isArray(inspectionVisits)
        || inspectionVisits.length === 0
        || !inspectionVisits.every((visit) => validVisit(visit, true))
      ))
      || (hasSingleInspectionVisit && !validVisit(inspectionVisit, false))
    ) {
      return res.status(400).json({ message: 'Los datos de la visita para el correo no son válidos.' });
    }

    const selectedIds = [...new Set(agencyIds.map(String))];
    const period = `${Number(year)}-${String(Number(month)).padStart(2, '0')}`;
    let visitEmailContext;
    let visitEmailKey;
    let visitContextByAgency = new Map();
    if (hasInspectionVisits || hasSingleInspectionVisit) {
      if (!['admin', 'developer'].includes(req.user?.rol)) {
        return res.status(403).json({ message: 'Solo administración puede enviar correos de visitas.' });
      }
      const requestedVisits = hasInspectionVisits
        ? inspectionVisits
        : [{ ...inspectionVisit, agencyId: selectedIds[0] }];
      if (
        requestedVisits.length !== selectedIds.length
        || new Set(requestedVisits.map((visit) => String(visit.agencyId))).size !== requestedVisits.length
        || requestedVisits.some((visit) => !selectedIds.includes(String(visit.agencyId)))
      ) {
        return res.status(400).json({
          message: 'Cada agencia seleccionada debe tener exactamente una visita programada para el período.',
        });
      }

      const requestedByAgency = new Map(requestedVisits.map((visit) => [
        String(visit.agencyId),
        visit,
      ]));
      const calendarEventIds = requestedVisits.map((visit) => visit.calendarEventId);
      const [records, events] = await Promise.all([
        AgencyMonthlyInspection.find({
          agencyId: { $in: selectedIds },
          period,
          visitStatus: 'scheduled',
          calendarEventId: { $in: calendarEventIds },
        }).select('agencyId calendarEventId').lean(),
        CalendarEvent.find({
          _id: { $in: calendarEventIds },
          agencyId: { $in: selectedIds },
          type: 'agency_visit',
        }).select('_id agencyId startAt endAt').lean(),
      ]);
      const recordByAgency = new Map(records.map((record) => [String(record.agencyId), record]));
      const eventById = new Map(events.map((event) => [String(event._id), event]));
      for (const [agencyId, requested] of requestedByAgency) {
        const record = recordByAgency.get(agencyId);
        const event = eventById.get(String(requested.calendarEventId));
        if (
          !record
          || String(record.calendarEventId) !== String(requested.calendarEventId)
          || !event
          || String(event.agencyId) !== agencyId
          || new Date(event.startAt).getTime() !== new Date(requested.startAt).getTime()
          || new Date(event.endAt).getTime() !== new Date(requested.endAt).getTime()
        ) {
          return res.status(409).json({
            message: `La fecha de visita de una agencia cambió o ya no está programada. Actualiza Inspecciones e inténtalo de nuevo.`,
          });
        }

        const context = {
          agencyId,
          period,
          calendarEventId: event._id,
          startAt: event.startAt,
          endAt: event.endAt,
        };
        visitContextByAgency.set(agencyId, {
          ...context,
          key: getInspectionVisitEmailKey(context),
        });
      }

      const visitKeys = [...visitContextByAgency.values()].map((visit) => visit.key);
      const existingVisitJob = await MailJob.exists({ inspectionVisitKey: { $in: visitKeys } })
        || await MailJob.exists({ 'recipients.inspectionVisitKey': { $in: visitKeys } });
      if (existingVisitJob) {
        return res.status(409).json({
          message: 'Ya existe un envío para esta fecha de visita en una o más agencias. Revisa el estado antes de intentar nuevamente.',
        });
      }
      if (visitContextByAgency.size === 1) {
        const { key, ...context } = [...visitContextByAgency.values()][0];
        visitEmailContext = context;
        visitEmailKey = key;
      }
    }

    const existingJob = await MailJob.exists({ owner: req.user._id, status: { $in: ['queued', 'processing'] } });
    if (existingJob) return res.status(409).json({ message: 'Ya tienes un envío en proceso. Espera a que termine antes de iniciar otro.' });

    const oauthClient = new google.auth.OAuth2(process.env.GOOGLE_CLIENT_ID);
    oauthClient.setCredentials({ access_token: googleAccessToken });
    let profile;
    let scopes;
    try {
      const [profileResponse, tokenInfo] = await Promise.all([
        google.oauth2({ version: 'v2', auth: oauthClient }).userinfo.get(),
        oauthClient.getTokenInfo(googleAccessToken),
      ]);
      profile = profileResponse.data;
      scopes = tokenInfo.scopes || [];
    } catch {
      return res.status(401).json({ message: 'No se pudo validar la autorización de Google. Autoriza Gmail e inténtalo de nuevo.' });
    }

    if (!profile.verified_email || profile.email?.toLowerCase() !== req.user.correo.toLowerCase()) {
      return res.status(403).json({ message: 'La cuenta autorizada de Google debe coincidir con la cuenta de la sesión.' });
    }
    if (!scopes.includes(REQUIRED_GMAIL_SCOPE)) {
      return res.status(403).json({ message: 'Falta el permiso de Gmail para enviar. Autoriza Gmail e inténtalo de nuevo.' });
    }

    const template = await Template.findOne({ key: templateKey.trim().toLowerCase(), activa: true });
    if (!template) return res.status(400).json({ message: 'La plantilla seleccionada ya no está disponible o está inactiva.' });

    const agencies = await Agency.find({ _id: { $in: selectedIds } });
    const agenciesById = new Map(agencies.map((agency) => [String(agency._id), agency]));
    if (agenciesById.size !== selectedIds.length) {
      return res.status(400).json({ message: 'Una o más agencias seleccionadas ya no existen. Actualiza la lista e inténtalo de nuevo.' });
    }
    const consultantIds = [...new Set([...agenciesById.values()]
      .map((agency) => String(agency.consultantId || ''))
      .filter(Boolean))];
    const consultants = consultantIds.length
      ? await User.find({ _id: { $in: consultantIds } }).select('_id nombre').lean()
      : [];
    const consultantNameById = new Map(consultants.map((consultant) => [
      String(consultant._id),
      consultant.nombre,
    ]));

    const monthlyRecords = await AgencyMonthlyFiles.find({
      agencyId: { $in: selectedIds },
      period,
    }).select('agencyId archivos fuentesPrincipales').lean();
    const recordsByAgency = new Map(monthlyRecords.map((record) => [String(record.agencyId), record]));
    const orderedAgencies = selectedIds.map((id) => ({
      ...agenciesById.get(id).toObject(),
      archivos: recordsByAgency.get(id)?.archivos || {},
      fuentesPrincipales: recordsByAgency.get(id)?.fuentesPrincipales || {},
    }));
    const withoutEmail = visitContextByAgency.size
      ? []
      : orderedAgencies.filter((agency) => !EMAIL_PATTERN.test(String(agency.correo || '').trim()));
    if (withoutEmail.length) {
      return res.status(400).json({
        message: `No se inició el envío: ${withoutEmail.map((agency) => agency.nombre).join(', ')} no tiene un correo válido.`,
      });
    }

    const recipients = [];
    for (const agency of orderedAgencies) {
      const inspectionMode = visitContextByAgency.has(String(agency._id));
      const mailRecipients = resolveAgencyMailRecipients(agency, template, inspectionMode);
      if (Object.keys(mailRecipients.errors).length) {
        if (inspectionMode && mailRecipients.errors.correoInspeccion === 'At least one inspection email address is required') {
          return res.status(400).json({
            message: `No se inició el envío: ${agency.nombre} no tiene correos de inspección configurados.`,
          });
        }
        return res.status(400).json({
          message: inspectionMode
            ? `Hay direcciones de inspección no válidas para ${agency.nombre}.`
            : mailRecipients.errors.correo
              ? `No se inició el envío: ${agency.nombre} no tiene un correo válido.`
              : `Hay direcciones CC/CCO no válidas para ${agency.nombre}.`,
          errors: mailRecipients.errors,
        });
      }
      recipients.push({
        agencyId: String(agency._id),
        agencyName: agency.nombre,
        correo: mailRecipients.correo,
        consultantName: consultantNameById.get(String(agency.consultantId || '')) || '',
        ...(visitContextByAgency.has(String(agency._id)) ? {
          inspectionVisit: {
            agencyId: visitContextByAgency.get(String(agency._id)).agencyId,
            calendarEventId: visitContextByAgency.get(String(agency._id)).calendarEventId,
            period: visitContextByAgency.get(String(agency._id)).period,
            startAt: visitContextByAgency.get(String(agency._id)).startAt,
            endAt: visitContextByAgency.get(String(agency._id)).endAt,
          },
          inspectionVisitKey: visitContextByAgency.get(String(agency._id)).key,
        } : {}),
        cc: mailRecipients.cc,
        cco: mailRecipients.cco,
        attachments: resolveAgencyAttachments(agency, template, Number(year), Number(month)),
      });
    }

    const needsDrive = template.archivosGlobales.length > 0 || recipients.some((recipient) => (
      recipient.attachments.length > 0
    ));
    if (needsDrive && !scopes.includes(REQUIRED_DRIVE_SCOPE)) {
      return res.status(403).json({ message: 'Falta el permiso de Google Drive para preparar adjuntos y compartir copias auxiliares. Autoriza Drive e inténtalo de nuevo.' });
    }

    const job = await MailJob.create({
      owner: req.user._id,
      ownerEmail: req.user.correo,
      templateKey: template.key,
      templateName: template.nombre,
      year: Number(year),
      month: Number(month),
      subject: subject.trim(),
      message,
      ...(visitEmailContext ? { inspectionVisit: visitEmailContext } : {}),
      ...(visitEmailContext && visitEmailKey ? { inspectionVisitKey: visitEmailKey } : {}),
      globalAttachments: template.archivosGlobales.map(({ driveId, nombre }) => ({ driveId, nombre })),
      recipients,
      total: recipients.length,
      encryptedGoogleAccessToken: encryptGoogleToken(googleAccessToken),
    });

    await logServerEvent('job_queued', {
      userId: req.user._id,
      jobId: job._id,
      status: job.status,
      total: job.total,
    });
    kickMailJobWorker();
    req.auditSubject = `${job.templateName} (${job.total})`;
    return res.status(202).json(serializeJob(job));
  } catch (error) {
    if (error.message?.startsWith('Falta el archivo')) return res.status(400).json({ message: error.message });
    if (error.code === 11000 && (
      error.keyPattern?.inspectionVisitKey || error.message?.includes('inspectionVisitKey')
    )) {
      return res.status(409).json({
        message: 'Ya existe un envío para esta fecha de visita. Revisa el estado antes de intentar nuevamente.',
      });
    }
    return next(error);
  }
}

async function getActiveMailJob(req, res, next) {
  try {
    const job = await MailJob.findOne({ owner: req.user._id, status: { $in: ['queued', 'processing'] } }).sort({ createdAt: -1 });
    return res.json(job ? serializeJob(job) : null);
  } catch (error) {
    return next(error);
  }
}

async function getMailJob(req, res, next) {
  try {
    if (!mongoose.isValidObjectId(req.params.jobId)) return res.status(404).json({ message: 'No se encontró el proceso.' });
    const job = await MailJob.findOne({ _id: req.params.jobId, owner: req.user._id });
    if (!job) return res.status(404).json({ message: 'No se encontró el proceso.' });
    return res.json(serializeJob(job));
  } catch (error) {
    return next(error);
  }
}

async function resumeMailJob(req, res, next) {
  try {
    if (!mongoose.isValidObjectId(req.params.jobId)) {
      return res.status(404).json({ message: 'No se encontró el proceso.' });
    }

    const { googleAccessToken } = req.body || {};
    if (typeof googleAccessToken !== 'string' || !googleAccessToken.trim()) {
      return res.status(400).json({ message: 'Autoriza Gmail antes de continuar el envío.' });
    }

    const job = await MailJob.findOne({
      _id: req.params.jobId,
      owner: req.user._id,
      status: 'failed',
    });
    if (!job) {
      return res.status(404).json({ message: 'El proceso no existe o ya no se puede continuar.' });
    }

    const resumableIndexes = getResumableRecipientIndexes(job);
    if (!resumableIndexes.length) {
      return res.status(409).json({
        message: 'No hay destinatarios seguros para reintentar. Revisa Elementos enviados para confirmar los correos con resultado incierto.',
      });
    }

    const isInspectionJob = Boolean(job.inspectionVisitKey)
      || job.recipients.some((recipient) => Boolean(recipient.inspectionVisitKey));
    let inspectionRecipientUpdates = [];
    if (isInspectionJob) {
      const agencyIds = [...new Set(resumableIndexes
        .map((index) => job.recipients[index])
        .filter((recipient) => job.inspectionVisitKey || recipient.inspectionVisitKey)
        .map((recipient) => recipient.agencyId))];
      const agencies = await Agency.find({ _id: { $in: agencyIds } })
        .select('_id nombre correoInspeccion')
        .lean();
      const resolution = getInspectionRecipientUpdates(job, agencies);
      if (resolution.error) return res.status(409).json({ message: resolution.error });
      inspectionRecipientUpdates = resolution.updates;
    }

    const activeJob = await MailJob.exists({
      owner: req.user._id,
      status: { $in: ['queued', 'processing'] },
    });
    if (activeJob) {
      return res.status(409).json({ message: 'Ya tienes un envío en proceso. Espera a que termine antes de continuar otro.' });
    }

    const oauthClient = new google.auth.OAuth2(process.env.GOOGLE_CLIENT_ID);
    oauthClient.setCredentials({ access_token: googleAccessToken });
    let profile;
    let scopes;
    try {
      const [profileResponse, tokenInfo] = await Promise.all([
        google.oauth2({ version: 'v2', auth: oauthClient }).userinfo.get(),
        oauthClient.getTokenInfo(googleAccessToken),
      ]);
      profile = profileResponse.data;
      scopes = tokenInfo.scopes || [];
    } catch {
      return res.status(401).json({ message: 'No se pudo validar la autorización de Google. Autoriza Gmail e inténtalo de nuevo.' });
    }

    if (!profile.verified_email || profile.email?.toLowerCase() !== job.ownerEmail.toLowerCase()) {
      return res.status(403).json({ message: 'La cuenta autorizada de Google debe coincidir con la cuenta propietaria del envío.' });
    }
    if (!scopes.includes(REQUIRED_GMAIL_SCOPE)) {
      return res.status(403).json({ message: 'Falta el permiso de Gmail para continuar. Autoriza Gmail e inténtalo de nuevo.' });
    }
    const needsDrive = job.globalAttachments.length > 0 || resumableIndexes.some((index) => (
      (job.recipients[index].attachments || []).length > 0
    ));
    if (needsDrive && !scopes.includes(REQUIRED_DRIVE_SCOPE)) {
      return res.status(403).json({ message: 'Falta el permiso de Google Drive para preparar los adjuntos. Autoriza Drive e inténtalo de nuevo.' });
    }

    const results = job.results.map((result) => result.toObject?.() || result);
    inspectionRecipientUpdates.forEach(({ index, correo, cc, cco }) => {
      job.recipients[index].correo = correo;
      job.recipients[index].cc = cc;
      job.recipients[index].cco = cco;
    });
    resumableIndexes.forEach((index) => {
      results[index] = {
        ...results[index],
        status: 'pending',
        retryable: false,
        error: '',
        gmailMessageId: '',
        attachedFiles: [],
      };
    });
    const completed = results.filter((result) => (
      ['sent', 'failed', 'unknown'].includes(result.status)
    )).length;
    const queuedJob = await MailJob.findOneAndUpdate(
      { _id: job._id, owner: req.user._id, status: 'failed' },
      {
        $set: {
          status: 'queued',
          results,
          completed,
          currentIndex: resumableIndexes[0],
          currentName: '',
          error: '',
          logError: '',
          expiresAt: null,
          encryptedGoogleAccessToken: encryptGoogleToken(googleAccessToken),
        },
      },
      { new: true, runValidators: true },
    );
    if (!queuedJob) {
      return res.status(409).json({ message: 'El proceso ya está en curso o cambió de estado. Actualiza el historial.' });
    }

    let logError = '';
    try {
      const mailLog = await MailLog.findOne({ mailJobId: queuedJob._id });
      if (mailLog) {
        mailLog.mailJobStatus = 'queued';
        await mailLog.save();
      }
    } catch (error) {
      logError = `El envío se reanudó, pero el historial no se pudo actualizar: ${error.message}`;
      logServerEvent('job_resume_log_update_failed', {
        userId: req.user._id,
        jobId: queuedJob._id,
        message: error.message,
      });
    }

    await logServerEvent('job_resumed', {
      userId: req.user._id,
      jobId: queuedJob._id,
      status: queuedJob.status,
      total: queuedJob.total,
      resumedRecipients: resumableIndexes.length,
    });
    kickMailJobWorker();
    return res.status(202).json({ ...serializeJob(queuedJob), logError });
  } catch (error) {
    return next(error);
  }
}

module.exports = {
  createMailJob,
  getActiveMailJob,
  getMailJob,
  resumeMailJob,
  resolveAgencyAttachments,
  resolveAgencyMailRecipients,
  getInspectionRecipientUpdates,
};