'use strict';

const mongoose = require('mongoose');
const { RpBitacoraError } = require('./rpWorkbookService');

/**
 * Marca manual de "capturado" para los soportes PDF de RP.
 *
 * El estado lo decide el usuario (no se deduce del número de manifiesto): el folio del nombre del
 * archivo suele ser la orden de servicio y no el manifiesto, así que la coincidencia automática no es
 * fiable. Las marcas viven en `documents.rp.supportCaptures`, separadas de `manifestsByPeriod`, para
 * que el motor de búsqueda pueda reescribir los soportes detectados sin borrarlas.
 */

const MAX_FILE_ID_LENGTH = 256;

function validationError(message) {
  return new RpBitacoraError(message, { code: 'RP_VALIDATION_ERROR', status: 400 });
}

function normalizeFileId(fileId) {
  const value = String(fileId ?? '').trim();
  if (!value || value.length > MAX_FILE_ID_LENGTH || /[\s/\\]/.test(value)) {
    throw validationError('El identificador del soporte no es válido.');
  }
  return value;
}

function normalizeCaptured(captured) {
  if (typeof captured !== 'boolean') {
    throw validationError('Indica si el soporte está capturado (true) o pendiente (false).');
  }
  return captured;
}

function findDetectedSupport(assignment, fileId) {
  for (const period of assignment?.documents?.rp?.manifestsByPeriod || []) {
    const file = (period.files || []).find((item) => String(item.fileId) === fileId);
    if (file) return { ...file, period: period.period };
  }
  return null;
}

function toCaptureResponse(entry) {
  return {
    fileId: entry.fileId,
    folio: entry.folio || '',
    period: entry.period || '',
    capturedAt: entry.capturedAt ? new Date(entry.capturedAt).toISOString() : null,
    capturedByName: entry.capturedByName || '',
  };
}

function createRpSupportCaptureService({ Model = null } = {}) {
  const getModel = () => Model || require('../../models/DocumentAgencyAssignment');

  async function setRpSupportCapture({ agencyId, fileId, captured, user = null, now = new Date() }) {
    if (!mongoose.isValidObjectId(agencyId)) {
      throw new RpBitacoraError('Agencia no encontrada.', { code: 'AGENCY_NOT_FOUND', status: 404 });
    }
    const id = normalizeFileId(fileId);
    const isCaptured = normalizeCaptured(captured);
    const DocumentAgencyAssignment = getModel();

    const assignment = await DocumentAgencyAssignment.findOne({ agencyId })
      .select('documents.rp.manifestsByPeriod documents.rp.supportCaptures')
      .lean();
    if (!assignment) {
      throw new RpBitacoraError('La agencia no tiene asignación documental.', {
        code: 'ASSIGNMENT_NOT_FOUND',
        status: 404,
      });
    }

    const support = findDetectedSupport(assignment, id);
    const existing = (assignment.documents?.rp?.supportCaptures || [])
      .find((entry) => String(entry.fileId) === id);
    // Desmarcar un soporte que ya no detecta el motor debe seguir siendo posible (limpieza).
    if (!support && isCaptured) {
      throw new RpBitacoraError('El soporte ya no aparece entre los detectados; recarga desde Drive.', {
        code: 'RP_SUPPORT_NOT_FOUND',
        status: 404,
      });
    }

    const historyEntry = {
      actor: user?._id || null,
      action: isCaptured ? 'rp_support_captured' : 'rp_support_uncaptured',
      at: now,
      details: { fileId: id, folio: support?.folio || existing?.folio || '' },
    };

    if (isCaptured) {
      if (existing) {
        return { fileId: id, captured: true, capture: toCaptureResponse(existing), changed: false };
      }
      const entry = {
        fileId: id,
        folio: support.folio || '',
        period: support.period || '',
        capturedBy: user?._id || null,
        capturedByName: String(user?.nombre || user?.correo || '').trim(),
        capturedAt: now,
      };
      // El filtro `$ne` hace la operación idempotente aunque dos usuarios marquen a la vez.
      await DocumentAgencyAssignment.updateOne(
        { agencyId, 'documents.rp.supportCaptures.fileId': { $ne: id } },
        { $push: { 'documents.rp.supportCaptures': entry, history: historyEntry } },
      );
      return { fileId: id, captured: true, capture: toCaptureResponse(entry), changed: true };
    }

    if (!existing) return { fileId: id, captured: false, capture: null, changed: false };
    await DocumentAgencyAssignment.updateOne(
      { agencyId },
      {
        $pull: { 'documents.rp.supportCaptures': { fileId: id } },
        $push: { history: historyEntry },
      },
    );
    return { fileId: id, captured: false, capture: null, changed: true };
  }

  return { setRpSupportCapture };
}

const defaultService = createRpSupportCaptureService();

module.exports = {
  createRpSupportCaptureService,
  setRpSupportCapture: defaultService.setRpSupportCapture,
  findDetectedSupport,
  normalizeFileId,
};
