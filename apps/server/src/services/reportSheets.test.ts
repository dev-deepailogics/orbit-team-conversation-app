// Unit tests for the Reports page row builders (no database).
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import {
  ATTENDANCE_HEADER, buildAttendanceRows, buildAttendanceSummaryRows, buildAuditRows, buildBreakRows, buildProjectRows,
  csvLine, csvStart, daysInRange, doneColumnIds, isDate, pktDateTime, pktDayStart, SheetRecord,
} from './reportSheets.js';

// Nov 2026: the 2nd is a Monday, the 7th/8th a weekend.
const members = [{ userId: 'u1', name: '=HYPERLINK("x")', email: 'a@x.test' }];
const records: SheetRecord[] = [
  {
    userId: 'u1', date: '2026-11-02',
    availableTime: new Date('2026-11-02T04:00:00Z'), // 09:00 PKT
    offTime: new Date('2026-11-02T13:00:00Z'), // 18:00 PKT
    totalWorkingMinutes: 0, // legacy row: worked time derived from times minus breaks
    isAutoCheckedOut: false,
    breaks: [{ breakDurationMinutes: 60 }],
  },
];

describe('attendance sheet', () => {
  const rows = buildAttendanceRows('2026-11-01', '2026-11-30', '2026-11-09', members, records);
  const lines = (csvStart(ATTENDANCE_HEADER) + rows.map(csvLine).join('')).replace(/^﻿/, '').trim().split('\r\n');

  it('writes the worked day with PKT times and net hours, neutralising formulas in the CSV', () => {
    assert.ok(lines.includes(`"'=HYPERLINK(""x"")",a@x.test,2026-11-02,Mon,09:00,18:00,1.00,8.00,Present`), lines.join('\n'));
  });

  it('marks weekdays up to today without a check-in as absent, skipping weekends and future days', () => {
    const absent = rows.filter((r) => r[8] === 'Absent').map((r) => r[2]);
    assert.deepEqual(absent, ['2026-11-03', '2026-11-04', '2026-11-05', '2026-11-06', '2026-11-09']);
  });

  it('adds a total row', () => {
    assert.deepEqual(rows.at(-1), ['=HYPERLINK("x")', 'a@x.test', 'TOTAL', '', '', '', '1.00', '8.00', 'Present 1, Absent 5']);
    assert.equal(lines[0], ATTENDANCE_HEADER.join(','));
  });

  it('covers only the chosen days, across a month boundary', () => {
    const short = buildAttendanceRows('2026-10-30', '2026-11-03', '2026-11-09', members, records);
    // Fri 30 Oct absent, Sat/Sun skipped, Mon 2 Nov worked, Tue 3 Nov absent
    assert.deepEqual(short.map((r) => [r[2], r[8]]), [
      ['2026-10-30', 'Absent'], ['2026-11-02', 'Present'], ['2026-11-03', 'Absent'], ['TOTAL', 'Present 1, Absent 2'],
    ]);
  });
});

describe('attendance summary', () => {
  it('summarises working days, attendance rate, average times and hours', () => {
    const late: SheetRecord = {
      ...records[0], date: '2026-11-04',
      availableTime: new Date('2026-11-04T06:00:00Z'), // 11:00 PKT
      offTime: new Date('2026-11-04T13:00:00Z'), // 18:00 PKT
      totalWorkingMinutes: 360, breaks: [],
    };
    const open: SheetRecord = { ...records[0], date: '2026-11-05', offTime: null, breaks: [] }; // still checked in
    const [row] = buildAttendanceSummaryRows('2026-11-01', '2026-11-30', '2026-11-05', members, [records[0], late, open]);
    // Workdays up to the 5th: 2,3,4,5 → 4; present on 2,4,5 → 3; absent on the 3rd.
    assert.deepEqual(row, ['=HYPERLINK("x")', 'a@x.test', 4, 3, 1, '75%', '09:40', '18:00', '14.00', '7.00', '1.00']);
  });

  it('leaves rates blank when the range has no working days yet', () => {
    const [row] = buildAttendanceSummaryRows('2026-11-07', '2026-11-08', '2026-11-30', members, []);
    assert.deepEqual(row.slice(2), [0, 0, 0, '', '', '', '0.00', '', '0.00']);
  });
});

describe('breaks', () => {
  it('lists reasons by time spent, then a total; employees without breaks still get a total', () => {
    const rows = buildBreakRows(
      [...members, { userId: 'u2', name: 'Bo', email: 'b@x.test' }],
      [
        { userId: 'u1', reason: 'Prayer', count: 2, totalMinutes: 30, longestMinutes: 20 },
        { userId: 'u1', reason: 'Lunch', count: 1, totalMinutes: 45, longestMinutes: 45 },
      ],
    );
    assert.deepEqual(rows.map((r) => r.slice(2)), [
      ['Lunch', 1, 45, 45, 45],
      ['Prayer', 2, 30, 15, 20],
      ['TOTAL', 3, 75, 25, 45],
      ['TOTAL', 0, 0, 0, 0],
    ]);
  });
});

describe('projects & tickets', () => {
  it('treats Done-like columns as done, else the last column', () => {
    assert.deepEqual([...doneColumnIds([{ id: 'a', name: 'Todo', orderIndex: 0 }, { id: 'b', name: ' Closed ', orderIndex: 1 }, { id: 'c', name: 'Archive', orderIndex: 2 }])], ['b']);
    assert.deepEqual([...doneColumnIds([{ id: 'a', name: 'Backlog', orderIndex: 0 }, { id: 'z', name: 'Shipped', orderIndex: 5 }])], ['z']);
    assert.deepEqual([...doneColumnIds([])], []);
  });

  it('counts tickets per assignee (Unassigned last) and totals the project; done tickets are never overdue', () => {
    const project = { id: 'p', name: 'Site', columns: [{ id: 'todo', name: 'Todo', orderIndex: 0 }, { id: 'done', name: 'Done', orderIndex: 1 }] };
    const g = (assigneeId: string | null, columnId: string, priority: string, type: string, count: number, overdue = 0, storyPoints = 0) =>
      ({ projectId: 'p', assigneeId, columnId, priority, type, count, overdue, storyPoints });
    const rows = buildProjectRows(
      [project],
      [
        g('u2', 'todo', 'HIGH', 'BUG', 2, 1, 5),
        g('u2', 'done', 'LOW', 'TASK', 1, 1, 3), // overdue but done: not counted
        g(null, 'todo', 'URGENT', 'TASK', 1),
        g('u1', 'done', 'MEDIUM', 'STORY', 3, 0, 8),
      ],
      new Map([['u1', 'Ana'], ['u2', 'Bo']]),
    );
    // created, open, done, overdue, high/urgent, bugs, points
    assert.deepEqual(rows, [
      ['Site', 'Ana', 3, 0, 3, 0, 0, 0, 8],
      ['Site', 'Bo', 3, 2, 1, 1, 2, 2, 8],
      ['Site', 'Unassigned', 1, 1, 0, 0, 1, 0, 0],
      ['Site', 'TOTAL', 7, 3, 4, 1, 3, 2, 16],
    ]);
  });
});

describe('audit log', () => {
  it('shows PKT times, actor names and trims long details', () => {
    const base = { actorLabel: null, outcome: 'success', targetType: 'user', targetId: 'u9', ip: '1.2.3.4' };
    const rows = buildAuditRows(
      [
        { ...base, createdAt: new Date('2026-11-02T20:30:00Z'), actorId: 'u1', action: 'workspace.member_role_change', metadata: { newRole: 'ADMIN' } },
        { ...base, createdAt: new Date('2026-11-02T04:00:00Z'), actorId: 'gone', action: 'x', metadata: { blob: 'y'.repeat(400) } },
        { ...base, createdAt: new Date('2026-11-02T04:00:00Z'), actorId: null, actorLabel: null, action: 'x', targetType: null, metadata: null },
      ],
      new Map([['u1', 'Ana']]),
    );
    assert.deepEqual(rows[0], ['2026-11-03 01:30', 'Ana', 'workspace.member_role_change', 'success', 'user: u9', '1.2.3.4', '{"newRole":"ADMIN"}']);
    assert.equal(rows[1][1], 'Former member');
    assert.ok(String(rows[1][6]).endsWith('…') && String(rows[1][6]).length === 301);
    assert.deepEqual([rows[2][1], rows[2][4], rows[2][6]], ['System', '', '']);
  });
});

describe('dates', () => {
  it('validates report dates and counts days inclusively', () => {
    assert.equal(isDate('2026-02-28'), true);
    assert.equal(isDate('2026-02-30'), false);
    assert.equal(isDate('2026-1-01'), false);
    assert.equal(daysInRange('2026-11-01', '2026-11-01'), 1);
    assert.equal(daysInRange('2025-12-31', '2026-01-02'), 3);
  });

  it('uses PKT day boundaries', () => {
    assert.equal(pktDayStart('2026-11-02').toISOString(), '2026-11-01T19:00:00.000Z');
    assert.equal(pktDateTime(new Date('2026-11-01T19:00:00Z')), '2026-11-02 00:00');
  });
});
