import { randomUUID } from 'crypto';
import type { Prisma, PrismaClient, StepResultStatus, TestRunStatus } from '@prisma/client';

type Db = PrismaClient | Prisma.TransactionClient;

export const QA_DEMO_PROJECT = 'Orbit QA Demo';

const daysAgo = (n: number) => new Date(Date.now() - n * 86_400_000);

// Demo data for the QA / testing module: one project with requirements,
// sprints, releases, a test case library, a plan with two cycles of results,
// bugs raised from failed steps, and release quality gates.
// Idempotent: does nothing if the demo project already exists.
export async function seedQaDemo(
  db: Db,
  { workspaceId, managerId, testerId }: { workspaceId: string; managerId: string; testerId: string },
) {
  const existing = await db.project.findFirst({ where: { workspaceId, name: QA_DEMO_PROJECT } });
  if (existing) {
    console.log(`  ↳ QA demo project already exists, skipping`);
    return existing.id;
  }

  // ---- project, board columns, team ----
  const project = await db.project.create({
    data: {
      workspaceId,
      name: QA_DEMO_PROJECT,
      description: 'Example project for the QA module: requirements, test cases, runs, bugs and release gates.',
      icon: '🧪',
      createdById: managerId,
      columns: {
        create: [
          { name: 'To Do', color: '#6B7280', orderIndex: 0, category: 'TODO' },
          { name: 'In Progress', color: '#3B82F6', orderIndex: 1, category: 'IN_PROGRESS' },
          { name: 'In Review', color: '#F59E0B', orderIndex: 2, category: 'IN_PROGRESS' },
          { name: 'Done', color: '#10B981', orderIndex: 3, category: 'DONE' },
        ],
      },
      memberRoles: {
        create: [
          { userId: managerId, role: 'MANAGER' },
          { userId: testerId, role: 'TESTER' },
        ],
      },
    },
    include: { columns: true },
  });
  const P = project.id;
  const col = (name: string) => project.columns.find((c) => c.name === name)!.id;

  // ---- releases & sprints ----
  const novRelease = await db.release.create({
    data: { projectId: P, name: 'November Release', version: 'v1.1.0', status: 'RELEASED', targetDate: daysAgo(12), releasedAt: daysAgo(11), createdById: managerId },
  });
  const decRelease = await db.release.create({
    data: { projectId: P, name: 'December Release', version: 'v1.2.0', status: 'IN_QA', targetDate: daysAgo(-30), description: 'Login and password reset.', createdById: managerId },
  });
  await db.sprint.create({ data: { projectId: P, name: 'Sprint 4', goal: 'Signup flow', status: 'CLOSED', startDate: daysAgo(28), endDate: daysAgo(15) } });
  const sprint5 = await db.sprint.create({ data: { projectId: P, name: 'Sprint 5', goal: 'Login module complete', status: 'ACTIVE', startDate: daysAgo(7), endDate: daysAgo(-7) } });
  const sprint6 = await db.sprint.create({ data: { projectId: P, name: 'Sprint 6', goal: 'Profile settings', status: 'PLANNED', startDate: daysAgo(-7), endDate: daysAgo(-21) } });

  // ---- tickets: feature, requirements, task ----
  let issueNumber = 0;
  const ticket = (data: Omit<Prisma.TicketUncheckedCreateInput, 'projectId' | 'createdById' | 'issueNumber' | 'orderIndex'>) =>
    db.ticket.create({ data: { projectId: P, createdById: managerId, issueNumber: ++issueNumber, orderIndex: issueNumber, ...data } });

  const epic = await ticket({ title: 'Authentication', type: 'EPIC', columnId: col('In Progress'), priority: 'HIGH', releaseId: decRelease.id, description: 'Everything needed for users to sign in safely.' });
  const loginStory = await ticket({ title: 'User can log in with email', type: 'STORY', columnId: col('In Review'), priority: 'HIGH', parentId: epic.id, sprintId: sprint5.id, releaseId: decRelease.id, assigneeId: managerId, storyPoints: 5 });
  const resetStory = await ticket({ title: 'User can reset password', type: 'STORY', columnId: col('In Progress'), priority: 'MEDIUM', parentId: epic.id, sprintId: sprint5.id, releaseId: decRelease.id, storyPoints: 3 });
  // No test cases yet: shows up as "without tests" in the coverage view.
  await ticket({ title: 'User can update profile photo', type: 'STORY', columnId: col('To Do'), priority: 'LOW', sprintId: sprint6.id, storyPoints: 2 });
  await ticket({ title: 'Add DB index on sessions table', type: 'TASK', columnId: col('Done'), priority: 'MEDIUM', sprintId: sprint5.id, resolvedAt: daysAgo(4) });

  // ---- test case library ----
  const authFolder = await db.testFolder.create({ data: { projectId: P, name: 'Authentication', orderIndex: 0 } });
  const loginFolder = await db.testFolder.create({ data: { projectId: P, name: 'Login', parentId: authFolder.id, orderIndex: 0 } });
  const resetFolder = await db.testFolder.create({ data: { projectId: P, name: 'Password Reset', parentId: authFolder.id, orderIndex: 1 } });

  let tcNumber = 0;
  const testCase = async (
    folderId: string,
    title: string,
    priority: 'LOW' | 'MEDIUM' | 'HIGH' | 'URGENT',
    preconditions: string,
    steps: [string, string, string?][],
    requirementId: string,
  ) => {
    const tc = await db.testCase.create({
      data: {
        projectId: P,
        folderId,
        key: `TC-${++tcNumber}`,
        title,
        priority,
        status: 'READY',
        createdById: testerId,
        versions: {
          create: {
            version: 1,
            title,
            preconditions,
            steps: steps.map(([action, expectedResult, testData]) => ({ id: randomUUID(), action, expectedResult, testData: testData ?? null })),
            changeNote: 'Initial version',
            createdById: testerId,
          },
        },
        requirementLinks: { create: { ticketId: requirementId, createdById: testerId } },
      },
      include: { versions: true },
    });
    return { ...tc, version: tc.versions[0], steps: tc.versions[0].steps as { id: string }[] };
  };

  const loggedOut = 'User account ali@test.com exists and is verified. User is logged out.';
  const tc1 = await testCase(loginFolder.id, 'Login with valid email and password', 'HIGH', loggedOut, [
    ['Open the login page', 'Email and password fields and a "Log in" button are visible', 'https://app.orbit.chat/login'],
    ['Enter email and password', 'Text appears in both fields; password is hidden', 'ali@test.com / Pass@123'],
    ['Click "Log in"', 'Loading spinner appears, no error'],
    ['Wait for redirect', 'Dashboard opens and shows "Welcome, Ali"'],
    ['Refresh the page', 'User stays logged in'],
  ], loginStory.id);
  const tc2 = await testCase(loginFolder.id, 'Login with wrong password shows error', 'HIGH', loggedOut, [
    ['Open the login page', 'Login form is visible'],
    ['Enter correct email and a wrong password', 'Fields are filled', 'ali@test.com / wrong123'],
    ['Click "Log in"', 'Error "Invalid email or password" is shown; user stays on the login page'],
  ], loginStory.id);
  const tc3 = await testCase(loginFolder.id, 'Login with unregistered email', 'MEDIUM', 'User is logged out.', [
    ['Enter an email that has no account', 'Field is filled', 'nobody@test.com / Pass@123'],
    ['Click "Log in"', 'Error "Invalid email or password" is shown (no hint that the email does not exist)'],
  ], loginStory.id);
  const tc4 = await testCase(loginFolder.id, 'Login with empty fields', 'MEDIUM', 'User is logged out.', [
    ['Leave email and password empty and click "Log in"', 'Form is not submitted; both fields show "Required"'],
  ], loginStory.id);
  const tc5 = await testCase(resetFolder.id, 'Password reset email is sent', 'HIGH', loggedOut, [
    ['Click "Forgot password?" on the login page', 'Reset form opens'],
    ['Enter the account email and submit', 'Message "Check your inbox" is shown', 'ali@test.com'],
    ['Open the mailbox', 'Reset email arrives within 1 minute with a working link'],
  ], resetStory.id);
  await db.project.update({ where: { id: P }, data: { testCaseCounter: tcNumber } });

  const smoke = await db.testSuite.create({ data: { projectId: P, name: 'Smoke', description: 'Fast checks on every build', createdById: testerId } });
  const regression = await db.testSuite.create({ data: { projectId: P, name: 'Regression', description: 'Full check before a release', createdById: testerId } });
  await db.testSuiteCase.createMany({
    data: [
      ...[tc1, tc2, tc5].map((tc, i) => ({ suiteId: smoke.id, testCaseId: tc.id, orderIndex: i })),
      ...[tc1, tc2, tc3, tc4, tc5].map((tc, i) => ({ suiteId: regression.id, testCaseId: tc.id, orderIndex: i })),
    ],
  });

  // ---- plan, cycles, runs ----
  const plan = await db.testPlan.create({
    data: {
      projectId: P, name: 'v1.2 Regression', description: 'Regression for the December release',
      releaseId: decRelease.id, sprintId: sprint5.id, ownerId: managerId, status: 'ACTIVE',
      startDate: daysAgo(6), endDate: daysAgo(-10), createdById: managerId,
      items: { create: { suiteId: regression.id, orderIndex: 0 } },
    },
  });

  // Creates a run with per-step results; the run status follows the steps.
  const run = async (
    cycleId: string,
    tc: Awaited<ReturnType<typeof testCase>>,
    results: StepResultStatus[],
    status: TestRunStatus,
    executedDaysAgo: number,
    actual?: { step: number; text: string },
  ) => {
    const executed = status !== 'NOT_RUN' && status !== 'IN_PROGRESS';
    const r = await db.testRun.create({
      data: {
        cycleId, testCaseId: tc.id, testCaseVersionId: tc.version.id, assigneeId: testerId,
        status, scheduledFor: daysAgo(executedDaysAgo),
        ...(status !== 'NOT_RUN' ? { startedAt: daysAgo(executedDaysAgo) } : {}),
        ...(executed ? { executedAt: daysAgo(executedDaysAgo), executedById: testerId } : {}),
      },
    });
    const stepResults = await Promise.all(
      results.map((s, i) =>
        db.testStepResult.create({
          data: { runId: r.id, stepId: tc.steps[i].id, stepIndex: i, status: s, actualResult: actual?.step === i ? actual.text : null },
        }),
      ),
    );
    return { run: r, stepResults };
  };

  const cycle1 = await db.testCycle.create({ data: { planId: plan.id, name: 'Cycle 1', buildRef: '#145', environment: 'Staging', status: 'COMPLETED', startDate: daysAgo(6), endDate: daysAgo(4), createdById: managerId } });
  const c1tc1 = await run(cycle1.id, tc1, ['PASS', 'PASS', 'FAIL'], 'FAILED', 5, { step: 2, text: 'App crashes with a white screen after clicking "Log in"' });
  await run(cycle1.id, tc2, ['PASS', 'PASS', 'PASS'], 'PASSED', 5);
  await run(cycle1.id, tc3, ['PASS', 'PASS'], 'PASSED', 5);
  await run(cycle1.id, tc4, ['BLOCKED'], 'BLOCKED', 5, { step: 0, text: 'Blocked by the login crash' });
  const c1tc5 = await run(cycle1.id, tc5, ['PASS', 'PASS', 'FAIL'], 'FAILED', 4, { step: 2, text: 'No email after 10 minutes' });

  const cycle2 = await db.testCycle.create({ data: { planId: plan.id, name: 'Cycle 2', buildRef: '#152', environment: 'Staging', status: 'IN_PROGRESS', startDate: daysAgo(2), endDate: daysAgo(-2), createdById: managerId } });
  await run(cycle2.id, tc1, ['PASS', 'PASS', 'PASS', 'PASS', 'PASS'], 'PASSED', 1);
  await run(cycle2.id, tc2, ['PASS', 'PASS', 'PASS'], 'PASSED', 1);
  await run(cycle2.id, tc3, [], 'NOT_RUN', 0);
  await run(cycle2.id, tc4, ['PASS'], 'PASSED', 1);
  await run(cycle2.id, tc5, [], 'NOT_RUN', 0);

  // ---- bugs raised from failed steps (one fixed, one open) ----
  const bug = async (
    title: string,
    severity: 'CRITICAL' | 'MAJOR' | 'MINOR' | 'TRIVIAL',
    from: Awaited<ReturnType<typeof run>>,
    failedStep: number,
    requirementId: string,
    column: string,
    created: number,
    resolved?: number,
  ) => {
    const t = await ticket({
      title, type: 'DEFECT', severity, priority: severity === 'CRITICAL' ? 'URGENT' : 'HIGH',
      columnId: col(column), assigneeId: managerId, releaseId: decRelease.id, sprintId: sprint5.id,
      description: `Found by a failed test in Cycle 1 (build #145, Staging).`,
      createdAt: daysAgo(created), resolvedAt: resolved !== undefined ? daysAgo(resolved) : null,
    });
    await db.testRunDefect.create({ data: { testRunId: from.run.id, stepResultId: from.stepResults[failedStep].id, ticketId: t.id, createdById: testerId } });
    await db.ticketLink.create({ data: { sourceId: t.id, targetId: requirementId, type: 'DEFECT_OF', createdById: testerId } });
  };
  await bug('Login button crashes the app', 'CRITICAL', c1tc1, 2, loginStory.id, 'Done', 5, 2);
  await bug('Password reset email is not delivered', 'MAJOR', c1tc5, 2, resetStory.id, 'To Do', 4);

  // ---- release quality gates & history ----
  await db.qualityGate.createMany({
    data: [
      { releaseId: decRelease.id, metric: 'MIN_PASS_RATE', threshold: 95, isBlocking: true, description: 'Latest result of every test' },
      { releaseId: decRelease.id, metric: 'MAX_OPEN_DEFECTS', threshold: 0, severity: 'CRITICAL', isBlocking: true },
      { releaseId: decRelease.id, metric: 'MIN_COVERAGE', threshold: 80, isBlocking: false, description: 'Advisory' },
      { releaseId: novRelease.id, metric: 'MIN_PASS_RATE', threshold: 90, isBlocking: true },
    ],
  });
  await db.releaseApproval.create({
    data: {
      releaseId: novRelease.id, approverId: managerId, decision: 'APPROVED', comment: 'All gates green', gatesPassed: true, createdAt: daysAgo(11),
      metricsSnapshot: { passRate: 98, progress: 100, coverage: 90, openDefectsTotal: 0, gates: [] },
    },
  });
  await db.auditLog.createMany({
    data: [
      { projectId: P, entityType: 'TEST_CASE', entityId: tc1.id, actorId: testerId, action: 'CREATED', createdAt: daysAgo(7) },
      { projectId: P, entityType: 'TEST_RUN', entityId: c1tc1.run.id, actorId: testerId, action: 'STATUS_CHANGED', changes: { status: { from: 'NOT_RUN', to: 'FAILED' } }, createdAt: daysAgo(5) },
      { projectId: P, entityType: 'RELEASE', entityId: novRelease.id, actorId: managerId, action: 'APPROVED', changes: { status: { from: 'READY', to: 'APPROVED' } }, createdAt: daysAgo(11) },
    ],
  });

  console.log(`  ↳ QA demo project "${QA_DEMO_PROJECT}" created`);
  return P;
}
