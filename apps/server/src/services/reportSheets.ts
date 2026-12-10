// Pure builders for the Reports page: database rows in, table rows out. The same rows are shown in the app and
// written to CSV, so the two can never disagree. Queries and access checks live in routes/reports.ts.

export type Cell = string | number;
export type Row = Cell[];
export type Employee = { userId: string; name: string; email: string };

// ---------- shared helpers ----------

/** Longest range one report may cover. */
export const MAX_REPORT_DAYS = 366;

export const isDate = (s: unknown): s is string =>
  typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s);
const DAY_MS = 86_400_000;
const dayIndex = (d: string) => Date.parse(`${d}T00:00:00Z`) / DAY_MS;
/** Number of days from `from` to `to`, inclusive. */
export const daysInRange = (from: string, to: string) => dayIndex(to) - dayIndex(from) + 1;
const datesBetween = (from: string, to: string) => {
  const start = dayIndex(from);
  return Array.from({ length: Math.max(0, daysInRange(from, to)) }, (_, i) => new Date((start + i) * DAY_MS).toISOString().slice(0, 10));
};
const weekday = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' });
// ponytail: Mon–Fri work week and no leave data (approved leave shows as Absent); add a workdays setting / leave records when they exist.
const isWorkday = (date: string) => !['Sat', 'Sun'].includes(weekday(date));

// Pakistan has no daylight saving, so PKT is always UTC+5.
const PKT_OFFSET_MIN = 300;
const pktMinuteOfDay = (d: Date) => (((Math.floor(d.getTime() / 60_000) + PKT_OFFSET_MIN) % 1440) + 1440) % 1440;
const clock = (mins: number) => `${String(Math.floor(mins / 60)).padStart(2, '0')}:${String(Math.round(mins % 60)).padStart(2, '0')}`;
export const pktTime = (d: Date) => clock(pktMinuteOfDay(d));
/** YYYY-MM-DD HH:mm in PKT. */
export const pktDateTime = (d: Date) => `${new Date(d.getTime() + PKT_OFFSET_MIN * 60_000).toISOString().slice(0, 10)} ${pktTime(d)}`;
/** Start of `date` in PKT as an instant, for createdAt-style range filters. */
export const pktDayStart = (date: string) => new Date(`${date}T00:00:00+05:00`);
export const addDays = (date: string, n: number) => new Date((dayIndex(date) + n) * DAY_MS).toISOString().slice(0, 10);
const hours = (mins: number) => (mins / 60).toFixed(2);
const avg = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

// Neutralises spreadsheet formulas (=, +, -, @) in user-controlled text, then CSV-quotes it.
const csvCell = (v: Cell) => {
  let s = String(v);
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
export const csvLine = (r: Row) => r.map(csvCell).join(',') + '\r\n';
// BOM so Excel opens UTF-8 names correctly.
export const csvStart = (header: string[]) => '﻿' + csvLine(header);

// ---------- attendance (sheet and summary) ----------

export type SheetRecord = {
  userId: string;
  date: string;
  availableTime: Date;
  offTime: Date | null;
  totalWorkingMinutes: number;
  isAutoCheckedOut: boolean;
  breaks: { breakDurationMinutes: number }[];
};

/** Break and worked minutes of one check-in. Older rows have no stored total, so it is derived from the times. */
const recordMinutes = (r: SheetRecord) => {
  const breakMins = r.breaks.reduce((acc, b) => acc + (b.breakDurationMinutes || 0), 0);
  let worked = r.totalWorkingMinutes;
  if (!worked && r.offTime) {
    worked = Math.max(0, Math.round((r.offTime.getTime() - r.availableTime.getTime()) / 60_000) - breakMins);
  }
  return { breakMins, worked };
};

const groupByUserDay = (records: SheetRecord[]) => {
  const map = new Map<string, SheetRecord[]>();
  for (const r of records) {
    const key = `${r.userId}|${r.date}`;
    const list = map.get(key);
    if (list) list.push(r);
    else map.set(key, [r]);
  }
  return map;
};

export const ATTENDANCE_HEADER = ['Employee', 'Email', 'Date', 'Day', 'Check-in', 'Check-out', 'Break hours', 'Worked hours', 'Status'];

/**
 * One row per employee per day (check-in/out in PKT, break and worked hours), an "Absent" row for each Mon–Fri up to
 * `today` with no check-in, and a TOTAL row per employee. Employees in the order given.
 */
export function buildAttendanceRows(from: string, to: string, today: string, members: Employee[], records: SheetRecord[]): Row[] {
  const dates = datesBetween(from, to);
  const byUserDay = groupByUserDay(records); // one pass, so the sheet stays linear in employees × days
  const rows: Row[] = [];
  for (const mem of members) {
    let present = 0, absent = 0, breakTotal = 0, workedTotal = 0;
    for (const date of dates) {
      const dayRecs = byUserDay.get(`${mem.userId}|${date}`) ?? [];
      const day = weekday(date);
      if (dayRecs.length === 0) {
        if (date <= today && isWorkday(date)) {
          absent++;
          rows.push([mem.name, mem.email, date, day, '', '', '', '', 'Absent']);
        }
        continue;
      }
      present++;
      for (const r of dayRecs) {
        const { breakMins, worked } = recordMinutes(r);
        breakTotal += breakMins;
        workedTotal += worked;
        const status = !r.offTime ? 'In progress' : r.isAutoCheckedOut ? 'Present (auto check-out)' : 'Present';
        rows.push([
          mem.name, mem.email, date, day,
          pktTime(r.availableTime), r.offTime ? pktTime(r.offTime) : '',
          hours(breakMins), r.offTime ? hours(worked) : '', status,
        ]);
      }
    }
    rows.push([mem.name, mem.email, 'TOTAL', '', '', '', hours(breakTotal), hours(workedTotal), `Present ${present}, Absent ${absent}`]);
  }
  return rows;
}

export const ATTENDANCE_SUMMARY_HEADER = [
  'Employee', 'Email', 'Working days', 'Present days', 'Absent days', 'Attendance %',
  'Avg check-in', 'Avg check-out', 'Hours worked', 'Avg hours / day', 'Break hours',
];

/**
 * One row per employee. Working days are Mon–Fri up to `today`; attendance % is the share of those with a check-in.
 * Averages and hours count finished check-ins only (an open shift has no check-out or final hours yet).
 */
export function buildAttendanceSummaryRows(from: string, to: string, today: string, members: Employee[], records: SheetRecord[]): Row[] {
  const workdays = datesBetween(from, to < today ? to : today).filter(isWorkday);
  const byUserDay = groupByUserDay(records);
  const byUser = new Map<string, SheetRecord[]>();
  for (const r of records) {
    const list = byUser.get(r.userId);
    if (list) list.push(r);
    else byUser.set(r.userId, [r]);
  }
  return members.map((mem) => {
    const mine = byUser.get(mem.userId) ?? [];
    const presentDays = new Set(mine.map((r) => r.date)).size;
    const workdaysPresent = workdays.filter((d) => byUserDay.has(`${mem.userId}|${d}`)).length;
    const finished = mine.filter((r) => r.offTime);
    const worked = finished.reduce((acc, r) => acc + recordMinutes(r).worked, 0);
    const breakMins = mine.reduce((acc, r) => acc + recordMinutes(r).breakMins, 0);
    const finishedDays = new Set(finished.map((r) => r.date)).size;
    const avgIn = avg(mine.map((r) => pktMinuteOfDay(r.availableTime)));
    const avgOut = avg(finished.map((r) => pktMinuteOfDay(r.offTime!)));
    return [
      mem.name, mem.email, workdays.length, presentDays, workdays.length - workdaysPresent,
      workdays.length ? `${Math.round((workdaysPresent / workdays.length) * 100)}%` : '',
      avgIn === null ? '' : clock(avgIn), avgOut === null ? '' : clock(avgOut),
      hours(worked), finishedDays ? hours(worked / finishedDays) : '', hours(breakMins),
    ];
  });
}

// ---------- breaks ----------

export const BREAKS_HEADER = ['Employee', 'Email', 'Reason', 'Breaks', 'Total minutes', 'Average minutes', 'Longest minutes'];
export type BreakGroup = { userId: string; reason: string; count: number; totalMinutes: number; longestMinutes: number };

/** Per employee: one row per break reason (most time first), then a TOTAL row. Employees without breaks get TOTAL 0. */
export function buildBreakRows(members: Employee[], groups: BreakGroup[]): Row[] {
  const rows: Row[] = [];
  for (const mem of members) {
    const mine = groups.filter((g) => g.userId === mem.userId).sort((a, b) => b.totalMinutes - a.totalMinutes);
    for (const g of mine) {
      rows.push([mem.name, mem.email, g.reason, g.count, g.totalMinutes, Math.round(g.totalMinutes / g.count), g.longestMinutes]);
    }
    const count = mine.reduce((a, g) => a + g.count, 0);
    const total = mine.reduce((a, g) => a + g.totalMinutes, 0);
    const longest = Math.max(0, ...mine.map((g) => g.longestMinutes));
    rows.push([mem.name, mem.email, 'TOTAL', count, total, count ? Math.round(total / count) : 0, longest]);
  }
  return rows;
}

// ---------- projects & tickets ----------

export const PROJECTS_HEADER = [
  'Project', 'Assignee', 'Tickets created', 'Open', 'Done', 'Overdue', 'High / urgent', 'Bugs', 'Story points',
];
export type ReportProject = { id: string; name: string; columns: { id: string; name: string; orderIndex: number }[] };
export type TicketGroup = {
  projectId: string;
  assigneeId: string | null;
  columnId: string;
  priority: string;
  type: string;
  count: number;
  storyPoints: number;
  overdue: number; // of `count`, how many have a due date before today
};

const DONE_COLUMN = /^(done|completed?|closed|resolved)$/i;
/** Tickets have no "done" flag: a column named Done/Completed/Closed/Resolved is done; failing that, the last column. */
export function doneColumnIds(columns: ReportProject['columns']): Set<string> {
  const named = columns.filter((c) => DONE_COLUMN.test(c.name.trim()));
  if (named.length) return new Set(named.map((c) => c.id));
  const last = [...columns].sort((a, b) => b.orderIndex - a.orderIndex)[0];
  return new Set(last ? [last.id] : []);
}

/**
 * Tickets created in the range, by project and assignee, and where they stand now. One row per assignee (by name,
 * Unassigned last), then a TOTAL row per project. Overdue only counts tickets that are not done.
 */
export function buildProjectRows(projects: ReportProject[], groups: TicketGroup[], names: Map<string, string>): Row[] {
  const rows: Row[] = [];
  for (const p of projects) {
    const done = doneColumnIds(p.columns);
    const byAssignee = new Map<string, number[]>(); // created, open, done, overdue, high, bugs, points
    for (const g of groups.filter((x) => x.projectId === p.id)) {
      const key = g.assigneeId ?? '';
      const s = byAssignee.get(key) ?? [0, 0, 0, 0, 0, 0, 0];
      const isDone = done.has(g.columnId);
      s[0] += g.count;
      s[isDone ? 2 : 1] += g.count;
      if (!isDone) s[3] += g.overdue;
      if (g.priority === 'HIGH' || g.priority === 'URGENT') s[4] += g.count;
      if (g.type === 'BUG') s[5] += g.count;
      s[6] += g.storyPoints;
      byAssignee.set(key, s);
    }
    const label = (id: string) => (id ? names.get(id) ?? 'Former member' : 'Unassigned');
    const ordered = [...byAssignee.entries()].sort(([a], [b]) =>
      !a ? 1 : !b ? -1 : label(a).localeCompare(label(b)),
    );
    const total = [0, 0, 0, 0, 0, 0, 0];
    for (const [id, s] of ordered) {
      rows.push([p.name, label(id), ...s]);
      s.forEach((v, i) => (total[i] += v));
    }
    rows.push([p.name, 'TOTAL', ...total]);
  }
  return rows;
}

// ---------- audit log ----------

export const AUDIT_HEADER = ['Time (PKT)', 'Actor', 'Action', 'Outcome', 'Target', 'IP', 'Details'];
export type AuditEntry = {
  createdAt: Date;
  actorId: string | null;
  actorLabel: string | null;
  action: string;
  outcome: string;
  targetType: string | null;
  targetId: string | null;
  ip: string | null;
  metadata: unknown;
};
const MAX_DETAILS = 300;

export function buildAuditRows(entries: AuditEntry[], names: Map<string, string>): Row[] {
  return entries.map((e) => {
    const details = e.metadata == null ? '' : JSON.stringify(e.metadata);
    return [
      pktDateTime(e.createdAt),
      (e.actorId && names.get(e.actorId)) || e.actorLabel || (e.actorId ? 'Former member' : 'System'),
      e.action,
      e.outcome,
      e.targetType ? `${e.targetType}${e.targetId ? `: ${e.targetId}` : ''}` : '',
      e.ip ?? '',
      details.length > MAX_DETAILS ? `${details.slice(0, MAX_DETAILS)}…` : details,
    ];
  });
}
