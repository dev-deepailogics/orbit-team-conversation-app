import type { FastifyInstance, FastifyReply } from "fastify";
import { z } from "zod";
import PDFDocument from "pdfkit";
import { prisma, Prisma } from "@orbit/db";
import { requireProject, roleCan, type ProjectAccess } from "../../utils/projectAccess.js";
import { auth, id, optionalText, parse } from "../../utils/crud.js";
import { audit, diffFields } from "../../services/auditService.js";
import { emitQaChanged, notifyUsers, projectUsersWithRoles } from "../../services/qaNotify.js";
import {
  blockingGatesPass,
  computeMetrics,
  cycleRunCounts,
  defectTrend,
  evaluateGates,
  latestRunStatuses,
  type QaMetrics,
  type QaScope,
} from "../../services/qaMetrics.js";

const USER_LITE = { select: { id: true, username: true, displayName: true, avatarUrl: true } } as const;

const scopeOf = (q: Record<string, string | undefined>): QaScope => ({
  releaseId: q.releaseId || undefined,
  sprintId: q.sprintId || undefined,
  planId: q.planId || undefined,
  cycleId: q.cycleId || undefined,
});

const gateFields = {
  metric: z.enum(["MIN_PASS_RATE", "MAX_OPEN_DEFECTS", "MIN_COVERAGE"]),
  threshold: z.number().min(0).max(100000),
  severity: z.enum(["CRITICAL", "MAJOR", "MINOR", "TRIVIAL"]).nullable().optional(),
  isBlocking: z.boolean().optional(),
  description: optionalText(300),
};

// CSV cell: quote everything and neutralise spreadsheet formula injection.
const csvCell = (v: unknown) => {
  let s = v === null || v === undefined ? "" : v instanceof Date ? v.toISOString() : String(v);
  if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`;
  return `"${s.replace(/"/g, '""')}"`;
};
const toCsv = (header: string[], rows: unknown[][]) =>
  [header, ...rows].map((r) => r.map(csvCell).join(",")).join("\r\n");

function sendFile(reply: FastifyReply, name: string, type: string, body: string | Buffer) {
  return reply
    .header("Content-Type", type)
    .header("Content-Disposition", `attachment; filename="${name.replace(/[^\w.-]+/g, "_")}"`)
    .send(body);
}

// Requirements in scope with their tests (latest status) and defects.
async function traceability(access: ProjectAccess, scope: QaScope) {
  const stories = await prisma.ticket.findMany({
    where: {
      projectId: access.project.id,
      type: { in: ["STORY", "EPIC"] },
      ...(scope.releaseId ? { releaseId: scope.releaseId } : {}),
      ...(scope.sprintId ? { sprintId: scope.sprintId } : {}),
    },
    select: {
      id: true, title: true, type: true, issueNumber: true, priority: true,
      column: { select: { name: true, category: true } },
      testCaseLinks: { where: { testCase: { isDeleted: false } }, select: { testCase: { select: { id: true, key: true, title: true } } } },
      linksTo: {
        where: { type: "DEFECT_OF" },
        select: { source: { select: { id: true, title: true, issueNumber: true, severity: true, column: { select: { name: true, category: true } } } } },
      },
    },
    orderBy: [{ type: "asc" }, { issueNumber: "asc" }, { createdAt: "asc" }],
    take: 1000,
  });
  const statuses = await latestRunStatuses(stories.flatMap((s) => s.testCaseLinks.map((l) => l.testCase.id)));
  return stories.map((s) => {
    const tests = s.testCaseLinks.map((l) => ({ ...l.testCase, lastRunStatus: statuses[l.testCase.id] ?? null }));
    const defects = s.linksTo.map((l) => ({ ...l.source, open: l.source.column.category !== "DONE" }));
    return {
      id: s.id, title: s.title, type: s.type, issueNumber: s.issueNumber, priority: s.priority, column: s.column,
      tests,
      defects,
      covered: tests.length > 0,
      passing: tests.length > 0 && tests.every((t) => t.lastRunStatus === "PASSED"),
    };
  });
}

async function readiness(access: ProjectAccess, releaseId: string) {
  const release = await prisma.release.findFirst({
    where: { id: releaseId, projectId: access.project.id },
    include: {
      gates: { orderBy: { createdAt: "asc" } },
      approvals: { orderBy: { createdAt: "desc" }, include: { approver: USER_LITE } },
      _count: { select: { tickets: true, testPlans: true } },
    },
  });
  if (!release) return null;
  const metrics = await computeMetrics(access.project.id, { releaseId });
  const evaluations = evaluateGates(release.gates, metrics);
  return { release, metrics, evaluations, gatesPassed: blockingGatesPass(evaluations) };
}

export async function reportRoutes(fastify: FastifyInstance) {
  // ---- metrics & dashboard ----
  fastify.get("/:projectId/qa/metrics", auth(fastify), async (request, reply) => {
    const access = await requireProject(request, reply, "view");
    if (!access) return;
    return computeMetrics(access.project.id, scopeOf(request.query as any));
  });

  fastify.get("/:projectId/qa/dashboard", auth(fastify), async (request, reply) => {
    const access = await requireProject(request, reply, "view");
    if (!access) return;
    const q = request.query as Record<string, string | undefined>;
    const scope = scopeOf(q);
    const days = Math.min(Math.max(Number(q.days) || 30, 7), 180);

    const [metrics, trend, openDefects, plans] = await Promise.all([
      computeMetrics(access.project.id, scope),
      defectTrend(access.project.id, days, scope.releaseId),
      prisma.ticket.findMany({
        where: {
          projectId: access.project.id,
          type: "DEFECT",
          column: { category: { not: "DONE" } },
          ...(scope.releaseId ? { releaseId: scope.releaseId } : {}),
          ...(scope.sprintId ? { sprintId: scope.sprintId } : {}),
        },
        select: { id: true, title: true, issueNumber: true, severity: true, priority: true, createdAt: true, assignee: USER_LITE, column: { select: { name: true } } },
        orderBy: [{ severity: "asc" }, { createdAt: "asc" }],
        take: 50,
      }),
      prisma.testPlan.findMany({
        where: {
          projectId: access.project.id,
          status: { not: "ARCHIVED" },
          ...(scope.releaseId ? { releaseId: scope.releaseId } : {}),
          ...(scope.sprintId ? { sprintId: scope.sprintId } : {}),
        },
        select: { id: true, name: true, cycles: { select: { id: true, name: true, status: true }, orderBy: { createdAt: "desc" }, take: 5 } },
        orderBy: { createdAt: "desc" },
        take: 10,
      }),
    ]);
    const counts = await cycleRunCounts(plans.flatMap((p) => p.cycles.map((c) => c.id)));
    return {
      metrics,
      trend,
      openDefects,
      cycles: plans.flatMap((p) => p.cycles.map((c) => ({ ...c, planName: p.name, counts: counts[c.id] }))),
    };
  });

  fastify.get("/:projectId/qa/traceability", auth(fastify), async (request, reply) => {
    const access = await requireProject(request, reply, "view");
    if (!access) return;
    return traceability(access, scopeOf(request.query as any));
  });

  // ---- exports ----
  fastify.get("/:projectId/qa/export.csv", auth(fastify), async (request, reply) => {
    const access = await requireProject(request, reply, "view");
    if (!access) return;
    const q = request.query as Record<string, string | undefined>;
    const scope = scopeOf(q);
    const report = q.report ?? "runs";
    const stamp = new Date().toISOString().slice(0, 10);

    if (report === "traceability") {
      const rows = await traceability(access, scope);
      return sendFile(reply, `traceability-${stamp}.csv`, "text/csv; charset=utf-8", toCsv(
        ["Requirement", "Type", "Status", "Tests", "Latest results", "Covered", "Open defects", "All defects"],
        rows.map((r) => [
          `#${r.issueNumber ?? ""} ${r.title}`, r.type, r.column.name,
          r.tests.map((t) => t.key).join(" "), r.tests.map((t) => `${t.key}:${t.lastRunStatus ?? "NOT_RUN"}`).join(" "),
          r.covered ? "yes" : "no", r.defects.filter((d) => d.open).length, r.defects.map((d) => `#${d.issueNumber ?? ""} ${d.title}`).join("; "),
        ]),
      ));
    }

    if (report === "defects") {
      const defects = await prisma.ticket.findMany({
        where: { projectId: access.project.id, type: "DEFECT", ...(scope.releaseId ? { releaseId: scope.releaseId } : {}), ...(scope.sprintId ? { sprintId: scope.sprintId } : {}) },
        select: { issueNumber: true, title: true, severity: true, priority: true, createdAt: true, resolvedAt: true, column: { select: { name: true } }, assignee: { select: { displayName: true } }, creator: { select: { displayName: true } } },
        orderBy: { createdAt: "desc" },
        take: 10000,
      });
      return sendFile(reply, `defects-${stamp}.csv`, "text/csv; charset=utf-8", toCsv(
        ["#", "Title", "Severity", "Priority", "Status", "Assignee", "Reported by", "Created", "Resolved"],
        defects.map((d) => [d.issueNumber, d.title, d.severity, d.priority, d.column.name, d.assignee?.displayName, d.creator.displayName, d.createdAt, d.resolvedAt]),
      ));
    }

    const runs = await prisma.testRun.findMany({
      where: {
        cycle: {
          plan: { projectId: access.project.id, ...(scope.releaseId ? { releaseId: scope.releaseId } : {}), ...(scope.sprintId ? { sprintId: scope.sprintId } : {}), ...(scope.planId ? { id: scope.planId } : {}) },
          ...(scope.cycleId ? { id: scope.cycleId } : {}),
        },
      },
      select: {
        attempt: true, status: true, executedAt: true, notes: true,
        testCase: { select: { key: true, title: true } }, testCaseVersion: { select: { version: true } },
        cycle: { select: { name: true, buildRef: true, environment: true, plan: { select: { name: true } } } },
        assignee: { select: { displayName: true } }, executedBy: { select: { displayName: true } },
        _count: { select: { defects: true } },
      },
      orderBy: [{ cycle: { createdAt: "desc" } }, { testCase: { createdAt: "asc" } }, { attempt: "asc" }],
      take: 20000,
    });
    return sendFile(reply, `test-runs-${stamp}.csv`, "text/csv; charset=utf-8", toCsv(
      ["Plan", "Cycle", "Build", "Environment", "Test", "Title", "Version", "Attempt", "Status", "Assignee", "Executed by", "Executed at", "Defects", "Notes"],
      runs.map((r) => [r.cycle.plan.name, r.cycle.name, r.cycle.buildRef, r.cycle.environment, r.testCase.key, r.testCase.title, r.testCaseVersion.version, r.attempt, r.status, r.assignee?.displayName, r.executedBy?.displayName, r.executedAt, r._count.defects, r.notes]),
    ));
  });

  // One-page QA summary (release readiness when releaseId is given).
  fastify.get("/:projectId/qa/export.pdf", auth(fastify), async (request, reply) => {
    const access = await requireProject(request, reply, "view");
    if (!access) return;
    const scope = scopeOf(request.query as any);
    const ready = scope.releaseId ? await readiness(access, scope.releaseId) : null;
    if (scope.releaseId && !ready) return reply.status(404).send({ error: "Release not found" });
    const metrics = ready?.metrics ?? (await computeMetrics(access.project.id, scope));
    const trace = await traceability(access, scope);

    const doc = new PDFDocument({ size: "A4", margin: 48 });
    const chunks: Buffer[] = [];
    doc.on("data", (c: Buffer) => chunks.push(c));
    const done = new Promise<Buffer>((resolve) => doc.on("end", () => resolve(Buffer.concat(chunks))));

    const title = ready ? `Release readiness: ${ready.release.name}${ready.release.version ? ` (${ready.release.version})` : ""}` : "QA summary";
    doc.fontSize(18).text(title).moveDown(0.2);
    doc.fontSize(10).fillColor("#555").text(`${access.project.name} · generated ${new Date().toISOString().slice(0, 16).replace("T", " ")} UTC`).fillColor("#000").moveDown();

    const line = (label: string, value: string) => doc.fontSize(11).text(`${label}: `, { continued: true }).font("Helvetica-Bold").text(value).font("Helvetica");
    line("Pass rate", `${metrics.passRate}% (${metrics.runs.PASSED} of ${metrics.executed} executed)`);
    line("Execution progress", `${metrics.progress}% of ${metrics.runs.total} tests`);
    line("Failed / blocked / not run", `${metrics.runs.FAILED} / ${metrics.runs.BLOCKED} / ${metrics.runs.NOT_RUN}`);
    line("Requirement coverage", `${metrics.coverage}% (${metrics.coveredRequirements} of ${metrics.requirements})`);
    line("Open defects", `${metrics.openDefectsTotal} (critical ${metrics.openDefects.CRITICAL}, major ${metrics.openDefects.MAJOR}, minor ${metrics.openDefects.MINOR}, trivial ${metrics.openDefects.TRIVIAL})`);

    if (ready) {
      doc.moveDown().fontSize(13).text("Quality gates").moveDown(0.3);
      if (!ready.evaluations.length) doc.fontSize(10).text("No gates configured.");
      for (const e of ready.evaluations) {
        doc.fontSize(10).fillColor(e.passed ? "#0a7a3e" : "#b42318")
          .text(`${e.passed ? "PASS" : "FAIL"}  ${gateLabel(e.gate)} (actual ${e.actual})${e.gate.isBlocking ? "" : "  [non-blocking]"}`);
      }
      doc.fillColor("#000").moveDown(0.3).fontSize(11).text(`Overall: ${ready.gatesPassed ? "ready for approval" : "blocked by quality gates"}`);
      const last = ready.release.approvals[0];
      if (last) doc.fontSize(10).text(`Last decision: ${last.decision} by ${last.approver?.displayName ?? "unknown"} on ${last.createdAt.toISOString().slice(0, 10)}${last.comment ? ` – ${last.comment}` : ""}`);
    }

    doc.moveDown().fontSize(13).text("Requirements traceability").moveDown(0.3);
    if (!trace.length) doc.fontSize(10).text("No requirements in scope.");
    for (const r of trace.slice(0, 200)) {
      const tests = r.tests.map((t) => `${t.key}:${t.lastRunStatus ?? "NOT_RUN"}`).join(", ") || "NO TESTS";
      const open = r.defects.filter((d) => d.open).length;
      doc.fontSize(9).text(`#${r.issueNumber ?? "-"} ${r.title}  —  ${tests}${open ? `  ·  ${open} open defect(s)` : ""}`);
    }
    if (trace.length > 200) doc.fontSize(9).text(`… ${trace.length - 200} more (see CSV export)`);
    doc.end();

    const pdf = await done;
    return sendFile(reply, `${ready ? `release-${ready.release.name}` : "qa-summary"}-${new Date().toISOString().slice(0, 10)}.pdf`, "application/pdf", pdf);
  });

  // ---- release readiness, gates & approval ----
  fastify.get("/:projectId/releases/:releaseId/readiness", auth(fastify), async (request, reply) => {
    const access = await requireProject(request, reply, "view");
    if (!access) return;
    const { releaseId } = request.params as { releaseId: string };
    const ready = await readiness(access, releaseId);
    if (!ready) return reply.status(404).send({ error: "Release not found" });
    return { ...ready, canApprove: roleCan(access.role, "qa") };
  });

  fastify.post("/:projectId/releases/:releaseId/gates", auth(fastify), async (request, reply) => {
    const access = await requireProject(request, reply, "qa");
    if (!access) return;
    const { releaseId } = request.params as { releaseId: string };
    const parsed = parse(z.object(gateFields), request.body);
    if ("error" in parsed) return reply.status(400).send({ error: parsed.error });
    if (!(await prisma.release.findFirst({ where: { id: releaseId, projectId: access.project.id } })))
      return reply.status(404).send({ error: "Release not found" });
    const gate = await prisma.qualityGate.create({ data: { ...parsed.data, releaseId } });
    await audit({ projectId: access.project.id, entityType: "QUALITY_GATE", entityId: gate.id, actorId: access.userId, action: "CREATED", changes: { gate: { from: null, to: gateLabel(gate) } } });
    emitQaChanged(fastify, access.project.workspaceId, { projectId: access.project.id, entity: "gate", id: releaseId });
    return reply.status(201).send(gate);
  });

  fastify.patch("/:projectId/releases/:releaseId/gates/:gateId", auth(fastify), async (request, reply) => {
    const access = await requireProject(request, reply, "qa");
    if (!access) return;
    const { releaseId, gateId } = request.params as { releaseId: string; gateId: string };
    const parsed = parse(z.object(gateFields).partial(), request.body);
    if ("error" in parsed) return reply.status(400).send({ error: parsed.error });
    const existing = await prisma.qualityGate.findFirst({ where: { id: gateId, releaseId, release: { projectId: access.project.id } } });
    if (!existing) return reply.status(404).send({ error: "Gate not found" });
    const gate = await prisma.qualityGate.update({ where: { id: gateId }, data: parsed.data });
    const changes = diffFields(existing, parsed.data);
    if (changes) await audit({ projectId: access.project.id, entityType: "QUALITY_GATE", entityId: gateId, actorId: access.userId, action: "UPDATED", changes });
    emitQaChanged(fastify, access.project.workspaceId, { projectId: access.project.id, entity: "gate", id: releaseId });
    return gate;
  });

  fastify.delete("/:projectId/releases/:releaseId/gates/:gateId", auth(fastify), async (request, reply) => {
    const access = await requireProject(request, reply, "qa");
    if (!access) return;
    const { releaseId, gateId } = request.params as { releaseId: string; gateId: string };
    const { count } = await prisma.qualityGate.deleteMany({ where: { id: gateId, releaseId, release: { projectId: access.project.id } } });
    if (!count) return reply.status(404).send({ error: "Gate not found" });
    await audit({ projectId: access.project.id, entityType: "QUALITY_GATE", entityId: gateId, actorId: access.userId, action: "DELETED" });
    emitQaChanged(fastify, access.project.workspaceId, { projectId: access.project.id, entity: "gate", id: releaseId });
    return { success: true };
  });

  fastify.post("/:projectId/releases/:releaseId/request-approval", auth(fastify), async (request, reply) => {
    const access = await requireProject(request, reply, "write");
    if (!access) return;
    const { releaseId } = request.params as { releaseId: string };
    const ready = await readiness(access, releaseId);
    if (!ready) return reply.status(404).send({ error: "Release not found" });
    if (ready.release.status === "PLANNED" || ready.release.status === "IN_QA") {
      await prisma.release.update({ where: { id: releaseId }, data: { status: "READY" } });
      await audit({ projectId: access.project.id, entityType: "RELEASE", entityId: releaseId, actorId: access.userId, action: "STATUS_CHANGED", changes: { status: { from: ready.release.status, to: "READY" } } });
    }
    const approvers = await projectUsersWithRoles(access.project.id, ["MANAGER", "QA_LEAD"]);
    await notifyUsers(fastify, {
      workspaceId: access.project.workspaceId, userIds: approvers, exceptUserId: access.userId, type: "RELEASE_APPROVAL_REQUESTED",
      title: `Project: ${access.project.name}`,
      body: `Release "${ready.release.name}" is waiting for approval (${ready.gatesPassed ? "all blocking gates pass" : "some gates fail"})`,
    });
    emitQaChanged(fastify, access.project.workspaceId, { projectId: access.project.id, entity: "release", id: releaseId });
    return { success: true, notified: approvers.length };
  });

  // Approve/reject. Approval is refused while a blocking gate fails; the
  // metrics at decision time are stored as evidence.
  fastify.post("/:projectId/releases/:releaseId/approvals", auth(fastify), async (request, reply) => {
    const access = await requireProject(request, reply, "qa");
    if (!access) return;
    const { releaseId } = request.params as { releaseId: string };
    const parsed = parse(z.object({ decision: z.enum(["APPROVED", "REJECTED"]), comment: optionalText(2000) }), request.body);
    if ("error" in parsed) return reply.status(400).send({ error: parsed.error });
    const ready = await readiness(access, releaseId);
    if (!ready) return reply.status(404).send({ error: "Release not found" });
    if (ready.release.status === "RELEASED") return reply.status(409).send({ error: "This release is already released" });
    if (parsed.data.decision === "APPROVED" && !ready.gatesPassed) {
      return reply.status(409).send({ error: "Blocking quality gates are not met", evaluations: ready.evaluations });
    }

    const snapshot = { ...ready.metrics, gates: ready.evaluations } as unknown as Prisma.InputJsonValue;
    const nextStatus = parsed.data.decision === "APPROVED" ? "APPROVED" : "IN_QA";
    const [approval] = await prisma.$transaction([
      prisma.releaseApproval.create({
        data: { releaseId, approverId: access.userId, decision: parsed.data.decision, comment: parsed.data.comment ?? null, metricsSnapshot: snapshot, gatesPassed: ready.gatesPassed },
        include: { approver: USER_LITE },
      }),
      prisma.release.update({ where: { id: releaseId }, data: { status: nextStatus } }),
    ]);
    await audit({
      projectId: access.project.id, entityType: "RELEASE", entityId: releaseId, actorId: access.userId,
      action: parsed.data.decision === "APPROVED" ? "APPROVED" : "REJECTED",
      changes: { status: { from: ready.release.status, to: nextStatus }, comment: { from: null, to: parsed.data.comment ?? null } },
    });
    if (parsed.data.decision === "APPROVED") {
      const watchers = await projectUsersWithRoles(access.project.id, ["MANAGER", "QA_LEAD"]);
      await notifyUsers(fastify, {
        workspaceId: access.project.workspaceId, userIds: [...watchers, ready.release.createdById], exceptUserId: access.userId, type: "RELEASE_APPROVED",
        title: `Project: ${access.project.name}`, body: `Release "${ready.release.name}" was approved`,
      });
    }
    emitQaChanged(fastify, access.project.workspaceId, { projectId: access.project.id, entity: "approval", id: releaseId });
    return reply.status(201).send(approval);
  });
}

function gateLabel(g: { metric: string; threshold: number; severity: string | null }) {
  if (g.metric === "MIN_PASS_RATE") return `Pass rate ≥ ${g.threshold}%`;
  if (g.metric === "MIN_COVERAGE") return `Coverage ≥ ${g.threshold}%`;
  return `Open ${g.severity ? `${g.severity.toLowerCase()}+ ` : ""}defects ≤ ${g.threshold}`;
}

export type { QaMetrics };
