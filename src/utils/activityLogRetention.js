'use strict';

const DAY_MS = 24 * 60 * 60 * 1000;
const ACTIVITY_LOG_RETENTION_DAYS = 14;
const ACTIVITY_LOG_RETENTION_MS = ACTIVITY_LOG_RETENTION_DAYS * DAY_MS;

// Los movimientos (altas, cambios, borrados, descargas) y sus respaldos duran más que las consultas.
const configuredMovementDays = Number(process.env.ACTIVITY_MOVEMENT_RETENTION_DAYS || 180);
const MOVEMENT_RETENTION_DAYS = Number.isInteger(configuredMovementDays)
  && configuredMovementDays >= ACTIVITY_LOG_RETENTION_DAYS
  ? configuredMovementDays
  : 180;

function getActivityLogExpiryDate(referenceDate = new Date()) {
  return new Date(referenceDate.getTime() + ACTIVITY_LOG_RETENTION_MS);
}

function getMovementExpiryDate(referenceDate = new Date()) {
  return new Date(referenceDate.getTime() + MOVEMENT_RETENTION_DAYS * DAY_MS);
}

module.exports = {
  ACTIVITY_LOG_RETENTION_DAYS,
  ACTIVITY_LOG_RETENTION_MS,
  MOVEMENT_RETENTION_DAYS,
  getActivityLogExpiryDate,
  getMovementExpiryDate,
};
