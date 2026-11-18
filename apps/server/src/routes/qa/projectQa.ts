import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { prisma, type AuditEntity } from "@orbit/db";
import { requireProject, roleCan } from "../../utils/projectAccess.js";
import { auth, id, optionalDate, optionalText, parse, registerCrud } from "../../utils/crud.js";
import { audit } from "../../services/auditService.js";
import { emitQaChanged } from "../../services/qaNotify.js";
import { latestRunStatuses } from "../../services/qaMetrics.js";

const USER_LITE = { select: { id: true, username: true, displayName: true, avatarUrl: true } } as const;
const ROLES = ["MANAGER", "QA_LEAD", "TESTER", "DEVELOPER", "VIEWER"] as const;
const TICKET_TYPES = ["EPIC", "STORY", "TASK", "DEFECT"] as const;

const sprintFields = {
  name: z.string().min(1).max(100),
  goal: optionalText(),
  startDate: optionalDate,
  endDate: optionalDate,
  status: z.enum(["PLANNED", "ACTIVE", "CLOSED"]).optional(),
};
const releaseFields = {
  name: z.string().min(1).max(100),
  version: optionalText(50),
  description: optionalText(),
  targetDate: optionalDate,
  // APPROVED is only reachable through the approval flow.
  status: z.enum(["PLANNED", "IN_QA", "READY", "RELEASED"]).optional(),
};

// Members & roles, sprints, releases, ticket QA panel, links, history.
export async function projectQaRoutes(fastify: FastifyInstance) {
  // ---- my access (UI uses it to show/hide actions) ----
  fastify.get("/:projectId/my-access", auth(fastify), async (request, reply) => {
    const access = await requireProject(request, reply, "view");
    if (!access) return;
    return {
      role: access.role,
      can: {
        view: true,
        write: roleCan(access.role, "write"),
        qa: roleCan(access.role, "qa"),
        manage: roleCan(access.role, "manage"),
      },
    };
  });

  // ---- members & roles ----
  fastify.get("/:projectId/members", auth(fastify), async (request, reply) => {
    const access = await requireProject(request, reply, "view");
    if (!access) return;
    return prisma.projectMemberRole.findMany({
      where: { projectId: access.project.id },
      include: { user: USER_LITE },
      orderBy: { createdAt: "asc" },
    });
  });

  fastify.put("/:projectId/members/:userId", auth(fastify), async (request, reply) => {
    const access = await requireProject(request, reply, "manage");
    if (!access) return;
    const { userId: memberId } = request.params as { userId: string };
    const parsed = parse(z.object({ role: z.enum(ROLES) }), request.body);
    if ("error" in parsed) return reply.status(400).send({ error: parsed.error });

    const inWorkspace = await prisma.workspaceMember.findUnique({
      where: { workspaceId_userId: { workspaceId: access.project.workspaceId, userId: memberId } },
    });
    if (!inWorkspace) return reply.status(400).send({ error: "User is not a member of this workspace" });

    const before = await prisma.projectMemberRole.findUnique({
      where: { projectId_userId: { projectId: access.project.id, userId: memberId } },
    });
    const member = await prisma.projectMemberRole.upsert({
      where: { projectId_userId: { projectId: access.project.id, userId: memberId } },
      create: { projectId: access.project.id, userId: memberId, role: parsed.data.role },
      update: { role: parsed.data.role },
      include: { user: USER_LITE },
    });
    await audit({
      projectId: access.project.id,
      entityType: "PROJECT_MEMBER",
      entityId: memberId,
      actorId: access.userId,
      action: before ? "UPDATED" : "CREATED",
      changes: { role: { from: before?.role ?? null, to: member.role } },
    });
    emitQaChanged(fastify, access.project.workspaceId, { projectId: access.project.id, entity: "member" });
    return member;
  });

  fastify.delete("/:projectId/members/:userId", auth(fastify), async (request, reply) => {
    const access = await requireProject(request, reply, "manage");
    if (!access) return;
    const { userId: memberId } = request.params as { userId: string };
    await prisma.projectMemberRole.deleteMany({ where: { projectId: access.project.id, userId: memberId } });
    await audit({ projectId: access.project.id, entityType: "PROJECT_MEMBER", entityId: memberId, actorId: access.userId, action: "DELETED" });
    emitQaChanged(fastify, access.project.workspaceId, { projectId: access.project.id, entity: "member" });
    return { success: true };
  });

  // ---- sprints & releases ----
  registerCrud(fastify, {
    path: "/:projectId/sprints",
    model: "sprint",
    entity: "SPRINT",
    qaEntity: "sprint",
    write: "qa",
    create: z.object(sprintFields),
    update: z.object(sprintFields).partial(),
    orderBy: [{ startDate: "desc" }, { createdAt: "desc" }],
    include: { _count: { select: { tickets: true } } },
    validate: async (data, access, existing) => {
      if (data.status === "ACTIVE") {
        const other = await prisma.sprint.findFirst({
          where: { projectId: access.project.id, status: "ACTIVE", NOT: existing ? { id: existing.id } : undefined },
        });
        if (other) return `Sprint "${other.name}" is already active. Close it first.`;
      }
      return null;
    },
  });

  registerCrud(fastify, {
    path: "/:projectId/releases",
    model: "release",
    entity: "RELEASE",
    qaEntity: "release",
    write: "qa",
    remove: "manage",
    create: z.object(releaseFields),
    update: z.object(releaseFields).partial(),
    orderBy: [{ targetDate: "desc" }, { createdAt: "desc" }],
    include: { _count: { select: { tickets: true, testPlans: true } } },
    createExtra: (access) => ({ createdById: access.userId }),
    validate: async (data, access, existing) => {
      if (data.name) {
        const dup = await prisma.release.findFirst({
          where: { projectId: access.project.id, name: data.name, NOT: existing ? { id: existing.id } : undefined },
        });
        if (dup) return "A release with this name already exists";
      }
      if (data.status === "RELEASED" && existing?.status !== "APPROVED") {
        return "Only an approved release can be marked as released";
      }
      if (data.status === "RELEASED") data.releasedAt = new Date();
      return null;
    },
  });

  // ---- ticket lists for backlog / pickers ----
  fastify.get("/:projectId/qa/tickets", auth(fastify), async (request, reply) => {
    const access = await requireProject(request, reply, "view");
    if (!access) return;
    const q = request.query as { type?: string; sprintId?: string; releaseId?: string; search?: string; parentId?: string };
    const types = (q.type ?? "").split(",").filter((t): t is (typeof TICKET_TYPES)[number] => (TICKET_TYPES as readonly string[]).includes(t));
    return prisma.ticket.findMany({
      where: {
        projectId: access.project.id,
        ...(types.length ? { type: { in: types } } : {}),
        ...(q.sprintId ? { sprintId: q.sprintId === "none" ? null : q.sprintId } : {}),
        ...(q.releaseId ? { releaseId: q.releaseId === "none" ? null : q.releaseId } : {}),
        ...(q.parentId ? { parentId: q.parentId } : {}),
        ...(q.search
          ? { OR: [{ title: { contains: q.search, mode: "insensitive" } }, ...(Number(q.search) ? [{ issueNumber: Number(q.search) }] : [])] }
          : {}),
      },
      select: {
        id: true, title: true, type: true, severity: true, priority: true, issueNumber: true,
        columnId: true, sprintId: true, releaseId: true, parentId: true, storyPoints: true,
        assignee: USER_LITE, column: { select: { id: true, name: true, category: true, color: true } },
      },
      orderBy: [{ updatedAt: "desc" }],
      take: 300,
    });
  });

  // Move many tickets into a sprint/release (backlog planning).
  fastify.patch("/:projectId/qa/tickets/bulk", auth(fastify), async (request, reply) => {
    const access = await requireProject(request, reply, "write");
    if (!access) return;
    const parsed = parse(
      z.object({
        ticketIds: z.array(id).min(1).max(200),
        sprintId: id.nullable().optional(),
        releaseId: id.nullable().optional(),
      }),
      request.body,
    );
    if ("error" in parsed) return reply.status(400).send({ error: parsed.error });
    const { ticketIds, sprintId, releaseId } = parsed.data;
    if (sprintId && !(await prisma.sprint.findFirst({ where: { id: sprintId, projectId: access.project.id } })))
      return reply.status(400).send({ error: "Invalid sprint" });
    if (releaseId && !(await prisma.release.findFirst({ where: { id: releaseId, projectId: access.project.id } })))
      return reply.status(400).send({ error: "Invalid release" });

    const { count } = await prisma.ticket.updateMany({
      where: { id: { in: ticketIds }, projectId: access.project.id },
      data: { ...(sprintId !== undefined ? { sprintId } : {}), ...(releaseId !== undefined ? { releaseId } : {}) },
    });
    emitQaChanged(fastify, access.project.workspaceId, { projectId: access.project.id, entity: "sprint" });
    return { updated: count };
  });

  // ---- ticket QA panel: linked tests, defects, relations ----
  fastify.get("/:projectId/tickets/:ticketId/qa", auth(fastify), async (request, reply) => {
    const access = await requireProject(request, reply, "view");
    if (!access) return;
    const { ticketId } = request.params as { ticketId: string };
    const ticket = await prisma.ticket.findFirst({
      where: { id: ticketId, projectId: access.project.id },
      select: {
        id: true,
        testCaseLinks: { select: { testCase: { select: { id: true, key: true, title: true, status: true, priority: true, isDeleted: true } } } },
        linksFrom: { select: { id: true, type: true, target: { select: { id: true, title: true, type: true, issueNumber: true, severity: true, column: { select: { name: true, category: true } } } } } },
        linksTo: { select: { id: true, type: true, source: { select: { id: true, title: true, type: true, issueNumber: true, severity: true, column: { select: { name: true, category: true } } } } } },
        runDefects: { select: { testRun: { select: { id: true, attempt: true, testCase: { select: { key: true, title: true } }, cycle: { select: { name: true } } } } } },
        attachments: { where: { isDeleted: false }, select: { id: true, fileName: true, fileUrl: true, fileType: true, fileSize: true, createdAt: true } },
        evidenceLinks: true,
      },
    });
    if (!ticket) return reply.status(404).send({ error: "Ticket not found" });
    const tests = ticket.testCaseLinks.map((l) => l.testCase).filter((t) => !t.isDeleted);
    const statuses = await latestRunStatuses(tests.map((t) => t.id));
    return {
      tests: tests.map((t) => ({ ...t, lastRunStatus: statuses[t.id] ?? null })),
      links: [
        ...ticket.linksFrom.map((l) => ({ id: l.id, type: l.type, direction: "out", ticket: l.target })),
        ...ticket.linksTo.map((l) => ({ id: l.id, type: l.type, direction: "in", ticket: l.source })),
      ],
      raisedFrom: ticket.runDefects.map((d) => d.testRun),
      attachments: ticket.attachments,
      evidenceLinks: ticket.evidenceLinks,
    };
  });

  // Requirement <-> test case links
  const linkSchema = z.object({ ticketId: id, testCaseId: id });
  fastify.post("/:projectId/requirement-links", auth(fastify), async (request, reply) => {
    const access = await requireProject(request, reply, "write");
    if (!access) return;
    const parsed = parse(linkSchema, request.body);
    if ("error" in parsed) return reply.status(400).send({ error: parsed.error });
    const { ticketId, testCaseId } = parsed.data;
    const [ticket, testCase] = await Promise.all([
      prisma.ticket.findFirst({ where: { id: ticketId, projectId: access.project.id } }),
      prisma.testCase.findFirst({ where: { id: testCaseId, projectId: access.project.id, isDeleted: false } }),
    ]);
    if (!ticket || !testCase) return reply.status(400).send({ error: "Ticket or test case not found in this project" });
    await prisma.ticketTestCase.upsert({
      where: { ticketId_testCaseId: { ticketId, testCaseId } },
      create: { ticketId, testCaseId, createdById: access.userId },
      update: {},
    });
    await audit({ projectId: access.project.id, entityType: "TEST_CASE", entityId: testCaseId, actorId: access.userId, action: "UPDATED", changes: { requirementLinked: { from: null, to: ticketId } } });
    emitQaChanged(fastify, access.project.workspaceId, { projectId: access.project.id, entity: "testCase", id: testCaseId });
    return reply.status(201).send({ success: true });
  });

  fastify.delete("/:projectId/requirement-links", auth(fastify), async (request, reply) => {
    const access = await requireProject(request, reply, "write");
    if (!access) return;
    const parsed = parse(linkSchema, request.query);
    if ("error" in parsed) return reply.status(400).send({ error: parsed.error });
    const { ticketId, testCaseId } = parsed.data;
    await prisma.ticketTestCase.deleteMany({ where: { ticketId, testCaseId, ticket: { projectId: access.project.id } } });
    await audit({ projectId: access.project.id, entityType: "TEST_CASE", entityId: testCaseId, actorId: access.userId, action: "UPDATED", changes: { requirementUnlinked: { from: ticketId, to: null } } });
    emitQaChanged(fastify, access.project.workspaceId, { projectId: access.project.id, entity: "testCase", id: testCaseId });
    return { success: true };
  });

  // Ticket <-> ticket relations
  fastify.post("/:projectId/ticket-links", auth(fastify), async (request, reply) => {
    const access = await requireProject(request, reply, "write");
    if (!access) return;
    const parsed = parse(
      z.object({ sourceId: id, targetId: id, type: z.enum(["DEFECT_OF", "BLOCKS", "RELATES", "DUPLICATES"]) }),
      request.body,
    );
    if ("error" in parsed) return reply.status(400).send({ error: parsed.error });
    const { sourceId, targetId, type } = parsed.data;
    if (sourceId === targetId) return reply.status(400).send({ error: "A ticket cannot link to itself" });
    const found = await prisma.ticket.count({ where: { id: { in: [sourceId, targetId] }, projectId: access.project.id } });
    if (found !== 2) return reply.status(400).send({ error: "Both tickets must belong to this project" });
    const link = await prisma.ticketLink.upsert({
      where: { sourceId_targetId_type: { sourceId, targetId, type } },
      create: { sourceId, targetId, type, createdById: access.userId },
      update: {},
    });
    await audit({ projectId: access.project.id, entityType: "TICKET", entityId: sourceId, actorId: access.userId, action: "UPDATED", changes: { link: { from: null, to: `${type} ${targetId}` } } });
    emitQaChanged(fastify, access.project.workspaceId, { projectId: access.project.id, entity: "ticketLink", id: link.id });
    return reply.status(201).send(link);
  });

  fastify.delete("/:projectId/ticket-links/:linkId", auth(fastify), async (request, reply) => {
    const access = await requireProject(request, reply, "write");
    if (!access) return;
    const { linkId } = request.params as { linkId: string };
    const link = await prisma.ticketLink.findFirst({ where: { id: linkId, source: { projectId: access.project.id } } });
    if (!link) return reply.status(404).send({ error: "Link not found" });
    await prisma.ticketLink.delete({ where: { id: linkId } });
    await audit({ projectId: access.project.id, entityType: "TICKET", entityId: link.sourceId, actorId: access.userId, action: "UPDATED", changes: { link: { from: `${link.type} ${link.targetId}`, to: null } } });
    emitQaChanged(fastify, access.project.workspaceId, { projectId: access.project.id, entity: "ticketLink", id: linkId });
    return { success: true };
  });

  // ---- evidence links (builds, deployments, logs) ----
  fastify.post("/:projectId/evidence-links", auth(fastify), async (request, reply) => {
    const access = await requireProject(request, reply, "write");
    if (!access) return;
    const parsed = parse(
      z
        .object({
          url: z.string().url().max(2000).refine((u) => /^https?:\/\//i.test(u), "Only http(s) links are allowed"),
          label: optionalText(200),
          kind: z.enum(["BUILD", "DEPLOYMENT", "LOG", "OTHER"]).default("OTHER"),
          testRunId: id.optional(),
          ticketId: id.optional(),
        })
        .refine((d) => d.testRunId || d.ticketId, "testRunId or ticketId is required"),
      request.body,
    );
    if ("error" in parsed) return reply.status(400).send({ error: parsed.error });
    const { testRunId, ticketId } = parsed.data;
    if (testRunId && !(await prisma.testRun.findFirst({ where: { id: testRunId, cycle: { plan: { projectId: access.project.id } } } })))
      return reply.status(400).send({ error: "Invalid test run" });
    if (ticketId && !(await prisma.ticket.findFirst({ where: { id: ticketId, projectId: access.project.id } })))
      return reply.status(400).send({ error: "Invalid ticket" });
    const link = await prisma.evidenceLink.create({
      data: { ...parsed.data, projectId: access.project.id, createdById: access.userId },
    });
    emitQaChanged(fastify, access.project.workspaceId, { projectId: access.project.id, entity: "run", id: testRunId });
    return reply.status(201).send(link);
  });

  fastify.delete("/:projectId/evidence-links/:linkId", auth(fastify), async (request, reply) => {
    const access = await requireProject(request, reply, "write");
    if (!access) return;
    const { linkId } = request.params as { linkId: string };
    const { count } = await prisma.evidenceLink.deleteMany({ where: { id: linkId, projectId: access.project.id } });
    if (!count) return reply.status(404).send({ error: "Not found" });
    return { success: true };
  });

  // ---- change history of any QA entity ----
  const ENTITY_TYPES: AuditEntity[] = ["TICKET", "TEST_CASE", "TEST_SUITE", "TEST_PLAN", "TEST_CYCLE", "TEST_RUN", "SPRINT", "RELEASE", "QUALITY_GATE", "PROJECT_MEMBER"];
  fastify.get("/:projectId/history/:entityType/:entityId", auth(fastify), async (request, reply) => {
    const access = await requireProject(request, reply, "view");
    if (!access) return;
    const { entityType, entityId } = request.params as { entityType: string; entityId: string };
    if (!ENTITY_TYPES.includes(entityType as AuditEntity)) return reply.status(400).send({ error: "Unknown entity type" });
    return prisma.auditLog.findMany({
      where: { projectId: access.project.id, entityType: entityType as AuditEntity, entityId },
      include: { actor: USER_LITE },
      orderBy: { createdAt: "desc" },
      take: 200,
    });
  });
}
