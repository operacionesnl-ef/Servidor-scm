'use strict';

const fs = require('node:fs');
const os = require('node:os');
const { monitorEventLoopDelay } = require('node:perf_hooks');
const mongoose = require('mongoose');

// Histograma del event loop: mide cuánto tarda en volver a estar libre.
// Se reinicia en cada lectura, así que cada muestra cubre solo el intervalo
// desde la lectura anterior.
const eventLoopHistogram = monitorEventLoopDelay({ resolution: 20 });
eventLoopHistogram.enable();

let lastCpuUsage = process.cpuUsage();
let lastCpuAtNs = process.hrtime.bigint();
let lastCpuPercent = 0;

function toMb(value) {
  return Number.isFinite(value) ? Math.round(value) : null;
}

function getEventLoopStats() {
  const stats = {
    meanMs: roundMs(eventLoopHistogram.mean),
    p99Ms: roundMs(eventLoopHistogram.percentile(99)),
    maxMs: roundMs(eventLoopHistogram.max),
  };
  eventLoopHistogram.reset();
  return stats;
}

function roundMs(nanoseconds) {
  return Number.isFinite(nanoseconds) ? Math.round((nanoseconds / 1e6) * 100) / 100 : null;
}

// Porcentaje de un núcleo usado por el proceso desde la lectura anterior.
// Puede superar 100 si el proceso usa varios hilos (libuv, worker pool).
function getProcessCpu() {
  const usage = process.cpuUsage();
  const nowNs = process.hrtime.bigint();
  const elapsedUs = Number(nowNs - lastCpuAtNs) / 1000;
  if (elapsedUs >= 200_000) {
    const usedUs = (usage.user - lastCpuUsage.user) + (usage.system - lastCpuUsage.system);
    lastCpuPercent = Math.round((usedUs / elapsedUs) * 1000) / 10;
    lastCpuUsage = usage;
    lastCpuAtNs = nowNs;
  }
  return {
    percentOfCore: lastCpuPercent,
    userSeconds: Math.round(usage.user / 1e5) / 10,
    systemSeconds: Math.round(usage.system / 1e5) / 10,
  };
}

function getActiveResources() {
  const resources = process.getActiveResourcesInfo();
  const counts = {};
  for (const name of resources) {
    counts[name] = (counts[name] || 0) + 1;
  }
  return {
    total: resources.length,
    byType: counts,
  };
}

// Lectura de los contadores de red del host. Solo existe en Linux (contenedores
// y servidores como Render); en otros sistemas devuelve null.
function readHostNetworkCounters() {
  try {
    const lines = fs.readFileSync('/proc/net/dev', 'utf8').split('\n').slice(2);
    let rxBytes = 0;
    let txBytes = 0;
    for (const line of lines) {
      const separator = line.indexOf(':');
      if (separator === -1) continue;
      const iface = line.slice(0, separator).trim();
      if (!iface || iface === 'lo') continue;
      const fields = line.slice(separator + 1).trim().split(/\s+/).map(Number);
      rxBytes += fields[0] || 0;
      txBytes += fields[8] || 0;
    }
    return { rxBytes, txBytes, source: '/proc/net/dev' };
  } catch {
    return null;
  }
}

async function getMongoServerStatus() {
  const db = mongoose.connection.db;
  if (!db || mongoose.connection.readyState !== 1) {
    return { available: false, reason: 'disconnected' };
  }

  try {
    const admin = db.admin();
    const pingStarted = process.hrtime.bigint();
    await admin.command({ ping: 1 });
    const pingMs = roundMs(Number(process.hrtime.bigint() - pingStarted));

    const status = await admin.command({ serverStatus: 1 });
    return {
      available: true,
      pingMs,
      version: status.version ?? null,
      uptimeSeconds: Math.floor(status.uptime ?? 0),
      connections: {
        current: status.connections?.current ?? null,
        available: status.connections?.available ?? null,
        active: status.connections?.active ?? null,
        totalCreated: status.connections?.totalCreated ?? null,
      },
      opcounters: {
        insert: status.opcounters?.insert ?? 0,
        query: status.opcounters?.query ?? 0,
        update: status.opcounters?.update ?? 0,
        delete: status.opcounters?.delete ?? 0,
        getmore: status.opcounters?.getmore ?? 0,
        command: status.opcounters?.command ?? 0,
      },
      network: {
        bytesIn: status.network?.bytesIn ?? null,
        bytesOut: status.network?.bytesOut ?? null,
        numRequests: status.network?.numRequests ?? null,
      },
      memory: {
        residentMb: toMb(status.mem?.resident),
        virtualMb: toMb(status.mem?.virtual),
      },
      asserts: status.asserts ?? null,
      queues: {
        readersQueued: status.globalLock?.currentQueue?.readers ?? null,
        writersQueued: status.globalLock?.currentQueue?.writers ?? null,
      },
    };
  } catch (error) {
    // En Atlas o con un usuario sin rol clusterMonitor, serverStatus puede estar prohibido.
    return {
      available: false,
      reason: error.codeName || error.message || 'error',
    };
  }
}

function getHostInfo() {
  return {
    cpuCores: os.cpus().length,
    cpuModel: os.cpus()[0]?.model ?? null,
    loadAverage: os.loadavg(),
    totalMemoryBytes: os.totalmem(),
    freeMemoryBytes: os.freemem(),
    uptimeSeconds: Math.floor(os.uptime()),
    network: readHostNetworkCounters(),
  };
}

module.exports = {
  getActiveResources,
  getEventLoopStats,
  getHostInfo,
  getMongoServerStatus,
  getProcessCpu,
  readHostNetworkCounters,
};
