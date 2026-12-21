'use strict';

const assert = require('node:assert/strict');
const test = require('node:test');
const {
  buildRmeRows,
  buildWeeklySchedule,
  groupRowsByMonth,
  kgForDate,
  mexicanOfficialHolidays,
  normalizeGenerationOptions,
} = require('../src/formatosGeneradores/bitacoras/rmeSchedule');

test('computes the Mexican official holidays for a year', () => {
  assert.deepEqual(mexicanOfficialHolidays(2026), [
    '2026-01-01', '2026-02-02', '2026-03-16', '2026-05-01',
    '2026-09-16', '2026-11-16', '2026-12-25',
  ]);
  assert.ok(mexicanOfficialHolidays(2030).includes('2030-10-01'));
  assert.ok(!mexicanOfficialHolidays(2026).includes('2026-10-01'));
});

test('reproduces the Honda Nuevo Laredo 2026 Tuesdays including the three skipped weeks', () => {
  const { dates, skipped } = buildWeeklySchedule({ startDate: '2026-01-06', year: 2026 });
  assert.deepEqual(skipped.map((item) => item.date), ['2026-02-03', '2026-03-17', '2026-11-17']);
  assert.equal(dates.length, 49);
  assert.equal(dates[0], '2026-01-06');
  assert.ok(dates.every((date) => new Date(`${date}T00:00:00Z`).getUTCDay() === 2));
  const gaps = dates.slice(1).map((date, index) => (
    (Date.parse(date) - Date.parse(dates[index])) / 86400000
  ));
  assert.ok(gaps.every((gap) => gap === 7 || gap === 14));
});

test('deduces the weekday from the start date and keeps a start date before January', () => {
  const { dates } = buildWeeklySchedule({ startDate: '2025-12-04', year: 2026 });
  assert.equal(dates[0], '2025-12-04');
  assert.ok(dates.every((date) => new Date(`${date}T00:00:00Z`).getUTCDay() === 4));
  const months = groupRowsByMonth(buildRmeRows({
    schedule: { dates }, seed: 'x', kgMin: 250, kgMax: 350,
  }), 2026);
  assert.ok(
    [...months.values()].flat().every((row) => row.date.startsWith('2026')),
    'December 2025 rows never become a month sheet of the 2026 workbook',
  );
});

test('skips the start week when it falls on a holiday and honors explicit omitted dates', () => {
  const holiday = buildWeeklySchedule({ startDate: '2026-01-01', year: 2026, throughMonth: 1 });
  assert.equal(holiday.dates[0], '2026-01-08');
  const omitted = buildWeeklySchedule({
    startDate: '2026-01-06', year: 2026, throughMonth: 1, fechasOmitir: ['2026-01-13'],
  });
  assert.ok(!omitted.dates.includes('2026-01-13'));
});

test('stops at the requested month', () => {
  const { dates } = buildWeeklySchedule({ startDate: '2026-01-06', year: 2026, throughMonth: 2 });
  assert.equal(dates.at(-1), '2026-02-24');
});

test('generates reproducible quantities inside the configured range', () => {
  const { dates } = buildWeeklySchedule({ startDate: '2026-01-06', year: 2026 });
  const first = buildRmeRows({ schedule: { dates }, seed: 'agency:2026', kgMin: 250, kgMax: 350 });
  const second = buildRmeRows({ schedule: { dates }, seed: 'agency:2026', kgMin: 250, kgMax: 350 });
  assert.deepEqual(first, second);
  assert.ok(first.every((row) => row.kg >= 250 && row.kg <= 350 && Number.isInteger(row.kg)));
  assert.notEqual(kgForDate('a', '2026-01-06', 1, 1000), kgForDate('b', '2026-01-06', 1, 1000));
  const known = buildRmeRows({
    schedule: { dates: ['2026-01-06'] }, seed: 's', kgMin: 250, kgMax: 350, knownKg: new Map([['2026-01-06', 999]]),
  });
  assert.equal(known[0].kg, 999, 'quantities already written in the workbook are preserved');
});

test('validates generation options', () => {
  const options = normalizeGenerationOptions({ fechaInicio: '2026-01-06' }, { year: 2026 });
  assert.equal(options.kgMin, 250);
  assert.equal(options.kgMax, 350);
  assert.equal(options.throughMonth, 12);
  assert.equal(options.fijos.punto, 'TODA LA PLANTA');
  assert.throws(() => normalizeGenerationOptions({}, { year: 2026 }), /fecha de inicio es obligatoria/);
  assert.doesNotThrow(() => normalizeGenerationOptions({}, { year: 2026, requireStartDate: false }));
  assert.throws(() => normalizeGenerationOptions({ fechaInicio: '2026-02-30' }, { year: 2026 }), /no es una fecha válida/);
  assert.throws(() => normalizeGenerationOptions({ fechaInicio: '2024-01-02' }, { year: 2026 }), /debe pertenecer a 2026/);
  assert.throws(() => normalizeGenerationOptions({ fechaInicio: '2026-01-06', kgMin: 400, kgMax: 300 }, { year: 2026 }), /no puede superar/);
  assert.throws(() => normalizeGenerationOptions({ fechaInicio: '2026-01-06', hora: '25:00' }, { year: 2026 }), /HH:MM/);
  assert.throws(() => normalizeGenerationOptions({ fechaInicio: '2026-01-06', throughMonth: 13 }, { year: 2026 }), /mes límite/);
  assert.throws(() => normalizeGenerationOptions({ fechaInicio: '2026-01-06', fijos: { punto: '' } }, { year: 2026 }), /campo fijo/);
});
