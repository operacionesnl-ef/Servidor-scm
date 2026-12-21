'use strict';

const mongoose = require('mongoose');
const Agency = require('../../models/Agency');
const {
  getRmeBitacoraMonth,
  listRmeBitacoras,
  previewRmePlan,
} = require('./rmeBitacoraService');
const { enqueueRmeGeneration, listRmeJobs } = require('./rmeBitacoraWorker');
const {
  DEFAULT_FIXED_FIELDS,
  DEFAULT_HOUR,
  DEFAULT_KG_MAX,
  DEFAULT_KG_MIN,
  mexicanOfficialHolidays,
} = require('./rmeSchedule');

function failure(res, status, code, message, details) {
  return res.status(status).json({
    success: false,
    code,
    message,
    ...(details?.currentVersion ? { currentVersion: details.currentVersion } : {}),
    ...(details && !details.currentVersion ? { details } : {}),
  });
}

function handleError(error, res, next) {
  if (Number.isInteger(error?.status) && error.status >= 400 && error.status < 600) {
    return failure(
      res,
      error.status,
      error.code || 'RME_BITACORA_ERROR',
      error.message || 'No se pudo procesar la Bitácora RME.',
      error.details,
    );
  }
  return next(error);
}

function getAgencyId(req, res) {
  if (!mongoose.isValidObjectId(req.params.agencyId)) {
    failure(res, 404, 'AGENCY_NOT_FOUND', 'Agencia no encontrada.');
    return null;
  }
  return String(req.params.agencyId);
}

function getYear(req) {
  return Number(req.params.year);
}

async function listAgencyRmeBitacoras(req, res, next) {
  const agencyId = getAgencyId(req, res);
  if (!agencyId) return undefined;
  try {
    const year = Number(req.query.year) || new Date().getFullYear();
    const [data, jobs, agency] = await Promise.all([
      listRmeBitacoras(agencyId),
      listRmeJobs(agencyId),
      Agency.findById(agencyId).select('nombre razonSocial').lean(),
    ]);
    if (!agency) return failure(res, 404, 'AGENCY_NOT_FOUND', 'Agencia no encontrada.');
    return res.json({
      success: true,
      data: {
        ...data,
        jobs,
        defaults: {
          razonSocial: agency.razonSocial || agency.nombre || '',
          sucursal: agency.nombre || '',
          kgMin: DEFAULT_KG_MIN,
          kgMax: DEFAULT_KG_MAX,
          hora: DEFAULT_HOUR,
          fijos: DEFAULT_FIXED_FIELDS,
          holidaysYear: year,
          holidays: Number.isInteger(year) && year >= 2000 && year <= 2100
            ? mexicanOfficialHolidays(year)
            : [],
        },
      },
    });
  } catch (error) {
    return handleError(error, res, next);
  }
}

async function previewAgencyRmePlan(req, res, next) {
  const agencyId = getAgencyId(req, res);
  if (!agencyId) return undefined;
  try {
    const data = previewRmePlan({ agencyId, year: getYear(req), input: req.body });
    return res.json({ success: true, data });
  } catch (error) {
    return handleError(error, res, next);
  }
}

async function generateAgencyRme(req, res, next) {
  const agencyId = getAgencyId(req, res);
  if (!agencyId) return undefined;
  try {
    if (!await Agency.exists({ _id: agencyId })) {
      return failure(res, 404, 'AGENCY_NOT_FOUND', 'Agencia no encontrada.');
    }
    const job = await enqueueRmeGeneration({
      agencyId,
      year: getYear(req),
      input: req.body,
      userId: req.user?._id,
    });
    return res.status(202).json({ success: true, data: { job } });
  } catch (error) {
    return handleError(error, res, next);
  }
}

async function getAgencyRmeMonth(req, res, next) {
  const agencyId = getAgencyId(req, res);
  if (!agencyId) return undefined;
  try {
    const data = await getRmeBitacoraMonth({
      agencyId,
      year: getYear(req),
      month: Number(req.params.month),
    });
    return res.json({ success: true, data: { bitacora: data } });
  } catch (error) {
    return handleError(error, res, next);
  }
}

module.exports = {
  generateAgencyRme,
  getAgencyRmeMonth,
  listAgencyRmeBitacoras,
  previewAgencyRmePlan,
};
