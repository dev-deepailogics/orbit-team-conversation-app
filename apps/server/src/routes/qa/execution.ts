import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { prisma, type StepResultStatus, type TestRunStatus } from "@orbit/db";
import { SOCKET_EVENTS } from "@orbit/types";
import { requireProject, type ProjectAccess } from "../../utils/projectAccess.js";
import { auth, id, optionalDate, optionalText, parse } from "../../utils/crud.js";
import { audit, diffFields } from "../../services/auditService.js";
import { emitQaChanged, notifyUsers } from "../../services/qaNotify.js";
import { cycleRunCounts } from "../../services/qaMetrics.js";
import { sendTicketBotNotification } from "../../services/systemBot.js";

const USER_LITE = { select: { id: true, username: true, displayName: true, avatarUrl: true } } as const;
const PLAN_STATUS = z.enum(["DRAFT", "ACTIVE", "COMPLETED", "ARCHIVED"]);
const CYCLE_STATUS = z.enum(["PLANNED", "IN_PROGRESS", "COMPLETED"]);

const planFields = {
  name: z.string().min(1).max(150),
  description: optionalText(),
  releaseId: id.nullable().optional(),
  sprintId: id.nullable().optional(),
  ownerId: id.nullable().optional(),
  status: PLAN_STATUS.optional(),
  startDate: optionalDate,
  endDate: optionalDate,
};
const cycleFields = {
  name: z.string().min(1).max(150),
  buildRef: optionalText(200),
  environment: optionalText(100),
  startDate: optionalDate,
  endDate: optionalDate,
  status: CYCLE_STATUS.optional(),
};

// Run status follows its steps: any fail -> FAILED, else any blocked ->
// BLOCKED, all pass -> PASSED, some recorded -> IN_PROGRESS.
export function deriveRunStatus(stepCount: number, results: StepResultStatus[]): TestRunStatus {
  if (results.includes("FAIL")) return "FAILED";
  if (results.includes("BLOCKED")) return "BLOCKED";
  const passed = results.filter((s) => s === "PASS").length;
  if (stepCount > 0 && passed >= stepCount) return "PASSED";
  return results.some((s) => s !== "NOT_RUN") ? "IN_PROGRESS" : "NOT_RUN";
}

const TERMINAL: TestRunStatus[] = ["PASSED", "FAILED", "BLOCKED", "SKIPPED"];

const changed = (fastify: FastifyInstance, access: ProjectAccess, entity: "plan" | "cycle" | "run", entityId?: string) =>
  emitQaChanged(fastify, access.project.workspaceId, { projectId: access.project.id, entity, id: entityId });

async function validatePlanRefs(data: { releaseId?: string | null; sprintId?: string | null; ownerId?: string | null }, access: ProjectAccess) {
  const pid = access.project.id;
  if (data.releaseId && !(await prisma.release.findFirst({ where: { id: data.releaseId, projectId: pid } }))) return "Release not found";
  if (data.sprintId && !(await prisma.sprint.findFirst({ where: { id: data.sprintId, projectId: pid } }))) return "Sprint not found";
  if (data.ownerId && !(await prisma.workspaceMember.findUnique({ where: { workspaceId_userId: { workspaceId: access.project.workspaceId, userId: data.ownerId } } })))
    return "Owner is not a workspace member";
  return null;
}

// Every test case a plan covers: direct items + suite members, de-duplicated,
// skipping deleted and deprecated cases. Order: plan item order, then suite order.
async function planCaseIds(planId: string) {
  const items = await prisma.testPlanItem.findMany({
    where: { planId },
    orderBy: { orderIndex: "asc" },
    include: {
      testCase: { select: { id: true, isDeleted: true, status: true } },
      suite: { include: { cases: { orderBy: { orderIndex: "asc" }, include: { testCase: { select: { id: true, isDeleted: true, status: true } } } } } },
    },
  });
  const ids: string[] = [];
  const add = (tc?: { id: string; isDeleted: boolean; status: string } | null) => {
    if (tc && !tc.isDeleted && tc.status !== "DEPRECATED" && !ids.includes(tc.id)) ids.push(tc.id);
  };
  for (const item of items) {
    add(item.testCase);
    item.suite?.cases.forEach((c) => add(c.testCase));
  }
  return ids;
}

// Creates attempt-1 runs for plan cases the cycle does not have yet.
async function syncCycleRuns(cycleId: string, planId: string, assigneeId?: string | null) {
  const caseIds = await planCaseIds(planId);
  if (!caseIds.length) return 0;
  const versions = await prisma.testCaseVersion.findMany({
    where: { testCaseId: { in: caseIds } },
    orderBy: { version: "desc" },
    distinct: ["testCaseId"],
    select: { id: true, testCaseId: true },
  });
  const { count } = await prisma.testRun.createMany({
    data: versions.map((v) => ({ cycleId, testCaseId: v.testCaseId, testCaseVersionId: v.id, attempt: 1, assigneeId: assigneeId ?? null })),
    skipDuplicates: true,
  });
  return count;
}

const RUN_DETAIL = {
  testCase: { select: { id: true, key: true, title: true, priority: true, projectId: true } },
  testCaseVersion: true,
  assignee: USER_LITE,
  executedBy: USER_LITE,
  cycle: { select: { id: true, name: true, planId: true, buildRef: true, environment: true, plan: { select: { id: true, name: true, releaseId: true, sprintId: true, ownerId: true } } } },
  stepResults: {
    orderBy: { stepIndex: "asc" as const },
    include: { attachments: { where: { isDeleted: false }, select: { id: true, fileName: true, fileUrl: true, fileType: true, fileSize: true, createdAt: true } } },
  },
  defects: { include: { ticket: { select: { id: true, title: true, issueNumber: true, severity: true, columnId: true, column: { select: { name: true, category: true } } } } } },
  attachments: { where: { isDeleted: false, testStepResultId: null }, select: { id: true, fileName: true, fileUrl: true, fileType: true, fileSize: true, createdAt: true } },
  evidenceLinks: true,
};

const runInProject = (runId: string, projectId: string) =>
  prisma.testRun.findFirst({ where: { id: runId, cycle: { plan: { projectId } } }, include: RUN_DETAIL });

export async function executionRoutes(fastify: FastifyInstance) {
  // ---- plans ----
  fastify.get("/:projectId/test-plans", auth(fastify), async (request, reply) => {
    const access = await requireProject(request, reply, "view");
    if (!access) return;
    const q = request.query as { releaseId?: string; sprintId?: string };
    const plans = await prisma.testPlan.findMany({
      where: { projectId: access.project.id, ...(q.releaseId ? { releaseId: q.releaseId } : {}), ...(q.sprintId ? { sprintId: q.sprintId } : {}) },
      include: {
        owner: USER_LITE,
        release: { select: { id: true, name: true, version: true } },
        sprint: { select: { id: true, name: true } },
        cycles: { orderBy: { createdAt: "desc" } },
        _count: { select: { items: true } },
      },
      orderBy: { createdAt: "desc" },
    });
    const counts = await cycleRunCounts(plans.flatMap((p) => p.cycles.map((c) => c.id)));
    return plans.map((p) => ({ ...p, cycles: p.cycles.map((c) => ({ ...c, counts: counts[c.id] })) }));
  });

  fastify.post("/:projectId/test-plans", auth(fastify), async (request, reply) => {
    const access = await requireProject(request, reply, "qa");
    if (!access) return;
    const parsed = parse(z.object(planFields), request.body);
    if ("error" in parsed) return reply.status(400).send({ error: parsed.error });
    const err = await validatePlanRefs(parsed.data, access);
    if (err) return reply.status(400).send({ error: err });
    const plan = await prisma.testPlan.create({
      data: { ...parsed.data, ownerId: parsed.data.ownerId ?? access.userId, projectId: access.project.id, createdById: access.userId },
    });
    await audit({ projectId: access.project.id, entityType: "TEST_PLAN", entityId: plan.id, actorId: access.userId, action: "CREATED" });
    changed(fastify, access, "plan", plan.id);
    return reply.status(201).send(plan);
  });

  fastify.get("/:projectId/test-plans/:planId", auth(fastify), async (request, reply) => {
    const access = await requireProject(request, reply, "view");
    if (!access) return;
    const { planId } = request.params as { planId: string };
    const plan = await prisma.testPlan.findFirst({
      where: { id: planId, projectId: access.project.id },
      include: {
        owner: USER_LITE,
        release: { select: { id: true, name: true, version: true } },
        sprint: { select: { id: true, name: true } },
        items: {
          orderBy: { orderIndex: "asc" },
          include: {
            testCase: { select: { id: true, key: true, title: true, priority: true, status: true, isDeleted: true } },
            suite: { select: { id: true, name: true, _count: { select: { cases: true } } } },
          },
        },
        cycles: { orderBy: { createdAt: "desc" } },
      },
    });
    if (!plan) return reply.status(404).send({ error: "Test plan not found" });
    const counts = await cycleRunCounts(plan.cycles.map((c) => c.id));
    return { ...plan, cycles: plan.cycles.map((c) => ({ ...c, counts: counts[c.id] })) };
  });

  fastify.patch("/:projectId/test-plans/:planId", auth(fastify), async (request, reply) => {
    const access = await requireProject(request, reply, "qa");
    if (!access) return;
    const { planId } = request.params as { planId: string };
    const parsed = parse(z.object(planFields).partial(), request.body);
    if ("error" in parsed) return reply.status(400).send({ error: parsed.error });
    const existing = await prisma.testPlan.findFirst({ where: { id: planId, projectId: access.project.id } });
    if (!existing) return reply.status(404).send({ error: "Test plan not found" });
    const err = await validatePlanRefs(parsed.data, access);
    if (err) return reply.status(400).send({ error: err });
    const plan = await prisma.testPlan.update({ where: { id: planId }, data: parsed.data });
    const changes = diffFields(existing, parsed.data);
    if (changes) await audit({ projectId: access.project.id, entityType: "TEST_PLAN", entityId: planId, actorId: access.userId, action: "status" in changes ? "STATUS_CHANGED" : "UPDATED", changes });
    changed(fastify, access, "plan", planId);
    return plan;
  });

  fastify.delete("/:projectId/test-plans/:planId", auth(fastify), async (request, reply) => {
    const access = await requireProject(request, reply, "qa");
    if (!access) return;
    const { planId } = request.params as { planId: string };
    const { count } = await prisma.testPlan.deleteMany({ where: { id: planId, projectId: access.project.id } });
    if (!count) return reply.status(404).send({ error: "Test plan not found" });
    await audit({ projectId: access.project.id, entityType: "TEST_PLAN", entityId: planId, actorId: access.userId, action: "DELETED" });
    changed(fastify, access, "plan", planId);
    return { success: true };
  });

  // Replace plan scope: single cases and whole suites.
  fastify.put("/:projectId/test-plans/:planId/items", auth(fastify), async (request, reply) => {
    const access = await requireProject(request, reply, "qa");
    if (!access) return;
    const { planId } = request.params as { planId: string };
    const parsed = parse(z.object({ testCaseIds: z.array(id).max(2000).default([]), suiteIds: z.array(id).max(200).default([]) }), request.body);
    if ("error" in parsed) return reply.status(400).send({ error: parsed.error });
    const caseIds = [...new Set(parsed.data.testCaseIds)];
    const suiteIds = [...new Set(parsed.data.suiteIds)];
    const plan = await prisma.testPlan.findFirst({ where: { id: planId, projectId: access.project.id } });
    if (!plan) return reply.status(404).send({ error: "Test plan not found" });
    const [nCases, nSuites] = await Promise.all([
      prisma.testCase.count({ where: { id: { in: caseIds }, projectId: access.project.id, isDeleted: false } }),
      prisma.testSuite.count({ where: { id: { in: suiteIds }, projectId: access.project.id } }),
    ]);
    if (nCases !== caseIds.length || nSuites !== suiteIds.length) return reply.status(400).send({ error: "Some test cases or suites were not found" });
    await prisma.$transaction([
      prisma.testPlanItem.deleteMany({ where: { planId } }),
      prisma.testPlanItem.createMany({
        data: [
          ...suiteIds.map((suiteId, i) => ({ planId, suiteId, orderIndex: i })),
          ...caseIds.map((testCaseId, i) => ({ planId, testCaseId, orderIndex: suiteIds.length + i })),
        ],
      }),
    ]);
    await audit({ projectId: access.project.id, entityType: "TEST_PLAN", entityId: planId, actorId: access.userId, action: "UPDATED", changes: { scope: { from: null, to: { cases: caseIds.length, suites: suiteIds.length } } } });
    changed(fastify, access, "plan", planId);
    return { success: true };
  });

  // ---- cycles ----
  fastify.post("/:projectId/test-plans/:planId/cycles", auth(fastify), async (request, reply) => {
    const access = await requireProject(request, reply, "qa");
    if (!access) return;
    const { planId } = request.params as { planId: string };
    const parsed = parse(z.object({ ...cycleFields, defaultAssigneeId: id.nullable().optional() }), request.body);
    if ("error" in parsed) return reply.status(400).send({ error: parsed.error });
    const plan = await prisma.testPlan.findFirst({ where: { id: planId, projectId: access.project.id } });
    if (!plan) return reply.status(404).send({ error: "Test plan not found" });
    const { defaultAssigneeId, ...data } = parsed.data;
    const cycle = await prisma.testCycle.create({ data: { ...data, planId, createdById: access.userId } });
    const created = await syncCycleRuns(cycle.id, planId, defaultAssigneeId);
    await audit({ projectId: access.project.id, entityType: "TEST_CYCLE", entityId: cycle.id, actorId: access.userId, action: "CREATED", changes: { runs: { from: 0, to: created } } });
    if (defaultAssigneeId && created) {
      await notifyUsers(fastify, {
        workspaceId: access.project.workspaceId, userIds: [defaultAssigneeId], exceptUserId: access.userId, type: "TEST_ASSIGNED",
        title: `Project: ${access.project.name}`, body: `${created} tests assigned to you in "${cycle.name}"`,
      });
    }
    changed(fastify, access, "cycle", cycle.id);
    return reply.status(201).send({ ...cycle, runsCreated: created });
  });

  fastify.patch("/:projectId/test-cycles/:cycleId", auth(fastify), async (request, reply) => {
    const access = await requireProject(request, reply, "qa");
    if (!access) return;
    const { cycleId } = request.params as { cycleId: string };
    const parsed = parse(z.object(cycleFields).partial(), request.body);
    if ("error" in parsed) return reply.status(400).send({ error: parsed.error });
    const existing = await prisma.testCycle.findFirst({ where: { id: cycleId, plan: { projectId: access.project.id } } });
    if (!existing) return reply.status(404).send({ error: "Cycle not found" });
    const cycle = await prisma.testCycle.update({ where: { id: cycleId }, data: parsed.data });
    const changes = diffFields(existing, parsed.data);
    if (changes) await audit({ projectId: access.project.id, entityType: "TEST_CYCLE", entityId: cycleId, actorId: access.userId, action: "status" in changes ? "STATUS_CHANGED" : "UPDATED", changes });
    changed(fastify, access, "cycle", cycleId);
    return cycle;
  });

  fastify.delete("/:projectId/test-cycles/:cycleId", auth(fastify), async (request, reply) => {
    const access = await requireProject(request, reply, "qa");
    if (!access) return;
    const { cycleId } = request.params as { cycleId: string };
    const { count } = await prisma.testCycle.deleteMany({ where: { id: cycleId, plan: { projectId: access.project.id } } });
    if (!count) return reply.status(404).send({ error: "Cycle not found" });
    await audit({ projectId: access.project.id, entityType: "TEST_CYCLE", entityId: cycleId, actorId: access.userId, action: "DELETED" });
    changed(fastify, access, "cycle", cycleId);
    return { success: true };
  });

  // Add runs for cases added to the plan after the cycle was created.
  fastify.post("/:projectId/test-cycles/:cycleId/sync", auth(fastify), async (request, reply) => {
    const access = await requireProject(request, reply, "qa");
    if (!access) return;
    const { cycleId } = request.params as { cycleId: string };
    const cycle = await prisma.testCycle.findFirst({ where: { id: cycleId, plan: { projectId: access.project.id } } });
    if (!cycle) return reply.status(404).send({ error: "Cycle not found" });
    const created = await syncCycleRuns(cycleId, cycle.planId);
    changed(fastify, access, "cycle", cycleId);
    return { runsCreated: created };
  });

  // ---- runs ----
  // Lists runs of a cycle, or "my runs" across the project (?mine=1).
  fastify.get("/:projectId/test-runs", auth(fastify), async (request, reply) => {
    const access = await requireProject(request, reply, "view");
    if (!access) return;
    const q = request.query as { cycleId?: string; mine?: string; status?: string; assigneeId?: string };
    if (!q.cycleId && !q.mine && !q.assigneeId) return reply.status(400).send({ error: "cycleId, assigneeId or mine is required" });
    return prisma.testRun.findMany({
      where: {
        cycle: { plan: { projectId: access.project.id }, ...(q.mine ? { status: { not: "COMPLETED" } } : {}) },
        ...(q.cycleId ? { cycleId: q.cycleId } : {}),
        ...(q.mine ? { assigneeId: access.userId } : q.assigneeId ? { assigneeId: q.assigneeId } : {}),
        ...(q.status ? { status: { in: q.status.split(",") as TestRunStatus[] } } : {}),
      },
      include: {
        testCase: { select: { id: true, key: true, title: true, priority: true } },
        assignee: USER_LITE,
        cycle: { select: { id: true, name: true, planId: true, plan: { select: { id: true, name: true } } } },
        _count: { select: { defects: true } },
      },
      orderBy: [{ testCase: { createdAt: "asc" } }, { attempt: "desc" }],
      take: 2000,
    });
  });

  fastify.get("/:projectId/test-runs/:runId", auth(fastify), async (request, reply) => {
    const access = await requireProject(request, reply, "view");
    if (!access) return;
    const { runId } = request.params as { runId: string };
    const run = await runInProject(runId, access.project.id);
    if (!run) return reply.status(404).send({ error: "Run not found" });
    return run;
  });

  fastify.patch("/:projectId/test-runs/assign", auth(fastify), async (request, reply) => {
    const access = await requireProject(request, reply, "qa");
    if (!access) return;
    const parsed = parse(z.object({ runIds: z.array(id).min(1).max(2000), assigneeId: id.nullable(), scheduledFor: optionalDate }), request.body);
    if ("error" in parsed) return reply.status(400).send({ error: parsed.error });
    const { runIds, assigneeId, scheduledFor } = parsed.data;
    if (assigneeId && !(await prisma.workspaceMember.findUnique({ where: { workspaceId_userId: { workspaceId: access.project.workspaceId, userId: assigneeId } } })))
      return reply.status(400).send({ error: "Assignee is not a workspace member" });
    const { count } = await prisma.testRun.updateMany({
      where: { id: { in: runIds }, cycle: { plan: { projectId: access.project.id } } },
      data: { assigneeId, ...(scheduledFor !== undefined ? { scheduledFor } : {}) },
    });
    if (assigneeId && count) {
      await notifyUsers(fastify, {
        workspaceId: access.project.workspaceId, userIds: [assigneeId], exceptUserId: access.userId, type: "TEST_ASSIGNED",
        title: `Project: ${access.project.name}`, body: `${count} test run${count > 1 ? "s" : ""} assigned to you`,
      });
    }
    await Promise.all(runIds.slice(0, 200).map((runId) =>
      audit({ projectId: access.project.id, entityType: "TEST_RUN", entityId: runId, actorId: access.userId, action: "UPDATED", changes: { assigneeId: { from: null, to: assigneeId } } }),
    ));
    changed(fastify, access, "run");
    return { updated: count };
  });

  // Record one step's result; the run status is recomputed from all steps.
  fastify.put("/:projectId/test-runs/:runId/steps/:stepId", auth(fastify), async (request, reply) => {
    const access = await requireProject(request, reply, "write");
    if (!access) return;
    const { runId, stepId } = request.params as { runId: string; stepId: string };
    const parsed = parse(
      z.object({ status: z.enum(["NOT_RUN", "PASS", "FAIL", "BLOCKED"]), actualResult: optionalText(), notes: optionalText() }),
      request.body,
    );
    if ("error" in parsed) return reply.status(400).send({ error: parsed.error });
    const run = await prisma.testRun.findFirst({
      where: { id: runId, cycle: { plan: { projectId: access.project.id } } },
      include: { testCaseVersion: true, stepResults: true, testCase: { select: { key: true, title: true } }, cycle: { include: { plan: true } } },
    });
    if (!run) return reply.status(404).send({ error: "Run not found" });
    const steps = run.testCaseVersion.steps as { id: string }[];
    const stepIndex = steps.findIndex((s) => s.id === stepId);
    if (stepIndex < 0) return reply.status(400).send({ error: "Step not found in this test case version" });

    const result = await prisma.testStepResult.upsert({
      where: { runId_stepId: { runId, stepId } },
      create: { runId, stepId, stepIndex, ...parsed.data },
      update: parsed.data,
    });

    const statuses = steps.map((s) => (s.id === stepId ? result.status : run.stepResults.find((r) => r.stepId === s.id)?.status ?? "NOT_RUN"));
    const status = deriveRunStatus(steps.length, statuses);
    const now = new Date();
    const terminal = TERMINAL.includes(status);
    if (status !== run.status || !run.startedAt) {
      await prisma.testRun.update({
        where: { id: runId },
        data: {
          status,
          startedAt: run.startedAt ?? now,
          executedAt: terminal ? now : null,
          executedById: terminal ? access.userId : run.executedById,
        },
      });
    }
    if (status !== run.status) {
      await audit({ projectId: access.project.id, entityType: "TEST_RUN", entityId: runId, actorId: access.userId, action: "STATUS_CHANGED", changes: { status: { from: run.status, to: status } } });
      if (status === "FAILED") {
        await notifyUsers(fastify, {
          workspaceId: access.project.workspaceId, userIds: [run.cycle.plan.ownerId], exceptUserId: access.userId, type: "TEST_FAILED",
          title: `Project: ${access.project.name}`, body: `${run.testCase.key} "${run.testCase.title}" failed in "${run.cycle.name}"`,
        });
      }
    }
    // Moving a cycle to IN_PROGRESS on its first result saves a manual step.
    if (run.cycle.status === "PLANNED") await prisma.testCycle.update({ where: { id: run.cycleId }, data: { status: "IN_PROGRESS" } });
    changed(fastify, access, "run", runId);
    return { stepResult: result, runStatus: status };
  });

  // Overall run fields: notes, or a manual status such as SKIPPED.
  fastify.patch("/:projectId/test-runs/:runId", auth(fastify), async (request, reply) => {
    const access = await requireProject(request, reply, "write");
    if (!access) return;
    const { runId } = request.params as { runId: string };
    const parsed = parse(z.object({ status: z.enum(["NOT_RUN", "IN_PROGRESS", "PASSED", "FAILED", "BLOCKED", "SKIPPED"]).optional(), notes: optionalText() }), request.body);
    if ("error" in parsed) return reply.status(400).send({ error: parsed.error });
    const existing = await prisma.testRun.findFirst({ where: { id: runId, cycle: { plan: { projectId: access.project.id } } } });
    if (!existing) return reply.status(404).send({ error: "Run not found" });
    const { status, notes } = parsed.data;
    const terminal = status && TERMINAL.includes(status);
    await prisma.testRun.update({
      where: { id: runId },
      data: {
        notes,
        ...(status ? { status, executedAt: terminal ? new Date() : null, executedById: terminal ? access.userId : null, startedAt: existing.startedAt ?? new Date() } : {}),
      },
    });
    const changes = diffFields(existing, { status, notes });
    if (changes) await audit({ projectId: access.project.id, entityType: "TEST_RUN", entityId: runId, actorId: access.userId, action: "status" in changes ? "STATUS_CHANGED" : "UPDATED", changes });
    changed(fastify, access, "run", runId);
    return runInProject(runId, access.project.id);
  });

  // New attempt with the test case's latest version (old results stay).
  fastify.post("/:projectId/test-runs/:runId/rerun", auth(fastify), async (request, reply) => {
    const access = await requireProject(request, reply, "write");
    if (!access) return;
    const { runId } = request.params as { runId: string };
    const run = await prisma.testRun.findFirst({ where: { id: runId, cycle: { plan: { projectId: access.project.id } } } });
    if (!run) return reply.status(404).send({ error: "Run not found" });
    const [latest, version] = await Promise.all([
      prisma.testRun.findFirst({ where: { cycleId: run.cycleId, testCaseId: run.testCaseId }, orderBy: { attempt: "desc" } }),
      prisma.testCaseVersion.findFirst({ where: { testCaseId: run.testCaseId }, orderBy: { version: "desc" } }),
    ]);
    const rerun = await prisma.testRun.create({
      data: {
        cycleId: run.cycleId,
        testCaseId: run.testCaseId,
        testCaseVersionId: version!.id,
        attempt: (latest?.attempt ?? run.attempt) + 1,
        assigneeId: run.assigneeId,
      },
    });
    await audit({ projectId: access.project.id, entityType: "TEST_RUN", entityId: rerun.id, actorId: access.userId, action: "CREATED", changes: { rerunOf: { from: null, to: runId } } });
    changed(fastify, access, "run", rerun.id);
    return reply.status(201).send(rerun);
  });

  // Raise a DEFECT ticket from a failed run/step. It lands in the board's
  // first To Do column, is linked to the run and to every requirement the
  // test case covers, and inherits the plan's release and sprint.
  fastify.post("/:projectId/test-runs/:runId/defects", auth(fastify), async (request, reply) => {
    const access = await requireProject(request, reply, "write");
    if (!access) return;
    const { runId } = request.params as { runId: string };
    const parsed = parse(
      z.object({
        title: z.string().min(1).max(300),
        description: optionalText(20000),
        severity: z.enum(["CRITICAL", "MAJOR", "MINOR", "TRIVIAL"]).default("MAJOR"),
        priority: z.enum(["LOW", "MEDIUM", "HIGH", "URGENT"]).default("HIGH"),
        assigneeId: id.nullable().optional(),
        stepResultId: id.nullable().optional(),
      }),
      request.body,
    );
    if ("error" in parsed) return reply.status(400).send({ error: parsed.error });
    const data = parsed.data;
    const project = access.project;

    const run = await prisma.testRun.findFirst({
      where: { id: runId, cycle: { plan: { projectId: project.id } } },
      include: {
        testCase: { select: { id: true, key: true, title: true, requirementLinks: { select: { ticketId: true } } } },
        testCaseVersion: true,
        stepResults: true,
        cycle: { include: { plan: true } },
      },
    });
    if (!run) return reply.status(404).send({ error: "Run not found" });
    if (data.stepResultId && !run.stepResults.some((r) => r.id === data.stepResultId))
      return reply.status(400).send({ error: "Step result does not belong to this run" });
    if (data.assigneeId && !(await prisma.workspaceMember.findUnique({ where: { workspaceId_userId: { workspaceId: project.workspaceId, userId: data.assigneeId } } })))
      return reply.status(400).send({ error: "Assignee is not a workspace member" });

    const column =
      (await prisma.projectColumn.findFirst({ where: { projectId: project.id, category: "TODO" }, orderBy: { orderIndex: "asc" } })) ??
      (await prisma.projectColumn.findFirst({ where: { projectId: project.id }, orderBy: { orderIndex: "asc" } }));
    if (!column) return reply.status(400).send({ error: "The project board has no columns" });

    // Default description: where it failed and the reproduction steps.
    const steps = run.testCaseVersion.steps as { id: string; action: string; expectedResult: string }[];
    const failed = run.stepResults.find((r) => r.id === data.stepResultId);
    const description =
      data.description ??
      [
        `**Found by test** ${run.testCase.key} "${run.testCase.title}" (v${run.testCaseVersion.version}) in cycle "${run.cycle.name}"${run.cycle.buildRef ? `, build ${run.cycle.buildRef}` : ""}${run.cycle.environment ? `, ${run.cycle.environment}` : ""}.`,
        "",
        "**Steps to reproduce**",
        ...steps.map((s, i) => `${i + 1}. ${s.action}${failed && failed.stepId === s.id ? "  ← failed here" : ""}`),
        ...(failed
          ? ["", `**Expected:** ${steps[failed.stepIndex]?.expectedResult || "-"}`, `**Actual:** ${failed.actualResult || "-"}`]
          : []),
      ].join("\n");

    const actor = await prisma.user.findUnique({ where: { id: access.userId }, select: { displayName: true, username: true } });
    const actorName = actor?.displayName || actor?.username || "Team Member";
    const requirementIds = run.testCase.requirementLinks.map((l) => l.ticketId);

    const ticket = await prisma.$transaction(async (tx) => {
      const { _max } = await tx.ticket.aggregate({ where: { columnId: column.id }, _max: { orderIndex: true } });
      const created = await tx.ticket.create({
        data: {
          projectId: project.id,
          columnId: column.id,
          title: data.title,
          description,
          type: "DEFECT",
          severity: data.severity,
          priority: data.priority,
          assigneeId: data.assigneeId ?? null,
          createdById: access.userId,
          orderIndex: (_max.orderIndex ?? -1) + 1,
          releaseId: run.cycle.plan.releaseId,
          sprintId: run.cycle.plan.sprintId,
          events: [{ id: `evt-${Date.now()}-0`, type: "created", action: `Raised from ${run.testCase.key} in ${run.cycle.name}`, user: actorName, date: new Date().toISOString(), color: "#EF4444" }],
        },
        include: {
          creator: USER_LITE,
          assignee: USER_LITE,
          column: true,
        },
      });
      await tx.testRunDefect.create({ data: { testRunId: runId, stepResultId: data.stepResultId ?? null, ticketId: created.id, createdById: access.userId } });
      if (requirementIds.length) {
        await tx.ticketLink.createMany({
          data: requirementIds.map((targetId) => ({ sourceId: created.id, targetId, type: "DEFECT_OF" as const, createdById: access.userId })),
          skipDuplicates: true,
        });
      }
      return created;
    });

    await audit({ projectId: project.id, entityType: "TICKET", entityId: ticket.id, actorId: access.userId, action: "CREATED", changes: { raisedFrom: { from: null, to: `${run.testCase.key} / run ${runId}` } } });
    fastify.io?.to(`workspace:${project.workspaceId}`).emit(SOCKET_EVENTS.TICKET_NEW, ticket);
    if (data.assigneeId) {
      await notifyUsers(fastify, {
        workspaceId: project.workspaceId, userIds: [data.assigneeId], exceptUserId: access.userId, type: "DEFECT_ASSIGNED",
        title: `Project: ${project.name}`, body: `${actorName} assigned you a ${data.severity.toLowerCase()} bug "${data.title}"`,
      });
    }
    await sendTicketBotNotification({
      workspaceId: project.workspaceId, actorName, ticketTitle: ticket.title, projectName: project.name,
      actionText: `raised a ${data.severity.toLowerCase()} bug from ${run.testCase.key}`,
      targetUserIds: [], channelId: project.notificationChannelId, io: fastify.io,
    });
    changed(fastify, access, "run", runId);
    return reply.status(201).send(ticket);
  });

  // Link an existing defect to a run.
  fastify.post("/:projectId/test-runs/:runId/defects/link", auth(fastify), async (request, reply) => {
    const access = await requireProject(request, reply, "write");
    if (!access) return;
    const { runId } = request.params as { runId: string };
    const parsed = parse(z.object({ ticketId: id, stepResultId: id.nullable().optional() }), request.body);
    if ("error" in parsed) return reply.status(400).send({ error: parsed.error });
    const [run, ticket] = await Promise.all([
      prisma.testRun.findFirst({ where: { id: runId, cycle: { plan: { projectId: access.project.id } } }, include: { stepResults: { select: { id: true } } } }),
      prisma.ticket.findFirst({ where: { id: parsed.data.ticketId, projectId: access.project.id } }),
    ]);
    if (!run || !ticket) return reply.status(404).send({ error: "Run or ticket not found" });
    if (parsed.data.stepResultId && !run.stepResults.some((r) => r.id === parsed.data.stepResultId))
      return reply.status(400).send({ error: "Step result does not belong to this run" });
    await prisma.testRunDefect.upsert({
      where: { testRunId_ticketId: { testRunId: runId, ticketId: ticket.id } },
      create: { testRunId: runId, ticketId: ticket.id, stepResultId: parsed.data.stepResultId ?? null, createdById: access.userId },
      update: {},
    });
    changed(fastify, access, "run", runId);
    return reply.status(201).send({ success: true });
  });
}
