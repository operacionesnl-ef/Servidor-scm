'use strict';

const MEXICO_OFFSET_MS = 6 * 60 * 60 * 1000; // America/Mexico_City no cambia de horario desde 2022.
const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
const DAYTIME_START = 8;
const DAYTIME_END = 21;

/** Día de México en formato AAAA-MM-DD. */
function getMexicoDay(value) {
  return new Date(new Date(value).getTime() - MEXICO_OFFSET_MS).toISOString().slice(0, 10);
}

/**
 * Momento a partir del cual se puede enviar un aviso que no urge: ahora mismo de 8:00 a 21:00
 * (hora de México) o a las 8:00 siguientes.
 */
function getDaytime(now) {
  const local = now.getTime() - MEXICO_OFFSET_MS;
  const startOfDay = Math.floor(local / DAY_MS) * DAY_MS;
  const hour = (local - startOfDay) / HOUR_MS;
  if (hour >= DAYTIME_START && hour < DAYTIME_END) return now;
  const day = hour < DAYTIME_START ? startOfDay : startOfDay + DAY_MS;
  return new Date(day + DAYTIME_START * HOUR_MS + MEXICO_OFFSET_MS);
}

function isDaytime(now) {
  return getDaytime(now) === now;
}

module.exports = { DAY_MS, MEXICO_OFFSET_MS, getDaytime, getMexicoDay, isDaytime };
