'use strict';

const Agency = require('../../models/Agency');
const DocumentAgencyAssignment = require('../../models/DocumentAgencyAssignment');
const RmeAutoRun = require('../models/RmeAutoRun');
const RmeAutoSettings = require('../models/RmeAutoSettings');
const { logEvent } = require('../../utils/consoleLogger');
const { enqueueRmeGeneration } = require('./rmeBitacoraWorker');
const { RmeValidationError, firstWeekdayOfYear } = require('./rmeSchedule');

/**
 * Generación automática de las bitácoras RME.
 *
 * Cada mes, el día configurado (`dayOfMonth`) a la hora configurada, se encolan todas las
 * agencias activas y se generan **todas las semanas del periodo** (hasta el último día del
 * mes en curso). Los meses cortos usan su último día como día de inicio. La configuración se guarda en Mongo y se edita desde
 * el panel de administración.
 *
 * Cada corrida se reclama insertando su `runKey` único, así que no se repite aunque el
 * servidor se reinicie. El trabajo pesado (Drive/Excel) lo hace la cola `RME`.
 */
const POLL_MS = Number.parseInt(process.env.RME_AUTO_POLL_MS, 10) || 30 * 1000;
const DEFAULTS = Object.freeze({
  enabled: false,
  dayOfMonth: 15,
  time: '08:00',
  timeZone: 'America/Mexico_City',
  weekday: 2,
  startsOn: '',
});

let pollTimer = null;
let tickPromise = null;

const pad = (value) => String(value).padStart(2, '0');

function localParts(date, timeZone) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    hour12: false,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).formatToParts(date);
  const read = (type) => Number(parts.find((part) => part.type === type).value);
  return {
    year: read('year'),
    month: read('month'),
    day: read('day'),
    hour: read('hour') % 24,
    minute: read('minute'),
  };
}

function daysInMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** Fecha de corte del periodo: el día configurado, o el último día de los meses más cortos. */
function cutoffFor(year, month, dayOfMonth) {
  return `${year}-${pad(month)}-${pad(Math.min(dayOfMonth, daysInMonth(year, month)))}`;
}

async function getSettings() {
  const stored = await RmeAutoSettings.findById('rme-auto').lean();
  return { ...DEFAULTS, ...(stored || {}) };
}

function validateSettingsInput(input = {}) {
  const next = {};
  if (input.enabled !== undefined) {
    if (typeof input.enabled !== 'boolean') throw new RmeValidationError('El estado debe ser verdadero o falso.');
    next.enabled = input.enabled;
  }
  if (input.dayOfMonth !== undefined) {
    const day = Number(input.dayOfMonth);
    if (!Number.isInteger(day) || day < 1 || day > 31) {
      throw new RmeValidationError('El día del mes debe estar entre 1 y 31.');
    }
    next.dayOfMonth = day;
  }
  if (input.time !== undefined) {
    if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(String(input.time))) {
      throw new RmeValidationError('La hora debe tener formato HH:MM.');
    }
    next.time = String(input.time);
  }
  if (input.weekday !== undefined) {
    const weekday = Number(input.weekday);
    if (!Number.isInteger(weekday) || weekday < 0 || weekday > 6) {
      throw new RmeValidationError('El día de la semana debe estar entre 0 (domingo) y 6 (sábado).');
    }
    next.weekday = weekday;
  }
  if (input.startsOn !== undefined) {
    const startsOn = String(input.startsOn || '').trim();
    if (startsOn && (!/^\d{4}-\d{2}-\d{2}$/.test(startsOn) || Number.isNaN(Date.parse(`${startsOn}T00:00:00Z`)))) {
      throw new RmeValidationError('La fecha de inicio debe tener formato AAAA-MM-DD.');
    }
    next.startsOn = startsOn;
  }
  return next;
}

async function updateSettings(input, userId) {
  const changes = validateSettingsInput(input);
  const saved = await RmeAutoSettings.findByIdAndUpdate(
    'rme-auto',
    { $set: { ...changes, updatedBy: userId || null }, $setOnInsert: { _id: 'rme-auto' } },
    { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true },
  ).lean();
  logEvent('rme_auto_settings_updated', { ...changes });
  return { ...DEFAULTS, ...saved };
}

/** Corrida del periodo actual si ya llegó su día y hora; null si todavía no toca o no aplica. */
function dueRun(settings, now = new Date()) {
  if (!settings.enabled) return null;
  const local = localParts(now, settings.timeZone);
  const cutoffDate = cutoffFor(local.year, local.month, settings.dayOfMonth);
  const [hour, minute] = settings.time.split(':').map(Number);
  const dueDay = Number(cutoffDate.slice(8, 10));
  const reached = local.day > dueDay
    || (local.day === dueDay && local.hour * 60 + local.minute >= hour * 60 + minute);
  if (!reached) return null;
  if (settings.startsOn && cutoffDate < settings.startsOn) return null;
  return {
    // La clave incluye la hora programada: al cambiarla, la nueva programación vuelve a ejecutarse.
    runKey: `monthly:${cutoffDate}T${settings.time}`,
    trigger: 'monthly',
    scheduledFor: now,
    cutoffDate,
    year: local.year,
    month: local.month,
  };
}

/** Siguiente corrida (fecha de corte y hora local) para mostrarla en el panel. */
function nextRunInfo(settings, now, ranCurrent) {
  if (!settings.enabled) return null;
  const local = localParts(now, settings.timeZone);
  let { year, month } = local;
  const current = dueRun({ ...settings, startsOn: '' }, now);
  if (current && !ranCurrent) return { cutoffDate: current.cutoffDate, time: settings.time, pending: true };
  const currentCutoff = cutoffFor(year, month, settings.dayOfMonth);
  const [hour, minute] = settings.time.split(':').map(Number);
  const beforeCurrent = !current
    && (local.day < Number(currentCutoff.slice(8, 10))
      || (local.day === Number(currentCutoff.slice(8, 10)) && local.hour * 60 + local.minute < hour * 60 + minute));
  if (!beforeCurrent) {
    month += 1;
    if (month > 12) { month = 1; year += 1; }
  }
  let cutoffDate = cutoffFor(year, month, settings.dayOfMonth);
  if (settings.startsOn && cutoffDate < settings.startsOn) {
    const [startYear, startMonth] = settings.startsOn.split('-').map(Number);
    cutoffDate = cutoffFor(startYear, startMonth, settings.dayOfMonth);
    if (cutoffDate < settings.startsOn) {
      const next = startMonth === 12 ? [startYear + 1, 1] : [startYear, startMonth + 1];
      cutoffDate = cutoffFor(next[0], next[1], settings.dayOfMonth);
    }
  }
  return { cutoffDate, time: settings.time, pending: false };
}

async function claimRun(run) {
  try {
    return await RmeAutoRun.create({ ...run, status: 'running', startedAt: new Date() });
  } catch (error) {
    if (error?.code === 11000) return null;
    throw error;
  }
}

function pickFolderId(assignment) {
  return assignment?.folders?.excelBitacoras?.folderId
    || [...(assignment?.documents?.rp?.annualWorkbooks || [])]
      .sort((left, right) => Number(right.year) - Number(left.year))
      .find((workbook) => workbook.parentFolderId)?.parentFolderId
    || '';
}

/** Fecha guardada de la agencia (su día de la semana) llevada al año pedido; si no hay, la configurada. */
function startDateFor(assignment, year, weekday) {
  const saved = assignment?.rmeStart?.date;
  if (/^\d{4}-\d{2}-\d{2}$/.test(saved || '')) {
    const [y, m, d] = saved.split('-').map(Number);
    if (y === year) return saved;
    return firstWeekdayOfYear(year, new Date(Date.UTC(y, m - 1, d)).getUTCDay());
  }
  return firstWeekdayOfYear(year, weekday);
}

async function enqueueAgency(agency, assignment, { year, month, weekday }) {
  if (assignment?.documentModules?.rme === 'disable') {
    return { status: 'skipped', reason: 'Módulo RME deshabilitado para la agencia.' };
  }
  const hasWorkbook = (assignment?.documents?.rme?.annualWorkbooks || [])
    .some((workbook) => Number(workbook.year) === Number(year) && workbook.fileId
      && workbook.status !== 'missing');
  const folderId = pickFolderId(assignment);
  if (!hasWorkbook && !folderId) {
    return { status: 'skipped', reason: 'La agencia no tiene carpeta de Drive asignada para bitácoras.' };
  }
  // Se generan todas las semanas del periodo (hasta el último día del mes en curso).
  const input = { throughMonth: month };
  if (!hasWorkbook) {
    input.fechaInicio = startDateFor(assignment, year, weekday);
    input.folderId = folderId;
  }
  const job = await enqueueRmeGeneration({
    agencyId: String(agency._id), year, input, userId: null,
  });
  return { status: 'queued', jobId: job.id };
}

async function executeRun(claimed, settings) {
  const { year, month, cutoffDate } = claimed;
  const agencies = await Agency.find({ status: 'activa' }).select('nombre').sort({ nombre: 1 }).lean();
  const assignments = await DocumentAgencyAssignment.find({
    agencyId: { $in: agencies.map((agency) => agency._id) },
  }).select('agencyId documentModules rmeStart folders documents.rp.annualWorkbooks documents.rme.annualWorkbooks').lean();
  const assignmentByAgency = new Map(assignments.map((item) => [String(item.agencyId), item]));

  const outcomes = [];
  for (const agency of agencies) {
    const base = { agencyId: agency._id, agencyName: agency.nombre };
    try {
      const outcome = await enqueueAgency(
        agency,
        assignmentByAgency.get(String(agency._id)),
        { year, month, weekday: settings.weekday },
      );
      outcomes.push({ ...base, ...outcome });
    } catch (error) {
      outcomes.push({ ...base, status: 'error', reason: String(error.message || error).slice(0, 300) });
    }
  }

  const count = (status) => outcomes.filter((item) => item.status === status).length;
  claimed.outcomes = outcomes;
  claimed.totals = {
    agencies: outcomes.length,
    queued: count('queued'),
    skipped: count('skipped'),
    errors: count('error'),
  };
  claimed.status = 'completed';
  claimed.finishedAt = new Date();
  await claimed.save();
  logEvent('rme_auto_run_completed', {
    runKey: claimed.runKey,
    cutoffDate,
    agencies: claimed.totals.agencies,
    queued: claimed.totals.queued,
    skipped: claimed.totals.skipped,
    errors: claimed.totals.errors,
  });
  return claimed;
}

/** Revisa si toca la corrida del periodo y la ejecuta. Seguro de llamar en paralelo. */
async function runDueRmeAutoRuns({ settings, now = new Date() } = {}) {
  const current = settings || await getSettings();
  const run = dueRun(current, now);
  if (!run) return [];
  const claimed = await claimRun(run);
  if (!claimed) return [];
  logEvent('rme_auto_run_started', { runKey: run.runKey, cutoffDate: run.cutoffDate });
  try {
    return [await executeRun(claimed, current)];
  } catch (error) {
    claimed.status = 'error';
    claimed.error = String(error.message || error).slice(0, 500);
    claimed.finishedAt = new Date();
    await claimed.save();
    logEvent('rme_auto_run_failed', { runKey: run.runKey, message: claimed.error });
    return [];
  }
}

/**
 * Ejecuta la generación ahora mismo, sin esperar la hora programada. Usa la fecha de corte
 * indicada o, si no, la del día configurado en el mes actual. Siempre crea una corrida nueva.
 */
async function runRmeAutoNow({ cutoffDate, now = new Date() } = {}) {
  const settings = await getSettings();
  const local = localParts(now, settings.timeZone);
  const cutoff = cutoffDate || cutoffFor(local.year, local.month, settings.dayOfMonth);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(cutoff) || Number.isNaN(Date.parse(`${cutoff}T00:00:00Z`))) {
    throw new RmeValidationError('La fecha de corte debe tener formato AAAA-MM-DD.');
  }
  const claimed = await claimRun({
    runKey: `manual:${now.toISOString()}`,
    trigger: 'manual',
    scheduledFor: now,
    cutoffDate: cutoff,
    year: Number(cutoff.slice(0, 4)),
    month: Number(cutoff.slice(5, 7)),
  });
  if (!claimed) {
    throw new RmeValidationError('Ya hay una corrida manual registrada en este instante; inténtalo de nuevo.');
  }
  logEvent('rme_auto_run_started', { runKey: claimed.runKey, cutoffDate: cutoff });
  try {
    return await executeRun(claimed, settings);
  } catch (error) {
    claimed.status = 'error';
    claimed.error = String(error.message || error).slice(0, 500);
    claimed.finishedAt = new Date();
    await claimed.save();
    throw error;
  }
}

function kickRmeAutoScheduler() {
  if (tickPromise) return tickPromise;
  tickPromise = runDueRmeAutoRuns()
    .catch((error) => logEvent('rme_auto_scheduler_tick_failed', { message: error.message }))
    .finally(() => { tickPromise = null; });
  return tickPromise;
}

/** El temporizador siempre corre y consulta la configuración guardada; activarla no requiere reiniciar. */
function startRmeAutoScheduler() {
  if (pollTimer) return;
  pollTimer = setInterval(kickRmeAutoScheduler, POLL_MS);
  pollTimer.unref?.();
  logEvent('rme_auto_scheduler_started', { pollMs: POLL_MS });
  kickRmeAutoScheduler();
}

/** Estado para el panel de administración. */
async function getRmeAutoSchedulerState(now = new Date()) {
  const settings = await getSettings();
  const lastRun = await RmeAutoRun.findOne().sort({ scheduledFor: -1 }).lean();
  const current = dueRun({ ...settings, startsOn: '' }, now);
  const ranCurrent = Boolean(current && lastRun && lastRun.runKey === current.runKey);
  return {
    settings,
    active: Boolean(pollTimer),
    nextRun: nextRunInfo(settings, now, ranCurrent),
    lastRun: lastRun ? {
      runKey: lastRun.runKey,
      trigger: lastRun.trigger,
      status: lastRun.status,
      year: lastRun.year,
      month: lastRun.month,
      cutoffDate: lastRun.cutoffDate || '',
      startedAt: lastRun.startedAt,
      finishedAt: lastRun.finishedAt,
      totals: lastRun.totals,
      error: lastRun.error,
      skipped: (lastRun.outcomes || [])
        .filter((item) => item.status !== 'queued')
        .map((item) => ({ agencyName: item.agencyName, status: item.status, reason: item.reason })),
    } : null,
  };
}

module.exports = {
  cutoffFor,
  dueRun,
  getRmeAutoSchedulerState,
  getSettings,
  kickRmeAutoScheduler,
  localParts,
  nextRunInfo,
  runDueRmeAutoRuns,
  runRmeAutoNow,
  startRmeAutoScheduler,
  updateSettings,
};
