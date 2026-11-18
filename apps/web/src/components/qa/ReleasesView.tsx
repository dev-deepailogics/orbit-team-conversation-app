'use client';

import React, { useState } from 'react';
import type { GateEvaluation, QaMetrics, QualityGate, Release, ReleaseApproval } from '@orbit/types';
import { ArrowLeft, CheckCircle2, Download, Pencil, Plus, Rocket, Send, ShieldCheck, Trash2, XCircle } from 'lucide-react';
import { api } from '../../lib/api';
import { downloadFile, errorMessage, qaPath, useProjectAccess, useQa } from '../../lib/qaApi';
import {
  Btn, Card, Empty, ErrorText, Field, Input, Loading, Modal, Pill, RELEASE_META, RunProgress, SectionHeader, SEVERITIES, SEVERITY_META, Select, TextArea,
  fmtDate, toDateInput, useConfirm,
} from './ui';

interface Readiness {
  release: Release & { gates: QualityGate[]; approvals: ReleaseApproval[]; createdById?: string | null };
  metrics: QaMetrics;
  evaluations: GateEvaluation[];
  gatesPassed: boolean;
  canApprove: boolean;
}

export const gateLabel = (g: Pick<QualityGate, 'metric' | 'threshold' | 'severity'>) =>
  g.metric === 'MIN_PASS_RATE' ? `Pass rate ≥ ${g.threshold}%`
    : g.metric === 'MIN_COVERAGE' ? `Requirement coverage ≥ ${g.threshold}%`
      : `Open ${g.severity ? `${SEVERITY_META[g.severity].label.toLowerCase()}-or-worse ` : ''}bugs ≤ ${g.threshold}`;

export const ReleasesView: React.FC<{ projectId: string }> = ({ projectId }) => {
  const can = useProjectAccess(projectId);
  const releases = useQa<Release[]>(projectId, '/releases');
  const [selected, setSelected] = useState<string | null>(null);
  const [editing, setEditing] = useState<Partial<Release> | null>(null);

  const modal = editing && (
    <ReleaseModal projectId={projectId} release={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); releases.reload(); }} />
  );

  if (selected) {
    return (
      <>
        <ReleaseDetail key={editing ? 'editing' : 'view'} projectId={projectId} releaseId={selected} canQa={can.qa} canManage={can.manage} canWrite={can.write} onBack={() => setSelected(null)} onEdit={(r) => setEditing(r)} />
        {modal}
      </>
    );
  }

  return (
    <div className="p-3 sm:p-6 w-full">
      <SectionHeader
        title="Releases"
        subtitle="Milestones with quality gates. A release can only be approved when every blocking gate passes."
        actions={can.qa && <Btn variant="primary" onClick={() => setEditing({})}><Plus size={13} /> New release</Btn>}
      />
      <ErrorText error={releases.error} />
      {releases.loading ? <Loading /> : !releases.data?.length ? <Empty title="No releases yet" /> : (
        <div className="grid gap-3 md:grid-cols-2">
          {releases.data.map((r) => (
            <Card key={r.id} className="p-4 space-y-1.5" onClick={() => setSelected(r.id)}>
              <div className="flex items-center justify-between gap-2">
                <span className="text-sm font-bold truncate">{r.name}{r.version ? <span className="font-normal opacity-60"> · {r.version}</span> : null}</span>
                <Pill color={RELEASE_META[r.status].color}>{RELEASE_META[r.status].label}</Pill>
              </div>
              <p className="text-[11px] opacity-70">Target {fmtDate(r.targetDate)} · {r._count?.tickets ?? 0} tickets · {r._count?.testPlans ?? 0} test plans</p>
            </Card>
          ))}
        </div>
      )}
      {modal}
    </div>
  );
};

const ReleaseModal: React.FC<{ projectId: string; release: Partial<Release>; onClose: () => void; onSaved: () => void }> = ({ projectId, release, onClose, onSaved }) => {
  const [form, setForm] = useState({ name: release.name ?? '', version: release.version ?? '', description: release.description ?? '', targetDate: toDateInput(release.targetDate), status: release.status ?? 'PLANNED' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    setBusy(true);
    setError(null);
    const body: any = { name: form.name.trim(), version: form.version || null, description: form.description || null, targetDate: form.targetDate || null };
    if (form.status !== release.status && form.status !== 'APPROVED') body.status = form.status;
    try {
      if (release.id) await api.patch(qaPath(projectId, `/releases/${release.id}`), body);
      else await api.post(qaPath(projectId, '/releases'), body);
      onSaved();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal title={release.id ? 'Edit release' : 'New release'} onClose={onClose} footer={<><Btn variant="ghost" onClick={onClose}>Cancel</Btn><Btn variant="primary" busy={busy} disabled={!form.name.trim()} onClick={save}>Save</Btn></>}>
      <ErrorText error={error} />
      <div className="grid grid-cols-2 gap-3">
        <Field label="Name"><Input autoFocus value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="December release" /></Field>
        <Field label="Version"><Input value={form.version} onChange={(e) => setForm({ ...form, version: e.target.value })} placeholder="v1.2.0" /></Field>
        <Field label="Target date"><Input type="date" value={form.targetDate} onChange={(e) => setForm({ ...form, targetDate: e.target.value })} /></Field>
        <Field label="Status" hint="Approval happens through the approval step.">
          <Select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value as any })}>
            <option value="PLANNED">Planned</option>
            <option value="IN_QA">In QA</option>
            <option value="READY">Awaiting approval</option>
            {release.status === 'APPROVED' && <option value="APPROVED">Approved</option>}
            {(release.status === 'APPROVED' || release.status === 'RELEASED') && <option value="RELEASED">Released</option>}
          </Select>
        </Field>
      </div>
      <Field label="Notes"><TextArea rows={3} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></Field>
    </Modal>
  );
};

const Metric: React.FC<{ label: string; value: string; sub?: string; tone?: 'good' | 'bad' }> = ({ label, value, sub, tone }) => (
  <Card className="p-3">
    <p className="text-[10px] font-bold uppercase tracking-wider opacity-60">{label}</p>
    <p className="text-xl font-bold mt-0.5" style={{ color: tone === 'bad' ? '#DC2626' : tone === 'good' ? '#16A34A' : undefined }}>{value}</p>
    {sub && <p className="text-[11px] opacity-70">{sub}</p>}
  </Card>
);

const ReleaseDetail: React.FC<{ projectId: string; releaseId: string; canQa: boolean; canManage: boolean; canWrite: boolean; onBack: () => void; onEdit: (r: Release) => void }> = ({ projectId, releaseId, canQa, canManage, canWrite, onBack, onEdit }) => {
  const data = useQa<Readiness>(projectId, `/releases/${releaseId}/readiness`);
  const [gateModal, setGateModal] = useState<Partial<QualityGate> | null>(null);
  const [decision, setDecision] = useState<'APPROVED' | 'REJECTED' | null>(null);
  const [ask, confirmEl] = useConfirm();
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);

  const act = async (fn: () => Promise<any>, msg?: string) => {
    setError(null);
    setNotice(null);
    try {
      await fn();
      if (msg) setNotice(msg);
      data.reload();
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  if (data.loading) return <Loading />;
  const d = data.data;
  if (!d) return <div className="p-6"><Btn variant="ghost" onClick={onBack}><ArrowLeft size={13} /> Releases</Btn><ErrorText error={data.error} /></div>;
  const { release, metrics: m, evaluations } = d;
  const meta = RELEASE_META[release.status];

  return (
    <div className="p-3 sm:p-6 w-full space-y-4">
      <div className="flex flex-wrap items-center gap-2">
        <Btn variant="ghost" onClick={onBack}><ArrowLeft size={13} /> Releases</Btn>
        <h2 className="text-sm font-bold flex-1 min-w-0 truncate">{release.name}{release.version ? ` · ${release.version}` : ''}</h2>
        <Pill color={meta.color} solid>{meta.label}</Pill>
        <Btn small onClick={() => downloadFile(projectId, `/qa/export.pdf?releaseId=${releaseId}`, 'release.pdf').catch((e) => setError(errorMessage(e)))}><Download size={11} /> PDF</Btn>
        {canQa && <Btn small onClick={() => onEdit(release)}><Pencil size={11} /> Edit</Btn>}
        {canManage && <Btn small variant="ghost" onClick={async () => (await ask('Delete this release? Tickets and plans keep existing.', { title: 'Delete release' })) && act(async () => { await api.delete(qaPath(projectId, `/releases/${releaseId}`)); onBack(); })} aria-label="Delete release"><Trash2 size={12} /></Btn>}
      </div>
      <p className="text-xs opacity-70">Target {fmtDate(release.targetDate)}{release.releasedAt ? ` · released ${fmtDate(release.releasedAt)}` : ''} · {release._count?.tickets ?? 0} tickets · {release._count?.testPlans ?? 0} test plans</p>
      <ErrorText error={error} />
      {notice && <p className="text-xs text-green-700 dark:text-green-400 bg-green-500/10 border border-green-500/20 rounded-lg px-3 py-2">{notice}</p>}

      <div className="grid grid-cols-2 lg:grid-cols-4 gap-3">
        <Metric label="Pass rate" value={`${m.passRate}%`} sub={`${m.runs.PASSED} of ${m.executed} executed`} />
        <Metric label="Progress" value={`${m.progress}%`} sub={`${m.runs.total - m.runs.NOT_RUN - m.runs.IN_PROGRESS} of ${m.runs.total} tests run`} />
        <Metric label="Coverage" value={`${m.coverage}%`} sub={`${m.coveredRequirements} of ${m.requirements} requirements`} />
        <Metric label="Open bugs" value={String(m.openDefectsTotal)} sub={`${m.openDefects.CRITICAL} critical · ${m.openDefects.MAJOR} major`} tone={m.openDefects.CRITICAL ? 'bad' : undefined} />
      </div>
      <Card className="p-3"><RunProgress counts={m.runs} showLegend /></Card>

      <Card className="overflow-hidden">
        <div className="flex items-center justify-between px-3 py-2.5 border-b" style={{ borderColor: 'var(--theme-border)' }}>
          <span className="text-xs font-bold inline-flex items-center gap-1.5"><ShieldCheck size={13} /> Quality gates</span>
          {canQa && <Btn small onClick={() => setGateModal({ metric: 'MIN_PASS_RATE', threshold: 95, isBlocking: true })}><Plus size={11} /> Add gate</Btn>}
        </div>
        {!evaluations.length ? <p className="text-xs p-3 opacity-70">No gates yet. Typical: pass rate ≥ 95%, no open critical bugs, coverage ≥ 80%.</p> : (
          <ul className="divide-y" style={{ borderColor: 'var(--theme-border)' }}>
            {evaluations.map(({ gate, actual, passed }) => (
              <li key={gate.id} className="flex items-center gap-2 px-3 py-2 text-xs" style={{ borderColor: 'var(--theme-border)' }}>
                {passed ? <CheckCircle2 size={14} className="text-green-600 shrink-0" /> : <XCircle size={14} className="text-red-600 shrink-0" />}
                <span className="flex-1">{gateLabel(gate)}{gate.description ? <span className="opacity-60"> — {gate.description}</span> : null}</span>
                <span className="opacity-70">actual {actual}{gate.metric === 'MAX_OPEN_DEFECTS' ? '' : '%'}</span>
                {!gate.isBlocking && <Pill color="#64748B">advisory</Pill>}
                {canQa && (
                  <>
                    <button onClick={() => setGateModal(gate)} className="opacity-50 hover:opacity-100" aria-label="Edit gate"><Pencil size={11} /></button>
                    <button onClick={() => act(() => api.delete(qaPath(projectId, `/releases/${releaseId}/gates/${gate.id}`)))} className="opacity-50 hover:opacity-100" aria-label="Delete gate"><Trash2 size={11} /></button>
                  </>
                )}
              </li>
            ))}
          </ul>
        )}
        <div className="px-3 py-2.5 border-t flex flex-wrap items-center gap-2" style={{ borderColor: 'var(--theme-border)', backgroundColor: 'var(--theme-bg-surface-hover)' }}>
          <span className={`text-xs font-semibold flex-1 ${d.gatesPassed ? 'text-green-700 dark:text-green-400' : 'text-red-700 dark:text-red-400'}`}>
            {d.gatesPassed ? 'All blocking gates pass — ready for approval' : 'Blocked: at least one blocking gate fails'}
          </span>
          {release.status !== 'RELEASED' && canWrite && (release.status === 'PLANNED' || release.status === 'IN_QA') && (
            <Btn small onClick={() => act(() => api.post(qaPath(projectId, `/releases/${releaseId}/request-approval`)), 'Approvers were notified.')}><Send size={11} /> Request approval</Btn>
          )}
          {release.status !== 'RELEASED' && d.canApprove && (
            <>
              <Btn small variant="danger" onClick={() => setDecision('REJECTED')}>Reject</Btn>
              <Btn small variant="primary" disabled={!d.gatesPassed} title={d.gatesPassed ? '' : 'Blocking gates must pass first'} onClick={() => setDecision('APPROVED')}>Approve</Btn>
            </>
          )}
          {release.status === 'APPROVED' && canQa && (
            <Btn small variant="primary" onClick={() => act(() => api.patch(qaPath(projectId, `/releases/${releaseId}`), { status: 'RELEASED' }), 'Marked as released.')}><Rocket size={11} /> Mark released</Btn>
          )}
        </div>
      </Card>

      <Card className="overflow-hidden">
        <div className="px-3 py-2.5 border-b text-xs font-bold" style={{ borderColor: 'var(--theme-border)' }}>Approval history</div>
        {!release.approvals.length ? <p className="text-xs p-3 opacity-70">No decisions yet.</p> : (
          <ul className="divide-y" style={{ borderColor: 'var(--theme-border)' }}>
            {release.approvals.map((a) => (
              <li key={a.id} className="px-3 py-2 text-xs space-y-0.5" style={{ borderColor: 'var(--theme-border)' }}>
                <div className="flex items-center gap-2">
                  <Pill color={a.decision === 'APPROVED' ? '#16A34A' : '#DC2626'} solid>{a.decision.toLowerCase()}</Pill>
                  <b>{a.approver?.displayName ?? 'Unknown'}</b>
                  <span className="opacity-60">{new Date(a.createdAt).toLocaleString()}</span>
                </div>
                {a.comment && <p className="opacity-80">“{a.comment}”</p>}
                <p className="opacity-60">At decision: pass rate {a.metricsSnapshot.passRate}% · coverage {a.metricsSnapshot.coverage}% · {a.metricsSnapshot.openDefectsTotal} open bugs · gates {a.gatesPassed ? 'passed' : 'failed'}</p>
              </li>
            ))}
          </ul>
        )}
      </Card>

      {confirmEl}
      {gateModal && <GateModal projectId={projectId} releaseId={releaseId} gate={gateModal} onClose={() => setGateModal(null)} onSaved={() => { setGateModal(null); data.reload(); }} />}
      {decision && <DecisionModal decision={decision} onClose={() => setDecision(null)} onSubmit={(comment) => act(() => api.post(qaPath(projectId, `/releases/${releaseId}/approvals`), { decision, comment: comment || null }), decision === 'APPROVED' ? 'Release approved.' : 'Release sent back to QA.').then(() => setDecision(null))} />}
    </div>
  );
};

const GateModal: React.FC<{ projectId: string; releaseId: string; gate: Partial<QualityGate>; onClose: () => void; onSaved: () => void }> = ({ projectId, releaseId, gate, onClose, onSaved }) => {
  const [form, setForm] = useState({ metric: gate.metric ?? 'MIN_PASS_RATE', threshold: String(gate.threshold ?? 95), severity: gate.severity ?? 'CRITICAL', isBlocking: gate.isBlocking ?? true, description: gate.description ?? '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    setBusy(true);
    setError(null);
    const body = {
      metric: form.metric,
      threshold: Number(form.threshold),
      severity: form.metric === 'MAX_OPEN_DEFECTS' ? form.severity || null : null,
      isBlocking: form.isBlocking,
      description: form.description || null,
    };
    try {
      if (gate.id) await api.patch(qaPath(projectId, `/releases/${releaseId}/gates/${gate.id}`), body);
      else await api.post(qaPath(projectId, `/releases/${releaseId}/gates`), body);
      onSaved();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  const isDefects = form.metric === 'MAX_OPEN_DEFECTS';
  return (
    <Modal title={gate.id ? 'Edit quality gate' : 'Add quality gate'} onClose={onClose} footer={<><Btn variant="ghost" onClick={onClose}>Cancel</Btn><Btn variant="primary" busy={busy} disabled={form.threshold === '' || Number.isNaN(Number(form.threshold))} onClick={save}>Save</Btn></>}>
      <ErrorText error={error} />
      <Field label="Rule">
        <Select value={form.metric} onChange={(e) => setForm({ ...form, metric: e.target.value as any, threshold: e.target.value === 'MAX_OPEN_DEFECTS' ? '0' : form.threshold })}>
          <option value="MIN_PASS_RATE">Minimum pass rate (%)</option>
          <option value="MIN_COVERAGE">Minimum requirement coverage (%)</option>
          <option value="MAX_OPEN_DEFECTS">Maximum open bugs</option>
        </Select>
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label={isDefects ? 'At most (count)' : 'At least (%)'}><Input type="number" min={0} max={isDefects ? undefined : 100} value={form.threshold} onChange={(e) => setForm({ ...form, threshold: e.target.value })} /></Field>
        {isDefects && (
          <Field label="Severity" hint="This severity and worse">
            <Select value={form.severity ?? ''} onChange={(e) => setForm({ ...form, severity: (e.target.value || null) as any })}>
              <option value="">Any severity</option>
              {SEVERITIES.map((s) => <option key={s} value={s}>{SEVERITY_META[s].label}</option>)}
            </Select>
          </Field>
        )}
      </div>
      <label className="flex items-center gap-2 text-xs"><input type="checkbox" checked={form.isBlocking} onChange={(e) => setForm({ ...form, isBlocking: e.target.checked })} /> Blocking (approval is impossible while this fails)</label>
      <Field label="Note"><Input value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></Field>
    </Modal>
  );
};

const DecisionModal: React.FC<{ decision: 'APPROVED' | 'REJECTED'; onClose: () => void; onSubmit: (comment: string) => void }> = ({ decision, onClose, onSubmit }) => {
  const [comment, setComment] = useState('');
  return (
    <Modal
      title={decision === 'APPROVED' ? 'Approve release' : 'Reject release'}
      onClose={onClose}
      footer={<><Btn variant="ghost" onClick={onClose}>Cancel</Btn><Btn variant={decision === 'APPROVED' ? 'primary' : 'danger'} onClick={() => onSubmit(comment)}>{decision === 'APPROVED' ? 'Approve' : 'Reject'}</Btn></>}
    >
      <p className="text-xs opacity-70">The current metrics and gate results are stored with your decision.</p>
      <Field label="Comment"><TextArea autoFocus rows={3} value={comment} onChange={(e) => setComment(e.target.value)} placeholder={decision === 'REJECTED' ? 'What has to be fixed first?' : 'Optional'} /></Field>
    </Modal>
  );
};
