import type { FastifyInstance } from "fastify";
import { randomUUID } from "crypto";
import { z } from "zod";
import { prisma, Prisma } from "@orbit/db";
import { requireProject, type ProjectAccess } from "../../utils/projectAccess.js";
import { auth, id, optionalText, parse, registerCrud } from "../../utils/crud.js";
import { audit, diffFields } from "../../services/auditService.js";
import { emitQaChanged } from "../../services/qaNotify.js";
import { latestRunStatuses } from "../../services/qaMetrics.js";

const USER_LITE = { select: { id: true, username: true, displayName: true, avatarUrl: true } } as const;
const PRIORITY = z.enum(["LOW", "MEDIUM", "HIGH", "URGENT"]);
const CASE_STATUS = z.enum(["DRAFT", "READY", "DEPRECATED"]);

const stepSchema = z.object({
  id: z.string().max(64).optional(), // kept across versions so results stay comparable
  action: z.string().min(1).max(5000),
  expectedResult: z.string().max(5000).default(""),
  testData: optionalText(2000),
});

const caseFields = {
  title: z.string().min(1).max(300),
  folderId: id.nullable().optional(),
  description: optionalText(),
  priority: PRIORITY.optional(),
  status: CASE_STATUS.optional(),
  preconditions: optionalText(),
  steps: z.array(stepSchema).max(200).optional(),
  changeNote: optionalText(300),
};

const withStepIds = (steps: z.infer<typeof stepSchema>[]) =>
  steps.map((s) => ({ id: s.id || randomUUID(), action: s.action, expectedResult: s.expectedResult, testData: s.testData ?? null }));

const latestVersion = { versions: { orderBy: { version: "desc" as const }, take: 1 } };

async function folderInProject(folderId: string | null | undefined, projectId: string) {
  if (!folderId) return true;
  return !!(await prisma.testFolder.findFirst({ where: { id: folderId, projectId } }));
}

function changed(fastify: FastifyInstance, access: ProjectAccess, entity: "testCase" | "suite" | "folder", entityId?: string) {
  emitQaChanged(fastify, access.project.workspaceId, { projectId: access.project.id, entity, id: entityId });
}

// Allocates the next TC-n key and creates the case with version 1.
async function createCase(
  access: ProjectAccess,
  data: z.infer<z.ZodObject<typeof caseFields>> & { title: string },
  requirementIds: string[] = [],
) {
  return prisma.$transaction(async (tx) => {
    const { testCaseCounter } = await tx.project.update({
      where: { id: access.project.id },
      data: { testCaseCounter: { increment: 1 } },
      select: { testCaseCounter: true },
    });
    return tx.testCase.create({
      data: {
        projectId: access.project.id,
        key: `TC-${testCaseCounter}`,
        title: data.title,
        folderId: data.folderId ?? null,
        description: data.description ?? null,
        priority: data.priority ?? "MEDIUM",
        status: data.status ?? "DRAFT",
        createdById: access.userId,
        versions: {
          create: {
            version: 1,
            title: data.title,
            preconditions: data.preconditions ?? null,
            steps: withStepIds(data.steps ?? []) as Prisma.InputJsonValue,
            changeNote: data.changeNote ?? "Initial version",
            createdById: access.userId,
          },
        },
        requirementLinks: requirementIds.length
          ? { create: requirementIds.map((ticketId) => ({ ticketId, createdById: access.userId })) }
          : undefined,
      },
      include: latestVersion,
    });
  });
}

export async function testCaseRoutes(fastify: FastifyInstance) {
  // ---- folders ----
  registerCrud(fastify, {
    path: "/:projectId/test-folders",
    model: "testFolder",
    entity: "TEST_CASE",
    qaEntity: "folder",
    write: "write",
    remove: "qa",
    create: z.object({ name: z.string().min(1).max(100), parentId: id.nullable().optional(), orderIndex: z.number().int().optional() }),
    update: z.object({ name: z.string().min(1).max(100), parentId: id.nullable(), orderIndex: z.number().int() }).partial(),
    orderBy: [{ orderIndex: "asc" }, { name: "asc" }],
    validate: async (data, access, existing) => {
      if (data.parentId === undefined || data.parentId === null) return null;
      if (existing && data.parentId === existing.id) return "A folder cannot be its own parent";
      if (!(await folderInProject(data.parentId, access.project.id))) return "Parent folder not found";
      // Reject moving a folder under one of its own descendants.
      if (existing) {
        let cursor: string | null = data.parentId;
        for (let depth = 0; cursor && depth < 50; depth++) {
          if (cursor === existing.id) return "A folder cannot be moved into its own subfolder";
          cursor = (await prisma.testFolder.findUnique({ where: { id: cursor }, select: { parentId: true } }))?.parentId ?? null;
        }
      }
      return null;
    },
  });

  // ---- test cases ----
  fastify.get("/:projectId/test-cases", auth(fastify), async (request, reply) => {
    const access = await requireProject(request, reply, "view");
    if (!access) return;
    const q = request.query as { folderId?: string; search?: string; status?: string; ids?: string };
    const cases = await prisma.testCase.findMany({
      where: {
        projectId: access.project.id,
        isDeleted: false,
        ...(q.folderId ? { folderId: q.folderId === "none" ? null : q.folderId } : {}),
        ...(q.status ? { status: q.status as any } : {}),
        ...(q.ids ? { id: { in: q.ids.split(",").slice(0, 500) } } : {}),
        ...(q.search
          ? { OR: [{ title: { contains: q.search, mode: "insensitive" } }, { key: { contains: q.search, mode: "insensitive" } }] }
          : {}),
      },
      select: {
        id: true, key: true, title: true, folderId: true, priority: true, status: true,
        currentVersion: true, updatedAt: true, createdAt: true, projectId: true, description: true,
        _count: { select: { requirementLinks: true } },
      },
      orderBy: { createdAt: "desc" },
      take: 1000,
    });
    const statuses = await latestRunStatuses(cases.map((c) => c.id));
    return cases.map((c) => ({ ...c, lastRunStatus: statuses[c.id] ?? null }));
  });

  fastify.post("/:projectId/test-cases", auth(fastify), async (request, reply) => {
    const access = await requireProject(request, reply, "write");
    if (!access) return;
    const parsed = parse(z.object({ ...caseFields, requirementIds: z.array(id).max(50).optional() }), request.body);
    if ("error" in parsed) return reply.status(400).send({ error: parsed.error });
    const { requirementIds = [], ...data } = parsed.data;
    if (!(await folderInProject(data.folderId, access.project.id))) return reply.status(400).send({ error: "Folder not found" });
    if (requirementIds.length) {
      const n = await prisma.ticket.count({ where: { id: { in: requirementIds }, projectId: access.project.id } });
      if (n !== new Set(requirementIds).size) return reply.status(400).send({ error: "Requirement not found in this project" });
    }
    const testCase = await createCase(access, data, [...new Set(requirementIds)]);
    await audit({ projectId: access.project.id, entityType: "TEST_CASE", entityId: testCase.id, actorId: access.userId, action: "CREATED" });
    changed(fastify, access, "testCase", testCase.id);
    return reply.status(201).send({ ...testCase, latest: testCase.versions[0], versions: undefined });
  });

  fastify.get("/:projectId/test-cases/:caseId", auth(fastify), async (request, reply) => {
    const access = await requireProject(request, reply, "view");
    if (!access) return;
    const { caseId } = request.params as { caseId: string };
    const testCase = await prisma.testCase.findFirst({
      where: { id: caseId, projectId: access.project.id, isDeleted: false },
      include: {
        ...latestVersion,
        creator: USER_LITE,
        requirementLinks: { select: { ticket: { select: { id: true, title: true, issueNumber: true, type: true } } } },
        attachments: { where: { isDeleted: false }, select: { id: true, fileName: true, fileUrl: true, fileType: true, fileSize: true, createdAt: true } },
      },
    });
    if (!testCase) return reply.status(404).send({ error: "Test case not found" });
    const statuses = await latestRunStatuses([testCase.id]);
    const { versions, ...rest } = testCase;
    return { ...rest, latest: versions[0], lastRunStatus: statuses[testCase.id] ?? null };
  });

  // Metadata edits update in place; title/preconditions/steps edits create a
  // new immutable version so past runs keep the steps they were run against.
  fastify.patch("/:projectId/test-cases/:caseId", auth(fastify), async (request, reply) => {
    const access = await requireProject(request, reply, "write");
    if (!access) return;
    const { caseId } = request.params as { caseId: string };
    const parsed = parse(z.object(caseFields).partial(), request.body);
    if ("error" in parsed) return reply.status(400).send({ error: parsed.error });
    const data = parsed.data;
    const existing = await prisma.testCase.findFirst({
      where: { id: caseId, projectId: access.project.id, isDeleted: false },
      include: latestVersion,
    });
    if (!existing) return reply.status(404).send({ error: "Test case not found" });
    if (!(await folderInProject(data.folderId, access.project.id))) return reply.status(400).send({ error: "Folder not found" });

    const current = existing.versions[0];
    const nextSteps = data.steps ? withStepIds(data.steps) : (current.steps as any[]);
    const contentChanged =
      (data.title !== undefined && data.title !== current.title) ||
      (data.preconditions !== undefined && (data.preconditions ?? null) !== current.preconditions) ||
      (data.steps !== undefined && JSON.stringify(nextSteps) !== JSON.stringify(current.steps));

    const meta = {
      title: data.title,
      folderId: data.folderId,
      description: data.description,
      priority: data.priority,
      status: data.status,
    };
    const updated = await prisma.$transaction(async (tx) => {
      const nextVersion = existing.currentVersion + 1;
      if (contentChanged) {
        await tx.testCaseVersion.create({
          data: {
            testCaseId: caseId,
            version: nextVersion,
            title: data.title ?? current.title,
            preconditions: data.preconditions !== undefined ? data.preconditions : current.preconditions,
            steps: nextSteps as Prisma.InputJsonValue,
            changeNote: data.changeNote ?? null,
            createdById: access.userId,
          },
        });
      }
      return tx.testCase.update({
        where: { id: caseId },
        data: { ...meta, ...(contentChanged ? { currentVersion: nextVersion } : {}) },
        include: latestVersion,
      });
    });

    const changes = diffFields(existing, meta) ?? {};
    if (contentChanged) changes.version = { from: existing.currentVersion, to: updated.currentVersion };
    if (Object.keys(changes).length) {
      await audit({
        projectId: access.project.id,
        entityType: "TEST_CASE",
        entityId: caseId,
        actorId: access.userId,
        action: "status" in changes ? "STATUS_CHANGED" : "UPDATED",
        changes,
      });
    }
    changed(fastify, access, "testCase", caseId);
    const { versions, ...rest } = updated;
    return { ...rest, latest: versions[0] };
  });

  fastify.get("/:projectId/test-cases/:caseId/versions", auth(fastify), async (request, reply) => {
    const access = await requireProject(request, reply, "view");
    if (!access) return;
    const { caseId } = request.params as { caseId: string };
    return prisma.testCaseVersion.findMany({
      where: { testCaseId: caseId, testCase: { projectId: access.project.id } },
      include: { creator: USER_LITE },
      orderBy: { version: "desc" },
    });
  });

  // Soft delete: runs and history keep pointing at the case.
  fastify.delete("/:projectId/test-cases/:caseId", auth(fastify), async (request, reply) => {
    const access = await requireProject(request, reply, "qa");
    if (!access) return;
    const { caseId } = request.params as { caseId: string };
    const { count } = await prisma.testCase.updateMany({
      where: { id: caseId, projectId: access.project.id, isDeleted: false },
      data: { isDeleted: true },
    });
    if (!count) return reply.status(404).send({ error: "Test case not found" });
    await audit({ projectId: access.project.id, entityType: "TEST_CASE", entityId: caseId, actorId: access.userId, action: "DELETED" });
    changed(fastify, access, "testCase", caseId);
    return { success: true };
  });

  fastify.post("/:projectId/test-cases/:caseId/clone", auth(fastify), async (request, reply) => {
    const access = await requireProject(request, reply, "write");
    if (!access) return;
    const { caseId } = request.params as { caseId: string };
    const source = await prisma.testCase.findFirst({
      where: { id: caseId, projectId: access.project.id, isDeleted: false },
      include: latestVersion,
    });
    if (!source) return reply.status(404).send({ error: "Test case not found" });
    const v = source.versions[0];
    const clone = await createCase(access, {
      title: `${source.title} (copy)`,
      folderId: source.folderId,
      description: source.description,
      priority: source.priority,
      status: "DRAFT",
      preconditions: v.preconditions,
      steps: (v.steps as any[]).map(({ id: _drop, ...s }) => s),
      changeNote: `Cloned from ${source.key}`,
    });
    await audit({ projectId: access.project.id, entityType: "TEST_CASE", entityId: clone.id, actorId: access.userId, action: "CREATED", changes: { clonedFrom: { from: null, to: source.key } } });
    changed(fastify, access, "testCase", clone.id);
    return reply.status(201).send({ ...clone, latest: clone.versions[0], versions: undefined });
  });

  // ---- suites ----
  registerCrud(fastify, {
    path: "/:projectId/test-suites",
    model: "testSuite",
    entity: "TEST_SUITE",
    qaEntity: "suite",
    write: "qa",
    create: z.object({ name: z.string().min(1).max(100), description: optionalText() }),
    update: z.object({ name: z.string().min(1).max(100), description: optionalText() }).partial(),
    orderBy: { name: "asc" },
    include: { _count: { select: { cases: true } } },
    createExtra: (access) => ({ createdById: access.userId }),
  });

  fastify.get("/:projectId/test-suites/:suiteId", auth(fastify), async (request, reply) => {
    const access = await requireProject(request, reply, "view");
    if (!access) return;
    const { suiteId } = request.params as { suiteId: string };
    const suite = await prisma.testSuite.findFirst({
      where: { id: suiteId, projectId: access.project.id },
      include: {
        cases: {
          where: { testCase: { isDeleted: false } },
          orderBy: { orderIndex: "asc" },
          include: { testCase: { select: { id: true, key: true, title: true, priority: true, status: true } } },
        },
      },
    });
    if (!suite) return reply.status(404).send({ error: "Suite not found" });
    return suite;
  });

  // Replace the suite's cases (order = array order).
  fastify.put("/:projectId/test-suites/:suiteId/cases", auth(fastify), async (request, reply) => {
    const access = await requireProject(request, reply, "qa");
    if (!access) return;
    const { suiteId } = request.params as { suiteId: string };
    const parsed = parse(z.object({ testCaseIds: z.array(id).max(2000) }), request.body);
    if ("error" in parsed) return reply.status(400).send({ error: parsed.error });
    const ids = [...new Set(parsed.data.testCaseIds)];
    const suite = await prisma.testSuite.findFirst({ where: { id: suiteId, projectId: access.project.id } });
    if (!suite) return reply.status(404).send({ error: "Suite not found" });
    const valid = await prisma.testCase.count({ where: { id: { in: ids }, projectId: access.project.id, isDeleted: false } });
    if (valid !== ids.length) return reply.status(400).send({ error: "Some test cases were not found" });
    await prisma.$transaction([
      prisma.testSuiteCase.deleteMany({ where: { suiteId } }),
      prisma.testSuiteCase.createMany({ data: ids.map((testCaseId, orderIndex) => ({ suiteId, testCaseId, orderIndex })) }),
    ]);
    await audit({ projectId: access.project.id, entityType: "TEST_SUITE", entityId: suiteId, actorId: access.userId, action: "UPDATED", changes: { cases: { from: null, to: ids.length } } });
    changed(fastify, access, "suite", suiteId);
    return { success: true, count: ids.length };
  });
}
