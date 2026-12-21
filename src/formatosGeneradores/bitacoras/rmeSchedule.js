'use strict';

/**
 * Calendario y cantidades de la Bitácora RME (Basura común).
 * Todo es puro y trabaja con fechas ISO (YYYY-MM-DD) en UTC para que el resultado
 * no dependa de la zona horaria del servidor.
 */

const DEFAULT_KG_MIN = 250;
const DEFAULT_KG_MAX = 350;
const DEFAULT_HOUR = '06:00';
const MAX_OMITTED_DATES = 60;
const DAY_MS = 24 * 60 * 60 * 1000;

const DEFAULT_FIXED_FIELDS = Object.freeze({
  punto: 'TODA LA PLANTA',
  nombre: 'BASURA CONVENCIONAL',
  almacenamiento: 'CONTENEDOR DE 3m3',
  empresa: 'TRISA COMERCIAL S.A DE C.V',
  tratamiento: 'TRISA COMERCIAL S.A DE C.V',
});

class RmeValidationError extends Error {
  constructor(message, details) {
    super(message);
    this.name = 'RmeValidationError';
    this.code = 'RME_VALIDATION_ERROR';
    this.status = 400;
    if (details) this.details = details;
  }
}

function pad(value, size = 2) {
  return String(value).padStart(size, '0');
}

function parseIsoDate(value, field = 'La fecha') {
  const text = String(value ?? '').trim();
  const match = text.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!match) throw new RmeValidationError(`${field} debe tener formato YYYY-MM-DD.`);
  const [year, month, day] = [Number(match[1]), Number(match[2]), Number(match[3])];
  const date = new Date(Date.UTC(year, month - 1, day));
  if (date.getUTCFullYear() !== year || date.getUTCMonth() !== month - 1 || date.getUTCDate() !== day) {
    throw new RmeValidationError(`${field} no es una fecha válida.`);
  }
  return date;
}

function toIso(date) {
  return `${pad(date.getUTCFullYear(), 4)}-${pad(date.getUTCMonth() + 1)}-${pad(date.getUTCDate())}`;
}

function addDays(date, days) {
  return new Date(date.getTime() + days * DAY_MS);
}

function mondayOf(date) {
  return addDays(date, -((date.getUTCDay() + 6) % 7));
}

/** n-ésimo lunes (1 = primero) de un mes; month es 1-12. */
function nthMonday(year, month, nth) {
  const first = new Date(Date.UTC(year, month - 1, 1));
  const offset = (8 - first.getUTCDay()) % 7;
  return addDays(first, offset + (nth - 1) * 7);
}

/**
 * Días de descanso obligatorio (Ley Federal del Trabajo, art. 74).
 * El 1 de octubre solo aplica cada seis años por el cambio del Ejecutivo federal (2024, 2030…).
 */
function mexicanOfficialHolidays(year) {
  const holidays = [
    new Date(Date.UTC(year, 0, 1)),
    nthMonday(year, 2, 1),
    nthMonday(year, 3, 3),
    new Date(Date.UTC(year, 4, 1)),
    new Date(Date.UTC(year, 8, 16)),
    nthMonday(year, 11, 3),
    new Date(Date.UTC(year, 11, 25)),
  ];
  if (year >= 2024 && (year - 2024) % 6 === 0) holidays.push(new Date(Date.UTC(year, 9, 1)));
  return holidays.map(toIso).sort();
}

function normalizeIsoList(values, field, { max = MAX_OMITTED_DATES } = {}) {
  if (values === undefined || values === null || values === '') return [];
  if (!Array.isArray(values)) throw new RmeValidationError(`${field} debe ser una lista de fechas.`);
  if (values.length > max) throw new RmeValidationError(`${field} admite hasta ${max} fechas.`);
  return [...new Set(values.map((value) => toIso(parseIsoDate(value, field))))].sort();
}

/**
 * Una semana se omite si su fecha está en la lista de omitidas, si cae en festivo
 * o si el lunes de esa semana es festivo (semanas con lunes feriado o puente).
 */
function skipReason(date, { omit, holidays }) {
  const iso = toIso(date);
  if (omit.has(iso)) return 'omitida';
  if (holidays.has(iso)) return 'festivo';
  if (holidays.has(toIso(mondayOf(date)))) return 'lunes festivo';
  return null;
}

/**
 * Recorre el año sumando 7 días desde la fecha de inicio. El día de la semana sale de
 * la propia fecha de inicio. Devuelve las semanas con registro y las omitidas con su motivo.
 */
function buildWeeklySchedule({
  startDate,
  year,
  fechasOmitir = [],
  festivos,
  throughMonth = 12,
  throughDate = null,
}) {
  const start = parseIsoDate(startDate, 'La fecha de inicio');
  const omit = new Set(normalizeIsoList(fechasOmitir, 'Las fechas a omitir'));
  const holidays = new Set(festivos?.length
    ? normalizeIsoList(festivos, 'Los festivos', { max: 366 })
    : [year - 1, year, year + 1].flatMap(mexicanOfficialHolidays));
  let lastDay = new Date(Date.UTC(year, throughMonth, 0));
  if (throughDate) {
    const cutoff = parseIsoDate(throughDate, 'La fecha de corte');
    if (cutoff < lastDay) lastDay = cutoff;
  }
  const dates = [];
  const skipped = [];
  for (let current = start; current <= lastDay; current = addDays(current, 7)) {
    const reason = skipReason(current, { omit, holidays });
    if (reason) skipped.push({ date: toIso(current), reason });
    else dates.push(toIso(current));
  }
  return { dates, skipped };
}

function hashString(text) {
  let hash = 2166136261;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/** Entero reproducible en [min, max] para una semilla y fecha: regenerar no cambia los kg. */
function kgForDate(seed, isoDate, min, max) {
  let state = hashString(`${seed}|${isoDate}`) + 0x6d2b79f5;
  state = Math.imul(state ^ (state >>> 15), state | 1);
  state ^= state + Math.imul(state ^ (state >>> 7), state | 61);
  const fraction = ((state ^ (state >>> 14)) >>> 0) / 4294967296;
  return min + Math.floor(fraction * (max - min + 1));
}

function parseHour(value) {
  const match = String(value || DEFAULT_HOUR).trim().match(/^([01]\d|2[0-3]):([0-5]\d)$/);
  if (!match) throw new RmeValidationError('La hora debe tener formato HH:MM.');
  return { hours: Number(match[1]), minutes: Number(match[2]) };
}

function readInteger(value, field, { min, max, fallback }) {
  if (value === undefined || value === null || value === '') return fallback;
  const number = Number(value);
  if (!Number.isInteger(number) || number < min || number > max) {
    throw new RmeValidationError(`${field} debe ser un entero entre ${min} y ${max}.`);
  }
  return number;
}

function normalizeFixedFields(input) {
  if (input === undefined || input === null) return { ...DEFAULT_FIXED_FIELDS };
  if (typeof input !== 'object' || Array.isArray(input)) {
    throw new RmeValidationError('Los campos fijos deben enviarse como objeto.');
  }
  const fixed = { ...DEFAULT_FIXED_FIELDS };
  for (const key of Object.keys(DEFAULT_FIXED_FIELDS)) {
    if (input[key] === undefined) continue;
    const text = String(input[key] ?? '').trim();
    if (!text || text.length > 120) {
      throw new RmeValidationError(`El campo fijo "${key}" debe tener entre 1 y 120 caracteres.`);
    }
    fixed[key] = text;
  }
  return fixed;
}

/**
 * Valida y completa las opciones de generación. `fechaInicio` solo es obligatoria
 * cuando el libro aún no existe (si existe se deduce de su primera semana).
 */
function normalizeGenerationOptions(input = {}, { year, requireStartDate = true } = {}) {
  const options = input && typeof input === 'object' ? input : {};
  const kgMin = readInteger(options.kgMin, 'El mínimo de kg', { min: 1, max: 100000, fallback: DEFAULT_KG_MIN });
  const kgMax = readInteger(options.kgMax, 'El máximo de kg', { min: 1, max: 100000, fallback: DEFAULT_KG_MAX });
  if (kgMin > kgMax) throw new RmeValidationError('El mínimo de kg no puede superar al máximo.');
  const fechaInicio = options.fechaInicio
    ? toIso(parseIsoDate(options.fechaInicio, 'La fecha de inicio'))
    : '';
  if (!fechaInicio && requireStartDate) {
    throw new RmeValidationError('La fecha de inicio es obligatoria para crear la bitácora del año.');
  }
  if (fechaInicio) {
    const startYear = Number(fechaInicio.slice(0, 4));
    if (startYear > year || startYear < year - 1) {
      throw new RmeValidationError(`La fecha de inicio debe pertenecer a ${year} (o a diciembre de ${year - 1}).`);
    }
  }
  const hour = String(options.hora || DEFAULT_HOUR).trim();
  parseHour(hour);
  const fechaCorte = options.fechaCorte
    ? toIso(parseIsoDate(options.fechaCorte, 'La fecha de corte'))
    : '';
  if (fechaCorte && Number(fechaCorte.slice(0, 4)) !== year) {
    throw new RmeValidationError(`La fecha de corte debe pertenecer a ${year}.`);
  }
  return {
    fechaCorte,
    fechaInicio,
    kgMin,
    kgMax,
    hora: hour,
    mostrarHora: options.mostrarHora === true,
    throughMonth: fechaCorte
      ? Number(fechaCorte.slice(5, 7))
      : readInteger(options.throughMonth, 'El mes límite', { min: 1, max: 12, fallback: 12 }),
    fechaGeneracionOffsetDias: readInteger(
      options.fechaGeneracionOffsetDias,
      'El desfase de la fecha de generación',
      { min: 0, max: 30, fallback: 0 },
    ),
    fechasOmitir: normalizeIsoList(options.fechasOmitir, 'Las fechas a omitir'),
    festivos: normalizeIsoList(options.festivos, 'Los festivos', { max: 366 }),
    fijos: normalizeFixedFields(options.fijos),
  };
}

/** Renglones listos para escribir: una fila por semana con su cantidad. */
function buildRmeRows({ schedule, seed, kgMin, kgMax, knownKg = new Map() }) {
  return schedule.dates.map((date) => ({
    date,
    kg: knownKg.has(date) ? knownKg.get(date) : kgForDate(seed, date, kgMin, kgMax),
  }));
}

function groupRowsByMonth(rows, year) {
  const months = new Map();
  for (const row of rows) {
    if (Number(row.date.slice(0, 4)) !== year) continue;
    const month = Number(row.date.slice(5, 7));
    if (!months.has(month)) months.set(month, []);
    months.get(month).push(row);
  }
  return months;
}

const DEFAULT_WEEKDAY = 2;

/** Primer `weekday` (0=domingo … 6=sábado) a partir del 1 de enero, en ISO `YYYY-MM-DD`. */
function firstWeekdayOfYear(year, weekday = DEFAULT_WEEKDAY) {
  const date = new Date(Date.UTC(year, 0, 1));
  while (date.getUTCDay() !== weekday) date.setUTCDate(date.getUTCDate() + 1);
  return date.toISOString().slice(0, 10);
}

module.exports = {
  DEFAULT_FIXED_FIELDS,
  DEFAULT_WEEKDAY,
  firstWeekdayOfYear,
  DEFAULT_HOUR,
  DEFAULT_KG_MAX,
  DEFAULT_KG_MIN,
  RmeValidationError,
  addDays,
  buildRmeRows,
  buildWeeklySchedule,
  groupRowsByMonth,
  kgForDate,
  mexicanOfficialHolidays,
  normalizeGenerationOptions,
  parseHour,
  parseIsoDate,
  toIso,
};
