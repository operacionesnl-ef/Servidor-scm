'use strict';

/** Casos límite del calendario semanal y las cantidades de la Bitácora RME. */
const assert = require('node:assert/strict');
const test = require('node:test');
const {
  buildRmeRows,
  buildWeeklySchedule,
  firstWeekdayOfYear,
  groupRowsByMonth,
  kgForDate,
  mexicanOfficialHolidays,
  normalizeGenerationOptions,
} = require('../src/formatosGeneradores/bitacoras/rmeSchedule');
const { cutoffFor, dueRun, nextRunInfo } = require('../src/formatosGeneradores/bitacoras/rmeAutoScheduler');

const dayOfWeek = (iso) => new Date(`${iso}T00:00:00Z`).getUTCDay();
const diffDays = (left, right) => (Date.parse(`${right}T00:00:00Z`) - Date.parse(`${left}T00:00:00Z`)) / 86400000;

test('every generated date keeps the weekday of the start date and steps by whole weeks', () => {
  for (let weekday = 0; weekday <= 6; weekday += 1) {
    for (const year of [2024, 2025, 2026, 2028, 2030]) {
      const start = firstWeekdayOfYear(year, weekday);
      const { dates, skipped } = buildWeeklySchedule({ startDate: start, year });
      assert.ok(dates.length >= 45 && dates.length <= 53, `${year}/${weekday}: ${dates.length} weeks`);
      for (const date of dates) assert.equal(dayOfWeek(date), weekday);
      for (let index = 1; index < dates.length; index += 1) {
        assert.equal(diffDays(dates[index - 1], dates[index]) % 7, 0);
      }
      assert.equal(dates.length + skipped.length, Math.floor(diffDays(start, `${year}-12-31`) / 7) + 1);
    }
  }
});

test('no generated date is a holiday or falls in a week whose Monday is a holiday', () => {
  for (const year of [2024, 2026, 2027, 2030]) {
    const holidays = new Set([year - 1, year, year + 1].flatMap(mexicanOfficialHolidays));
    for (let weekday = 0; weekday <= 6; weekday += 1) {
      const { dates } = buildWeeklySchedule({ startDate: firstWeekdayOfYear(year, weekday), year });
      for (const date of dates) {
        assert.equal(holidays.has(date), false, `${date} is a holiday`);
        const day = new Date(`${date}T00:00:00Z`);
        day.setUTCDate(day.getUTCDate() - ((day.getUTCDay() + 6) % 7));
        assert.equal(holidays.has(day.toISOString().slice(0, 10)), false, `${date} is in a Monday-holiday week`);
      }
    }
  }
});

test('October 1st is a holiday only in presidential transition years', () => {
  assert.ok(mexicanOfficialHolidays(2024).includes('2024-10-01'));
  assert.ok(mexicanOfficialHolidays(2030).includes('2030-10-01'));
  assert.ok(!mexicanOfficialHolidays(2026).includes('2026-10-01'));
  assert.ok(!mexicanOfficialHolidays(2027).includes('2027-10-01'));
  const tuesdays2030 = buildWeeklySchedule({ startDate: '2030-01-01', year: 2030 });
  assert.ok(tuesdays2030.skipped.some((item) => item.date === '2030-10-01' && item.reason === 'festivo'));
});

test('movable Monday holidays land on the right Mondays across years', () => {
  assert.deepEqual(
    mexicanOfficialHolidays(2027).filter((date) => /-(02|03|11)-/.test(date)),
    ['2027-02-01', '2027-03-15', '2027-11-15'],
  );
  assert.deepEqual(
    mexicanOfficialHolidays(2028).filter((date) => /-(02|03|11)-/.test(date)),
    ['2028-02-07', '2028-03-20', '2028-11-20'],
  );
});

test('a start date in December of the previous year feeds the annual sheet but not the January sheet', () => {
  const { dates } = buildWeeklySchedule({ startDate: '2025-12-23', year: 2026 });
  assert.equal(dates[0], '2025-12-23');
  const rows = buildRmeRows({ schedule: { dates }, seed: 's', kgMin: 250, kgMax: 350 });
  const months = groupRowsByMonth(rows, 2026);
  assert.ok(!months.has(12) || months.get(12).every((row) => row.date.startsWith('2026-12')));
  assert.ok(months.get(1).every((row) => row.date.startsWith('2026-01')));
  assert.equal([...months.values()].flat().length, rows.filter((row) => row.date.startsWith('2026')).length);
});

test('leap day and year end are handled without drifting', () => {
  const { dates } = buildWeeklySchedule({ startDate: '2028-02-29', year: 2028 });
  assert.equal(dates[0], '2028-02-29');
  assert.ok(dates.includes('2028-03-07'));
  assert.ok(dates.at(-1) <= '2028-12-31');
  assert.ok(diffDays(dates.at(-1), '2028-12-31') < 7 || dates.at(-1) < '2028-12-25');
});

test('the cutoff date and month limit stop the calendar exactly', () => {
  const byDate = buildWeeklySchedule({ startDate: '2026-01-06', year: 2026, throughDate: '2026-03-10' });
  assert.equal(byDate.dates.at(-1), '2026-03-10');
  const byMonth = buildWeeklySchedule({ startDate: '2026-01-06', year: 2026, throughMonth: 2 });
  assert.ok(byMonth.dates.every((date) => date <= '2026-02-28'));
  const beforeStart = buildWeeklySchedule({ startDate: '2026-06-02', year: 2026, throughMonth: 3 });
  assert.deepEqual(beforeStart.dates, []);
});

test('custom holidays replace the official list; omitted dates are de-duplicated and validated', () => {
  const custom = buildWeeklySchedule({ startDate: '2026-01-06', year: 2026, festivos: ['2026-01-13'] });
  assert.ok(custom.skipped.some((item) => item.date === '2026-01-13'));
  assert.ok(custom.dates.includes('2026-02-03'), 'official Feb holiday no longer applies with a custom list');
  const omitted = buildWeeklySchedule({
    startDate: '2026-01-06', year: 2026, fechasOmitir: ['2026-01-20', '2026-01-20'],
  });
  assert.deepEqual(omitted.skipped.filter((item) => item.reason === 'omitida').map((item) => item.date), ['2026-01-20']);
  assert.throws(() => buildWeeklySchedule({ startDate: '2026-01-06', year: 2026, fechasOmitir: ['2026-13-01'] }), /fecha/i);
  assert.throws(() => buildWeeklySchedule({ startDate: '06/01/2026', year: 2026 }), /YYYY-MM-DD/);
  assert.throws(
    () => buildWeeklySchedule({ startDate: '2026-01-06', year: 2026, fechasOmitir: Array.from({ length: 61 }, () => '2026-01-20') }),
    /hasta 60/,
  );
});

test('quantities are reproducible, inside the range and independent of generation order', () => {
  const { dates } = buildWeeklySchedule({ startDate: '2026-01-06', year: 2026 });
  const first = buildRmeRows({ schedule: { dates }, seed: 'agency:2026', kgMin: 250, kgMax: 350 });
  const reversed = buildRmeRows({ schedule: { dates: [...dates].reverse() }, seed: 'agency:2026', kgMin: 250, kgMax: 350 });
  const byDate = new Map(reversed.map((row) => [row.date, row.kg]));
  for (const row of first) {
    assert.ok(Number.isInteger(row.kg) && row.kg >= 250 && row.kg <= 350);
    assert.equal(byDate.get(row.date), row.kg);
  }
  assert.ok(new Set(first.map((row) => row.kg)).size > 10, 'quantities vary week to week');
  assert.notDeepEqual(
    first.map((row) => row.kg),
    buildRmeRows({ schedule: { dates }, seed: 'other:2026', kgMin: 250, kgMax: 350 }).map((row) => row.kg),
  );
  assert.equal(kgForDate('x', '2026-01-06', 300, 300), 300);
  const known = buildRmeRows({ schedule: { dates }, seed: 'agency:2026', kgMin: 250, kgMax: 350, knownKg: new Map([[dates[0], 999]]) });
  assert.equal(known[0].kg, 999, 'quantities already written in the workbook are respected');
});

test('generation options reject inconsistent input', () => {
  const year = 2026;
  const bad = [
    { fechaInicio: '2026-01-06', kgMin: 400, kgMax: 300 },
    { fechaInicio: '2026-01-06', kgMin: 0 },
    { fechaInicio: '2026-01-06', kgMax: 1.5 },
    { fechaInicio: '2024-12-31' },
    { fechaInicio: '2027-01-05' },
    { fechaInicio: '2026-01-06', hora: '24:00' },
    { fechaInicio: '2026-01-06', fechaCorte: '2027-01-01' },
    { fechaInicio: '2026-01-06', fechaGeneracionOffsetDias: 31 },
    { fechaInicio: '2026-01-06', fijos: { punto: '' } },
    { fechaInicio: '2026-01-06', fijos: { nombre: 'x'.repeat(121) } },
    { fechaInicio: '2026-01-06', fijos: ['no'] },
  ];
  for (const input of bad) assert.throws(() => normalizeGenerationOptions(input, { year }), { code: 'RME_VALIDATION_ERROR' });
  assert.throws(() => normalizeGenerationOptions({}, { year }), /obligatoria/);
  const ok = normalizeGenerationOptions({ fechaInicio: '2025-12-30', fechaCorte: '2026-05-15' }, { year });
  assert.equal(ok.throughMonth, 5);
  assert.equal(normalizeGenerationOptions({}, { year, requireStartDate: false }).fechaInicio, '');
});

test('the automatic run uses the last day of short months and respects the start date', () => {
  assert.equal(cutoffFor(2026, 2, 31), '2026-02-28');
  assert.equal(cutoffFor(2028, 2, 30), '2028-02-29');
  const settings = { enabled: true, dayOfMonth: 31, time: '08:00', timeZone: 'America/Mexico_City', startsOn: '' };
  // 28 feb 2026 08:30 hora de CDMX = 14:30 UTC.
  assert.equal(dueRun(settings, new Date('2026-02-28T14:30:00Z')).cutoffDate, '2026-02-28');
  assert.equal(dueRun(settings, new Date('2026-02-28T13:30:00Z')), null);
  assert.equal(dueRun({ ...settings, startsOn: '2026-03-01' }, new Date('2026-02-28T14:30:00Z')), null);
  assert.equal(dueRun({ ...settings, enabled: false }, new Date('2026-02-28T14:30:00Z')), null);
  const december = nextRunInfo({ ...settings, dayOfMonth: 15 }, new Date('2026-12-20T18:00:00Z'), true);
  assert.equal(december.cutoffDate, '2027-01-15', 'the next run rolls over to January of the next year');
});
