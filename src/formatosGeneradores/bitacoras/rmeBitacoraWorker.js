'use strict';

const GenerationJob = require('../models/GenerationJob');
const {
  enqueueGeneration,
  kickGenerationQueue,
  registerGenerationProcessor,
} = require('../services/generationQueue');
const { recordAgencyFileCreated } = require('../../services/agencyFileHistory');
const { RmeValidationError, normalizeGenerationOptions } = require('./rmeSchedule');
const { TEMPLATE_VERSION } = require('./rmeWorkbookService');
const { generateRmeYear, rmeStore } = require('./rmeBitacoraService');

const RME_JOB_TYPE = 'RME';
const PAYLOAD_KEYS = [
  'fechaInicio',
  'kgMin',
  'kgMax',
  'hora',
  'mostrarHora',
  'throughMonth',
  'fechaGeneracionOffsetDias',
  'fechaCorte',
  'fechasOmitir',
  'festivos',
  'fijos',
  'razonSocial',
  'sucursal',
  'folderId',
];
const MAX_EVENTS_IN_RESPONSE = 8;

function pickPayload(input) {
  const source = input && typeof input === 'object' ? input : {};
  return Object.fromEntries(PAYLOAD_KEYS
    .filter((key) => source[key] !== undefined && source[key] !== '')
    .map((key) => [key, source[key]]));
}

function serializeRmeJob(job) {
  if (!job) return null;
  return {
    id: String(job._id),
    year: job.revision,
    status: job.status,
    step: job.step,
    attempts: job.attempts,
    queuedAt: job.queuedAt || null,
    startedAt: job.startedAt || null,
    finishedAt: job.finishedAt || null,
    error: job.error || '',
    result: job.result || null,
    events: (job.events || []).slice(-MAX_EVENTS_IN_RESPONSE),
  };
}

async function listRmeJobs(agencyId, limit = 10) {
  const jobs = await GenerationJob.find({ type: RME_JOB_TYPE, entityId: agencyId })
    .sort({ updatedAt: -1 })
    .limit(limit)
    .lean();
  return jobs.map(serializeRmeJob);
}

/** Valida la solicitud y la deja en la cola; el libro se genera en segundo plano. */
async function enqueueRmeGeneration({
  agencyId, year, input, userId,
}) {
  if (!Number.isInteger(year) || year < 2000 || year > 2100) {
    throw new RmeValidationError('El año debe estar entre 2000 y 2100.');
  }
  const assignment = await rmeStore.getAssignment(agencyId);
  const workbookExists = Boolean(rmeStore.findAnnualWorkbook(assignment, year));
  normalizeGenerationOptions(input, { year, requireStartDate: !workbookExists });
  const job = await enqueueGeneration({
    type: RME_JOB_TYPE,
    entityId: agencyId,
    reportId: `rme:${agencyId}:${year}`,
    revision: year,
    templateVersion: TEMPLATE_VERSION,
    userId,
    payload: pickPayload(input),
  });
  kickGenerationQueue();
  return serializeRmeJob(job);
}

function isPermanentFailure(error) {
  const status = error?.status;
  return Number.isInteger(status) && status >= 400 && status < 500 && ![409, 429].includes(status);
}

async function startRmeBitacoraWorker() {
  registerGenerationProcessor(RME_JOB_TYPE, async (job, logStep) => {
    try {
      const result = await generateRmeYear({
        agencyId: String(job.entityId),
        year: job.revision,
        input: job.payload || {},
        userId: job.userId,
        logStep,
      });
      if (result.status === 'created') {
        await recordAgencyFileCreated({
          agencyId: job.entityId,
          userId: job.userId,
          fileCode: 'RME',
          fileKey: result.file.fileId,
          fileName: result.file.fileName,
          period: String(job.revision),
        });
      }
      return result;
    } catch (error) {
      if (isPermanentFailure(error)) error.retryable = false;
      throw error;
    }
  });
  kickGenerationQueue();
}

module.exports = {
  RME_JOB_TYPE,
  enqueueRmeGeneration,
  listRmeJobs,
  serializeRmeJob,
  startRmeBitacoraWorker,
};
