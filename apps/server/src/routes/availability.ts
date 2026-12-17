import { FastifyInstance, FastifyPluginAsync } from 'fastify';
import { Prisma, prisma } from '@orbit/db';
import { z } from 'zod';
import { SOCKET_EVENTS } from '@orbit/types';
import { availabilityViewersRoom, canViewUserAvailability, getWorkspaceAccess } from '../services/permissions.js';
import { audit } from '../services/audit.js';

// Helper: Get today's local date YYYY-MM-DD in PKT (UTC+5)
export function getTodayString(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Karachi' }).format(new Date());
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

// Auto check-out time for a session that started on `date`: 04:00 AM PKT of the following morning (23:00 UTC that day).
const autoCheckoutTime = (date: string) => new Date(`${date}T23:00:00.000Z`);

const minutesBetween = (from: Date, to: Date) => Math.max(0, Math.round((to.getTime() - from.getTime()) / 60000));

type Tx = Prisma.TransactionClient;

/**
 * Runs `fn` while holding a per-user lock, so two requests from the same person (a double click, two tabs, two
 * devices) run one after the other instead of both reading the same state and both writing.
 */
async function withUserLock<T>(userId: string, fn: (tx: Tx) => Promise<T>): Promise<T> {
  return prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`availability:${userId}`}))`;
      return fn(tx);
    },
    { timeout: 10_000 },
  );
}

/**
 * The person's running session, whatever day it started on. A shift that began in the evening is still theirs after
 * midnight, so "today's record" is the wrong thing to look up for check-out, breaks or status.
 */
const findOpenSession = (tx: Tx | typeof prisma, userId: string) =>
  tx.userAvailability.findFirst({
    where: { userId, isAvailable: true, offTime: null },
    include: { breaks: { orderBy: { createdAt: 'asc' } } },
    orderBy: { createdAt: 'desc' },
  });

/** Closes every break of a session that is still open, at `at`. Returns the minutes of those breaks. */
async function closeOpenBreaks(tx: Tx, breaks: { id: string; breakStartTime: Date; availableAfterBreak: Date | null }[], at: Date) {
  let minutes = 0;
  for (const b of breaks) {
    if (b.availableAfterBreak) continue;
    const dur = minutesBetween(new Date(b.breakStartTime), at);
    await tx.availabilityBreak.update({ where: { id: b.id }, data: { availableAfterBreak: at, breakDurationMinutes: dur } });
    minutes += dur;
  }
  return minutes;
}

const breakStartSchema = z.object({
  reason: z.string().trim().max(100, 'Break reason must be 100 characters or fewer').optional(),
});

// Scheduled / on-demand Auto Checkout for any employee who forgot to check out (equivalent to 4:00 AM PKT Firebase Cloud Function)
export async function performAutoCheckoutBackfill(fastify?: FastifyInstance) {
  try {
    const today = getTodayString();
    const now = new Date();
    const candidates = await prisma.userAvailability.findMany({
      where: {
        isAvailable: true,
        offTime: null,
        date: { lt: today },
      },
      select: { id: true, userId: true, date: true },
    });
    // A shift that crossed midnight may keep running until 04:00 AM PKT; only close what is past that.
    const dangling = candidates.filter((c) => autoCheckoutTime(c.date).getTime() <= now.getTime());
    if (dangling.length === 0) return;

    for (const cand of dangling) {
      const updated = await withUserLock(cand.userId, async (tx) => {
        // Re-read under the lock: the person may have checked out in the meantime.
        const rec = await tx.userAvailability.findUnique({ where: { id: cand.id }, include: { breaks: true } });
        if (!rec || !rec.isAvailable || rec.offTime) return null;

        const autoOff = autoCheckoutTime(rec.date);
        // A break still open at auto check-out ends there, so that time is break time, not work time.
        await closeOpenBreaks(tx, rec.breaks, autoOff);
        const refreshed = await tx.availabilityBreak.findMany({ where: { availabilityId: rec.id } });
        const totalBreaks = refreshed.reduce((acc, b) => acc + (b.breakDurationMinutes || 0), 0);
        const netMins = Math.max(0, minutesBetween(new Date(rec.availableTime), autoOff) - totalBreaks);

        return tx.userAvailability.update({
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
      });
      if (updated) await broadcastAvailability(fastify, cand.userId, updated);
    }
  } catch (err) {
    console.error('Error running performAutoCheckoutBackfill:', err);
  }
}

// NOTE: check-in state lives in UserAvailability and is broadcast via AVAILABILITY_UPDATE.
// User.status / USER_STATUS_CHANGE is owned by the socket layer and means "connected to Orbit",
// so these routes must never write it.
export const availabilityRoutes: FastifyPluginAsync = async (fastify: FastifyInstance) => {
  // Auto check-out also runs on a timer, so forgotten sessions close at 04:00 AM PKT even when nobody opens a report.
  const sweep = setInterval(() => void performAutoCheckoutBackfill(fastify), 10 * 60_000);
  sweep.unref();
  fastify.addHook('onClose', async () => clearInterval(sweep));

  // 1. Get Current Availability Status for authenticated user
  fastify.get('/current', { preHandler: [fastify.authenticate] }, async (request, reply) => {
    const userPayload = request.user as { id: string };
    const today = getTodayString();

    // A shift still running from before midnight wins over "today's" (possibly empty) record.
    const record =
      (await findOpenSession(prisma, userPayload.id)) ??
      (await prisma.userAvailability.findFirst({
        where: { userId: userPayload.id, date: today },
        include: { breaks: { orderBy: { createdAt: 'asc' } } },
        orderBy: { createdAt: 'desc' },
      }));

    return reply.send({
      availability: record || null,
      serverTime: new Date().toISOString(),
    });
  });

  // 2. Check-In / Start Working (Available). Safe to repeat: checking in while already working changes nothing.
  fastify.post('/checkin', { preHandler: [fastify.authenticate] }, async (request, reply) => {
    const userPayload = request.user as { id: string; username: string };
    const today = getTodayString();
    const now = new Date();

    const record = await withUserLock(userPayload.id, async (tx) => {
      // Already working (including a shift that started before midnight): just make sure no break is left open.
      const open = await findOpenSession(tx, userPayload.id);
      if (open) {
        if (!open.isOnBreak && open.breaks.every((b) => b.availableAfterBreak)) return open;
        await closeOpenBreaks(tx, open.breaks, now);
        return tx.userAvailability.update({
          where: { id: open.id },
          data: { isOnBreak: false },
          include: { breaks: { orderBy: { createdAt: 'asc' } } },
        });
      }

      const todays = await tx.userAvailability.findFirst({
        where: { userId: userPayload.id, date: today },
        orderBy: { createdAt: 'desc' },
      });

      if (!todays) {
        // First check-in today: create new record
        return tx.userAvailability.create({
          data: {
            userId: userPayload.id,
            date: today,
            availableTime: now,
            isAvailable: true,
            isOnBreak: false,
            isAutoCheckedOut: false,
          },
          include: { breaks: { orderBy: { createdAt: 'asc' } } },
        });
      }

      // Checking in after having checked out earlier today: convert the gap into an auto-break
      if (todays.offTime) {
        await tx.availabilityBreak.create({
          data: {
            availabilityId: todays.id,
            breakReason: 'Off Time Update',
            breakStartTime: todays.offTime,
            availableAfterBreak: now,
            breakDurationMinutes: minutesBetween(new Date(todays.offTime), now),
          },
        });
      }
      return tx.userAvailability.update({
        where: { id: todays.id },
        data: { offTime: null, isAvailable: true, isOnBreak: false, isAutoCheckedOut: false },
        include: { breaks: { orderBy: { createdAt: 'asc' } } },
      });
    });

    await broadcastAvailability(fastify, userPayload.id, record);

    return reply.send({ success: true, availability: record, serverTime: now.toISOString() });
  });

  // 3. Take a Break
  fastify.post('/break/start', { preHandler: [fastify.authenticate] }, async (request, reply) => {
    const userPayload = request.user as { id: string };
    const parsed = breakStartSchema.safeParse(request.body ?? {});
    if (!parsed.success) {
      return reply.status(400).send({ error: parsed.error.errors[0].message });
    }
    const breakReason = parsed.data.reason || 'Short Break';
    const now = new Date();

    const result = await withUserLock(userPayload.id, async (tx) => {
      const record = await findOpenSession(tx, userPayload.id);
      if (!record) return { error: 'Cannot take a break without checking in first.' } as const;
      if (record.isOnBreak) return { error: 'Already on break.' } as const;

      await tx.availabilityBreak.create({
        data: { availabilityId: record.id, breakReason, breakStartTime: now },
      });
      const updated = await tx.userAvailability.update({
        where: { id: record.id },
        data: { isOnBreak: true },
        include: { breaks: true },
      });
      return { updated } as const;
    });

    if ('error' in result) return reply.status(400).send({ error: result.error });

    await broadcastAvailability(fastify, userPayload.id, result.updated);

    return reply.send({ success: true, availability: result.updated, serverTime: now.toISOString() });
  });

  // 4. Available After Break (Resume Working)
  fastify.post('/break/resume', { preHandler: [fastify.authenticate] }, async (request, reply) => {
    const userPayload = request.user as { id: string };
    const now = new Date();

    const result = await withUserLock(userPayload.id, async (tx) => {
      const record = await findOpenSession(tx, userPayload.id);
      const openBreaks = record?.breaks.filter((b) => !b.availableAfterBreak) ?? [];
      if (!record || !record.isOnBreak || openBreaks.length === 0) {
        return { error: 'No open break found to resume from.' } as const;
      }
      await closeOpenBreaks(tx, openBreaks, now);
      const updated = await tx.userAvailability.update({
        where: { id: record.id },
        data: { isOnBreak: false },
        include: { breaks: true },
      });
      return { updated } as const;
    });

    if ('error' in result) return reply.status(400).send({ error: result.error });

    await broadcastAvailability(fastify, userPayload.id, result.updated);

    return reply.send({ success: true, availability: result.updated, serverTime: now.toISOString() });
  });

  // 5. Checkout (End of Shift)
  fastify.post('/checkout', { preHandler: [fastify.authenticate] }, async (request, reply) => {
    const userPayload = request.user as { id: string };
    const now = new Date();

    const result = await withUserLock(userPayload.id, async (tx) => {
      const record = await findOpenSession(tx, userPayload.id);
      if (!record) return { error: 'No active session found to checkout.' } as const;

      // Auto-close any pending break if open
      await closeOpenBreaks(tx, record.breaks, now);
      const breaks = await tx.availabilityBreak.findMany({ where: { availabilityId: record.id } });
      const totalBreakMinutes = breaks.reduce((acc, b) => acc + (b.breakDurationMinutes || 0), 0);

      // Net working minutes calculation: (Now - AvailableTime) - Sum(Breaks)
      const netWorkingMinutes = Math.max(0, minutesBetween(new Date(record.availableTime), now) - totalBreakMinutes);

      const updated = await tx.userAvailability.update({
        where: { id: record.id },
        data: { offTime: now, isAvailable: false, isOnBreak: false, totalWorkingMinutes: netWorkingMinutes },
        include: { breaks: true },
      });
      return { updated } as const;
    });

    if ('error' in result) return reply.status(400).send({ error: result.error });

    await broadcastAvailability(fastify, userPayload.id, result.updated);

    return reply.send({ success: true, availability: result.updated, serverTime: now.toISOString() });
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
            jobTitle: true,
          },
        },
      },
    });

    const userIds = members.map((m) => m.userId);

    // 1. Run auto checkout backfill for any dangling unclosed sessions from previous days
    await performAutoCheckoutBackfill(fastify);

    // Today's records plus any shift still running from before midnight (open until its 04:00 AM PKT auto check-out),
    // so someone working past midnight still shows as working.
    const todayAvailabilities = await prisma.userAvailability.findMany({
      where: {
        userId: { in: userIds },
        OR: [{ date: today }, { isAvailable: true, offTime: null }],
      },
      include: {
        breaks: {
          orderBy: { createdAt: 'desc' },
        },
      },
      orderBy: { createdAt: 'desc' },
    });

    const availabilityMap = new Map<string, (typeof todayAvailabilities)[number]>();
    // A running shift wins over a same-day record; otherwise the newest record of today (list is newest first).
    const isRunning = (r: (typeof todayAvailabilities)[number]) => r.isAvailable && !r.offTime;
    for (const rec of todayAvailabilities) {
      const have = availabilityMap.get(rec.userId);
      if (!have || (isRunning(rec) && !isRunning(have))) availabilityMap.set(rec.userId, rec);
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

  // 7. Get History Calendar for a specific user (by Month / Year)
  fastify.get('/history/:userId', { preHandler: [fastify.authenticate] }, async (request, reply) => {
    const { userId } = request.params as { userId: string };
    const { year, month } = request.query as { year?: string; month?: string };

    const callerId = (request.user as { id: string }).id;
    if (!(await canViewUserAvailability(callerId, userId))) {
      return reply.status(403).send({ error: 'You can only view your own availability' });
    }

    // Default to the current month in Pakistan time (the day key the records are stored under).
    const todayKey = getTodayString();
    const currentYear = year !== undefined ? Number(year) : Number(todayKey.slice(0, 4));
    const currentMonth = month !== undefined ? Number(month) : Number(todayKey.slice(5, 7));
    if (
      !Number.isInteger(currentYear) || currentYear < 2000 || currentYear > 2100 ||
      !Number.isInteger(currentMonth) || currentMonth < 1 || currentMonth > 12
    ) {
      return reply.status(400).send({ error: 'year must be 2000-2100 and month must be 1-12' });
    }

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


