'use strict';

// Medidor de tráfico HTTP en memoria. No persiste nada: los contadores
// empiezan en cero cada vez que arranca el proceso.

const WINDOW_MINUTES = 60;
const RATE_WINDOW_MINUTES = 5;
const LATENCY_SAMPLE_SIZE = 1000;
const MAX_ENDPOINTS = 200;
const TOP_ENDPOINTS = 12;
const OTHER_ENDPOINT_KEY = '(otros)';

const startedAt = Date.now();
const totals = {
  requests: 0,
  inFlight: 0,
  bytesIn: 0,
  bytesOut: 0,
  responses2xx: 0,
  responses3xx: 0,
  responses4xx: 0,
  responses5xx: 0,
  aborted: 0,
};
const latencySamples = new Float64Array(LATENCY_SAMPLE_SIZE);
let latencyCount = 0;
let latencyIndex = 0;
const minuteBuckets = new Map();
const endpoints = new Map();

function minuteOf(timestamp) {
  return Math.floor(timestamp / 60000);
}

function newBucket(minute) {
  return { minute, requests: 0, errors: 0, bytesIn: 0, bytesOut: 0, latencyTotalMs: 0 };
}

function getBucket(now) {
  const minute = minuteOf(now);
  let bucket = minuteBuckets.get(minute);
  if (!bucket) {
    bucket = newBucket(minute);
    minuteBuckets.set(minute, bucket);
    const oldest = minute - WINDOW_MINUTES + 1;
    for (const key of minuteBuckets.keys()) {
      if (key < oldest) minuteBuckets.delete(key);
    }
  }
  return bucket;
}

// Reduce las rutas con identificadores a su forma genérica para que el
// desglose por endpoint no crezca sin límite (ids de Mongo, números, etc.).
function normalizeEndpoint(method, rawUrl) {
  const path = String(rawUrl || '/').split('?')[0];
  const segments = path.split('/').filter(Boolean).slice(0, 4).map((segment) => {
    if (/^[a-f0-9]{24}$/i.test(segment)) return ':id';
    if (/^\d+$/.test(segment)) return ':n';
    if (segment.length > 40) return ':valor';
    return segment;
  });
  return `${method} /${segments.join('/')}`;
}

function recordEndpoint(key, { status, bytesIn, bytesOut, latencyMs }) {
  let endpoint = endpoints.get(key);
  if (!endpoint) {
    if (endpoints.size >= MAX_ENDPOINTS) {
      key = OTHER_ENDPOINT_KEY;
      endpoint = endpoints.get(key);
    }
    if (!endpoint) {
      endpoint = { requests: 0, errors: 0, bytesIn: 0, bytesOut: 0, latencyTotalMs: 0 };
      endpoints.set(key, endpoint);
    }
  }
  endpoint.requests += 1;
  if (status >= 400) endpoint.errors += 1;
  endpoint.bytesIn += bytesIn;
  endpoint.bytesOut += bytesOut;
  endpoint.latencyTotalMs += latencyMs;
}

function chunkBytes(chunk, encoding) {
  if (chunk == null || typeof chunk === 'function') return 0;
  if (typeof chunk === 'string') {
    return Buffer.byteLength(chunk, typeof encoding === 'string' ? encoding : 'utf8');
  }
  return chunk.byteLength ?? 0;
}

function requestMetricsMiddleware(req, res, next) {
  const startNs = process.hrtime.bigint();
  const bytesIn = Number(req.headers['content-length']) || 0;
  const endpointKey = normalizeEndpoint(req.method, req.originalUrl || req.url);
  let bytesOut = 0;
  let finished = false;

  totals.inFlight += 1;

  const originalWrite = res.write;
  const originalEnd = res.end;
  res.write = function countedWrite(chunk, encoding, ...rest) {
    bytesOut += chunkBytes(chunk, encoding);
    return originalWrite.call(this, chunk, encoding, ...rest);
  };
  res.end = function countedEnd(chunk, encoding, ...rest) {
    bytesOut += chunkBytes(chunk, encoding);
    return originalEnd.call(this, chunk, encoding, ...rest);
  };

  const record = (aborted) => {
    if (finished) return;
    finished = true;
    totals.inFlight = Math.max(0, totals.inFlight - 1);

    const now = Date.now();
    const latencyMs = Number(process.hrtime.bigint() - startNs) / 1e6;
    const status = aborted ? 0 : res.statusCode;
    const bucket = getBucket(now);

    totals.requests += 1;
    totals.bytesIn += bytesIn;
    totals.bytesOut += bytesOut;
    bucket.requests += 1;
    bucket.bytesIn += bytesIn;
    bucket.bytesOut += bytesOut;
    bucket.latencyTotalMs += latencyMs;

    if (aborted) {
      totals.aborted += 1;
    } else if (status >= 500) {
      totals.responses5xx += 1;
    } else if (status >= 400) {
      totals.responses4xx += 1;
    } else if (status >= 300) {
      totals.responses3xx += 1;
    } else {
      totals.responses2xx += 1;
    }
    if (aborted || status >= 400) bucket.errors += 1;

    latencySamples[latencyIndex] = latencyMs;
    latencyIndex = (latencyIndex + 1) % LATENCY_SAMPLE_SIZE;
    latencyCount = Math.min(latencyCount + 1, LATENCY_SAMPLE_SIZE);

    recordEndpoint(endpointKey, {
      status: aborted ? 499 : status,
      bytesIn,
      bytesOut,
      latencyMs,
    });
  };

  res.once('finish', () => record(false));
  res.once('close', () => record(!res.writableFinished));

  return next();
}

function percentile(sorted, fraction) {
  if (!sorted.length) return null;
  const index = Math.min(sorted.length - 1, Math.ceil(fraction * sorted.length) - 1);
  return Math.round(sorted[Math.max(0, index)] * 100) / 100;
}

function roundTo(value, digits = 2) {
  if (!Number.isFinite(value)) return null;
  const factor = 10 ** digits;
  return Math.round(value * factor) / factor;
}

function getRequestMetricsSnapshot(now = Date.now()) {
  const currentMinute = minuteOf(now);
  const rateStartMinute = currentMinute - RATE_WINDOW_MINUTES + 1;
  const rateStartMs = Math.max(rateStartMinute * 60000, startedAt);
  const rateSeconds = Math.max(1, (now - rateStartMs) / 1000);

  let windowRequests = 0;
  let windowErrors = 0;
  let windowBytesIn = 0;
  let windowBytesOut = 0;
  let windowLatencyTotalMs = 0;
  for (const bucket of minuteBuckets.values()) {
    if (bucket.minute < rateStartMinute) continue;
    windowRequests += bucket.requests;
    windowErrors += bucket.errors;
    windowBytesIn += bucket.bytesIn;
    windowBytesOut += bucket.bytesOut;
    windowLatencyTotalMs += bucket.latencyTotalMs;
  }

  const samples = Array.from(latencySamples.subarray(0, latencyCount)).sort((a, b) => a - b);

  const series = [];
  for (let offset = WINDOW_MINUTES - 1; offset >= 0; offset -= 1) {
    const minute = currentMinute - offset;
    const bucket = minuteBuckets.get(minute) || newBucket(minute);
    series.push({
      at: new Date(minute * 60000).toISOString(),
      requests: bucket.requests,
      errors: bucket.errors,
      bytesIn: bucket.bytesIn,
      bytesOut: bucket.bytesOut,
    });
  }

  const endpointList = Array.from(endpoints.entries())
    .map(([route, value]) => ({
      route,
      requests: value.requests,
      errors: value.errors,
      bytesIn: value.bytesIn,
      bytesOut: value.bytesOut,
      averageLatencyMs: roundTo(value.latencyTotalMs / value.requests),
    }))
    .sort((a, b) => b.requests - a.requests)
    .slice(0, TOP_ENDPOINTS);

  return {
    startedAt: new Date(startedAt).toISOString(),
    totals: { ...totals },
    recent: {
      windowMinutes: RATE_WINDOW_MINUTES,
      requestsPerSecond: roundTo(windowRequests / rateSeconds, 3),
      bytesInPerSecond: roundTo(windowBytesIn / rateSeconds, 1),
      bytesOutPerSecond: roundTo(windowBytesOut / rateSeconds, 1),
      errorRatePercent: windowRequests ? roundTo((windowErrors / windowRequests) * 100, 1) : 0,
      averageLatencyMs: windowRequests ? roundTo(windowLatencyTotalMs / windowRequests) : null,
    },
    latency: {
      p50Ms: percentile(samples, 0.5),
      p95Ms: percentile(samples, 0.95),
      p99Ms: percentile(samples, 0.99),
      sampleSize: latencyCount,
    },
    series,
    endpoints: endpointList,
  };
}

function resetRequestMetricsForTests() {
  Object.keys(totals).forEach((key) => { totals[key] = 0; });
  latencySamples.fill(0);
  latencyCount = 0;
  latencyIndex = 0;
  minuteBuckets.clear();
  endpoints.clear();
}

module.exports = {
  requestMetricsMiddleware,
  getRequestMetricsSnapshot,
  normalizeEndpoint,
  resetRequestMetricsForTests,
};
