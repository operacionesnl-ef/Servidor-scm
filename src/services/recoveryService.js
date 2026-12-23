'use strict';

const mongoose = require('mongoose');
const ActivityLog = require('../models/ActivityLog');
const Agency = require('../models/Agency');
const AgencyMonthlyFiles = require('../models/AgencyMonthlyFiles');
const AgencyMonthlyInspection = require('../models/AgencyMonthlyInspection');
const AgencyNote = require('../models/AgencyNote');
const AgencyPersonalization = require('../models/AgencyPersonalization');
const AgencyTag = require('../models/AgencyTag');
const CalendarEvent = require('../models/CalendarEvent');
const DocumentAgencyAssignment = require('../models/DocumentAgencyAssignment');
const MailLog = require('../models/Maillog');
const Template = require('../models/Template');
const { publishPendingChange } = require('./notificationEvents');
const { getMovementExpiryDate } = require('../utils/activityLogRetention');

const RECOVERY_VERSION = 2;
const MAX_RECOVERY_BYTES = 12 * 1024 * 1024; // MongoDB admite 16 MB por documento.

/**
 * Qué se borra y se recupera junto con cada registro. Es el único lugar donde se define:
 * `related` son tablas que se eliminan con él; `links`, listas donde solo se quita la referencia.
 */
const RECOVERABLE = {
  Agency: {
    model: Agency,
    label: 'Agencia',
    related: [
      { name: 'CalendarEvent', model: CalendarEvent, field: 'agencyId' },
      { name: 'AgencyMonthlyInspection', model: AgencyMonthlyInspection, field: 'agencyId' },
      { name: 'AgencyMonthlyFiles', model: AgencyMonthlyFiles, field: 'agencyId' },
      { name: 'AgencyNote', model: AgencyNote, field: 'agencyId' },
      { name: 'AgencyPersonalization', model: AgencyPersonalization, field: 'agencyId' },
      { name: 'DocumentAgencyAssignment', model: DocumentAgencyAssignment, field: 'agencyId' },
    ],
  },
  Template: { model: Template, label: 'Plantilla' },
  MailLog: { model: MailLog, label: 'Registro de envío' },
  CalendarEvent: { model: CalendarEvent, label: 'Actividad del calendario' },
  AgencyNote: { model: AgencyNote, label: 'Nota de agencia' },
  AgencyTag: {
    model: AgencyTag,
    label: 'Etiqueta',
    links: [
      { name: 'Agency', model: Agency, field: 'tags' },
      { name: 'AgencyPersonalization', model: AgencyPersonalization, field: 'tags' },
    ],
  },
};

class RecoveryError extends Error {
  constructor(statusCode, message) {
    super(message);
    this.name = 'RecoveryError';
    this.statusCode = statusCode;
  }
}

/**
 * Guarda el respaldo completo ANTES de borrar. Usa los documentos crudos de MongoDB para
 * conservar fechas, ids, mapas y campos ocultos. Si falla, quien llama no debe borrar nada.
 */
async function saveRecovery(req, entity, id, { subject = '', agencyId } = {}) {
  const definition = RECOVERABLE[entity];
  const documentId = new mongoose.Types.ObjectId(String(id));
  const snapshot = await definition.model.collection.findOne({ _id: documentId });
  if (!snapshot) throw new RecoveryError(404, 'El registro ya no existe.');

  const related = {};
  for (const { name, model, field } of definition.related || []) {
    related[name] = await model.collection.find({ [field]: documentId }).toArray();
  }
  const links = {};
  for (const { name, model, field } of definition.links || []) {
    const linked = await model.collection
      .find({ [field]: documentId }, { projection: { _id: 1 } })
      .toArray();
    links[name] = linked.map((document) => document._id);
  }

  const recovery = { version: RECOVERY_VERSION, entity, subject, snapshot, related, links };
  if (mongoose.mongo.BSON.calculateObjectSize(recovery) > MAX_RECOVERY_BYTES) {
    throw new RecoveryError(409, 'El registro es demasiado grande para respaldarlo; no se eliminó nada.');
  }

  const now = new Date();
  const method = req.method || 'DELETE';
  const path = `${req.baseUrl || ''}${req.path || ''}`;
  const { insertedId } = await ActivityLog.collection.insertOne({
    usuario: req.user._id,
    usuarioNombre: req.user.nombre,
    usuarioCorreo: req.user.correo,
    accion: `${method} ${path}`,
    descripcion: `Eliminó ${definition.label.toLocaleLowerCase('es-MX')}${subject ? `: ${subject}` : ''}`.slice(0, 240),
    tipo: 'eliminacion',
    ...(agencyId ? { agencyId: new mongoose.Types.ObjectId(String(agencyId)) } : {}),
    detalle: { method, path, recovery },
    fecha: now,
    ultimaFecha: now,
    veces: 1,
    ip: req.ip,
    expiresAt: getMovementExpiryDate(now),
  });
  req.auditLogId = insertedId;
  req.auditSubject = subject;
  return insertedId;
}

/** Elimina los registros dependientes definidos arriba y quita las referencias. */
async function deleteRelated(entity, id) {
  const { related = [], links = [] } = RECOVERABLE[entity];
  await Promise.all([
    ...related.map(({ model, field }) => model.deleteMany({ [field]: id })),
    ...links.map(({ model, field }) => model.updateMany({ [field]: id }, { $pull: { [field]: id } })),
  ]);
}

async function insertMissing(model, documents) {
  if (!documents?.length) return 0;
  try {
    const result = await model.collection.insertMany(documents, { ordered: false });
    return result.insertedCount;
  } catch (error) {
    // Los que ya existen se respetan: recuperar nunca sobrescribe datos vigentes.
    const failures = [error.writeErrors || []].flat();
    if (!failures.length || failures.some((failure) => failure.code !== 11000)) throw error;
    return error.insertedCount ?? error.result?.insertedCount ?? 0;
  }
}

async function restoreCompleteRecovery(recovery) {
  const definition = RECOVERABLE[recovery.entity];
  try {
    await definition.model.collection.insertOne(recovery.snapshot);
  } catch (error) {
    if (error.code !== 11000) throw error;
    // Un borrado interrumpido pudo dejar el registro principal: se completa lo que falte.
    if (!await definition.model.collection.findOne({ _id: recovery.snapshot._id })) throw error;
  }
  const restored = {};
  for (const { name, model } of definition.related || []) {
    restored[name] = await insertMissing(model, recovery.related?.[name]);
  }
  for (const { name, model, field } of definition.links || []) {
    const ids = recovery.links?.[name] || [];
    if (!ids.length) continue;
    const result = await model.updateMany(
      { _id: { $in: ids } },
      { $addToSet: { [field]: recovery.snapshot._id } },
    );
    restored[name] = result.modifiedCount;
  }
  publishPendingChange();
  return { id: String(recovery.snapshot._id), related: restored };
}

/** Restaura un respaldo. Los anteriores a la versión 2 solo contienen el registro principal. */
async function restoreRecovery(activityId, actor) {
  const now = new Date();
  // Reclamar primero evita que dos personas restauren lo mismo a la vez.
  const claimed = await ActivityLog.collection.findOneAndUpdate(
    { _id: activityId, 'detalle.recovery.restoredAt': { $exists: false } },
    { $set: { 'detalle.recovery.restoredAt': now, 'detalle.recovery.restoredBy': String(actor._id) } },
  );
  const activity = claimed?.value || (claimed?._id ? claimed : null);
  if (!activity) throw new RecoveryError(409, 'Este registro ya fue restaurado.');

  const { recovery } = activity.detalle;
  try {
    if (recovery.version === RECOVERY_VERSION) {
      return { entity: recovery.entity, ...await restoreCompleteRecovery(recovery) };
    }
    const restored = await RECOVERABLE[recovery.entity].model.create(recovery.snapshot);
    return { entity: recovery.entity, id: String(restored._id), related: {} };
  } catch (error) {
    await ActivityLog.collection.updateOne(
      { _id: activityId },
      { $unset: { 'detalle.recovery.restoredAt': '', 'detalle.recovery.restoredBy': '' } },
    );
    throw error;
  }
}

function summarizeRecovery(recovery) {
  return {
    entity: recovery.entity,
    label: RECOVERABLE[recovery.entity]?.label || recovery.entity,
    subject: recovery.subject || recovery.snapshot?.nombre || recovery.snapshot?.title || '',
    complete: recovery.version === RECOVERY_VERSION,
    related: Object.fromEntries(Object.entries(recovery.related || {})
      .map(([name, documents]) => [name, documents.length])
      .filter(([, count]) => count)),
    available: Boolean(recovery.snapshot) && !recovery.restoredAt,
    ...(recovery.restoredAt ? { restoredAt: recovery.restoredAt } : {}),
  };
}

module.exports = {
  RECOVERABLE,
  RecoveryError,
  deleteRelated,
  restoreRecovery,
  saveRecovery,
  summarizeRecovery,
};
