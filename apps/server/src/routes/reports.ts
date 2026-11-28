import { FastifyInstance, FastifyPluginAsync } from 'fastify';
import { Readable } from 'stream';
import { prisma, Prisma } from '@orbit/db';
import type { WorkspacePermission } from '@orbit/types';
import { audit } from '../services/audit.js';
import { getWorkspaceAccess, WorkspaceAccess } from '../services/permissions.js';
import {
  addDays, ATTENDANCE_HEADER, ATTENDANCE_SUMMARY_HEADER, AUDIT_HEADER, BREAKS_HEADER, buildAttendanceRows,
  buildAttendanceSummaryRows, buildAuditRows, buildBreakRows, buildProjectRows, csvLine, csvStart, daysInRange,
  Employee, isDate, MAX_REPORT_DAYS, pktDayStart, PROJECTS_HEADER, Row,
} from '../services/reportSheets.js';
import { getTodayString, performAutoCheckoutBackfill } from './availability.js';

/** Most people (or projects) a report can be narrowed to: ids travel in the URL (~37 chars each), and proxies cap it near 8 KB. */
const MAX_REPORT_IDS = 100;
/** CSV exports fetch this many pages' worth of units per database round trip. */
const EXPORT_PAGES_PER_BATCH = 4;
/** Audit events per database round trip while exporting. */
const AUDIT_EXPORT_BATCH = 1000;

interface Ctx {
  workspaceId: string;
  from: string; // YYYY-MM-DD, PKT
  to: string;
  today: string;
  userIds: string[] | null; // null = everyone
  projectIds: string[] | null; // null = every project
  start: Date; // `from` 00:00 PKT
  end: Date; // the day after `to`, 00:00 PKT (exclusive)
}

/** Reports are grouped by the part of the product they cover, in this order. */
export const REPORT_MODULES = [
  { key: 'attendance', title: 'Attendance' },
  { key: 'projects', title: 'Projects' },
  { key: 'security', title: 'Security' },
] as const;

interface Report {
  key: string;
  module: (typeof REPORT_MODULES)[number]['key'];
  title: string;
  description: string;
  /** Team-wide access needs this permission (SUPER_ADMIN has all). */
  access: WorkspacePermission;
  /** Members without `access` may still run it for themselves. */
  selfService?: boolean;
  /** What the people filter narrows (shown in the app). */
  peopleFilter: 'employees' | 'assignees' | 'actors';
  /**
   * People to offer in the people filter, from the report's own data and current filters (e.g. assignees of the chosen
   * projects). Without it, the app offers every workspace member.
   */
  people?(c: Ctx): Promise<{ id: string; name: string }[]>;
  /** A second filter on something other than people, e.g. projects; its choices come from `/options`. */
  itemFilter?: { noun: 'projects'; options(workspaceId: string): Promise<{ id: string; name: string }[]> };
  /** What a page counts, e.g. 25 employees per page. */
  unit: 'employees' | 'projects' | 'events';
  pageSize: number;
  header: string[];
  usesCheckIns?: boolean;
  count(c: Ctx): Promise<number>;
  page(c: Ctx, skip: number, take: number): Promise<Row[]>;
  /** CSV export; by default the report's pages in batches. */
  stream?(c: Ctx): AsyncGenerator<Row[]>;
}

// ---------- shared queries ----------

const employeeWhere = (c: Ctx): Prisma.WorkspaceMemberWhereInput => ({
  workspaceId: c.workspaceId,
  role: { not: 'GUEST' }, // guests are not employees
  ...(c.userIds && { userId: { in: c.userIds } }),
});
const countEmployees = (c: Ctx) => prisma.workspaceMember.count({ where: employeeWhere(c) });
async function employeesPage(c: Ctx, skip: number, take: number): Promise<Employee[]> {
  const members = await prisma.workspaceMember.findMany({
    where: employeeWhere(c),
    select: { userId: true, user: { select: { displayName: true, email: true } } },
    orderBy: [{ user: { displayName: 'asc' } }, { userId: 'asc' }],
    skip,
    take,
  });
  return members.map((m) => ({ userId: m.userId, name: m.user.displayName, email: m.user.email }));
}
const checkIns = (c: Ctx, userIds: string[]) =>
  prisma.userAvailability.findMany({
    where: { userId: { in: userIds }, date: { gte: c.from, lte: c.to } }, // uses @@index([userId, date])
    select: {
      userId: true, date: true, availableTime: true, offTime: true, totalWorkingMinutes: true, isAutoCheckedOut: true,
      breaks: { select: { breakDurationMinutes: true } },
    },
    orderBy: [{ date: 'asc' }, { availableTime: 'asc' }],
  });
const userNames = async (ids: (string | null)[]) => {
  const unique = [...new Set(ids.filter((id): id is string => !!id))];
  if (!unique.length) return new Map<string, string>();
  const users = await prisma.user.findMany({ where: { id: { in: unique } }, select: { id: true, displayName: true } });
  return new Map(users.map((u) => [u.id, u.displayName]));
};

// ---------- the reports ----------

const ticketWhere = (c: Ctx): Prisma.TicketWhereInput => ({
  createdAt: { gte: c.start, lt: c.end },
  ...(c.userIds && { assigneeId: { in: c.userIds } }),
});
const projectWhere = (c: Ctx): Prisma.ProjectWhereInput => ({
  workspaceId: c.workspaceId,
  ...(c.projectIds && { id: { in: c.projectIds } }),
  tickets: { some: ticketWhere(c) },
});
const auditWhere = (c: Ctx): Prisma.AuditLogWhereInput => ({
  workspaceId: c.workspaceId, // uses @@index([workspaceId, createdAt])
  createdAt: { gte: c.start, lt: c.end },
  ...(c.userIds && { actorId: { in: c.userIds } }),
});
const auditSelect = {
  id: true, createdAt: true, actorId: true, actorLabel: true, action: true, outcome: true,
  targetType: true, targetId: true, ip: true, metadata: true,
} as const;

export const REPORTS: Report[] = [
  {
    key: 'attendance',
    module: 'attendance',
    title: 'Attendance sheet',
    description: 'Every check-in, day by day: check-in and check-out times, breaks, hours worked, and absences.',
    access: 'viewTeamAvailability',
    selfService: true,
    peopleFilter: 'employees',
    unit: 'employees',
    pageSize: 25,
    header: ATTENDANCE_HEADER,
    usesCheckIns: true,
    count: countEmployees,
    async page(c, skip, take) {
      const emps = await employeesPage(c, skip, take);
      if (!emps.length) return [];
      return buildAttendanceRows(c.from, c.to, c.today, emps, await checkIns(c, emps.map((e) => e.userId)));
    },
  },
  {
    key: 'attendance-summary',
    module: 'attendance',
    title: 'Attendance summary',
    description: 'One line per employee: days present and absent, attendance rate, average check-in and check-out, hours worked.',
    access: 'viewTeamAvailability',
    selfService: true,
    peopleFilter: 'employees',
    unit: 'employees',
    pageSize: 50,
    header: ATTENDANCE_SUMMARY_HEADER,
    usesCheckIns: true,
    count: countEmployees,
    async page(c, skip, take) {
      const emps = await employeesPage(c, skip, take);
      if (!emps.length) return [];
      return buildAttendanceSummaryRows(c.from, c.to, c.today, emps, await checkIns(c, emps.map((e) => e.userId)));
    },
  },
  {
    key: 'breaks',
    module: 'attendance',
    title: 'Breaks',
    description: 'How many breaks each employee took and for how long, split by reason.',
    access: 'viewTeamAvailability',
    selfService: true,
    peopleFilter: 'employees',
    unit: 'employees',
    pageSize: 25,
    header: BREAKS_HEADER,
    usesCheckIns: true,
    count: countEmployees,
    async page(c, skip, take) {
      const emps = await employeesPage(c, skip, take);
      if (!emps.length) return [];
      // Totals are computed in the database, so the size of the break history doesn't matter.
      const groups = await prisma.$queryRaw<{ userId: string; reason: string; count: number; totalMinutes: number; longestMinutes: number }[]>`
        SELECT a."userId", b."breakReason" AS reason, COUNT(*)::int AS count,
               COALESCE(SUM(b."breakDurationMinutes"), 0)::int AS "totalMinutes",
               COALESCE(MAX(b."breakDurationMinutes"), 0)::int AS "longestMinutes"
        FROM "AvailabilityBreak" b
        JOIN "UserAvailability" a ON a.id = b."availabilityId"
        WHERE a."userId" IN (${Prisma.join(emps.map((e) => e.userId))}) AND a.date >= ${c.from} AND a.date <= ${c.to}
        GROUP BY a."userId", b."breakReason"`;
      return buildBreakRows(emps, groups);
    },
  },
  {
    key: 'projects',
    module: 'projects',
    title: 'Projects & tickets',
    description:
      'Tickets created in the period, per project and assignee, and where they stand now: open, done, overdue, priority, bugs, story points.',
    access: 'manageAllProjects',
    peopleFilter: 'assignees',
    // ponytail: every project's id and name in one list (searched in the browser); page it with a search query if
    // workspaces grow to many thousands of projects.
    // Assignees of tickets created in the range, in the chosen projects (counted in the database, one row per person).
    async people(c) {
      const groups = await prisma.ticket.groupBy({
        by: ['assigneeId'],
        where: { ...ticketWhere({ ...c, userIds: null }), project: { workspaceId: c.workspaceId, ...(c.projectIds && { id: { in: c.projectIds } }) }, assigneeId: { not: null } },
      });
      const names = await userNames(groups.map((g) => g.assigneeId));
      return [...names].map(([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
    },
    itemFilter: {
      noun: 'projects',
      options: (workspaceId) =>
        prisma.project.findMany({ where: { workspaceId }, select: { id: true, name: true }, orderBy: [{ name: 'asc' }, { id: 'asc' }] }),
    },
    unit: 'projects',
    pageSize: 20,
    header: PROJECTS_HEADER,
    count: (c) => prisma.project.count({ where: projectWhere(c) }),
    async page(c, skip, take) {
      const projects = await prisma.project.findMany({
        where: projectWhere(c),
        select: { id: true, name: true, columns: { select: { id: true, name: true, orderIndex: true } } },
        orderBy: [{ name: 'asc' }, { id: 'asc' }],
        skip,
        take,
      });
      if (!projects.length) return [];
      const where = { ...ticketWhere(c), projectId: { in: projects.map((p) => p.id) } };
      // Counted in the database: one row per project × assignee × column × priority × type, not per ticket.
      const [groups, overdue] = await Promise.all([
        prisma.ticket.groupBy({
          by: ['projectId', 'assigneeId', 'columnId', 'priority', 'type'],
          where,
          _count: { _all: true },
          _sum: { storyPoints: true },
        }),
        prisma.ticket.groupBy({
          by: ['projectId', 'assigneeId', 'columnId', 'priority', 'type'],
          where: { ...where, dueDate: { lt: pktDayStart(c.today) } },
          _count: { _all: true },
        }),
      ]);
      const key = (g: { projectId: string; assigneeId: string | null; columnId: string; priority: string; type: string }) =>
        `${g.projectId}|${g.assigneeId}|${g.columnId}|${g.priority}|${g.type}`;
      const overdueBy = new Map(overdue.map((g) => [key(g), g._count._all]));
      const rows = groups.map((g) => ({
        projectId: g.projectId, assigneeId: g.assigneeId, columnId: g.columnId, priority: g.priority, type: g.type,
        count: g._count._all, storyPoints: g._sum.storyPoints ?? 0, overdue: overdueBy.get(key(g)) ?? 0,
      }));
      return buildProjectRows(projects, rows, await userNames(rows.map((r) => r.assigneeId)));
    },
  },
  {
    key: 'audit',
    module: 'security',
    title: 'Audit log',
    description: 'Security-relevant events in this workspace: role changes, members added or removed, deletions, report exports.',
    access: 'manageMembers',
    peopleFilter: 'actors',
    unit: 'events',
    pageSize: 50,
    header: AUDIT_HEADER,
    count: (c) => prisma.auditLog.count({ where: auditWhere(c) }),
    async page(c, skip, take) {
      const entries = await prisma.auditLog.findMany({
        where: auditWhere(c),
        select: auditSelect,
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        skip,
        take,
      });
      return buildAuditRows(entries, await userNames(entries.map((e) => e.actorId)));
    },
    // Keyset paging for the export: an offset would rescan every earlier event on each batch of a long log.
    async *stream(c) {
      let cursor: { createdAt: Date; id: string } | null = null;
      for (;;) {
        const entries: Prisma.AuditLogGetPayload<{ select: typeof auditSelect }>[] = await prisma.auditLog.findMany({
          where: {
            ...auditWhere(c),
            ...(cursor && {
              OR: [{ createdAt: { lt: cursor.createdAt } }, { createdAt: cursor.createdAt, id: { lt: cursor.id } }],
            }),
          },
          select: auditSelect,
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: AUDIT_EXPORT_BATCH,
        });
        if (entries.length) yield buildAuditRows(entries, await userNames(entries.map((e) => e.actorId)));
        if (entries.length < AUDIT_EXPORT_BATCH) return;
        const last = entries[entries.length - 1];
        cursor = { createdAt: last.createdAt, id: last.id };
      }
    },
  },
];

/** 'team' = everyone in the workspace, 'self' = only the caller's own records, null = no access. */
export function reportScope(report: Report, access: WorkspaceAccess): 'team' | 'self' | null {
  if (access.can(report.access)) return 'team';
  if (report.selfService && access.isMember && access.role !== 'GUEST') return 'self';
  return null;
}

async function* pagedRows(report: Report, c: Ctx, total: number) {
  const batch = report.pageSize * EXPORT_PAGES_PER_BATCH;
  for (let skip = 0; skip < total; skip += batch) yield await report.page(c, skip, batch);
}

type FilterQuery = { from?: string; to?: string; userIds?: string; projectIds?: string };

/** The date range (default: this month so far) and id filters of a report request, validated. */
function parseFilters(report: Report, workspaceId: string, q: FilterQuery): Ctx | { error: string } {
  const today = getTodayString();
  const from = q.from || `${today.slice(0, 7)}-01`;
  const to = q.to || today;
  if (!isDate(from) || !isDate(to) || from > to) {
    return { error: 'from and to must be dates (YYYY-MM-DD), with from on or before to' };
  }
  if (daysInRange(from, to) > MAX_REPORT_DAYS) return { error: `Pick a range of at most ${MAX_REPORT_DAYS} days` };
  const ids = (v?: string) => (v ? [...new Set(v.split(',').filter(Boolean))] : null);
  const userIds = ids(q.userIds);
  // Only reports with a project filter take one; ids from another workspace simply match nothing.
  const projectIds = report.itemFilter?.noun === 'projects' ? ids(q.projectIds) : null;
  if ((userIds?.length ?? 0) > MAX_REPORT_IDS || (projectIds?.length ?? 0) > MAX_REPORT_IDS) {
    return { error: `Pick at most ${MAX_REPORT_IDS} at a time, or all of them` };
  }
  return { workspaceId, from, to, today, userIds, projectIds, start: pktDayStart(from), end: pktDayStart(addDays(to, 1)) };
}

export const reportRoutes: FastifyPluginAsync = async (fastify: FastifyInstance) => {
  // The reports this caller can open in this workspace, grouped by module (modules with none are left out).
  fastify.get('/:workspaceId', { preHandler: [fastify.authenticate] }, async (request, reply) => {
    const { workspaceId } = request.params as { workspaceId: string };
    const access = await getWorkspaceAccess((request.user as { id: string }).id, workspaceId);
    if (!access.isMember && access.systemRole !== 'SUPER_ADMIN') {
      return reply.status(403).send({ error: 'You are not a member of this workspace' });
    }
    const reports = REPORTS.flatMap((r) => {
      const scope = reportScope(r, access);
      return scope
        ? [{
            key: r.key, module: r.module, title: r.title, description: r.description, unit: r.unit,
            peopleFilter: r.peopleFilter, peopleFromReport: !!r.people, itemFilter: r.itemFilter ? r.itemFilter.noun : null, scope,
          }]
        : [];
    });
    return REPORT_MODULES.flatMap((m) => {
      const inModule = reports.filter((r) => r.module === m.key);
      return inModule.length ? [{ ...m, reports: inModule }] : [];
    });
  });

  // Choices for a report's item filter (e.g. the projects to pick from), for people who can run it team-wide.
  fastify.get('/:workspaceId/:reportKey/options', { preHandler: [fastify.authenticate] }, async (request, reply) => {
    const { workspaceId, reportKey } = request.params as { workspaceId: string; reportKey: string };
    const report = REPORTS.find((r) => r.key === reportKey);
    if (!report?.itemFilter) return reply.status(404).send({ error: 'This report has no filter options' });
    const access = await getWorkspaceAccess((request.user as { id: string }).id, workspaceId);
    if (reportScope(report, access) !== 'team') return reply.status(403).send({ error: 'You do not have access to this report' });
    return report.itemFilter.options(workspaceId);
  });

  // People to offer in a report's people filter, for the current dates and item filter (e.g. the chosen projects'
  // assignees). Reports without their own list use the workspace members the app already has.
  fastify.get('/:workspaceId/:reportKey/people', { preHandler: [fastify.authenticate] }, async (request, reply) => {
    const { workspaceId, reportKey } = request.params as { workspaceId: string; reportKey: string };
    const report = REPORTS.find((r) => r.key === reportKey);
    if (!report?.people) return reply.status(404).send({ error: 'This report has no people list' });
    const access = await getWorkspaceAccess((request.user as { id: string }).id, workspaceId);
    if (reportScope(report, access) !== 'team') return reply.status(403).send({ error: 'You do not have access to this report' });
    const parsed = parseFilters(report, workspaceId, request.query as FilterQuery);
    if ('error' in parsed) return reply.status(400).send({ error: parsed.error });
    return report.people(parsed);
  });

  // One report for a date range (default: this month so far), optionally narrowed to some people (and projects).
  // `?format=json&page=N` returns one page for the app; otherwise the whole report streams as CSV in batches,
  // so a large workspace over a long range never sits in memory.
  fastify.get('/:workspaceId/:reportKey', { preHandler: [fastify.authenticate] }, async (request, reply) => {
    const { workspaceId, reportKey } = request.params as { workspaceId: string; reportKey: string };
    const q = request.query as FilterQuery & { format?: string; page?: string };
    const callerId = (request.user as { id: string }).id;
    const report = REPORTS.find((r) => r.key === reportKey);
    if (!report) return reply.status(404).send({ error: 'Report not found' });

    const asJson = q.format === 'json';
    const page = Math.max(1, parseInt(q.page ?? '', 10) || 1);
    const parsed = parseFilters(report, workspaceId, q);
    if ('error' in parsed) return reply.status(400).send({ error: parsed.error });
    const { from, to } = parsed;

    const access = await getWorkspaceAccess(callerId, workspaceId);
    const scope = reportScope(report, access);
    const auditBase = { actorId: callerId, workspaceId, targetType: 'report', targetId: report.key };
    const action = asJson ? 'report.view' : 'report.export';
    if (!scope) {
      audit(request, { ...auditBase, action, outcome: 'failure', metadata: { from, to, reason: 'no_access' } });
      return reply.status(403).send({ error: 'You do not have access to this report' });
    }
    const c: Ctx = { ...parsed, userIds: scope === 'self' ? [callerId] : parsed.userIds };

    if (report.usesCheckIns) await performAutoCheckoutBackfill(fastify);
    const total = await report.count(c);
    // Paging through a report is one view: log the first page and every export.
    if (!asJson || page === 1) {
      audit(request, { ...auditBase, action, metadata: { from, to, total, scope, filtered: !!(q.userIds || c.projectIds) } });
    }

    if (asJson) {
      const rows = await report.page(c, (page - 1) * report.pageSize, report.pageSize);
      return reply.send({
        report: report.key, from, to, scope, header: report.header, rows,
        page, pageSize: report.pageSize, total, unit: report.unit,
      });
    }

    const workspace = await prisma.workspace.findUnique({ where: { id: workspaceId }, select: { slug: true } });
    async function* csv() {
      yield csvStart(report!.header);
      for await (const rows of report!.stream ? report!.stream(c) : pagedRows(report!, c, total)) {
        if (rows.length) yield rows.map(csvLine).join('');
      }
    }
    return reply
      .header('Content-Type', 'text/csv; charset=utf-8')
      .header('Content-Disposition', `attachment; filename="${report.key}-${workspace?.slug ?? 'workspace'}-${from}_to_${to}.csv"`)
      .send(Readable.from(csv()));
  });
};
