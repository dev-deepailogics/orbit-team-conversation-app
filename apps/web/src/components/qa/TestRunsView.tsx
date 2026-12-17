'use client';

import React, { useMemo, useState } from 'react';
import type { Release, Sprint, TestCase, TestCycle, TestPlan, TestRun, TestSuite, WorkspaceMember } from '@orbit/types';
import { ArrowLeft, Bug, Download, Pencil, Plus, RefreshCw, Trash2 } from 'lucide-react';
import { api } from '../../lib/api';
import { downloadFile, errorMessage, qaPath, useProjectAccess, useQa } from '../../lib/qaApi';
import {
  Btn, Card, Empty, ErrorText, Field, Input, Loading, Modal, Pill, RunBadge, RunProgress, SectionHeader, Select, TextArea,
  fmtDate, memberOptions, toDateInput, useConfirm, Checkbox,
} from './ui';
import { RunExecution } from './RunExecution';

type PlanRow = TestPlan & { cycles: TestCycle[]; _count?: { items: number } };
type RunRow = TestRun & { _count?: { defects: number } };

// `view="mine"` renders the tester's own queue (Testing → My Tests);
// the default renders plans → cycles → runs (Testing → Test Runs).
export const TestRunsView: React.FC<{ projectId: string; members: WorkspaceMember[]; view?: 'plans' | 'mine' }> = ({ projectId, members, view = 'plans' }) => {
  const can = useProjectAccess(projectId);
  const [planId, setPlanId] = useState<string | null>(null);
  const [runId, setRunId] = useState<string | null>(null);

  return (
    <div className="p-3 sm:p-6 w-full">
      {view === 'mine' ? (
        <MyRuns projectId={projectId} onOpenRun={setRunId} />
      ) : planId ? (
        <PlanDetail projectId={projectId} planId={planId} members={members} canQa={can.qa} onBack={() => setPlanId(null)} onOpenRun={setRunId} />
      ) : (
        <PlanList projectId={projectId} members={members} canQa={can.qa} onOpen={setPlanId} />
      )}
      {runId && <RunExecution projectId={projectId} runId={runId} members={members} onClose={() => setRunId(null)} onOpenRun={setRunId} />}
    </div>
  );
};

// ---- plans ----
const PlanList: React.FC<{ projectId: string; members: WorkspaceMember[]; canQa: boolean; onOpen: (id: string) => void }> = ({ projectId, members, canQa, onOpen }) => {
  const plans = useQa<PlanRow[]>(projectId, '/test-plans');
  const [creating, setCreating] = useState(false);
  return (
    <>
      <SectionHeader
        title="Test plans"
        subtitle="A plan groups the tests for a release or sprint. Each cycle runs them once against a build."
        actions={canQa && <Btn variant="primary" onClick={() => setCreating(true)}><Plus size={13} /> New plan</Btn>}
      />
      <ErrorText error={plans.error} />
      {plans.loading ? <Loading /> : !plans.data?.length ? (
        <Empty title="No test plans yet">{canQa ? 'Create a plan, add test cases or suites, then start a cycle.' : 'A QA lead or manager creates plans.'}</Empty>
      ) : (
        <div className="grid gap-3 md:grid-cols-2">
          {plans.data.map((p) => {
            const latest = p.cycles[0];
            return (
              <Card key={p.id} className="p-4 space-y-2" onClick={() => onOpen(p.id)}>
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="text-sm font-bold truncate">{p.name}</p>
                    <p className="text-[11px] opacity-70">
                      {p.release ? `Release ${p.release.name}` : p.sprint ? p.sprint.name : 'No release/sprint'} · {p._count?.items ?? 0} items · {p.cycles.length} cycles
                    </p>
                  </div>
                  <Pill color={p.status === 'ACTIVE' ? '#16A34A' : '#64748B'}>{p.status.toLowerCase()}</Pill>
                </div>
                {latest ? (
                  <>
                    <p className="text-[11px] opacity-70">Latest: {latest.name}{latest.buildRef ? ` · ${latest.buildRef}` : ''}</p>
                    <RunProgress counts={latest.counts} showLegend />
                  </>
                ) : <p className="text-[11px] opacity-60">No cycle started yet</p>}
              </Card>
            );
          })}
        </div>
      )}
      {creating && <PlanModal projectId={projectId} members={members} onClose={() => setCreating(false)} onSaved={(id) => { setCreating(false); onOpen(id); }} />}
    </>
  );
};

const PlanModal: React.FC<{ projectId: string; members: WorkspaceMember[]; plan?: TestPlan; onClose: () => void; onSaved: (id: string) => void }> = ({ projectId, members, plan, onClose, onSaved }) => {
  const releases = useQa<Release[]>(projectId, '/releases');
  const sprints = useQa<Sprint[]>(projectId, '/sprints');
  const [form, setForm] = useState({
    name: plan?.name ?? '',
    description: plan?.description ?? '',
    releaseId: plan?.releaseId ?? '',
    sprintId: plan?.sprintId ?? '',
    ownerId: plan?.ownerId ?? '',
    status: plan?.status ?? 'ACTIVE',
    startDate: toDateInput(plan?.startDate),
    endDate: toDateInput(plan?.endDate),
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    setBusy(true);
    setError(null);
    const body = { ...form, description: form.description || null, releaseId: form.releaseId || null, sprintId: form.sprintId || null, ownerId: form.ownerId || null, startDate: form.startDate || null, endDate: form.endDate || null };
    try {
      const res = plan ? await api.patch(qaPath(projectId, `/test-plans/${plan.id}`), body) : await api.post(qaPath(projectId, '/test-plans'), body);
      onSaved(res.data.id);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={plan ? 'Edit test plan' : 'New test plan'} onClose={onClose} footer={<><Btn variant="ghost" onClick={onClose}>Cancel</Btn><Btn variant="primary" busy={busy} disabled={!form.name.trim()} onClick={save}>Save</Btn></>}>
      <ErrorText error={error} />
      <Field label="Name"><Input autoFocus value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="v1.2 regression" /></Field>
      <Field label="Description"><TextArea rows={2} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Release">
          <Select value={form.releaseId} onChange={(e) => setForm({ ...form, releaseId: e.target.value })}>
            <option value="">None</option>
            {(releases.data ?? []).map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </Select>
        </Field>
        <Field label="Sprint">
          <Select value={form.sprintId} onChange={(e) => setForm({ ...form, sprintId: e.target.value })}>
            <option value="">None</option>
            {(sprints.data ?? []).map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </Select>
        </Field>
        <Field label="Owner">
          <Select value={form.ownerId} onChange={(e) => setForm({ ...form, ownerId: e.target.value })}>
            <option value="">Me</option>
            {memberOptions(members).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </Select>
        </Field>
        <Field label="Status">
          <Select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value as any })}>
            {['DRAFT', 'ACTIVE', 'COMPLETED', 'ARCHIVED'].map((s) => <option key={s} value={s}>{s.toLowerCase()}</option>)}
          </Select>
        </Field>
        <Field label="Start"><Input type="date" value={form.startDate} onChange={(e) => setForm({ ...form, startDate: e.target.value })} /></Field>
        <Field label="End"><Input type="date" value={form.endDate} onChange={(e) => setForm({ ...form, endDate: e.target.value })} /></Field>
      </div>
    </Modal>
  );
};

const PlanDetail: React.FC<{ projectId: string; planId: string; members: WorkspaceMember[]; canQa: boolean; onBack: () => void; onOpenRun: (id: string) => void }> = ({ projectId, planId, members, canQa, onBack, onOpenRun }) => {
  const plan = useQa<TestPlan & { cycles: TestCycle[] }>(projectId, `/test-plans/${planId}`);
  const [cycleId, setCycleId] = useState<string | null>(null);
  const [modal, setModal] = useState<'edit' | 'scope' | 'cycle' | null>(null);
  const [ask, confirmEl] = useConfirm();
  const [error, setError] = useState<string | null>(null);
  const p = plan.data;
  // A just-created (or just-deleted) cycle may not be in the list yet: fall back to the first one
  // until the reload brings it in, rather than rendering a cycle that isn't there.
  const activeCycleRow = p?.cycles.find((c) => c.id === cycleId) ?? p?.cycles[0] ?? null;
  const activeCycle = activeCycleRow?.id ?? null;

  const removePlan = async () => {
    if (!(await ask('Delete this plan with all its cycles and results?', { title: 'Delete test plan' }))) return;
    try {
      await api.delete(qaPath(projectId, `/test-plans/${planId}`));
      onBack();
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  if (plan.loading) return <Loading />;
  if (!p) return <ErrorText error={plan.error ?? 'Plan not found'} />;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Btn variant="ghost" onClick={onBack}><ArrowLeft size={13} /> Plans</Btn>
        <h2 className="text-sm font-bold flex-1 min-w-0 truncate">{p.name}</h2>
        {canQa && (
          <>
            <Btn small onClick={() => setModal('scope')}>Edit scope ({p.items?.length ?? 0})</Btn>
            <Btn small onClick={() => setModal('edit')}><Pencil size={11} /> Edit</Btn>
            <Btn small variant="ghost" onClick={removePlan} aria-label="Delete plan"><Trash2 size={12} /></Btn>
          </>
        )}
      </div>
      <p className="text-xs opacity-70">
        {p.release ? `Release ${p.release.name}` : 'No release'} · {p.sprint?.name ?? 'No sprint'} · Owner {p.owner?.displayName ?? '—'} · {fmtDate(p.startDate)} – {fmtDate(p.endDate)}
      </p>
      <ErrorText error={error} />

      <div className="flex flex-wrap items-center gap-2">
        <span className="text-xs font-bold uppercase tracking-wider opacity-60">Cycles</span>
        {canQa && <Btn small variant="primary" onClick={() => setModal('cycle')}><Plus size={11} /> New cycle</Btn>}
      </div>
      {!p.cycles.length ? (
        <Empty title="No cycles yet">{p.items?.length ? 'Start a cycle to create a run for every test in this plan.' : 'First add test cases or suites with "Edit scope".'}</Empty>
      ) : (
        <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {p.cycles.map((c) => (
            <Card key={c.id} className="p-3 space-y-1.5" active={c.id === activeCycle} onClick={() => setCycleId(c.id)}>
              <div className="flex items-center justify-between gap-2">
                <span className="text-xs font-bold truncate">{c.name}</span>
                <Pill color={c.status === 'COMPLETED' ? '#16A34A' : c.status === 'IN_PROGRESS' ? '#3B82F6' : '#64748B'}>{c.status.toLowerCase().replace('_', ' ')}</Pill>
              </div>
              <p className="text-[11px] opacity-70">{[c.buildRef, c.environment].filter(Boolean).join(' · ') || 'No build info'}</p>
              <RunProgress counts={c.counts} />
              <p className="text-[10px] opacity-60">{c.counts?.total ?? 0} tests · {c.counts?.PASSED ?? 0} passed · {c.counts?.FAILED ?? 0} failed</p>
            </Card>
          ))}
        </div>
      )}

      {activeCycleRow && <CycleRuns key={activeCycleRow.id} projectId={projectId} cycle={activeCycleRow} members={members} canQa={canQa} onOpenRun={onOpenRun} onChanged={plan.reload} planHasScope={(p?.items?.length ?? 0) > 0} />}

      {confirmEl}
      {modal === 'edit' && <PlanModal projectId={projectId} members={members} plan={p} onClose={() => setModal(null)} onSaved={() => { setModal(null); plan.reload(); }} />}
      {modal === 'scope' && <ScopeModal projectId={projectId} plan={p} onClose={() => setModal(null)} onSaved={() => { setModal(null); plan.reload(); }} />}
      {modal === 'cycle' && <CycleModal projectId={projectId} planId={planId} members={members} onClose={() => setModal(null)} onSaved={(id) => { setModal(null); setCycleId(id); plan.reload(); }} />}
    </div>
  );
};

const ScopeModal: React.FC<{ projectId: string; plan: TestPlan; onClose: () => void; onSaved: () => void }> = ({ projectId, plan, onClose, onSaved }) => {
  const suites = useQa<TestSuite[]>(projectId, '/test-suites');
  const cases = useQa<TestCase[]>(projectId, '/test-cases');
  const [suiteIds, setSuiteIds] = useState(new Set((plan.items ?? []).filter((i) => i.suiteId).map((i) => i.suiteId!)));
  const [caseIds, setCaseIds] = useState(new Set((plan.items ?? []).filter((i) => i.testCaseId).map((i) => i.testCaseId!)));
  const [filter, setFilter] = useState('');
  const [newSuite, setNewSuite] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const toggle = (set: Set<string>, setter: (s: Set<string>) => void, id: string) => {
    const next = new Set(set);
    next.has(id) ? next.delete(id) : next.add(id);
    setter(next);
  };
  const shown = (cases.data ?? []).filter((c) => !filter || `${c.key} ${c.title}`.toLowerCase().includes(filter.toLowerCase()));
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.put(qaPath(projectId, `/test-plans/${plan.id}/items`), { suiteIds: Array.from(suiteIds), testCaseIds: Array.from(caseIds) });
      onSaved();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  // Save the currently ticked cases as a reusable suite.
  const saveAsSuite = async () => {
    if (!newSuite.trim() || !caseIds.size) return;
    try {
      const s = await api.post(qaPath(projectId, '/test-suites'), { name: newSuite.trim() });
      await api.put(qaPath(projectId, `/test-suites/${s.data.id}/cases`), { testCaseIds: Array.from(caseIds) });
      setNewSuite('');
      suites.reload();
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  return (
    <Modal wide title={`Scope of "${plan.name}"`} onClose={onClose} footer={<><Btn variant="ghost" onClick={onClose}>Cancel</Btn><Btn variant="primary" busy={busy} onClick={save}>Save scope</Btn></>}>
      <ErrorText error={error} />
      <p className="text-xs opacity-70">Pick whole suites and/or single test cases. New cycles create one run per test (duplicates and deprecated cases are skipped).</p>
      <div>
        <span className="block text-[11px] font-semibold uppercase tracking-wider mb-1.5 opacity-70">Suites</span>
        {!suites.data?.length ? <p className="text-xs opacity-60">No suites yet. Tick cases below and save them as a suite.</p> : (
          <div className="flex flex-wrap gap-2">
            {suites.data.map((s) => (
              <label key={s.id} className="inline-flex items-center gap-1.5 text-xs border rounded-lg px-2 py-1 cursor-pointer" style={{ borderColor: 'var(--theme-border)' }}>
                <Checkbox checked={suiteIds.has(s.id)} onChange={() => toggle(suiteIds, setSuiteIds, s.id)} /> {s.name} <span className="opacity-60">({s._count?.cases ?? 0})</span>
              </label>
            ))}
          </div>
        )}
      </div>
      <div>
        <div className="flex flex-wrap items-center gap-2 mb-1.5">
          <span className="text-[11px] font-semibold uppercase tracking-wider opacity-70">Test cases ({caseIds.size} selected)</span>
          <Input value={filter} onChange={(e) => setFilter(e.target.value)} placeholder="Filter" className="!w-48 text-xs" />
        </div>
        <div className="max-h-64 overflow-y-auto rounded-lg border divide-y" style={{ borderColor: 'var(--theme-border)' }}>
          {cases.loading ? <Loading /> : shown.map((c) => (
            <label key={c.id} className="flex items-center gap-2 px-2.5 py-1.5 text-xs cursor-pointer" style={{ borderColor: 'var(--theme-border)' }}>
              <Checkbox checked={caseIds.has(c.id)} onChange={() => toggle(caseIds, setCaseIds, c.id)} />
              <span className="font-mono w-14 shrink-0">{c.key}</span>
              <span className="truncate flex-1">{c.title}</span>
              {c.status !== 'READY' && <Pill color="#64748B">{c.status.toLowerCase()}</Pill>}
            </label>
          ))}
        </div>
        <div className="flex gap-2 mt-2">
          <Input value={newSuite} onChange={(e) => setNewSuite(e.target.value)} placeholder="Save ticked cases as suite…" className="text-xs" />
          <Btn small disabled={!newSuite.trim() || !caseIds.size} onClick={saveAsSuite}>Save suite</Btn>
        </div>
      </div>
    </Modal>
  );
};

const CycleModal: React.FC<{ projectId: string; planId: string; members: WorkspaceMember[]; onClose: () => void; onSaved: (id: string) => void }> = ({ projectId, planId, members, onClose, onSaved }) => {
  const [form, setForm] = useState({ name: '', buildRef: '', environment: '', startDate: '', endDate: '', defaultAssigneeId: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await api.post(qaPath(projectId, `/test-plans/${planId}/cycles`), {
        name: form.name.trim(),
        buildRef: form.buildRef || null,
        environment: form.environment || null,
        startDate: form.startDate || null,
        endDate: form.endDate || null,
        defaultAssigneeId: form.defaultAssigneeId || null,
      });
      onSaved(res.data.id);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title="New test cycle" onClose={onClose} footer={<><Btn variant="ghost" onClick={onClose}>Cancel</Btn><Btn variant="primary" busy={busy} disabled={!form.name.trim()} onClick={save}>Start cycle</Btn></>}>
      <ErrorText error={error} />
      <Field label="Name"><Input autoFocus value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Cycle 1" /></Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Build"><Input value={form.buildRef} onChange={(e) => setForm({ ...form, buildRef: e.target.value })} placeholder="#145" /></Field>
        <Field label="Environment"><Input value={form.environment} onChange={(e) => setForm({ ...form, environment: e.target.value })} placeholder="Staging" /></Field>
        <Field label="Start"><Input type="date" value={form.startDate} onChange={(e) => setForm({ ...form, startDate: e.target.value })} /></Field>
        <Field label="End"><Input type="date" value={form.endDate} onChange={(e) => setForm({ ...form, endDate: e.target.value })} /></Field>
      </div>
      <Field label="Assign all runs to" hint="You can reassign individual runs later.">
        <Select value={form.defaultAssigneeId} onChange={(e) => setForm({ ...form, defaultAssigneeId: e.target.value })}>
          <option value="">Nobody yet</option>
          {memberOptions(members).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
        </Select>
      </Field>
    </Modal>
  );
};

const CycleRuns: React.FC<{ projectId: string; cycle: TestCycle; members: WorkspaceMember[]; canQa: boolean; onOpenRun: (id: string) => void; onChanged: () => void; planHasScope?: boolean }> = ({ projectId, cycle, members, canQa, onOpenRun, onChanged, planHasScope = true }) => {
  const runs = useQa<RunRow[]>(projectId, `/test-runs?cycleId=${cycle.id}`);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [showAll, setShowAll] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Latest attempt per test case unless "show all attempts".
  const rows = useMemo(() => {
    if (showAll) return runs.data ?? [];
    const seen = new Set<string>();
    return (runs.data ?? []).filter((r) => (seen.has(r.testCaseId) ? false : (seen.add(r.testCaseId), true)));
  }, [runs.data, showAll]);

  const act = async (fn: () => Promise<any>) => {
    setError(null);
    try {
      await fn();
      runs.reload();
      onChanged();
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  return (
    <Card className="overflow-hidden">
      <div className="flex flex-wrap items-center gap-2 px-3 py-2.5 border-b" style={{ borderColor: 'var(--theme-border)' }}>
        <span className="text-xs font-bold flex-1">{cycle.name} · runs</span>
        <label className="text-[11px] inline-flex items-center gap-1 opacity-80"><Checkbox checked={showAll} onChange={(e) => setShowAll(e.target.checked)} /> all attempts</label>
        <Btn small variant="ghost" onClick={() => downloadFile(projectId, `/qa/export.csv?report=runs&cycleId=${cycle.id}`, 'runs.csv').catch((e) => setError(errorMessage(e)))}><Download size={11} /> CSV</Btn>
        {canQa && (
          <>
            <Btn small variant="ghost" onClick={() => act(() => api.post(qaPath(projectId, `/test-cycles/${cycle.id}/sync`)))} title="Add runs for cases added to the plan later"><RefreshCw size={11} /> Sync</Btn>
            <Select className="!w-36 text-[11px]" value={cycle.status} onChange={(e) => act(() => api.patch(qaPath(projectId, `/test-cycles/${cycle.id}`), { status: e.target.value }))}>
              <option value="PLANNED">Planned</option>
              <option value="IN_PROGRESS">In progress</option>
              <option value="COMPLETED">Completed</option>
            </Select>
          </>
        )}
      </div>
      {canQa && selected.size > 0 && (
        <div className="flex flex-wrap items-center gap-2 px-3 py-2 border-b text-xs" style={{ borderColor: 'var(--theme-border)', backgroundColor: 'var(--theme-bg-surface-hover)' }}>
          <span className="font-semibold">{selected.size} selected</span>
          <Select className="!w-48 text-xs" value="" onChange={(e) => {
            const v = e.target.value;
            if (!v) return;
            act(() => api.patch(qaPath(projectId, '/test-runs/assign'), { runIds: Array.from(selected), assigneeId: v === 'none' ? null : v })).then(() => setSelected(new Set()));
          }}>
            <option value="">Assign to…</option>
            <option value="none">Unassigned</option>
            {memberOptions(members).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </Select>
        </div>
      )}
      <ErrorText error={error || runs.error} />
      {runs.loading ? <Loading /> : !rows.length ? <p className="text-xs p-4 opacity-60">{planHasScope ? 'No runs in this cycle. Click Sync to add runs for the tests in this plan.' : 'No runs yet because this plan has no tests. Click "Edit scope" at the top, add test cases, then click Sync here.'}</p> : (
        <div className="divide-y" style={{ borderColor: 'var(--theme-border)' }}>
          {rows.map((r) => (
            <div key={r.id} className="flex items-center gap-2 px-3 py-2 text-xs hover:bg-black/[0.03] dark:hover:bg-white/[0.03]" style={{ borderColor: 'var(--theme-border)' }}>
              {canQa && <Checkbox checked={selected.has(r.id)} onChange={() => setSelected((s) => { const n = new Set(s); n.has(r.id) ? n.delete(r.id) : n.add(r.id); return n; })} />}
              <button onClick={() => onOpenRun(r.id)} className="flex-1 min-w-0 flex items-center gap-2 text-left">
                <span className="font-mono font-semibold w-14 shrink-0">{r.testCase?.key}</span>
                <span className="truncate flex-1">{r.testCase?.title}</span>
                {r.attempt > 1 && <Pill color="#64748B">attempt {r.attempt}</Pill>}
                {!!r._count?.defects && <Pill color="#DC2626"><Bug size={10} /> {r._count.defects}</Pill>}
                <RunBadge status={r.status} />
                <span className="hidden sm:inline w-28 truncate text-right opacity-70">{r.assignee?.displayName ?? 'Unassigned'}</span>
              </button>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
};

const MyRuns: React.FC<{ projectId: string; onOpenRun: (id: string) => void }> = ({ projectId, onOpenRun }) => {
  const runs = useQa<RunRow[]>(projectId, '/test-runs?mine=1');
  const open = (runs.data ?? []).filter((r) => r.status === 'NOT_RUN' || r.status === 'IN_PROGRESS');
  const done = (runs.data ?? []).filter((r) => !open.includes(r));
  const list = (rows: RunRow[]) => rows.map((r) => (
    <button key={r.id} onClick={() => onOpenRun(r.id)} className="w-full flex items-center gap-2 px-3 py-2 text-xs text-left border-b last:border-b-0 hover:bg-black/[0.03] dark:hover:bg-white/[0.03]" style={{ borderColor: 'var(--theme-border)' }}>
      <span className="font-mono font-semibold w-14 shrink-0">{r.testCase?.key}</span>
      <span className="truncate flex-1">{r.testCase?.title}</span>
      <span className="hidden sm:inline opacity-70 truncate max-w-[40%]">{r.cycle?.plan?.name} · {r.cycle?.name}</span>
      <RunBadge status={r.status} />
    </button>
  ));
  if (runs.loading) return <Loading />;
  return (
    <div className="space-y-4">
      <SectionHeader title="My tests" subtitle="Runs assigned to you in cycles that are not completed." />
      <ErrorText error={runs.error} />
      {!runs.data?.length ? <Empty title="Nothing assigned to you" /> : (
        <>
          <Card className="overflow-hidden"><div className="px-3 py-2 text-xs font-bold border-b" style={{ borderColor: 'var(--theme-border)' }}>To do ({open.length})</div>{list(open)}</Card>
          {done.length > 0 && <Card className="overflow-hidden"><div className="px-3 py-2 text-xs font-bold border-b" style={{ borderColor: 'var(--theme-border)' }}>Done ({done.length})</div>{list(done)}</Card>}
        </>
      )}
    </div>
  );
};
