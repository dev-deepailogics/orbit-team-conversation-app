import { FastifyInstance, FastifyPluginAsync } from 'fastify';
import { prisma } from '@orbit/db';
import { SOCKET_EVENTS } from '@orbit/types';
import { availabilityViewersRoom, canViewUserAvailability, getWorkspaceAccess } from '../services/permissions.js';
import { audit } from '../services/audit.js';
import { Readable } from 'stream';

// Helper: Get today's local date YYYY-MM-DD in PKT (UTC+5)
function getTodayString(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(new Date());
}

type SheetRecord = {
  userId: string;
  date: string;
  availableTime: Date;
  offTime: Date | null;
  totalWorkingMinutes: number;
  isAutoCheckedOut: boolean;
  breaks: { breakDurationMinutes: number }[];
};

// Neutralises spreadsheet formulas (=, +, -, @) in user-controlled text, then CSV-quotes it.
const csvCell = (v: string | number) => {
  let s = String(v);
  if (typeof v === 'string' && /^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};
const pktTime = (d: Date) =>
  new Intl.DateTimeFormat('en-GB', { timeZone: 'Asia/Karachi', hour: '2-digit', minute: '2-digit', hour12: false }).format(d);
const hours = (mins: number) => (mins / 60).toFixed(2);

export const ATTENDANCE_HEADER = ['Employee', 'Email', 'Date', 'Day', 'Check-in', 'Check-out', 'Break hours', 'Worked hours', 'Status'];
/** Longest range one report may cover. */
export const MAX_REPORT_DAYS = 366;
/** Most employees one report can be narrowed to by id: ids travel in the URL (~37 chars each), and proxies cap it near 8 KB. */
const MAX_REPORT_USER_IDS = 100;
/** Employees fetched per database round trip while streaming the CSV. */
const CSV_BATCH_EMPLOYEES = 100;

export const isDate = (s: unknown): s is string =>
  typeof s === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(s) && new Date(`${s}T00:00:00Z`).toISOString().startsWith(s);
const dayIndex = (d: string) => Date.parse(`${d}T00:00:00Z`) / 86_400_000;
/** Number of days from `from` to `to`, inclusive. */
export const daysInRange = (from: string, to: string) => dayIndex(to) - dayIndex(from) + 1;

/**
 * Attendance sheet rows (no header) for `members`, in the order given: one row per employee per day (check-in/out in
 * PKT, break and worked hours), an "Absent" row for each Mon–Fri up to `today` with no check-in, and a TOTAL row per
 * employee. Shown in the app as-is and downloaded as CSV, so both always match.
 */
// ponytail: Mon–Fri work week and no leave data (approved leave shows as Absent); add a workdays setting / leave records when they exist.
export function buildAttendanceRows(
  from: string, // YYYY-MM-DD
  to: string, // YYYY-MM-DD
  today: string, // YYYY-MM-DD (PKT)
  members: { userId: string; name: string; email: string }[],
  records: SheetRecord[],
): (string | number)[][] {
  const start = dayIndex(from);
  const dates = Array.from({ length: daysInRange(from, to) }, (_, i) => new Date((start + i) * 86_400_000).toISOString().slice(0, 10));
  const weekday = (date: string) => new Date(`${date}T00:00:00Z`).toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' });
  // One pass over the records, so building the sheet stays linear in employees × days.
  const byUserDay = new Map<string, SheetRecord[]>();
  for (const r of records) {
    const key = `${r.userId}|${r.date}`;
    const list = byUserDay.get(key);
    if (list) list.push(r);
    else byUserDay.set(key, [r]);
  }

  const rows: (string | number)[][] = [];
  for (const mem of members) {
    let present = 0, absent = 0, breakTotal = 0, workedTotal = 0;
    for (const date of dates) {
      const dayRecs = byUserDay.get(`${mem.userId}|${date}`) ?? [];
      const day = weekday(date);
      if (dayRecs.length === 0) {
        if (date <= today && day !== 'Sat' && day !== 'Sun') {
          absent++;
          rows.push([mem.name, mem.email, date, day, '', '', '', '', 'Absent']);
        }
        continue;
      }
      present++;
      for (const r of dayRecs) {
        const breakMins = r.breaks.reduce((acc, b) => acc + (b.breakDurationMinutes || 0), 0);
        let worked = r.totalWorkingMinutes;
        if (!worked && r.offTime) {
          worked = Math.max(0, Math.round((r.offTime.getTime() - r.availableTime.getTime()) / 60000) - breakMins);
        }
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

export const csvLine = (r: (string | number)[]) => r.map(csvCell).join(',') + '\r\n';
// BOM so Excel opens UTF-8 names correctly.
export const CSV_START = '﻿' + csvLine(ATTENDANCE_HEADER);

export function buildAttendanceCsv(...args: Parameters<typeof buildAttendanceRows>): string {
  return CSV_START + buildAttendanceRows(...args).map(csvLine).join('');
}

type AvailabilityWithBreaks = {
  id: string;
  userId: string;
  date: string;
  isAvailable: boolean;
  isOnBreak: boolean;
  breaks?: { id: string; breakReason: string; availableAfterBreak: Date | null }[];
};

/**
 * What any workspace member may see about someone else: working / on break / offline, plus the
 * reason of the open break (shown on presence dots). No times, durations or break history.
 */
export function toPresence(a: AvailabilityWithBreaks | null | undefined) {
  if (!a) return null;
  const openBreak = a.isOnBreak ? a.breaks?.find((b) => !b.availableAfterBreak) : undefined;
  return {
    id: a.id,
    userId: a.userId,
    date: a.date,
    isAvailable: a.isAvailable,
    isOnBreak: a.isOnBreak,
    breaks: openBreak ? [{ id: openBreak.id, breakReason: openBreak.breakReason, availableAfterBreak: null }] : [],
  };
}

/**
 * Sends AVAILABILITY_UPDATE so each socket gets exactly one copy: the full record for the user
 * themselves and for availability viewers (OWNER/ADMIN/MANAGER/HR/SUPER_ADMIN) of their workspaces,
 * presence-only for everyone else.
 */
export async function broadcastAvailability(
  fastify: FastifyInstance | undefined,
  userId: string,
  availability: AvailabilityWithBreaks,
) {
  const io = fastify?.io;
  if (!io) return;
  try {
    const memberships = await prisma.workspaceMember.findMany({ where: { userId }, select: { workspaceId: true } });
    const fullRooms = [`user:${userId}`, ...memberships.map((m) => availabilityViewersRoom(m.workspaceId))];
    io.to(fullRooms).emit(SOCKET_EVENTS.AVAILABILITY_UPDATE, { userId, availability });
    io.except(fullRooms).emit(SOCKET_EVENTS.AVAILABILITY_UPDATE, { userId, availability: toPresence(availability) });
  } catch (err) {
    console.error('Failed to broadcast availability update:', err);
  }
}

// Scheduled / on-demand Auto Checkout for any employee who forgot to check out (equivalent to 4:00 AM PKT Firebase Cloud Function)
export async function performAutoCheckoutBackfill(fastify?: FastifyInstance) {
  try {
    const today = getTodayString();
    const dangling = await prisma.userAvailability.findMany({
      where: {
        isAvailable: true,
        offTime: null,
        date: { lt: today },
      },
      include: { breaks: true },
    });

    if (dangling.length === 0) return;

    for (const rec of dangling) {
      const totalBreaks = rec.breaks.reduce((acc, b) => acc + (b.breakDurationMinutes || 0), 0);
      const start = new Date(rec.availableTime);
      // Auto-off time set to 23:00 UTC (04:00 AM PKT of the following morning)
      const autoOff = new Date(`${rec.date}T23:00:00.000Z`);
      const grossMinutes = Math.max(0, Math.round((autoOff.getTime() - start.getTime()) / 60000));
      const netMins = Math.max(0, grossMinutes - totalBreaks);

      const updated = await prisma.userAvailability.update({
        where: { id: rec.id },
        data: {
          offTime: autoOff,
          isAvailable: false,
          isOnBreak: false,
          isAutoCheckedOut: true,
          totalWorkingMinutes: netMins,
          updatedAt: autoOff,
        },
        include: { breaks: true },
      });

      await broadcastAvailability(fastify, rec.userId, updated);
    }
  } catch (err) {
    console.error('Error running performAutoCheckoutBackfill:', err);
  }
}

// NOTE: check-in state lives in UserAvailability and is broadcast via AVAILABILITY_UPDATE.
// User.status / USER_STATUS_CHANGE is owned by the socket layer and means "connected to Orbit",
// so these routes must never write it.
export const availabilityRoutes: FastifyPluginAsync = async (fastify: FastifyInstance) => {
  // 1. Get Current Availability Status for authenticated user
  fastify.get('/current', { preHandler: [fastify.authenticate] }, async (request, reply) => {
    const userPayload = request.user as { id: string };
    const today = getTodayString();

    const record = await prisma.userAvailability.findFirst({
      where: {
        userId: userPayload.id,
        date: today,
      },
      include: {
        breaks: {
          orderBy: { createdAt: 'asc' },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    return reply.send({
      availability: record || null,
      serverTime: new Date().toISOString(),
    });
  });

  // 2. Check-In / Start Working (Available)
  fastify.post('/checkin', { preHandler: [fastify.authenticate] }, async (request, reply) => {
    const userPayload = request.user as { id: string; username: string };
    const today = getTodayString();
    const now = new Date();

    let record = await prisma.userAvailability.findFirst({
      where: {
        userId: userPayload.id,
        date: today,
      },
      include: {
        breaks: true,
      },
      orderBy: { createdAt: 'desc' },
    });

    if (!record) {
      // First check-in today: create new record
      record = await prisma.userAvailability.create({
        data: {
          userId: userPayload.id,
          date: today,
          availableTime: now,
          isAvailable: true,
          isOnBreak: false,
          isAutoCheckedOut: false,
        },
        include: { breaks: true },
      });
    } else {
      // Checking in after having checked out earlier today: convert the gap into an auto-break
      if (record.offTime) {
        const gapMinutes = Math.max(0, Math.round((now.getTime() - new Date(record.offTime).getTime()) / 60000));
        await prisma.availabilityBreak.create({
          data: {
            availabilityId: record.id,
            breakReason: 'Off Time Update',
            breakStartTime: record.offTime,
            availableAfterBreak: now,
            breakDurationMinutes: gapMinutes,
          },
        });
      }

      record = await prisma.userAvailability.update({
        where: { id: record.id },
        data: {
          offTime: null,
          isAvailable: true,
          isOnBreak: false,
          isAutoCheckedOut: false,
        },
        include: { breaks: true },
      });
    }

    await broadcastAvailability(fastify, userPayload.id, record);

    return reply.send({ success: true, availability: record, serverTime: now.toISOString() });
  });

  // 3. Take a Break
  fastify.post('/break/start', { preHandler: [fastify.authenticate] }, async (request, reply) => {
    const userPayload = request.user as { id: string };
    const { reason } = (request.body as { reason?: string }) || {};
    const breakReason = reason || 'Short Break';
    const today = getTodayString();
    const now = new Date();

    const record = await prisma.userAvailability.findFirst({
      where: {
        userId: userPayload.id,
        date: today,
        isAvailable: true,
      },
      orderBy: { createdAt: 'desc' },
    });

    if (!record) {
      return reply.status(400).send({ error: 'Cannot take a break without checking in first.' });
    }

    if (record.isOnBreak) {
      return reply.status(400).send({ error: 'Already on break.' });
    }

    // Append new break record
    await prisma.availabilityBreak.create({
      data: {
        availabilityId: record.id,
        breakReason,
        breakStartTime: now,
      },
    });

    const updated = await prisma.userAvailability.update({
      where: { id: record.id },
      data: { isOnBreak: true },
      include: { breaks: true },
    });

    await broadcastAvailability(fastify, userPayload.id, updated);

    return reply.send({ success: true, availability: updated, serverTime: now.toISOString() });
  });

  // 4. Available After Break (Resume Working)
  fastify.post('/break/resume', { preHandler: [fastify.authenticate] }, async (request, reply) => {
    const userPayload = request.user as { id: string };
    const today = getTodayString();
    const now = new Date();

    const record = await prisma.userAvailability.findFirst({
      where: {
        userId: userPayload.id,
        date: today,
        isAvailable: true,
        isOnBreak: true,
      },
      include: {
        breaks: {
          where: { availableAfterBreak: null },
          orderBy: { createdAt: 'desc' },
          take: 1,
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    if (!record || record.breaks.length === 0) {
      return reply.status(400).send({ error: 'No open break found to resume from.' });
    }

    const openBreak = record.breaks[0];
    const durationMinutes = Math.max(
      1,
      Math.round((now.getTime() - new Date(openBreak.breakStartTime).getTime()) / 60000)
    );

    // Close the break
    await prisma.availabilityBreak.update({
      where: { id: openBreak.id },
      data: {
        availableAfterBreak: now,
        breakDurationMinutes: durationMinutes,
      },
    });

    const updated = await prisma.userAvailability.update({
      where: { id: record.id },
      data: { isOnBreak: false },
      include: { breaks: true },
    });

    await broadcastAvailability(fastify, userPayload.id, updated);

    return reply.send({ success: true, availability: updated, serverTime: now.toISOString() });
  });

  // 5. Checkout (End of Shift)
  fastify.post('/checkout', { preHandler: [fastify.authenticate] }, async (request, reply) => {
    const userPayload = request.user as { id: string };
    const today = getTodayString();
    const now = new Date();

    const record = await prisma.userAvailability.findFirst({
      where: {
        userId: userPayload.id,
        date: today,
        isAvailable: true,
      },
      include: {
        breaks: true,
      },
      orderBy: { createdAt: 'desc' },
    });

    if (!record) {
      return reply.status(400).send({ error: 'No active session found to checkout.' });
    }

    // Auto-close any pending break if open
    let totalBreakMinutes = 0;
    for (const b of record.breaks) {
      if (!b.availableAfterBreak) {
        const dur = Math.max(1, Math.round((now.getTime() - new Date(b.breakStartTime).getTime()) / 60000));
        await prisma.availabilityBreak.update({
          where: { id: b.id },
          data: { availableAfterBreak: now, breakDurationMinutes: dur },
        });
        totalBreakMinutes += dur;
      } else {
        totalBreakMinutes += b.breakDurationMinutes;
      }
    }

    // Net working minutes calculation: (Now - AvailableTime) - Sum(Breaks)
    const totalElapsedMinutes = Math.max(
      0,
      Math.round((now.getTime() - new Date(record.availableTime).getTime()) / 60000)
    );
    const netWorkingMinutes = Math.max(0, totalElapsedMinutes - totalBreakMinutes);

    const updated = await prisma.userAvailability.update({
      where: { id: record.id },
      data: {
        offTime: now,
        isAvailable: false,
        isOnBreak: false,
        totalWorkingMinutes: netWorkingMinutes,
      },
      include: { breaks: true },
    });

    await broadcastAvailability(fastify, userPayload.id, updated);

    return reply.send({ success: true, availability: updated, serverTime: now.toISOString() });
  });

  // 6. Get Workspace Team Availability (for Organization Control panel)
  fastify.get('/team/:workspaceId', { preHandler: [fastify.authenticate] }, async (request, reply) => {
    const { workspaceId } = request.params as { workspaceId: string };
    const callerId = (request.user as { id: string }).id;
    const today = getTodayString();

    const access = await getWorkspaceAccess(callerId, workspaceId);
    if (!access.isMember && access.systemRole !== 'SUPER_ADMIN') {
      return reply.status(403).send({ error: 'You are not a member of this workspace' });
    }
    // Viewers get everyone's full records; others get presence only (their own record stays full).
    const canViewTeam = access.can('viewTeamAvailability');
    const canSeeDetails = (userId: string) => canViewTeam || userId === callerId;

    const members = await prisma.workspaceMember.findMany({
      where: { workspaceId },
      include: {
        user: {
          select: {
            id: true,
            displayName: true,
            username: true,
            email: true,
            avatarUrl: true,
            status: true,
          },
        },
      },
    });

    const userIds = members.map((m) => m.userId);

    // 1. Run auto checkout backfill for any dangling unclosed sessions from previous days
    await performAutoCheckoutBackfill(fastify);

    const todayAvailabilities = await prisma.userAvailability.findMany({
      where: {
        userId: { in: userIds },
        date: today,
      },
      include: {
        breaks: {
          orderBy: { createdAt: 'desc' },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    const availabilityMap = new Map<string, (typeof todayAvailabilities)[number]>();
    for (const rec of todayAvailabilities) {
      if (!availabilityMap.has(rec.userId)) {
        availabilityMap.set(rec.userId, rec);
      }
    }

    // Members not checked in today: their most recent past session as latestSession.
    // One query for all of them (was one query per member), and only for members whose details the caller may see.
    const needPast = userIds.filter((id) => !availabilityMap.has(id) && canSeeDetails(id));
    const pastRecords = needPast.length
      ? await prisma.userAvailability.findMany({
          where: { userId: { in: needPast } },
          include: {
            breaks: {
              orderBy: { breakStartTime: 'asc' },
            },
          },
          orderBy: [{ date: 'desc' }, { createdAt: 'desc' }],
          distinct: ['userId'],
        })
      : [];
    const latestPastMap = new Map(pastRecords.map((r) => [r.userId, r]));

    const teamList = members.map((m) => {
      const todayRec = availabilityMap.get(m.userId);
      if (!canSeeDetails(m.userId)) {
        return { user: m.user, role: m.role, availability: toPresence(todayRec), latestSession: null };
      }
      const pastRec = latestPastMap.get(m.userId);
      return {
        user: m.user,
        role: m.role,
        availability: todayRec || null,
        latestSession: pastRec || todayRec || null,
      };
    });

    return reply.send({
      date: today,
      serverTime: new Date().toISOString(),
      team: teamList,
      myRole: access.role,
      permissions: { viewTeamAvailability: canViewTeam },
    });
  });

  // 6b. Attendance sheet for a date range (default: this month so far), optionally for chosen employees.
  // `?format=json` returns one page of employees for the in-app view; otherwise the whole sheet streams as CSV,
  // in batches, so a big workspace over a long range never sits in memory. Viewers of team availability only.
  fastify.get('/report/:workspaceId', { preHandler: [fastify.authenticate] }, async (request, reply) => {
    const { workspaceId } = request.params as { workspaceId: string };
    const q = request.query as { from?: string; to?: string; userIds?: string; format?: string; page?: string; pageSize?: string };
    const callerId = (request.user as { id: string }).id;
    const asJson = q.format === 'json';
    const auditAction = asJson ? 'availability.report_view' : 'availability.report_export';
    const today = getTodayString();
    const from = q.from || `${today.slice(0, 7)}-01`;
    const to = q.to || today;
    if (!isDate(from) || !isDate(to) || from > to) {
      return reply.status(400).send({ error: 'from and to must be dates (YYYY-MM-DD), with from on or before to' });
    }
    if (daysInRange(from, to) > MAX_REPORT_DAYS) {
      return reply.status(400).send({ error: `Pick a range of at most ${MAX_REPORT_DAYS} days` });
    }
    const userIds = q.userIds ? [...new Set(q.userIds.split(',').filter(Boolean))] : null;
    if (userIds && userIds.length > MAX_REPORT_USER_IDS) {
      return reply.status(400).send({ error: `Pick at most ${MAX_REPORT_USER_IDS} employees, or all of them` });
    }

    const access = await getWorkspaceAccess(callerId, workspaceId);
    if (!access.can('viewTeamAvailability')) {
      audit(request, { action: auditAction, outcome: 'failure', actorId: callerId, workspaceId, metadata: { from, to, reason: 'no_access' } });
      return reply.status(403).send({ error: 'You do not have access to team attendance' });
    }

    await performAutoCheckoutBackfill(fastify);

    // Guests are not employees; ids from other workspaces simply match nothing.
    const memberWhere = { workspaceId, role: { not: 'GUEST' as const }, ...(userIds && { userId: { in: userIds } }) };
    // Employees [skip, skip + take) by name, with their sheet rows. Records are fetched only for those employees.
    const sheetPage = async (skip: number, take: number) => {
      const members = await prisma.workspaceMember.findMany({
        where: memberWhere,
        select: { userId: true, user: { select: { displayName: true, email: true } } },
        orderBy: [{ user: { displayName: 'asc' } }, { userId: 'asc' }],
        skip,
        take,
      });
      if (members.length === 0) return { employees: 0, rows: [] as (string | number)[][] };
      const records = await prisma.userAvailability.findMany({
        where: { userId: { in: members.map((m) => m.userId) }, date: { gte: from, lte: to } },
        select: {
          userId: true, date: true, availableTime: true, offTime: true, totalWorkingMinutes: true, isAutoCheckedOut: true,
          breaks: { select: { breakDurationMinutes: true } },
        },
        orderBy: [{ date: 'asc' }, { availableTime: 'asc' }],
      });
      const sheetMembers = members.map((m) => ({ userId: m.userId, name: m.user.displayName, email: m.user.email }));
      return { employees: members.length, rows: buildAttendanceRows(from, to, today, sheetMembers, records) };
    };

    const totalEmployees = await prisma.workspaceMember.count({ where: memberWhere });
    audit(request, { action: auditAction, actorId: callerId, workspaceId, metadata: { from, to, employees: totalEmployees, filtered: !!userIds } });

    if (asJson) {
      const pageSize = Math.min(100, Math.max(1, parseInt(q.pageSize ?? '', 10) || 25));
      const page = Math.max(1, parseInt(q.page ?? '', 10) || 1);
      const { rows } = await sheetPage((page - 1) * pageSize, pageSize);
      return reply.send({ from, to, header: ATTENDANCE_HEADER, rows, page, pageSize, totalEmployees });
    }

    const workspace = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { slug: true } });
    async function* csv() {
      yield CSV_START;
      for (let skip = 0; ; skip += CSV_BATCH_EMPLOYEES) {
        const { employees, rows } = await sheetPage(skip, CSV_BATCH_EMPLOYEES);
        if (rows.length) yield rows.map(csvLine).join('');
        if (employees < CSV_BATCH_EMPLOYEES) return;
      }
    }
    return reply
      .header('Content-Type', 'text/csv; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="attendance-${workspace?.slug ?? 'workspace'}-${from}_to_${to}.csv"`)
      .send(Readable.from(csv()));
  });

  // 7. Get History Calendar for a specific user (by Month / Year)
  fastify.get('/history/:userId', { preHandler: [fastify.authenticate] }, async (request, reply) => {
    const { userId } = request.params as { userId: string };
    const { year, month } = request.query as { year?: string; month?: string };

    const callerId = (request.user as { id: string }).id;
    if (!(await canViewUserAvailability(callerId, userId))) {
      return reply.status(403).send({ error: 'You can only view your own availability' });
    }

    const currentYear = year ? parseInt(year, 10) : new Date().getFullYear();
    const currentMonth = month ? parseInt(month, 10) : new Date().getMonth() + 1;

    const monthStr = currentMonth.toString().padStart(2, '0');
    const prefix = `${currentYear}-${monthStr}`;

    const records = await prisma.userAvailability.findMany({
      where: {
        userId,
        date: {
          startsWith: prefix,
        },
      },
      include: {
        breaks: {
          orderBy: { breakStartTime: 'asc' },
        },
      },
      orderBy: { date: 'asc' },
    });

    // Normalize and compute totalWorkingMinutes if stored as 0 but valid start & end timestamps exist
    const processedRecords = records.map((rec) => {
      let netMins = rec.totalWorkingMinutes;
      const breaks = rec.breaks || [];
      const breakMins = breaks.reduce((acc, b) => acc + (b.breakDurationMinutes || 0), 0);

      if ((!netMins || netMins === 0) && rec.availableTime && rec.offTime) {
        const startMs = new Date(rec.availableTime).getTime();
        const endMs = new Date(rec.offTime).getTime();
        const grossSpanMins = Math.max(0, Math.round((endMs - startMs) / 60000));
        netMins = Math.max(0, grossSpanMins - breakMins);
      }

      return {
        ...rec,
        totalWorkingMinutes: netMins,
      };
    });

    return reply.send({
      year: currentYear,
      month: currentMonth,
      records: processedRecords,
    });
  });

  // 8. Get specific single availability detail
  fastify.get('/detail/:id', { preHandler: [fastify.authenticate] }, async (request, reply) => {
    const { id } = request.params as { id: string };

    const record = await prisma.userAvailability.findUnique({
      where: { id },
      include: {
        breaks: {
          orderBy: { breakStartTime: 'asc' },
        },
        user: {
          select: {
            id: true,
            displayName: true,
            username: true,
            email: true,
            role: true,
            avatarUrl: true,
          },
        },
      },
    });

    if (!record) {
      return reply.status(404).send({ error: 'Availability record not found' });
    }

    const callerId = (request.user as { id: string }).id;
    if (!(await canViewUserAvailability(callerId, record.userId))) {
      return reply.status(403).send({ error: 'You can only view your own availability' });
    }

    return reply.send({ record });
  });
};


