'use client';

import React, { useState } from 'react';
import type { DefectSeverity, StepResultStatus, TestRun, TestStepResult, WorkspaceMember } from '@orbit/types';
import {
  Ban, Bug, Check, CheckCheck, ExternalLink, FileText, FlaskConical, Layers, Link2, Paperclip, RotateCcw, Server, SkipForward, Trash2, User, X,
} from 'lucide-react';
import { api } from '../../lib/api';
import { errorMessage, qaPath, uploadEvidence, useProjectAccess, useQa } from '../../lib/qaApi';
import { Btn, ErrorText, Field, Input, Loading, Modal, Pill, RUN_META, SEVERITIES, SEVERITY_META, STEP_META, Select, TextArea, memberOptions } from './ui';
import { HistoryList } from './TestCasesView';

const STEP_BUTTONS: { status: StepResultStatus; icon: any }[] = [
  { status: 'PASS', icon: Check },
  { status: 'FAIL', icon: X },
  { status: 'BLOCKED', icon: Ban },
];
const STEP_ICON: Record<StepResultStatus, any> = { PASS: Check, FAIL: X, BLOCKED: Ban, NOT_RUN: null };

const muted = { color: 'var(--theme-text-muted)' };
const border = { borderColor: 'var(--theme-border)' };

const Chip: React.FC<{ icon: any; children: React.ReactNode }> = ({ icon: Icon, children }) => (
  <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md text-[11px] border" style={{ ...border, ...muted, backgroundColor: 'var(--theme-bg-surface-hover)' }}>
    <Icon size={11} /> {children}
  </span>
);

const SectionTitle: React.FC<{ children: React.ReactNode; right?: React.ReactNode }> = ({ children, right }) => (
  <div className="flex items-center justify-between mb-2">
    <span className="text-[11px] font-semibold uppercase tracking-wider" style={muted}>{children}</span>
    {right}
  </div>
);

export const RunExecution: React.FC<{
  projectId: string;
  runId: string;
  members: WorkspaceMember[];
  onClose: () => void;
  onOpenRun: (id: string) => void;
}> = ({ projectId, runId, members, onClose, onOpenRun }) => {
  const can = useProjectAccess(projectId);
  const run = useQa<TestRun>(projectId, `/test-runs/${runId}`);
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [bugFor, setBugFor] = useState<TestStepResult | 'run' | null>(null);
  const [tab, setTab] = useState<'steps' | 'history'>('steps');
  const [link, setLink] = useState({ url: '', kind: 'BUILD' });
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const r = run.data;

  const act = async (key: string, fn: () => Promise<any>) => {
    setError(null);
    setBusy(key);
    try {
      await fn();
      await run.reload();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(null);
    }
  };

  const putStep = (stepId: string, status: StepResultStatus, actualResult?: string | null) =>
    api.put(qaPath(projectId, `/test-runs/${runId}/steps/${stepId}`), {
      status,
      actualResult: actualResult !== undefined ? actualResult : drafts[stepId] ?? r?.stepResults?.find((s) => s.stepId === stepId)?.actualResult ?? null,
    });

  const saveActual = (stepId: string) => {
    const result = r?.stepResults?.find((s) => s.stepId === stepId);
    const value = drafts[stepId];
    if (value === undefined || value === (result?.actualResult ?? '')) return;
    act(`actual-${stepId}`, () => putStep(stepId, result?.status ?? 'NOT_RUN', value || null));
  };

  if (run.loading) return <Modal wide title="Test run" onClose={onClose}><Loading /></Modal>;
  if (!r) return <Modal title="Test run" onClose={onClose}><ErrorText error={run.error ?? 'Run not found'} /></Modal>;

  const steps = r.testCaseVersion?.steps ?? [];
  const resultFor = (stepId: string) => r.stepResults?.find((s) => s.stepId === stepId);
  const statusOf = (stepId: string): StepResultStatus => resultFor(stepId)?.status ?? 'NOT_RUN';
  const counts = { PASS: 0, FAIL: 0, BLOCKED: 0, NOT_RUN: 0 } as Record<StepResultStatus, number>;
  steps.forEach((s) => counts[statusOf(s.id)]++);
  const done = steps.length - counts.NOT_RUN;
  const currentStepId = steps.find((s) => statusOf(s.id) === 'NOT_RUN')?.id;
  const canRun = can.write;
  const runMeta = RUN_META[r.status];
  const cycle = r.cycle as any;

  const passRemaining = () =>
    act('pass-all', async () => {
      for (const s of steps) if (statusOf(s.id) === 'NOT_RUN') await putStep(s.id, 'PASS');
    });

  return (
    <Modal
      wide
      onClose={onClose}
      title={
        <span className="flex items-center gap-2 min-w-0">
          <span className="font-mono text-[11px] px-1.5 py-0.5 rounded-md shrink-0" style={{ backgroundColor: 'var(--theme-bg-surface-hover)', ...muted }}>{r.testCase?.key}</span>
          <span className="truncate">{r.testCase?.title}</span>
          <span className="shrink-0 inline-flex items-center px-2 py-0.5 rounded-full text-[11px] font-semibold text-white" style={{ backgroundColor: runMeta.color === '#CBD5E1' ? '#94A3B8' : runMeta.color }}>
            {runMeta.label}
          </span>
        </span>
      }
      footer={
        canRun ? (
          <div className="flex flex-wrap items-center gap-2 w-full">
            <Btn variant="ghost" busy={busy === 'skip'} onClick={() => act('skip', () => api.patch(qaPath(projectId, `/test-runs/${runId}`), { status: 'SKIPPED' }))}>
              <SkipForward size={13} /> Skip test
            </Btn>
            <Btn variant="ghost" onClick={() => setBugFor('run')}><Bug size={13} /> Raise bug</Btn>
            <span className="flex-1" />
            {r.status !== 'NOT_RUN' && r.status !== 'IN_PROGRESS' && (
              <Btn busy={busy === 'rerun'} onClick={() => act('rerun', async () => onOpenRun((await api.post(qaPath(projectId, `/test-runs/${runId}/rerun`))).data.id))}>
                <RotateCcw size={13} /> Re-run
              </Btn>
            )}
            <Btn variant="primary" onClick={onClose}>Done</Btn>
          </div>
        ) : undefined
      }
    >
      {/* Context */}
      <div className="flex flex-wrap items-center gap-1.5">
        <Chip icon={Layers}>{cycle?.plan?.name} · {cycle?.name}</Chip>
        {cycle?.buildRef && <Chip icon={FlaskConical}>Build {cycle.buildRef}</Chip>}
        {cycle?.environment && <Chip icon={Server}>{cycle.environment}</Chip>}
        <Chip icon={FileText}>Version {r.testCaseVersion?.version}{r.attempt > 1 ? ` · attempt ${r.attempt}` : ''}</Chip>
        <span className="flex-1" />
        <Chip icon={User}>{r.assignee ? r.assignee.displayName : 'Unassigned'}</Chip>
      </div>

      {/* Tabs */}
      <div className="flex items-center gap-4 border-b -mx-5 px-5" style={border}>
        {(['steps', 'history'] as const).map((t) => (
          <button
            key={t}
            onClick={() => setTab(t)}
            className="py-2 text-xs font-semibold border-b-2 -mb-px transition"
            style={{ borderColor: tab === t ? 'var(--theme-primary, #007A5A)' : 'transparent', color: tab === t ? 'var(--theme-text-primary)' : 'var(--theme-text-muted)' }}
          >
            {t === 'steps' ? `Steps (${steps.length})` : 'History'}
          </button>
        ))}
      </div>
      <ErrorText error={error} />

      {tab === 'history' ? <HistoryList projectId={projectId} entityType="TEST_RUN" entityId={runId} /> : (
        <>
          {/* Progress */}
          {steps.length > 0 && (
            <div className="rounded-xl border p-3" style={{ ...border, backgroundColor: 'var(--theme-bg-surface-hover)' }}>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs mb-2">
                <span className="font-semibold" style={{ color: 'var(--theme-text-primary)' }}>{done} of {steps.length} steps done</span>
                {(['PASS', 'FAIL', 'BLOCKED'] as const).map((s) => counts[s] > 0 && (
                  <span key={s} className="inline-flex items-center gap-1" style={muted}>
                    <span className="w-2 h-2 rounded-full" style={{ backgroundColor: STEP_META[s].color }} /> {counts[s]} {STEP_META[s].label.toLowerCase()}
                  </span>
                ))}
                <span className="flex-1" />
                {canRun && counts.NOT_RUN > 0 && counts.FAIL === 0 && (
                  <Btn small busy={busy === 'pass-all'} onClick={passRemaining}><CheckCheck size={12} /> Pass remaining</Btn>
                )}
              </div>
              <div className="flex gap-1">
                {steps.map((s) => {
                  const st = statusOf(s.id);
                  return <span key={s.id} className="h-1.5 flex-1 rounded-full" style={{ backgroundColor: st === 'NOT_RUN' ? 'var(--theme-border)' : STEP_META[st].color }} />;
                })}
              </div>
            </div>
          )}

          {r.testCaseVersion?.preconditions && (
            <div className="rounded-xl border-l-4 px-3 py-2 text-xs" style={{ borderColor: '#3B82F6', backgroundColor: 'color-mix(in srgb, #3B82F6 8%, transparent)' }}>
              <span className="font-semibold">Before you start: </span>{r.testCaseVersion.preconditions}
            </div>
          )}
          {!steps.length && <p className="text-xs" style={muted}>This test case has no steps. Use “Skip test”, or edit the test case to add steps.</p>}

          {/* Steps */}
          <ol className="space-y-2">
            {steps.map((s, i) => {
              const res = resultFor(s.id);
              const status = res?.status ?? 'NOT_RUN';
              const color = status === 'NOT_RUN' ? null : STEP_META[status].color;
              const Icon = STEP_ICON[status];
              const isCurrent = s.id === currentStepId;
              return (
                <li
                  key={s.id}
                  className="rounded-xl border transition"
                  style={{
                    borderColor: color ? `${color}66` : isCurrent ? 'var(--theme-primary, #007A5A)' : 'var(--theme-border)',
                    boxShadow: isCurrent ? '0 0 0 3px color-mix(in srgb, var(--theme-primary, #007A5A) 15%, transparent)' : undefined,
                    backgroundColor: color ? `color-mix(in srgb, ${color} 5%, var(--theme-bg-surface))` : 'var(--theme-bg-surface)',
                  }}
                >
                  <div className="flex flex-wrap sm:flex-nowrap items-start gap-3 p-3">
                    <span
                      className="w-7 h-7 rounded-full shrink-0 inline-flex items-center justify-center text-xs font-bold"
                      style={color ? { backgroundColor: color, color: '#fff' } : { border: '1.5px solid var(--theme-border)', ...muted }}
                    >
                      {Icon ? <Icon size={14} strokeWidth={3} /> : i + 1}
                    </span>
                    <div className="flex-1 min-w-0 space-y-1.5">
                      <p className="text-sm font-medium leading-snug" style={{ color: 'var(--theme-text-primary)' }}>{s.action}</p>
                      <div className="text-xs leading-snug">
                        <span className="text-[10px] font-semibold uppercase tracking-wider mr-1.5" style={muted}>Expected</span>
                        <span style={{ color: 'var(--theme-text-primary)' }}>{s.expectedResult || '—'}</span>
                      </div>
                      {s.testData && (
                        <div className="text-xs">
                          <span className="text-[10px] font-semibold uppercase tracking-wider mr-1.5" style={muted}>Data</span>
                          <code className="px-1.5 py-0.5 rounded font-mono text-[11px]" style={{ backgroundColor: 'var(--theme-bg-surface-hover)' }}>{s.testData}</code>
                        </div>
                      )}
                    </div>
                    {/* Segmented result control */}
                    <div className="inline-flex rounded-lg border overflow-hidden shrink-0 ml-10 sm:ml-0" style={border} role="group" aria-label={`Result for step ${i + 1}`}>
                      {STEP_BUTTONS.map(({ status: st, icon: BtnIcon }, j) => {
                        const active = status === st;
                        return (
                          <button
                            key={st}
                            disabled={!canRun || busy !== null}
                            aria-pressed={active}
                            aria-label={active ? `${STEP_META[st].label} (click to clear)` : STEP_META[st].label}
                            onClick={() => act(`step-${s.id}`, () => putStep(s.id, active ? 'NOT_RUN' : st))}
                            className={`inline-flex items-center gap-1 px-2.5 py-1.5 text-[11px] font-semibold transition disabled:cursor-not-allowed ${j > 0 ? 'border-l' : ''} ${active ? '' : 'hover:bg-black/5 dark:hover:bg-white/10'}`}
                            style={{ ...border, ...(active ? { backgroundColor: STEP_META[st].color, color: '#fff' } : muted) }}
                          >
                            <BtnIcon size={12} strokeWidth={2.5} /> {STEP_META[st].label}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {(status !== 'NOT_RUN' || drafts[s.id] !== undefined || res?.actualResult) && (
                    <div className="px-3 pb-3 pl-[3.25rem] space-y-2">
                      <TextArea
                        rows={status === 'FAIL' ? 2 : 1}
                        disabled={!canRun}
                        placeholder={status === 'FAIL' ? 'What actually happened? (helps the developer fix it)' : 'Actual result / notes (optional)'}
                        value={drafts[s.id] ?? res?.actualResult ?? ''}
                        onChange={(e) => setDrafts({ ...drafts, [s.id]: e.target.value })}
                        onBlur={() => saveActual(s.id)}
                        className="text-xs"
                      />
                      <div className="flex flex-wrap items-center gap-2 text-[11px]">
                        {(res?.attachments ?? []).map((a) => (
                          <a key={a.id} href={a.fileUrl} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border hover:underline" style={border}>
                            <Paperclip size={10} /> {a.fileName}
                          </a>
                        ))}
                        {canRun && res && (
                          <label className="inline-flex items-center gap-1 px-2 py-0.5 rounded-md border border-dashed cursor-pointer hover:opacity-100 opacity-80" style={border}>
                            <Paperclip size={10} /> Add screenshot / log
                            <input type="file" className="hidden" onChange={(e) => e.target.files?.[0] && act(`file-${s.id}`, () => uploadEvidence(projectId, e.target.files![0], { testRunId: runId, testStepResultId: res.id }))} />
                          </label>
                        )}
                        <span className="flex-1" />
                        {canRun && res && status === 'FAIL' && (
                          <Btn small variant="danger" onClick={() => setBugFor(res)}><Bug size={11} /> Raise bug for this step</Btn>
                        )}
                      </div>
                    </div>
                  )}
                </li>
              );
            })}
          </ol>

          {/* Bugs */}
          {!!r.defects?.length && (
            <div className="rounded-xl border p-3" style={{ borderColor: '#DC262640', backgroundColor: 'color-mix(in srgb, #DC2626 5%, transparent)' }}>
              <SectionTitle>Bugs raised from this run</SectionTitle>
              <ul className="space-y-1.5">
                {r.defects.map((d) => (
                  <li key={d.id} className="text-xs flex items-center gap-2">
                    <Bug size={12} className="text-red-500 shrink-0" />
                    {d.ticket.issueNumber != null && <span className="font-mono" style={muted}>#{d.ticket.issueNumber}</span>}
                    <span className="truncate flex-1 font-medium">{d.ticket.title}</span>
                    {d.ticket.severity && <Pill color={SEVERITY_META[d.ticket.severity].color}>{SEVERITY_META[d.ticket.severity].label}</Pill>}
                    <Pill color="#64748B">{(d.ticket as any).column?.name ?? 'Open'}</Pill>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Notes & evidence */}
          <div className="grid gap-3 sm:grid-cols-2">
            <div className="rounded-xl border p-3" style={border}>
              <SectionTitle>Run notes</SectionTitle>
              <TextArea
                rows={3}
                disabled={!canRun}
                placeholder="Anything worth knowing about this run…"
                defaultValue={r.notes ?? ''}
                onBlur={(e) => e.target.value !== (r.notes ?? '') && act('notes', () => api.patch(qaPath(projectId, `/test-runs/${runId}`), { notes: e.target.value || null }))}
                className="text-xs"
              />
            </div>
            <div className="rounded-xl border p-3" style={border}>
              <SectionTitle
                right={canRun && (
                  <label className="inline-flex items-center gap-1 text-[11px] font-semibold cursor-pointer" style={{ color: 'var(--theme-primary, #007A5A)' }}>
                    <Paperclip size={11} /> Attach file
                    <input type="file" className="hidden" onChange={(e) => e.target.files?.[0] && act('file-run', () => uploadEvidence(projectId, e.target.files![0], { testRunId: runId }))} />
                  </label>
                )}
              >
                Evidence
              </SectionTitle>
              <div className="space-y-1.5">
                {!(r.attachments?.length || r.evidenceLinks?.length) && <p className="text-xs" style={muted}>No files or links yet.</p>}
                {(r.attachments ?? []).map((a) => (
                  <a key={a.id} href={a.fileUrl} target="_blank" rel="noreferrer" className="flex items-center gap-1.5 text-xs hover:underline truncate">
                    <Paperclip size={11} className="shrink-0 opacity-60" /> {a.fileName}
                  </a>
                ))}
                {(r.evidenceLinks ?? []).map((l) => (
                  <div key={l.id} className="flex items-center gap-1.5 text-xs">
                    <Link2 size={11} className="shrink-0 opacity-60" />
                    <Pill color="#64748B">{l.kind.toLowerCase()}</Pill>
                    <a href={l.url} target="_blank" rel="noreferrer noopener" className="hover:underline truncate flex-1">{l.label || l.url}</a>
                    <ExternalLink size={10} className="opacity-40 shrink-0" />
                    {canRun && <button onClick={() => act('del-link', () => api.delete(qaPath(projectId, `/evidence-links/${l.id}`)))} className="opacity-40 hover:opacity-100 shrink-0" aria-label="Remove link"><Trash2 size={11} /></button>}
                  </div>
                ))}
                {canRun && (
                  <div className="flex items-stretch rounded-lg border overflow-hidden mt-2" style={border}>
                    <select
                      value={link.kind}
                      onChange={(e) => setLink({ ...link, kind: e.target.value })}
                      className="text-[11px] px-2 border-r focus:outline-none cursor-pointer"
                      style={{ ...border, backgroundColor: 'var(--theme-bg-surface-hover)', color: 'var(--theme-text-primary)' }}
                      aria-label="Link type"
                    >
                      <option value="BUILD">Build</option>
                      <option value="DEPLOYMENT">Deploy</option>
                      <option value="LOG">Log</option>
                      <option value="OTHER">Other</option>
                    </select>
                    <input
                      value={link.url}
                      onChange={(e) => setLink({ ...link, url: e.target.value })}
                      placeholder="Paste a build, deploy or log URL"
                      className="flex-1 min-w-0 text-xs px-2 py-1.5 focus:outline-none"
                      style={{ backgroundColor: 'var(--theme-bg-surface)', color: 'var(--theme-text-primary)' }}
                    />
                    <button
                      disabled={!/^https?:\/\//.test(link.url) || busy !== null}
                      onClick={() => act('link', () => api.post(qaPath(projectId, '/evidence-links'), { url: link.url, kind: link.kind, testRunId: runId })).then(() => setLink({ url: '', kind: link.kind }))}
                      className="px-3 text-[11px] font-semibold border-l disabled:opacity-40"
                      style={{ ...border, color: 'var(--theme-primary, #007A5A)' }}
                    >
                      Add
                    </button>
                  </div>
                )}
              </div>
            </div>
          </div>
        </>
      )}

      {bugFor && (
        <RaiseBugModal
          projectId={projectId}
          runId={runId}
          stepResult={bugFor === 'run' ? null : bugFor}
          defaultTitle={`${r.testCase?.key}: ${bugFor !== 'run' ? steps[bugFor.stepIndex]?.action ?? r.testCase?.title : r.testCase?.title} fails`}
          members={members}
          onClose={() => setBugFor(null)}
          onCreated={() => { setBugFor(null); run.reload(); }}
        />
      )}
    </Modal>
  );
};

const RaiseBugModal: React.FC<{
  projectId: string;
  runId: string;
  stepResult: TestStepResult | null;
  defaultTitle: string;
  members: WorkspaceMember[];
  onClose: () => void;
  onCreated: () => void;
}> = ({ projectId, runId, stepResult, defaultTitle, members, onClose, onCreated }) => {
  const [form, setForm] = useState({ title: defaultTitle.slice(0, 300), severity: 'MAJOR' as DefectSeverity, priority: 'HIGH', assigneeId: '', description: '' });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const create = async () => {
    setBusy(true);
    setError(null);
    try {
      await api.post(qaPath(projectId, `/test-runs/${runId}/defects`), {
        title: form.title.trim(),
        severity: form.severity,
        priority: form.priority,
        assigneeId: form.assigneeId || null,
        stepResultId: stepResult?.id ?? null,
        ...(form.description.trim() ? { description: form.description } : {}),
      });
      onCreated();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={<span className="inline-flex items-center gap-2"><Bug size={15} className="text-red-500" /> Raise bug</span>}
      onClose={onClose}
      footer={<><Btn variant="ghost" onClick={onClose}>Cancel</Btn><Btn variant="danger" busy={busy} disabled={!form.title.trim()} onClick={create}><Bug size={12} /> Create bug</Btn></>}
    >
      <ErrorText error={error} />
      <p className="text-xs" style={muted}>The bug goes to the board’s first “To do” column, linked to this run and to the requirements this test covers.</p>
      <Field label="Title"><Input autoFocus value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} /></Field>
      <Field label="Severity">
        <div className="grid grid-cols-4 gap-1.5">
          {SEVERITIES.map((s) => {
            const active = form.severity === s;
            return (
              <button
                key={s}
                type="button"
                onClick={() => setForm({ ...form, severity: s })}
                className="py-1.5 rounded-lg text-xs font-semibold border transition"
                style={active ? { backgroundColor: SEVERITY_META[s].color, borderColor: SEVERITY_META[s].color, color: '#fff' } : { ...border, ...muted }}
              >
                {SEVERITY_META[s].label}
              </button>
            );
          })}
        </div>
      </Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Priority">
          <Select value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value })}>
            {['LOW', 'MEDIUM', 'HIGH', 'URGENT'].map((p) => <option key={p} value={p}>{p.charAt(0) + p.slice(1).toLowerCase()}</option>)}
          </Select>
        </Field>
        <Field label="Assign to">
          <Select value={form.assigneeId} onChange={(e) => setForm({ ...form, assigneeId: e.target.value })}>
            <option value="">Unassigned</option>
            {memberOptions(members).map((m) => <option key={m.id} value={m.id}>{m.name}</option>)}
          </Select>
        </Field>
      </div>
      <Field label="Description" hint="Leave empty to fill in the reproduction steps, expected and actual result automatically.">
        <TextArea rows={3} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} />
      </Field>
    </Modal>
  );
};
