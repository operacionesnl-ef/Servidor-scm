'use strict';

const AgencyHistory = require('../models/AgencyHistory');
const User = require('../models/User');
const { logConsoleEvent } = require('../utils/serverLogger');
const { recordAgencyHistory } = require('./agencyHistory');

const FILE_LABELS = { RP: 'la Bitácora RP', RME: 'la Bitácora RME' };

/**
 * Deja en el historial de la agencia, a nombre de quien lo pidió, que se creó un archivo.
 * De ahí lo leen también el historial del consultor y la actividad reciente del dashboard.
 *
 * `fileKey` identifica al archivo: regenerarlo o reintentar el trabajo no agrega otra entrada.
 * Sin una persona detrás (procesos automáticos) no se registra. Nunca lanza: el archivo ya existe
 * y un fallo del historial no debe marcarlo como fallido.
 */
async function recordAgencyFileCreated({
  agencyId, actor, userId, fileCode, fileKey, fileName = '', period = '',
}) {
  try {
    if (!actor?._id && !userId) return null;
    const eventKey = `file:${fileCode}:${fileKey}`;
    if (await AgencyHistory.exists({ eventKey })) return null;
    const author = actor?._id ? actor : await User.findById(userId).select('nombre correo').lean();
    if (!author) return null;
    const periodLabel = String(period).split('-').reverse().join('/');
    return await recordAgencyHistory({
      agencyId,
      actor: author,
      action: 'agency_file_created',
      summary: `Se creó ${FILE_LABELS[fileCode] || `el archivo ${fileCode}`}${periodLabel ? ` de ${periodLabel}` : ''}`,
      details: { period: String(period), fileCode, fileName },
      eventKey,
    });
  } catch (error) {
    if (error?.code === 11000) return null;
    logConsoleEvent('agency_file_history_failed', {
      agencyId: String(agencyId || ''),
      fileCode,
      message: String(error?.message || error).slice(0, 500),
    });
    return null;
  }
}

/** Período de un reporte del sistema. */
function getReportPeriod(report) {
  return report.agencyPeriod || String(report.generalData?.inspectionDate || '').slice(0, 7);
}

module.exports = { getReportPeriod, recordAgencyFileCreated };
