'use strict';

/** Última revisión de los procesos que envían avisos. Vive en memoria: se llena solo al arrancar. */
const statuses = new Map();

/** Ejecuta una revisión y recuerda cuándo fue y si falló. No cambia su resultado. */
async function trackWorkerRun(name, run) {
  try {
    const result = await run();
    statuses.set(name, { lastRunAt: new Date(), error: '' });
    return result;
  } catch (error) {
    statuses.set(name, { lastRunAt: new Date(), error: String(error.message || error).slice(0, 300) });
    throw error;
  }
}

function getWorkerStatus(name) {
  return statuses.get(name) || { lastRunAt: null, error: '' };
}

module.exports = { getWorkerStatus, trackWorkerRun };
