import { prisma, Prisma, type DefectSeverity, type QualityGate } from "@orbit/db";

// Single source of QA numbers: dashboard, release gates, approvals and
// exports all read from here so they can never disagree.

export const RUN_STATUSES = ["NOT_RUN", "IN_PROGRESS", "PASSED", "FAILED", "BLOCKED", "SKIPPED"] as const;
export const SEVERITY_ORDER: DefectSeverity[] = ["CRITICAL", "MAJOR", "MINOR", "TRIVIAL"];

export type RunCounts = Record<(typeof RUN_STATUSES)[number], number> & { total: number };

export interface QaScope {
  releaseId?: string;
  sprintId?: string;
  planId?: string;
  cycleId?: string;
}

export interface QaMetrics {
  runs: RunCounts;
  executed: number;
  passRate: number;
  progress: number;
  requirements: number;
  coveredRequirements: number;
  coverage: number;
  openDefects: Record<DefectSeverity | "NONE", number>;
  openDefectsTotal: number;
}

const emptyCounts = (): RunCounts =>
  Object.fromEntries([...RUN_STATUSES.map((s) => [s, 0]), ["total", 0]]) as RunCounts;

const pct = (part: number, whole: number) =>
  whole > 0 ? Math.round((part / whole) * 1000) / 10 : 0;

// Current status of each test case in scope = its latest run (newest cycle,
// highest attempt). A re-run that passes therefore replaces an earlier fail.
export async function runCounts(projectId: string, scope: QaScope = {}): Promise<RunCounts> {
  const rows = await prisma.$queryRaw<{ status: string; n: number }[]>`
    SELECT status, count(*)::int AS n FROM (
      SELECT DISTINCT ON (r."testCaseId") r."status"::text AS status
      FROM "TestRun" r
      JOIN "TestCycle" c ON c."id" = r."cycleId"
      JOIN "TestPlan" p ON p."id" = c."planId"
      WHERE p."projectId" = ${projectId}
        AND (${scope.releaseId ?? null}::text IS NULL OR p."releaseId" = ${scope.releaseId ?? null})
        AND (${scope.sprintId ?? null}::text IS NULL OR p."sprintId" = ${scope.sprintId ?? null})
        AND (${scope.planId ?? null}::text IS NULL OR p."id" = ${scope.planId ?? null})
        AND (${scope.cycleId ?? null}::text IS NULL OR c."id" = ${scope.cycleId ?? null})
      ORDER BY r."testCaseId", c."createdAt" DESC, r."attempt" DESC
    ) latest
    GROUP BY status`;
  const counts = emptyCounts();
  for (const { status, n } of rows) {
    (counts as any)[status] = n;
    counts.total += n;
  }
  return counts;
}

// Per-cycle counts for list views, one query for many cycles.
export async function cycleRunCounts(cycleIds: string[]): Promise<Record<string, RunCounts>> {
  const result: Record<string, RunCounts> = Object.fromEntries(cycleIds.map((id) => [id, emptyCounts()]));
  if (!cycleIds.length) return result;
  const rows = await prisma.$queryRaw<{ cycleId: string; status: string; n: number }[]>`
    SELECT "cycleId", status, count(*)::int AS n FROM (
      SELECT DISTINCT ON (r."cycleId", r."testCaseId") r."cycleId", r."status"::text AS status
      FROM "TestRun" r
      WHERE r."cycleId" = ANY(${cycleIds}::text[])
      ORDER BY r."cycleId", r."testCaseId", r."attempt" DESC
    ) latest
    GROUP BY "cycleId", status`;
  for (const { cycleId, status, n } of rows) {
    (result[cycleId] as any)[status] = n;
    result[cycleId].total += n;
  }
  return result;
}

// Plans and cycles inherit their release/sprint for requirement & defect scope.
async function ticketScope(projectId: string, scope: QaScope): Promise<Prisma.TicketWhereInput> {
  let { releaseId, sprintId } = scope;
  if (!releaseId && !sprintId && (scope.planId || scope.cycleId)) {
    const plan = scope.planId
      ? await prisma.testPlan.findFirst({ where: { id: scope.planId, projectId } })
      : (await prisma.testCycle.findFirst({ where: { id: scope.cycleId, plan: { projectId } }, include: { plan: true } }))?.plan;
    releaseId = plan?.releaseId ?? undefined;
    sprintId = plan?.sprintId ?? undefined;
  }
  return {
    projectId,
    ...(releaseId ? { releaseId } : {}),
    ...(sprintId ? { sprintId } : {}),
  };
}

export async function computeMetrics(projectId: string, scope: QaScope = {}): Promise<QaMetrics> {
  const where = await ticketScope(projectId, scope);
  const openDefectWhere: Prisma.TicketWhereInput = {
    ...where,
    type: "DEFECT",
    column: { category: { not: "DONE" } },
  };

  const [runs, requirements, coveredRequirements, defectGroups] = await Promise.all([
    runCounts(projectId, scope),
    prisma.ticket.count({ where: { ...where, type: "STORY" } }),
    prisma.ticket.count({ where: { ...where, type: "STORY", testCaseLinks: { some: {} } } }),
    prisma.ticket.groupBy({ by: ["severity"], where: openDefectWhere, _count: { _all: true } }),
  ]);

  const openDefects = { CRITICAL: 0, MAJOR: 0, MINOR: 0, TRIVIAL: 0, NONE: 0 };
  for (const g of defectGroups) openDefects[g.severity ?? "NONE"] = g._count._all;

  // SKIPPED runs are neither a pass nor a fail.
  const executed = runs.PASSED + runs.FAILED + runs.BLOCKED;
  const done = runs.total - runs.NOT_RUN - runs.IN_PROGRESS;

  return {
    runs,
    executed,
    passRate: pct(runs.PASSED, executed),
    progress: pct(done, runs.total),
    requirements,
    coveredRequirements,
    coverage: pct(coveredRequirements, requirements),
    openDefects,
    openDefectsTotal: Object.values(openDefects).reduce((a, b) => a + b, 0),
  };
}

// Open defects of `severity` or worse (null = all severities).
export function openDefectsAtOrAbove(m: QaMetrics, severity: DefectSeverity | null) {
  if (!severity) return m.openDefectsTotal;
  const idx = SEVERITY_ORDER.indexOf(severity);
  return SEVERITY_ORDER.slice(0, idx + 1).reduce((n, s) => n + m.openDefects[s], 0);
}

export function evaluateGates(gates: QualityGate[], m: QaMetrics) {
  return gates.map((gate) => {
    let actual: number;
    let passed: boolean;
    switch (gate.metric) {
      case "MIN_PASS_RATE":
        actual = m.passRate;
        passed = m.executed > 0 && actual >= gate.threshold;
        break;
      case "MIN_COVERAGE":
        actual = m.coverage;
        passed = actual >= gate.threshold;
        break;
      case "MAX_OPEN_DEFECTS":
        actual = openDefectsAtOrAbove(m, gate.severity);
        passed = actual <= gate.threshold;
        break;
    }
    return { gate, actual, passed };
  });
}

export const blockingGatesPass = (evals: ReturnType<typeof evaluateGates>) =>
  evals.every((e) => e.passed || !e.gate.isBlocking);

// Defects opened vs resolved per day for the last `days` days.
export async function defectTrend(projectId: string, days: number, releaseId?: string) {
  return prisma.$queryRaw<{ day: string; opened: number; resolved: number }[]>`
    SELECT to_char(d, 'YYYY-MM-DD') AS day,
      (SELECT count(*) FROM "Ticket" t WHERE t."projectId" = ${projectId} AND t."type" = 'DEFECT'
         AND (${releaseId ?? null}::text IS NULL OR t."releaseId" = ${releaseId ?? null})
         AND t."createdAt" >= d AND t."createdAt" < d + interval '1 day')::int AS opened,
      (SELECT count(*) FROM "Ticket" t WHERE t."projectId" = ${projectId} AND t."type" = 'DEFECT'
         AND (${releaseId ?? null}::text IS NULL OR t."releaseId" = ${releaseId ?? null})
         AND t."resolvedAt" >= d AND t."resolvedAt" < d + interval '1 day')::int AS resolved
    FROM generate_series(current_date - (${days}::int - 1), current_date, interval '1 day') d
    ORDER BY d`;
}

// Kanban card badges: linked tests, how many currently pass, open bugs.
export async function ticketQaSummaries(ticketIds: string[]) {
  const out: Record<string, { testsTotal: number; testsPassed: number; openDefects: number }> = {};
  if (!ticketIds.length) return out;
  const [tests, defects] = await Promise.all([
    prisma.$queryRaw<{ ticketId: string; total: number; passed: number }[]>`
      SELECT ttc."ticketId", count(*)::int AS total,
             count(*) FILTER (WHERE lr.status = 'PASSED')::int AS passed
      FROM "TicketTestCase" ttc
      LEFT JOIN LATERAL (
        SELECT r."status"::text AS status FROM "TestRun" r
        JOIN "TestCycle" c ON c."id" = r."cycleId"
        WHERE r."testCaseId" = ttc."testCaseId"
        ORDER BY c."createdAt" DESC, r."attempt" DESC LIMIT 1
      ) lr ON true
      WHERE ttc."ticketId" = ANY(${ticketIds}::text[])
      GROUP BY ttc."ticketId"`,
    prisma.$queryRaw<{ ticketId: string; n: number }[]>`
      SELECT l."targetId" AS "ticketId", count(*)::int AS n
      FROM "TicketLink" l
      JOIN "Ticket" t ON t."id" = l."sourceId"
      JOIN "ProjectColumn" col ON col."id" = t."columnId"
      WHERE l."type" = 'DEFECT_OF' AND l."targetId" = ANY(${ticketIds}::text[])
        AND col."category" <> 'DONE'
      GROUP BY l."targetId"`,
  ]);
  for (const t of tests) out[t.ticketId] = { testsTotal: t.total, testsPassed: t.passed, openDefects: 0 };
  for (const d of defects) {
    out[d.ticketId] ??= { testsTotal: 0, testsPassed: 0, openDefects: 0 };
    out[d.ticketId].openDefects = d.n;
  }
  return out;
}

// Latest run status per test case (for library list badges).
export async function latestRunStatuses(testCaseIds: string[]) {
  if (!testCaseIds.length) return {} as Record<string, string>;
  const rows = await prisma.$queryRaw<{ testCaseId: string; status: string }[]>`
    SELECT DISTINCT ON (r."testCaseId") r."testCaseId", r."status"::text AS status
    FROM "TestRun" r JOIN "TestCycle" c ON c."id" = r."cycleId"
    WHERE r."testCaseId" = ANY(${testCaseIds}::text[])
    ORDER BY r."testCaseId", c."createdAt" DESC, r."attempt" DESC`;
  return Object.fromEntries(rows.map((r) => [r.testCaseId, r.status])) as Record<string, string>;
}
