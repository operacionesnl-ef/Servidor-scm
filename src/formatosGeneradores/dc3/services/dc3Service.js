'use strict';

const crypto = require('node:crypto');
const mongoose = require('mongoose');
const Agency = require('../../../models/Agency');
const Dc3Document = require('../../../models/Dc3Document');
const Dc3Job = require('../../../models/Dc3Job');
const Formulario = require('../../../models/Formulario');
const RegistroFormulario = require('../../../models/RegistroFormulario');
const { isValidCurp } = require('../../../services/formularioDomain');
const { DC3_CONSTANTS } = require('./generardc3');

const TEMPLATE_VERSION = '1';
const ACTIVE_STATUSES = ['pending', 'processing', 'uploading', 'retry'];
const ALLOWED_STATUSES = ['pending', 'processing', 'uploading', 'completed', 'failed', 'retry', 'cancelled'];
const EXCEL_JOB_PRIORITY = 100;

function kickDc3Worker() {
  require('./dc3Worker').kickDc3Worker();
}

function localDate(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Monterrey',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date);
  const values = Object.fromEntries(parts.map(({ type, value: partValue }) => [type, partValue]));
  return `${values.year}-${values.month}-${values.day}`;
}

function cleanText(value) {
  return String(value ?? '').trim().replace(/\s+/g, ' ');
}

function createDc3Snapshot(registro, agency) {
  const course = registro.datosConstancia || {};
  const employer = registro.datosAgencia || {};
  const worker = registro.trabajador || {};
  const registeredAt = registro.fechaRegistro || new Date();
  const puesto = cleanText(worker.puesto).toLocaleUpperCase('es-MX');
  return {
    NOMBRE: cleanText(worker.nombreCompleto).toLocaleUpperCase('es-MX'),
    PUESTO: puesto,
    OCUPACION: puesto,
    RAZON_SOCIAL: cleanText(employer.razonSocial || employer.nombreAgencia).toLocaleUpperCase('es-MX'),
    NOMBRE_CURSO: cleanText(course.nombreCurso || course.tituloCurso).toLocaleUpperCase('es-MX'),
    DURACION_HORAS: DC3_CONSTANTS.DURACION_HORAS,
    AREA_TEMATICA: cleanText(course.areaTematica).toLocaleUpperCase('es-MX'),
    AGENTE_CAPACITADOR: DC3_CONSTANTS.AGENTE_CAPACITADOR,
    CURP: cleanText(worker.curp).toLocaleUpperCase('es-MX'),
    RFC: cleanText(employer.rfc || agency?.rfc || agency?.RFC).toLocaleUpperCase('es-MX'),
    FECHA_INICIO: localDate(course.fechaInicioVigencia),
    FECHA_FIN: localDate(course.fechaFinVigencia),
    MARCA: cleanText(registro.marcaId),
    ESTADO: cleanText(agency?.entidadFederativa),
    CIUDAD: cleanText(agency?.ciudad),
    AGENCIA: cleanText(employer.nombreAgencia),
    FECHA_REGISTRO: registeredAt,
    FORMULARIO_ID: String(registro.formularioId),
    REGISTRO_ID: String(registro._id),
  };
}

function validateDc3Snapshot(snapshot) {
  const requiredFields = [
    'NOMBRE', 'PUESTO', 'RAZON_SOCIAL', 'NOMBRE_CURSO', 'DURACION_HORAS',
    'AREA_TEMATICA', 'AGENTE_CAPACITADOR', 'CURP', 'RFC', 'FECHA_INICIO', 'FECHA_FIN',
  ];
  const errors = {};
  for (const field of requiredFields) {
    if (!cleanText(snapshot?.[field])) errors[field] = `${field} es obligatorio.`;
  }
  if (snapshot?.CURP && !isValidCurp(snapshot.CURP)) {
    errors.CURP = 'La CURP debe tener 18 caracteres y un formato válido.';
  }
  if (snapshot?.RFC && !/^(?:[A-ZÑ&]{3}\d{6}[A-Z0-9]{3}|[A-ZÑ&]{4}\d{6}[A-Z0-9]{3})$/.test(snapshot.RFC)) {
    errors.RFC = 'El RFC debe tener 12 o 13 caracteres y un formato válido.';
  }
  for (const field of ['FECHA_INICIO', 'FECHA_FIN']) {
    if (snapshot?.[field] && !/^\d{4}-\d{2}-\d{2}$/.test(snapshot[field])) {
      errors[field] = `${field} debe tener formato AAAA-MM-DD.`;
      continue;
    }
    if (snapshot?.[field]) {
      const date = new Date(`${snapshot[field]}T00:00:00.000Z`);
      if (Number.isNaN(date.getTime()) || date.toISOString().slice(0, 10) !== snapshot[field]) {
        errors[field] = `${field} no es una fecha válida.`;
      }
    }
  }
  return errors;
}

async function getOrCreateDocument(registroId, formularioId) {
  try {
    return await Dc3Document.findOneAndUpdate(
      { registroId },
      {
        $setOnInsert: { registroId },
        $set: { formularioId },
      },
      { upsert: true, new: true, runValidators: true },
    );
  } catch (error) {
    if (error?.code !== 11000) throw error;
    return Dc3Document.findOneAndUpdate(
      { registroId },
      { $set: { formularioId } },
      { new: true, runValidators: true },
    );
  }
}

async function allocateVersion(registroId, formularioId) {
  await getOrCreateDocument(registroId, formularioId);
  const document = await Dc3Document.findOneAndUpdate(
    { registroId },
    { $inc: { nextVersion: 1 } },
    { new: true, runValidators: true },
  );
  if (!document) throw new Error('No se pudo reservar la versión del DC3.');
  return document.nextVersion;
}

async function persistVersion(job) {
  if (job.source === 'excel') return;
  const version = {
    jobId: job._id,
    version: job.version,
    status: job.status,
    snapshot: job.snapshot,
    file: job.file,
    requestedBy: job.requestedBy,
    reason: job.reason,
    requestedAt: job.createdAt || new Date(),
    generatedAt: job.completedAt,
    error: job.error,
  };
  await getOrCreateDocument(job.registroId, job.formularioId);
  await Dc3Document.updateOne(
    { registroId: job.registroId, 'versions.jobId': { $ne: job._id } },
    { $push: { versions: version } },
  );
  await Dc3Document.updateOne(
    { registroId: job.registroId, 'versions.jobId': job._id },
    {
      $set: {
        'versions.$.status': job.status,
        'versions.$.snapshot': job.snapshot,
        'versions.$.file': job.file,
        'versions.$.generatedAt': job.completedAt,
        'versions.$.error': job.error,
      },
    },
  );
  if (job.status === 'completed') {
    await Dc3Document.updateOne(
      { registroId: job.registroId, currentVersion: { $lt: job.version } },
      {
        $set: { currentVersion: job.version, currentFile: job.file },
      },
    );
  }
}

async function createJob(registro, { requestedBy = null, reason = '', idempotencyKey }) {
  const agency = await Agency.findById(registro.agenciaId)
    .select('rfc RFC entidadFederativa ciudad')
    .lean();
  const snapshot = createDc3Snapshot(registro, agency);
  const version = await allocateVersion(registro._id, registro.formularioId);
  const job = await Dc3Job.create({
    source: 'registration',
    registroId: registro._id,
    formularioId: registro.formularioId,
    version,
    idempotencyKey,
    status: 'pending',
    snapshot,
    folder: {
      year: localDate(registro.fechaRegistro).slice(0, 4),
      month: localDate(registro.fechaRegistro).slice(5, 7),
      course: snapshot.NOMBRE_CURSO,
      state: snapshot.ESTADO,
      brand: snapshot.MARCA,
      city: snapshot.CIUDAD,
    },
    requestedBy,
    reason: cleanText(reason).slice(0, 300),
    templateVersion: TEMPLATE_VERSION,
  });
  await persistVersion(job);
  return job;
}

async function enqueueAutomaticDc3Job(registroId) {
  if (!mongoose.isValidObjectId(registroId)) throw new TypeError('El identificador del registro no es válido.');
  const idempotencyKey = `registration:${String(registroId)}`;
  let job = await Dc3Job.findOne({ idempotencyKey });
  if (!job) {
    const registro = await RegistroFormulario.findOne({ _id: registroId, estado: 'valido' });
    if (!registro) throw new Error('No se encontró el registro válido para generar el DC3.');
    try {
      job = await createJob(registro, {
        idempotencyKey,
        reason: 'Generación automática por registro',
      });
    } catch (error) {
      if (error?.code !== 11000) throw error;
      job = await Dc3Job.findOne({ idempotencyKey });
      if (!job) throw error;
    }
  }
  await RegistroFormulario.updateOne(
    { _id: registroId },
    { $set: { 'dc3.queueStatus': 'queued', 'dc3.queuedAt': job.createdAt || new Date() } },
  );
  kickDc3Worker();
  return job;
}

async function queuePendingAutomaticRegistrations(limit = 25) {
  const pending = await RegistroFormulario.find({
    estado: 'valido',
    'dc3.queueStatus': 'pending',
    $or: [
      { 'dc3.queueRetryAt': null },
      { 'dc3.queueRetryAt': { $exists: false } },
      { 'dc3.queueRetryAt': { $lte: new Date() } },
    ],
  }).select('_id').sort({ fechaRegistro: 1 }).limit(limit).lean();
  for (const registro of pending) {
    try {
      await enqueueAutomaticDc3Job(registro._id);
    } catch (error) {
      await RegistroFormulario.updateOne(
        { _id: registro._id, 'dc3.queueStatus': 'pending' },
        {
          $inc: { 'dc3.queueAttempts': 1 },
          $set: { 'dc3.queueRetryAt': new Date(Date.now() + 60_000) },
        },
      );
      const { logConsoleEvent } = require('../../../utils/serverLogger');
      logConsoleEvent('dc3_auto_queue_failed', {
        registrationId: String(registro._id),
        message: String(error?.message || 'No se pudo agregar el registro a la cola DC3.').slice(0, 500),
      });
    }
  }
  return pending.length;
}

async function requestDc3Generation(registroId, { requestedBy = null, reason = 'Generación manual' } = {}) {
  if (!mongoose.isValidObjectId(registroId)) {
    const error = new Error('El identificador del registro no es válido.');
    error.status = 400;
    throw error;
  }
  const registro = await RegistroFormulario.findOne({ _id: registroId, estado: 'valido' });
  if (!registro) {
    const error = new Error('No se encontró un registro válido para generar el DC3.');
    error.status = 404;
    throw error;
  }
  const activeJob = await Dc3Job.findOne({
    registroId,
    status: { $in: ACTIVE_STATUSES },
  }).sort({ version: -1 });
  if (activeJob) return activeJob;
  const job = await createJob(registro, {
    requestedBy,
    reason,
    idempotencyKey: `manual:${crypto.randomUUID()}`,
  });
  kickDc3Worker();
  return job;
}

async function requestDc3GenerationFromExcel(snapshot, {
  batchId,
  rowNumber,
  batchPosition,
  batchTotal,
  folder,
  requestedBy = null,
  reason = 'Generación solicitada desde Excel de participantes',
} = {}) {
  const validationErrors = validateDc3Snapshot(snapshot);
  if (Object.keys(validationErrors).length) {
    const error = new Error(Object.values(validationErrors).join(' '));
    error.status = 400;
    throw error;
  }
  if (
    !batchId
    || !Number.isInteger(rowNumber)
    || !Number.isInteger(batchPosition)
    || !Number.isInteger(batchTotal)
    || !folder
  ) {
    throw new TypeError('Faltan datos para encolar el DC3 importado desde Excel.');
  }
  const job = await Dc3Job.create({
    source: 'excel',
    registroId: null,
    formularioId: null,
    version: 1,
    idempotencyKey: `excel:${batchId}:${rowNumber}`,
    status: 'pending',
    priority: EXCEL_JOB_PRIORITY,
    snapshot,
    batchId,
    batchPosition,
    batchTotal,
    folder,
    requestedBy,
    reason: cleanText(reason).slice(0, 300),
    templateVersion: TEMPLATE_VERSION,
  });
  kickDc3Worker();
  return job;
}

async function prioritizePendingExcelJobs() {
  const filter = {
    source: 'excel',
    status: { $in: ['pending', 'retry'] },
  };
  const pending = await Dc3Job.countDocuments(filter);
  const result = await Dc3Job.updateMany(
    {
      ...filter,
      $or: [
        { priority: { $lt: EXCEL_JOB_PRIORITY } },
        { priority: { $exists: false } },
      ],
    },
    { $set: { priority: EXCEL_JOB_PRIORITY } },
  );
  if (pending) kickDc3Worker();
  return { pending, prioritized: result.modifiedCount || 0 };
}

async function cancelDc3ExcelBatch(batchId) {
  if (!batchId || String(batchId).length > 100) {
    const error = new Error('El identificador del lote Excel no es válido.');
    error.status = 400;
    throw error;
  }
  const now = new Date();
  const batchFilter = { batchId, source: 'excel' };
  const [cancelled, cancellationRequested, uploading] = await Promise.all([
    Dc3Job.updateMany(
      { ...batchFilter, status: { $in: ['pending', 'retry'] } },
      {
        $set: {
          status: 'cancelled',
          error: 'Cancelado por solicitud del administrador.',
          completedAt: now,
          nextAttemptAt: null,
          cancelRequestedAt: now,
          'lock.owner': '',
          'lock.expiresAt': null,
        },
      },
    ),
    Dc3Job.updateMany(
      { ...batchFilter, status: 'processing', cancelRequestedAt: null },
      { $set: { cancelRequestedAt: now } },
    ),
    Dc3Job.countDocuments({ ...batchFilter, status: 'uploading' }),
  ]);
  kickDc3Worker();
  return {
    cancelled: cancelled.modifiedCount || 0,
    cancellationRequested: cancellationRequested.modifiedCount || 0,
    uploading,
  };
}

async function requestBulkDc3Generation(registrationIds, options = {}) {
  if (!Array.isArray(registrationIds) || registrationIds.length < 1 || registrationIds.length > 100) {
    const error = new Error('Selecciona de 1 a 100 registros para generar constancias.');
    error.status = 400;
    throw error;
  }
  const uniqueIds = [...new Set(registrationIds.map(String))];
  if (uniqueIds.some((id) => !mongoose.isValidObjectId(id))) {
    const error = new Error('La selección contiene identificadores no válidos.');
    error.status = 400;
    throw error;
  }
  const results = [];
  for (const registroId of uniqueIds) {
    try {
      const job = await requestDc3Generation(registroId, options);
      results.push({ registroId, jobId: String(job._id), status: job.status });
    } catch (error) {
      results.push({ registroId, error: error.message });
    }
  }
  return results;
}

function registrationSearchFilter(query = {}) {
  const filter = {};
  if (query.formularioId) {
    if (!mongoose.isValidObjectId(query.formularioId)) {
      const error = new Error('El filtro de curso no es válido.');
      error.status = 400;
      throw error;
    }
    filter.formularioId = query.formularioId;
  }
  if (query.estadoRegistro && ['valido', 'invalidado'].includes(query.estadoRegistro)) {
    filter.estado = query.estadoRegistro;
  } else {
    filter.estado = 'valido';
  }
  const search = cleanText(query.search);
  if (search) {
    const pattern = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'i');
    filter.$or = [
      { 'trabajador.nombreCompleto': pattern },
      { 'trabajador.curp': pattern },
      { 'trabajador.puesto': pattern },
      { 'datosConstancia.nombreCurso': pattern },
      { 'datosAgencia.razonSocial': pattern },
      { marcaId: pattern },
    ];
  }
  return filter;
}

function serializeRegistration(registro, latestJob) {
  return {
    _id: String(registro._id),
    formularioId: String(registro.formularioId),
    nombre: registro.trabajador?.nombreCompleto || '',
    curp: registro.trabajador?.curp || '',
    puesto: registro.trabajador?.puesto || '',
    curso: registro.datosConstancia?.nombreCurso || registro.datosConstancia?.tituloCurso || '',
    empresa: registro.datosAgencia?.razonSocial || registro.datosAgencia?.nombreAgencia || '',
    rfc: registro.datosAgencia?.rfc || '',
    marca: registro.marcaId || '',
    fechaRegistro: registro.fechaRegistro,
    estadoRegistro: registro.estado,
    dc3: latestJob ? {
      jobId: String(latestJob._id),
      version: latestJob.version,
      status: latestJob.status,
      error: latestJob.error || '',
      file: latestJob.file,
      createdAt: latestJob.createdAt,
      completedAt: latestJob.completedAt,
    } : null,
  };
}

async function listDc3Registrations(query = {}) {
  const page = Math.max(1, Number.parseInt(query.page, 10) || 1);
  const limit = Math.min(100, Math.max(1, Number.parseInt(query.limit, 10) || 25));
  const filter = registrationSearchFilter(query);
  const requestedStatus = ALLOWED_STATUSES.includes(query.status) ? query.status : '';
  if (query.status === 'none') {
    const existingIds = await Dc3Job.distinct('registroId');
    filter._id = { $nin: existingIds };
  } else if (requestedStatus) {
    const matchingIds = await Dc3Job.distinct('registroId', { status: requestedStatus });
    filter._id = { $in: matchingIds };
  }
  const [registrations, total] = await Promise.all([
    RegistroFormulario.find(filter)
      .sort({ fechaRegistro: -1, _id: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .lean(),
    RegistroFormulario.countDocuments(filter),
  ]);
  const registrationIds = registrations.map(({ _id }) => _id);
  const jobs = registrationIds.length
    ? await Dc3Job.find({ registroId: { $in: registrationIds } }).sort({ version: -1, createdAt: -1 }).lean()
    : [];
  const latestByRegistration = new Map();
  for (const job of jobs) {
    const id = String(job.registroId);
    if (!latestByRegistration.has(id)) latestByRegistration.set(id, job);
  }
  return {
    data: registrations.map((registro) => serializeRegistration(
      registro,
      latestByRegistration.get(String(registro._id)),
    )),
    pagination: { page, limit, total, pages: Math.ceil(total / limit) },
  };
}

async function getDc3Stats() {
  const [total, pending, processing, failed, cancelled, totalParticipants, totalCourses, latest] = await Promise.all([
    Dc3Job.countDocuments({ status: 'completed' }),
    Dc3Job.countDocuments({ status: { $in: ['pending', 'retry'] } }),
    Dc3Job.countDocuments({ status: { $in: ['processing', 'uploading'] } }),
    Dc3Job.countDocuments({ status: 'failed' }),
    Dc3Job.countDocuments({ status: 'cancelled' }),
    RegistroFormulario.countDocuments({ estado: 'valido' }),
    Formulario.countDocuments(),
    Dc3Job.findOne({ status: 'completed' }).sort({ completedAt: -1 }).select('completedAt').lean(),
  ]);
  return {
    totalGenerados: total,
    pendientes: pending,
    enProceso: processing,
    errores: failed,
    canceladas: cancelled,
    totalParticipantes: totalParticipants,
    totalCursos: totalCourses,
    ultimaGeneracion: latest?.completedAt || null,
  };
}

async function getDc3Courses() {
  const forms = await Formulario.find()
    .select('tituloCurso nombreCurso')
    .sort({ fechaCreacion: -1 })
    .lean();
  const [registrationCounts, jobCounts] = await Promise.all([
    RegistroFormulario.aggregate([
      { $match: { estado: 'valido' } },
      { $group: { _id: '$formularioId', participants: { $sum: 1 } } },
    ]),
    Dc3Job.aggregate([
      { $group: {
        _id: { formularioId: '$formularioId', status: '$status' },
        count: { $sum: 1 },
      } },
    ]),
  ]);
  const participantsByForm = new Map(registrationCounts.map((entry) => [String(entry._id), entry.participants]));
  const jobsByForm = new Map();
  for (const entry of jobCounts) {
    const id = String(entry._id.formularioId);
    const counts = jobsByForm.get(id) || {};
    counts[entry._id.status] = entry.count;
    jobsByForm.set(id, counts);
  }
  return forms.map((form) => {
    const counts = jobsByForm.get(String(form._id)) || {};
    const generated = counts.completed || 0;
    const participants = participantsByForm.get(String(form._id)) || 0;
    return {
      _id: String(form._id),
      nombre: form.tituloCurso || form.nombreCurso,
      participantes: participants,
      generados: generated,
      pendientes: (counts.pending || 0) + (counts.retry || 0),
      errores: counts.failed || 0,
      avance: participants ? Math.min(100, Math.round((generated / participants) * 100)) : 0,
    };
  });
}

async function getDc3Versions(registroId) {
  if (!mongoose.isValidObjectId(registroId)) {
    const error = new Error('El identificador del registro no es válido.');
    error.status = 400;
    throw error;
  }
  const document = await Dc3Document.findOne({ registroId }).lean();
  if (!document) return [];
  return (document.versions || []).sort((a, b) => b.version - a.version);
}

async function retryDc3Job(jobId) {
  if (!mongoose.isValidObjectId(jobId)) {
    const error = new Error('El identificador del trabajo no es válido.');
    error.status = 400;
    throw error;
  }
  const job = await Dc3Job.findOneAndUpdate(
    { _id: jobId, status: { $in: ['failed', 'cancelled'] } },
    {
      $set: {
        status: 'pending',
        attempts: 0,
        nextAttemptAt: null,
        cancelRequestedAt: null,
        error: '',
        startedAt: null,
        completedAt: null,
        'lock.owner': '',
        'lock.expiresAt': null,
      },
    },
    { new: true, runValidators: true },
  );
  if (!job) {
    const error = new Error('Solo se pueden reintentar trabajos fallidos o cancelados.');
    error.status = 409;
    throw error;
  }
  await persistVersion(job);
  kickDc3Worker();
  return job;
}

module.exports = {
  ACTIVE_STATUSES,
  TEMPLATE_VERSION,
  cancelDc3ExcelBatch,
  createDc3Snapshot,
  enqueueAutomaticDc3Job,
  getDc3Courses,
  getDc3Stats,
  getDc3Versions,
  listDc3Registrations,
  persistVersion,
  prioritizePendingExcelJobs,
  queuePendingAutomaticRegistrations,
  requestBulkDc3Generation,
  requestDc3Generation,
  requestDc3GenerationFromExcel,
  retryDc3Job,
  validateDc3Snapshot,
};
