// Unit test for the monthly attendance sheet builder (no database).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { ATTENDANCE_HEADER, buildAttendanceCsv, buildAttendanceRows, daysInRange, isDate } from './availability.js';

describe('buildAttendanceCsv', () => {
  // Nov 2026: the 2nd is a Monday, the 7th/8th a weekend.
  const members = [{ userId: 'u1', name: '=HYPERLINK("x")', email: 'a@x.test' }];
  const records = [
    {
      userId: 'u1', date: '2026-11-02',
      availableTime: new Date('2026-11-02T04:00:00Z'), // 09:00 PKT
      offTime: new Date('2026-11-02T13:00:00Z'), // 18:00 PKT
      totalWorkingMinutes: 0, // legacy row: worked time derived from times minus breaks
      isAutoCheckedOut: false,
      breaks: [{ breakDurationMinutes: 60 }],
    },
  ];
  const lines = buildAttendanceCsv('2026-11-01', '2026-11-30', '2026-11-09', members, records).replace(/^﻿/, '').trim().split('\r\n');

  it('writes the worked day with PKT times and net hours', () => {
    assert.ok(lines.includes(`"'=HYPERLINK(""x"")",a@x.test,2026-11-02,Mon,09:00,18:00,1.00,8.00,Present`), lines.join('\n'));
  });

  it('marks weekdays up to today without a check-in as absent, skipping weekends and future days', () => {
    const absent = lines.filter((l) => l.endsWith('Absent')).map((l) => l.split(',')[2]);
    assert.deepEqual(absent, ['2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06', '2026-11-09']);
  });

  it('adds a total row', () => {
    assert.ok(lines.at(-1)!.endsWith('TOTAL,,,,1.00,8.00,"Present 1, Absent 5"'), lines.at(-1));
  });

  it('gives the in-app view the same rows as the CSV (which adds the header)', () => {
    const rows = buildAttendanceRows('2026-11-01', '2026-11-30', '2026-11-09', members, records);
    assert.equal(rows.length + 1, lines.length);
    assert.equal(lines[0], ATTENDANCE_HEADER.join(','));
    assert.deepEqual(rows.at(-1), ['=HYPERLINK("x")', 'a@x.test', 'TOTAL', '', '', '', '1.00', '8.00', 'Present 1, Absent 5']);
  });

  it('covers only the chosen days, across a month boundary', () => {
    const rows = buildAttendanceRows('2026-10-30', '2026-11-03', '2026-11-09', members, records);
    // Fri 30 Oct absent, Sat/Sun skipped, Mon 2 Nov worked, Tue 3 Nov absent
    assert.deepEqual(rows.map((r) => [r[2], r[8]]), [
      ['2026-10-30', 'Absent'], ['2026-11-02', 'Present'], ['2026-11-03', 'Absent'], ['TOTAL', 'Present 1, Absent 2'],
    ]);
  });

  it('validates report dates and counts days inclusively', () => {
    assert.equal(isDate('2026-02-28'), true);
    assert.equal(isDate('2026-02-30'), false);
    assert.equal(isDate('2026-1-01'), false);
    assert.equal(daysInRange('2026-11-01', '2026-11-01'), 1);
    assert.equal(daysInRange('2025-12-31', '2026-01-02'), 3);
  });
});
