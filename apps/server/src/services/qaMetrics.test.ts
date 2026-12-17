import { it } from 'node:test';
import assert from 'node:assert/strict';
import { evaluateGates, blockingGatesPass, openDefectsAtOrAbove, type QaMetrics } from './qaMetrics.js';
import { deriveRunStatus } from '../routes/qa/execution.js';
import { roleCan, legacyRole } from '../utils/projectAccess.js';

const metrics = (over: Partial<QaMetrics> = {}): QaMetrics => ({
  runs: { total: 10, NOT_RUN: 1, IN_PROGRESS: 0, PASSED: 8, FAILED: 1, BLOCKED: 0, SKIPPED: 0 },
  executed: 9,
  passRate: 88.9,
  progress: 90,
  requirements: 5,
  coveredRequirements: 4,
  coverage: 80,
  openDefects: { CRITICAL: 1, MAJOR: 2, MINOR: 3, TRIVIAL: 0, NONE: 1 },
  openDefectsTotal: 7,
  ...over,
});

const gate = (metric: any, threshold: number, extra: any = {}) =>
  ({ id: metric, releaseId: 'r', metric, threshold, severity: null, isBlocking: true, description: null, createdAt: new Date(), updatedAt: new Date(), ...extra });

it('derives run status from step results', () => {
  assert.equal(deriveRunStatus(3, ['NOT_RUN', 'NOT_RUN', 'NOT_RUN']), 'NOT_RUN');
  assert.equal(deriveRunStatus(3, ['PASS', 'NOT_RUN', 'NOT_RUN']), 'IN_PROGRESS');
  assert.equal(deriveRunStatus(3, ['PASS', 'PASS', 'PASS']), 'PASSED');
  assert.equal(deriveRunStatus(3, ['PASS', 'BLOCKED', 'NOT_RUN']), 'BLOCKED');
  assert.equal(deriveRunStatus(3, ['PASS', 'BLOCKED', 'FAIL']), 'FAILED'); // fail wins
  assert.equal(deriveRunStatus(0, []), 'NOT_RUN'); // case without steps is set manually
});

it('counts open defects at or above a severity', () => {
  const m = metrics();
  assert.equal(openDefectsAtOrAbove(m, 'CRITICAL'), 1);
  assert.equal(openDefectsAtOrAbove(m, 'MAJOR'), 3);
  assert.equal(openDefectsAtOrAbove(m, 'TRIVIAL'), 6); // NONE (unset severity) excluded
  assert.equal(openDefectsAtOrAbove(m, null), 7);
});

it('evaluates release quality gates', () => {
  const evals = evaluateGates(
    [gate('MIN_PASS_RATE', 85), gate('MIN_COVERAGE', 90), gate('MAX_OPEN_DEFECTS', 0, { severity: 'CRITICAL' })],
    metrics(),
  );
  assert.deepEqual(evals.map((e) => [e.gate.metric, e.actual, e.passed]), [
    ['MIN_PASS_RATE', 88.9, true],
    ['MIN_COVERAGE', 80, false],
    ['MAX_OPEN_DEFECTS', 1, false],
  ]);
  assert.equal(blockingGatesPass(evals), false);

  // Non-blocking failures do not block approval.
  const soft = evaluateGates([gate('MIN_COVERAGE', 90, { isBlocking: false })], metrics());
  assert.equal(blockingGatesPass(soft), true);

  // Nothing executed yet: a pass-rate gate cannot pass.
  const empty = evaluateGates([gate('MIN_PASS_RATE', 0)], metrics({ executed: 0, passRate: 0 }));
  assert.equal(empty[0].passed, false);
});

it('maps project roles to allowed actions', () => {
  assert.ok(roleCan('VIEWER', 'view'));
  assert.ok(!roleCan('VIEWER', 'write'));
  assert.ok(roleCan('TESTER', 'write'));
  assert.ok(!roleCan('TESTER', 'qa'));
  assert.ok(roleCan('QA_LEAD', 'qa'));
  assert.ok(!roleCan('QA_LEAD', 'manage'));
  assert.ok(roleCan('MANAGER', 'manage'));
  assert.ok(!roleCan(null, 'view'));
});

it('reads legacy JSON membership by uid or name', () => {
  const project = { assignedEmployees: [{ uid: 'u1', name: 'Ali' }, 'Bilal'], selectedManagers: [{ uid: 'u9', name: 'Hina' }] } as any;
  assert.equal(legacyRole(project, 'u1', 'someone'), 'DEVELOPER');
  assert.equal(legacyRole(project, 'u2', 'bilal'), 'DEVELOPER');
  assert.equal(legacyRole(project, 'u9', 'x'), 'MANAGER');
  assert.equal(legacyRole(project, 'u3', 'sara'), null);
});
