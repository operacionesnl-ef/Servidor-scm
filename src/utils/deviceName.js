'use strict';

// El orden importa: Edge y Opera también se anuncian como Chrome, y Chrome como Safari.
const BROWSERS = [
  [/Edg(?:e|A|iOS)?\//, 'Edge'],
  [/OPR\/|Opera/, 'Opera'],
  [/SamsungBrowser\//, 'Samsung Internet'],
  [/Firefox\/|FxiOS\//, 'Firefox'],
  [/Chrome\/|CriOS\//, 'Chrome'],
  [/Safari\//, 'Safari'],
];
const SYSTEMS = [
  [/iPhone/, 'iPhone'],
  [/iPad/, 'iPad'],
  [/Android/, 'Android'],
  [/Windows/, 'Windows'],
  [/Macintosh|Mac OS X/, 'Mac'],
  [/Linux|CrOS/, 'Linux'],
];

/** "Chrome en Windows"; vacío si no se reconoce. Solo se guarda este nombre, no el texto completo. */
function describeDevice(userAgent) {
  const find = (names) => names.find(([pattern]) => pattern.test(userAgent))?.[1];
  if (typeof userAgent !== 'string') return '';
  return [find(BROWSERS), find(SYSTEMS)].filter(Boolean).join(' en ');
}

module.exports = { describeDevice };
