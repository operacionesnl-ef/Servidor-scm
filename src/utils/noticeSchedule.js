'use strict';

const { DAY_MS, MEXICO_OFFSET_MS } = require('./pushSchedule');

const REPEATS = ['none', 'daily', 'weekdays', 'weekly', 'monthly'];

/** Mismo día y hora `months` meses después; si el mes es más corto, su último día. */
function addMonths(startAt, months) {
  const local = new Date(startAt.getTime() - MEXICO_OFFSET_MS);
  const year = local.getUTCFullYear();
  const month = local.getUTCMonth() + months;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  const timeOfDay = local.getTime() % DAY_MS;
  return new Date(Date.UTC(year, month, Math.min(local.getUTCDate(), lastDay)) + timeOfDay + MEXICO_OFFSET_MS);
}

function isWeekend(date) {
  return [0, 6].includes(new Date(date.getTime() - MEXICO_OFFSET_MS).getUTCDay());
}

/** Primera salida posterior a `after`, o null si ya no quedan. Las fechas se calculan siempre desde `startAt`. */
function getNextRun({ startAt, repeat, endsAt }, after) {
  const start = new Date(startAt);
  if (repeat === 'none') return start > after ? start : null;
  const elapsedDays = Math.max(0, Math.floor((after - start) / DAY_MS));
  const getRun = {
    daily: (index) => new Date(start.getTime() + (elapsedDays + index) * DAY_MS),
    weekdays: (index) => new Date(start.getTime() + (elapsedDays + index) * DAY_MS),
    weekly: (index) => new Date(start.getTime() + (Math.floor(elapsedDays / 7) + index) * 7 * DAY_MS),
    monthly: (index) => addMonths(start, Math.max(0, Math.floor(elapsedDays / 31) - 1) + index),
  }[repeat];
  let index = 0;
  let run = getRun(index);
  while (run <= after || (repeat === 'weekdays' && isWeekend(run))) {
    index += 1;
    run = getRun(index);
  }
  return endsAt && run > new Date(endsAt) ? null : run;
}

module.exports = { REPEATS, getNextRun };
