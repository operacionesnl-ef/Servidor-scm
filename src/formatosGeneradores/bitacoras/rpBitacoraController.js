'use strict';

const mongoose = require('mongoose');
const {
  ensureRpBitacoraMonth,
  getRpBitacoraMonth,
  listRpBitacoraYears,
  saveRpBitacoraMonth,
} = require('./rpBitacoraService');
const { setRpSupportCapture } = require('./rpSupportCaptureService');
const { recordAgencyFileCreated } = require('../../services/agencyFileHistory');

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
      error.code || 'RP_BITACORA_ERROR',
      error.message || 'No se pudo procesar la Bitácora RP.',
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

function getPeriod(req) {
  return {
    year: Number(req.params.year),
    month: Number(req.params.month),
  };
}

async function recordCreatedWorkbook(req, agencyId, { createdFile, fileId, fileName }) {
  if (!createdFile) return;
  await recordAgencyFileCreated({
    agencyId,
    actor: req.user,
    fileCode: 'RP',
    fileKey: fileId,
    fileName,
    period: String(getPeriod(req).year),
  });
}

async function listAgencyRpBitacoraYears(req, res, next) {
  const agencyId = getAgencyId(req, res);
  if (!agencyId) return undefined;
  try {
    const data = await listRpBitacoraYears(agencyId);
    return res.json({ success: true, data });
  } catch (error) {
    return handleError(error, res, next);
  }
}

async function ensureAgencyRpBitacoraMonth(req, res, next) {
  const agencyId = getAgencyId(req, res);
  if (!agencyId) return undefined;
  try {
    const data = await ensureRpBitacoraMonth({
      agencyId,
      ...getPeriod(req),
      folderId: req.body?.folderId,
      userId: req.user?._id,
    });
    await recordCreatedWorkbook(req, agencyId, { createdFile: data.createdFile, ...data.file });
    return res.json({ success: true, data });
  } catch (error) {
    return handleError(error, res, next);
  }
}

async function getAgencyRpBitacoraMonth(req, res, next) {
  const agencyId = getAgencyId(req, res);
  if (!agencyId) return undefined;
  try {
    const data = await getRpBitacoraMonth({
      agencyId,
      ...getPeriod(req),
    });
    return res.json({ success: true, data: { bitacora: data } });
  } catch (error) {
    return handleError(error, res, next);
  }
}

async function saveAgencyRpBitacoraMonth(req, res, next) {
  const agencyId = getAgencyId(req, res);
  if (!agencyId) return undefined;
  try {
    const data = await saveRpBitacoraMonth({
      agencyId,
      ...getPeriod(req),
      expectedDriveVersion: req.body?.expectedDriveVersion,
      expectedDriveChecksum: typeof req.body?.expectedDriveChecksum === 'string' ? req.body.expectedDriveChecksum : '',
      responsibleTechnicalName: req.body?.responsibleTechnicalName,
      records: req.body?.records,
      userId: req.user?._id,
    });
    await recordCreatedWorkbook(req, agencyId, {
      createdFile: data.createdFile, fileId: data.fileId, fileName: data.bitacora?.fileName,
    });
    return res.json({ success: true, data });
  } catch (error) {
    return handleError(error, res, next);
  }
}

async function updateAgencyRpSupportCapture(req, res, next) {
  const agencyId = getAgencyId(req, res);
  if (!agencyId) return undefined;
  try {
    const data = await setRpSupportCapture({
      agencyId,
      fileId: req.params.fileId,
      captured: req.body?.captured,
      user: req.user,
    });
    return res.json({ success: true, data });
  } catch (error) {
    return handleError(error, res, next);
  }
}

module.exports = {
  updateAgencyRpSupportCapture,
  ensureAgencyRpBitacoraMonth,
  getAgencyRpBitacoraMonth,
  listAgencyRpBitacoraYears,
  saveAgencyRpBitacoraMonth,
};
