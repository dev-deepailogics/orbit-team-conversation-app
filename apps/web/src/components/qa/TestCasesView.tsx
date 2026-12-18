'use client';

import React, { useEffect, useMemo, useState } from 'react';
import type { AuditLogEntry, TestCase, TestCaseVersion, TestFolder, TestStep, TicketPriority } from '@orbit/types';
import { ArrowDown, ArrowUp, Copy, Folder, FolderPlus, Link2, Paperclip, Pencil, Plus, Search, Trash2, X } from 'lucide-react';
import { api } from '../../lib/api';
import { errorMessage, qaPath, uploadEvidence, useProjectAccess, useQa } from '../../lib/qaApi';
import {
  Btn, Card, Empty, ErrorText, Field, Input, Loading, Modal, Pill, RunBadge, SectionHeader, Select, TextArea, TypeBadge, fmtDate, useConfirm,
} from './ui';

type CaseRow = TestCase & { _count?: { requirementLinks: number } };
type EditableStep = Omit<TestStep, 'id'> & { id?: string };

export const TestCasesView: React.FC<{ projectId: string }> = ({ projectId }) => {
  const can = useProjectAccess(projectId);
  const folders = useQa<TestFolder[]>(projectId, '/test-folders');
  const [folderId, setFolderId] = useState<string | 'all' | 'none'>('all');
  const [search, setSearch] = useState('');
  const query = new URLSearchParams();
  if (folderId !== 'all') query.set('folderId', folderId);
  if (search.trim()) query.set('search', search.trim());
  const cases = useQa<CaseRow[]>(projectId, `/test-cases?${query}`);
  const [openCase, setOpenCase] = useState<string | 'new' | null>(null);
  const [error, setError] = useState<string | null>(null);

  // In-app dialogs for folder create / rename / delete (no browser prompt()).
  const [folderDialog, setFolderDialog] = useState<
    | { mode: 'new'; parent: TestFolder | null }
    | { mode: 'rename'; folder: TestFolder }
    | { mode: 'delete'; folder: TestFolder }
    | null
  >(null);
  const addFolder = (parentId: string | null) =>
    setFolderDialog({ mode: 'new', parent: (folders.data ?? []).find((f) => f.id === parentId) ?? null });
  const renameFolder = (f: TestFolder) => setFolderDialog({ mode: 'rename', folder: f });
  const deleteFolder = (f: TestFolder) => setFolderDialog({ mode: 'delete', folder: f });
  const onFolderDone = (deletedId?: string) => {
    if (deletedId && folderId === deletedId) setFolderId('all');
    setFolderDialog(null);
    folders.reload();
    if (deletedId) cases.reload();
  };

  const tree = useMemo(() => {
    const byParent = new Map<string | null, TestFolder[]>();
    (folders.data ?? []).forEach((f) => byParent.set(f.parentId, [...(byParent.get(f.parentId) ?? []), f]));
    const walk = (parent: string | null, depth: number): { folder: TestFolder; depth: number }[] =>
      (byParent.get(parent) ?? []).flatMap((f) => [{ folder: f, depth }, ...walk(f.id, depth + 1)]);
    return walk(null, 0);
  }, [folders.data]);

  const folderBtn = (id: string, label: React.ReactNode, depth = 0, f?: TestFolder) => (
    <div key={id} className="group flex items-center">
      <button
        onClick={() => setFolderId(id)}
        className={`flex-1 min-w-0 flex items-center gap-1.5 text-left text-xs px-2 py-1.5 rounded-lg ${folderId === id ? 'font-bold' : 'opacity-80 hover:opacity-100'}`}
        style={{ paddingLeft: 8 + depth * 14, backgroundColor: folderId === id ? 'var(--theme-bg-surface-hover)' : undefined, color: 'var(--theme-text-primary)' }}
        onDoubleClick={() => f && can.write && renameFolder(f)}
      >
        {f && <Folder size={12} className="shrink-0 opacity-60" />}
        <span className="truncate">{label}</span>
      </button>
      {f && can.write && (
        <span className="hidden group-hover:flex items-center">
          <button title="Add subfolder" onClick={() => addFolder(f.id)} className="p-1 opacity-60 hover:opacity-100"><FolderPlus size={11} /></button>
          <button title="Rename folder" onClick={() => renameFolder(f)} className="p-1 opacity-60 hover:opacity-100"><Pencil size={11} /></button>
          {can.qa && <button title="Delete folder" onClick={() => deleteFolder(f)} className="p-1 opacity-60 hover:opacity-100 text-red-500"><Trash2 size={11} /></button>}
        </span>
      )}
    </div>
  );

  return (
    <div className="flex flex-col md:flex-row h-full min-h-0">
      <aside className="md:w-60 shrink-0 border-b md:border-b-0 md:border-r p-3 space-y-0.5 overflow-y-auto max-h-48 md:max-h-none" style={{ borderColor: 'var(--theme-border)', backgroundColor: 'var(--theme-bg-surface)' }}>
        <div className="flex items-center justify-between mb-1.5">
          <span className="text-[11px] font-bold uppercase tracking-wider opacity-60">Folders</span>
          {can.write && <button title="New folder" onClick={() => addFolder(null)} className="p-1 opacity-70 hover:opacity-100"><FolderPlus size={13} /></button>}
        </div>
        {folderBtn('all', 'All test cases')}
        {folderBtn('none', 'No folder')}
        {tree.map(({ folder, depth }) => folderBtn(folder.id, folder.name, depth, folder))}
      </aside>

      <section className="flex-1 min-w-0 p-3 sm:p-6 overflow-y-auto">
        <SectionHeader
          title="Test case library"
          subtitle="Reusable test cases with steps and expected results. Editing steps creates a new version."
          actions={can.write && <Btn variant="primary" onClick={() => setOpenCase('new')}><Plus size={13} /> New test case</Btn>}
        />
        <div className="relative mb-3 max-w-sm">
          <Search size={13} className="absolute left-2.5 top-1/2 -translate-y-1/2 opacity-50" />
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search by key or title" className="pl-8 text-xs" />
        </div>
        <ErrorText error={error || cases.error} />
        {cases.loading ? (
          <Loading />
        ) : !cases.data?.length ? (
          <Empty title="No test cases here">{can.write ? 'Create one with "New test case".' : 'Nothing has been written yet.'}</Empty>
        ) : (
          <Card className="overflow-hidden">
            <div className="hidden sm:grid grid-cols-[80px_1fr_90px_90px_100px_70px] gap-2 px-3 py-2 text-[10px] font-bold uppercase tracking-wider opacity-60 border-b" style={{ borderColor: 'var(--theme-border)' }}>
              <span>Key</span><span>Title</span><span>Priority</span><span>Status</span><span>Last result</span><span>Reqs</span>
            </div>
            {cases.data.map((c) => (
              <button
                key={c.id}
                onClick={() => setOpenCase(c.id)}
                className="w-full text-left grid grid-cols-[70px_1fr] sm:grid-cols-[80px_1fr_90px_90px_100px_70px] gap-2 px-3 py-2 text-xs border-b last:border-b-0 hover:bg-black/[0.03] dark:hover:bg-white/[0.03] items-center"
                style={{ borderColor: 'var(--theme-border)', color: 'var(--theme-text-primary)' }}
              >
                <span className="font-mono font-semibold">{c.key}</span>
                <span className="truncate">{c.title} <span className="opacity-50">v{c.currentVersion}</span></span>
                <span className="hidden sm:block opacity-80">{c.priority.toLowerCase()}</span>
                <span className="hidden sm:block"><Pill color={c.status === 'READY' ? '#16A34A' : c.status === 'DRAFT' ? '#64748B' : '#94A3B8'}>{c.status.toLowerCase()}</Pill></span>
                <span className="hidden sm:block"><RunBadge status={c.lastRunStatus} /></span>
                <span className="hidden sm:block opacity-80">{c._count?.requirementLinks ?? 0}</span>
              </button>
            ))}
          </Card>
        )}
      </section>

      {folderDialog && (
        <FolderDialog projectId={projectId} dialog={folderDialog} onClose={() => setFolderDialog(null)} onDone={onFolderDone} />
      )}

      {openCase && (
        <TestCaseEditor
          key={openCase}
          projectId={projectId}
          caseId={openCase === 'new' ? null : openCase}
          folders={folders.data ?? []}
          defaultFolderId={folderId !== 'all' && folderId !== 'none' ? folderId : null}
          canWrite={can.write}
          canDelete={can.qa}
          onClose={() => setOpenCase(null)}
          onSaved={(id) => { cases.reload(); setOpenCase(id); }}
          onDeleted={() => { cases.reload(); setOpenCase(null); }}
        />
      )}
    </div>
  );
};

// ---- folder create / rename / delete dialog ----
const FolderDialog: React.FC<{
  projectId: string;
  dialog: { mode: 'new'; parent: TestFolder | null } | { mode: 'rename'; folder: TestFolder } | { mode: 'delete'; folder: TestFolder };
  onClose: () => void;
  onDone: (deletedId?: string) => void;
}> = ({ projectId, dialog, onClose, onDone }) => {
  const [name, setName] = useState(dialog.mode === 'rename' ? dialog.folder.name : '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const isDelete = dialog.mode === 'delete';
  const unchanged = dialog.mode === 'rename' && name.trim() === dialog.folder.name;

  const submit = async () => {
    if (!isDelete && (!name.trim() || unchanged)) return;
    setBusy(true);
    setError(null);
    try {
      if (dialog.mode === 'new') {
        await api.post(qaPath(projectId, '/test-folders'), { name: name.trim(), parentId: dialog.parent?.id ?? null });
        onDone();
      } else if (dialog.mode === 'rename') {
        await api.patch(qaPath(projectId, `/test-folders/${dialog.folder.id}`), { name: name.trim() });
        onDone();
      } else {
        await api.delete(qaPath(projectId, `/test-folders/${dialog.folder.id}`));
        onDone(dialog.folder.id);
      }
    } catch (err) {
      setError(errorMessage(err));
      setBusy(false);
    }
  };

  const title =
    dialog.mode === 'new' ? (dialog.parent ? `New folder in "${dialog.parent.name}"` : 'New folder')
      : dialog.mode === 'rename' ? 'Rename folder'
        : 'Delete folder';

  return (
    <Modal
      title={title}
      onClose={onClose}
      footer={
        <>
          <Btn variant="ghost" onClick={onClose}>Cancel</Btn>
          <Btn variant={isDelete ? 'danger' : 'primary'} busy={busy} disabled={!isDelete && (!name.trim() || unchanged)} onClick={submit}>
            {dialog.mode === 'new' ? 'Create' : dialog.mode === 'rename' ? 'Save' : 'Delete'}
          </Btn>
        </>
      }
    >
      <ErrorText error={error} />
      {isDelete ? (
        <p className="text-sm">
          Delete <b>{dialog.folder.name}</b> and its subfolders? Test cases inside are kept and move to “No folder”.
        </p>
      ) : (
        <form onSubmit={(e) => { e.preventDefault(); submit(); }}>
          <Field label="Folder name" hint="Group test cases by feature, e.g. Login, Payments, Profile.">
            <Input autoFocus maxLength={100} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Login" />
          </Field>
        </form>
      )}
    </Modal>
  );
};

// ---- editor ----
interface CaseDetail extends TestCase {
  latest: TestCaseVersion;
  attachments: { id: string; fileName: string; fileUrl: string }[];
}

const TestCaseEditor: React.FC<{
  projectId: string;
  caseId: string | null;
  folders: TestFolder[];
  defaultFolderId: string | null;
  canWrite: boolean;
  canDelete: boolean;
  onClose: () => void;
  onSaved: (id: string) => void;
  onDeleted: () => void;
}> = ({ projectId, caseId, folders, defaultFolderId, canWrite, canDelete, onClose, onSaved, onDeleted }) => {
  const detail = useQa<CaseDetail>(projectId, caseId ? `/test-cases/${caseId}` : null);
  const [tab, setTab] = useState<'edit' | 'versions' | 'history'>('edit');
  const [ask, confirmEl] = useConfirm();
  const [form, setForm] = useState<null | {
    title: string; folderId: string; priority: TicketPriority; status: string; description: string; preconditions: string; steps: EditableStep[]; changeNote: string;
  }>(null);
  const [newReqs, setNewReqs] = useState<{ id: string; title: string }[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const formFrom = (d: CaseDetail | null) => ({
    title: d?.title ?? '',
    folderId: d?.folderId ?? defaultFolderId ?? '',
    priority: d?.priority ?? ('MEDIUM' as TicketPriority),
    status: d?.status ?? 'DRAFT',
    description: d?.description ?? '',
    preconditions: d?.latest.preconditions ?? '',
    steps: d?.latest.steps?.length ? d.latest.steps : [{ action: '', expectedResult: '' }],
    changeNote: '',
  });

  // Initialise the form once data is available (or immediately for a new case).
  if (!form && (!caseId || detail.data)) setForm(formFrom(detail.data));

  // After a save, keep what the user typed until the freshly saved copy arrives, then show that
  // (it carries the server's step ids and new version). Reseeding straight away would show the stale copy.
  const [reseed, setReseed] = useState(false);
  useEffect(() => {
    if (reseed && detail.data) {
      setForm(formFrom(detail.data));
      setReseed(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [detail.data]);

  const save = async () => {
    if (!form) return;
    setBusy(true);
    setError(null);
    const body = {
      title: form.title.trim(),
      folderId: form.folderId || null,
      priority: form.priority,
      status: form.status,
      description: form.description || null,
      preconditions: form.preconditions || null,
      steps: form.steps.filter((s) => s.action.trim()).map((s) => ({ ...s, testData: s.testData || null })),
      changeNote: form.changeNote || null,
    };
    try {
      const res = caseId
        ? await api.patch(qaPath(projectId, `/test-cases/${caseId}`), body)
        : await api.post(qaPath(projectId, '/test-cases'), { ...body, requirementIds: newReqs.map((r) => r.id) });
      setReseed(true);
      detail.reload();
      onSaved(res.data.id);
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };

  const action = async (fn: () => Promise<any>, after?: () => void) => {
    setError(null);
    try {
      await fn();
      after?.();
    } catch (err) {
      setError(errorMessage(err));
    }
  };

  const setStep = (i: number, patch: Partial<EditableStep>) =>
    form && setForm({ ...form, steps: form.steps.map((s, j) => (j === i ? { ...s, ...patch } : s)) });
  const moveStep = (i: number, dir: -1 | 1) => {
    if (!form) return;
    const steps = [...form.steps];
    const j = i + dir;
    if (j < 0 || j >= steps.length) return;
    [steps[i], steps[j]] = [steps[j], steps[i]];
    setForm({ ...form, steps });
  };

  const d = detail.data;
  const readOnly = !canWrite;

  return (
    <Modal
      wide
      title={caseId ? `${d?.key ?? ''} ${d?.title ?? ''}` : 'New test case'}
      onClose={onClose}
      footer={
        tab === 'edit' && canWrite && form ? (
          <>
            {caseId && <Btn variant="ghost" onClick={() => action(async () => onSaved((await api.post(qaPath(projectId, `/test-cases/${caseId}/clone`))).data.id))}><Copy size={12} /> Clone</Btn>}
            {caseId && canDelete && (
              <Btn variant="ghost" className="!text-red-500" onClick={async () => (await ask('Delete this test case? Past runs keep their results.', { title: 'Delete test case' })) && action(() => api.delete(qaPath(projectId, `/test-cases/${caseId}`)), onDeleted)}>
                <Trash2 size={12} /> Delete
              </Btn>
            )}
            <span className="flex-1" />
            <Btn variant="ghost" onClick={onClose}>Cancel</Btn>
            <Btn variant="primary" busy={busy} disabled={!form.title.trim()} onClick={save}>{caseId ? 'Save' : 'Create'}</Btn>
          </>
        ) : undefined
      }
    >
      {caseId && (
        <div className="flex gap-1 -mt-1 mb-1">
          {(['edit', 'versions', 'history'] as const).map((t) => (
            <Btn key={t} small variant={tab === t ? 'outline' : 'ghost'} onClick={() => setTab(t)}>
              {t === 'edit' ? 'Details' : t === 'versions' ? `Versions (${d?.currentVersion ?? 1})` : 'History'}
            </Btn>
          ))}
          {d?.lastRunStatus && <span className="ml-auto self-center"><RunBadge status={d.lastRunStatus} /></span>}
        </div>
      )}
      <ErrorText error={error || detail.error} />

      {tab === 'edit' && (!form ? <Loading /> : (
        <fieldset disabled={readOnly} className="space-y-3">
          <Field label="Title"><Input autoFocus={!caseId} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} placeholder="e.g. Valid login with email" /></Field>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <Field label="Folder">
              <Select value={form.folderId} onChange={(e) => setForm({ ...form, folderId: e.target.value })}>
                <option value="">No folder</option>
                {folders.map((f) => <option key={f.id} value={f.id}>{f.name}</option>)}
              </Select>
            </Field>
            <Field label="Priority">
              <Select value={form.priority} onChange={(e) => setForm({ ...form, priority: e.target.value as TicketPriority })}>
                {['LOW', 'MEDIUM', 'HIGH', 'URGENT'].map((p) => <option key={p} value={p}>{p.toLowerCase()}</option>)}
              </Select>
            </Field>
            <Field label="Status">
              <Select value={form.status} onChange={(e) => setForm({ ...form, status: e.target.value })}>
                <option value="DRAFT">Draft</option>
                <option value="READY">Ready</option>
                <option value="DEPRECATED">Deprecated (excluded from new cycles)</option>
              </Select>
            </Field>
          </div>
          <Field label="Description"><TextArea rows={2} value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></Field>
          <Field label="Preconditions"><TextArea rows={2} value={form.preconditions} onChange={(e) => setForm({ ...form, preconditions: e.target.value })} placeholder="What must be true before starting" /></Field>

          <div>
            <span className="block text-[11px] font-semibold uppercase tracking-wider mb-1.5 opacity-70">Steps</span>
            <div className="space-y-2">
              {form.steps.map((s, i) => (
                <div key={s.id ?? `new-${i}`} className="rounded-lg border p-2 grid grid-cols-[24px_1fr] gap-2" style={{ borderColor: 'var(--theme-border)' }}>
                  <div className="flex flex-col items-center gap-1 pt-1">
                    <span className="text-xs font-bold opacity-60">{i + 1}</span>
                    {!readOnly && (
                      <>
                        <button type="button" onClick={() => moveStep(i, -1)} className="opacity-50 hover:opacity-100" aria-label="Move up"><ArrowUp size={11} /></button>
                        <button type="button" onClick={() => moveStep(i, 1)} className="opacity-50 hover:opacity-100" aria-label="Move down"><ArrowDown size={11} /></button>
                        <button type="button" onClick={() => setForm({ ...form, steps: form.steps.filter((_, j) => j !== i) })} className="opacity-50 hover:opacity-100 text-red-500" aria-label="Remove step"><X size={11} /></button>
                      </>
                    )}
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                    <TextArea rows={2} value={s.action} onChange={(e) => setStep(i, { action: e.target.value })} placeholder="Action" />
                    <TextArea rows={2} value={s.expectedResult} onChange={(e) => setStep(i, { expectedResult: e.target.value })} placeholder="Expected result" />
                    <Input value={s.testData ?? ''} onChange={(e) => setStep(i, { testData: e.target.value })} placeholder="Test data (optional)" className="sm:col-span-2 text-xs" />
                  </div>
                </div>
              ))}
            </div>
            {!readOnly && <Btn small className="mt-2" onClick={() => setForm({ ...form, steps: [...form.steps, { action: '', expectedResult: '' }] })}><Plus size={11} /> Add step</Btn>}
          </div>

          {caseId && !readOnly && (
            <Field label="Change note (optional)" hint="Saved with the new version when steps, title or preconditions change.">
              <Input value={form.changeNote} onChange={(e) => setForm({ ...form, changeNote: e.target.value })} />
            </Field>
          )}

          <RequirementLinks
            projectId={projectId}
            caseId={caseId}
            linked={caseId ? (d?.requirementLinks ?? []).map((l) => l.ticket) : newReqs}
            readOnly={readOnly}
            onAdd={(t) => (caseId ? action(() => api.post(qaPath(projectId, '/requirement-links'), { ticketId: t.id, testCaseId: caseId }), detail.reload) : setNewReqs((r) => [...r.filter((x) => x.id !== t.id), t]))}
            onRemove={(id) => (caseId ? action(() => api.delete(qaPath(projectId, `/requirement-links?ticketId=${id}&testCaseId=${caseId}`)), detail.reload) : setNewReqs((r) => r.filter((x) => x.id !== id)))}
          />

          {caseId && (
            <div>
              <span className="block text-[11px] font-semibold uppercase tracking-wider mb-1.5 opacity-70">Attachments</span>
              <div className="flex flex-wrap gap-2">
                {(d?.attachments ?? []).map((a) => <a key={a.id} href={a.fileUrl} target="_blank" rel="noreferrer" className="text-xs underline">{a.fileName}</a>)}
                {!readOnly && (
                  <label className="inline-flex items-center gap-1 text-xs cursor-pointer opacity-80 hover:opacity-100">
                    <Paperclip size={12} /> Attach file
                    <input type="file" className="hidden" onChange={(e) => e.target.files?.[0] && action(() => uploadEvidence(projectId, e.target.files![0], { testCaseId: caseId }), detail.reload)} />
                  </label>
                )}
              </div>
            </div>
          )}
        </fieldset>
      ))}

      {confirmEl}
      {tab === 'versions' && caseId && <VersionList projectId={projectId} caseId={caseId} />}
      {tab === 'history' && caseId && <HistoryList projectId={projectId} entityType="TEST_CASE" entityId={caseId} />}
    </Modal>
  );
};

const RequirementLinks: React.FC<{
  projectId: string;
  caseId: string | null;
  linked: { id: string; title: string; issueNumber?: number | null; type?: any }[];
  readOnly: boolean;
  onAdd: (t: { id: string; title: string }) => void;
  onRemove: (id: string) => void;
}> = ({ projectId, linked, readOnly, onAdd, onRemove }) => {
  const [search, setSearch] = useState('');
  const results = useQa<{ id: string; title: string; issueNumber: number | null; type: any }[]>(
    projectId,
    search.trim().length >= 1 ? `/qa/tickets?type=STORY,EPIC&search=${encodeURIComponent(search.trim())}` : null,
  );
  return (
    <div>
      <span className="block text-[11px] font-semibold uppercase tracking-wider mb-1.5 opacity-70">Requirements covered</span>
      <div className="flex flex-wrap gap-1.5 mb-2">
        {linked.length === 0 && <span className="text-xs opacity-60">Not linked to any requirement yet.</span>}
        {linked.map((t) => (
          <span key={t.id} className="inline-flex items-center gap-1 text-xs rounded-md border px-1.5 py-0.5" style={{ borderColor: 'var(--theme-border)' }}>
            <Link2 size={10} /> {t.issueNumber ? `#${t.issueNumber} ` : ''}{t.title}
            {!readOnly && <button type="button" onClick={() => onRemove(t.id)} className="opacity-60 hover:opacity-100" aria-label="Unlink"><X size={10} /></button>}
          </span>
        ))}
      </div>
      {!readOnly && (
        <div className="relative max-w-md">
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search requirements to link…" className="text-xs" />
          {search.trim() && (results.data?.length ?? 0) > 0 && (
            <div className="absolute z-10 left-0 right-0 mt-1 rounded-lg border shadow-lg max-h-48 overflow-y-auto" style={{ backgroundColor: 'var(--theme-bg-surface)', borderColor: 'var(--theme-border)' }}>
              {results.data!.filter((r) => !linked.some((l) => l.id === r.id)).map((r) => (
                <button type="button" key={r.id} onClick={() => { onAdd(r); setSearch(''); }} className="w-full text-left text-xs px-2.5 py-1.5 flex items-center gap-2 hover:bg-black/5 dark:hover:bg-white/10">
                  <TypeBadge type={r.type} compact /> #{r.issueNumber ?? '—'} {r.title}
                </button>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
};

const VersionList: React.FC<{ projectId: string; caseId: string }> = ({ projectId, caseId }) => {
  const versions = useQa<TestCaseVersion[]>(projectId, `/test-cases/${caseId}/versions`);
  const [open, setOpen] = useState<number | null>(null);
  if (versions.loading) return <Loading />;
  return (
    <div className="space-y-2">
      {(versions.data ?? []).map((v) => (
        <Card key={v.id} className="p-3">
          <button className="w-full flex items-center justify-between text-left text-xs" onClick={() => setOpen(open === v.version ? null : v.version)}>
            <span><b>v{v.version}</b> · {v.title}{v.changeNote ? ` — ${v.changeNote}` : ''}</span>
            <span className="opacity-60">{v.creator?.displayName ?? ''} · {fmtDate(v.createdAt)}</span>
          </button>
          {open === v.version && (
            <ol className="mt-2 space-y-1 text-xs list-decimal pl-5">
              {v.preconditions && <p className="opacity-70 -ml-5 mb-1">Preconditions: {v.preconditions}</p>}
              {v.steps.map((s) => <li key={s.id}>{s.action} <span className="opacity-60">→ {s.expectedResult || '—'}</span></li>)}
            </ol>
          )}
        </Card>
      ))}
    </div>
  );
};

export const HistoryList: React.FC<{ projectId: string; entityType: string; entityId: string }> = ({ projectId, entityType, entityId }) => {
  const history = useQa<AuditLogEntry[]>(projectId, `/history/${entityType}/${entityId}`);
  if (history.loading) return <Loading />;
  if (!history.data?.length) return <Empty title="No changes recorded yet" />;
  const show = (v: unknown) => (v === null || v === undefined || v === '' ? '—' : typeof v === 'object' ? JSON.stringify(v) : String(v));
  return (
    <ul className="space-y-2">
      {history.data.map((h) => (
        <li key={h.id} className="text-xs border-l-2 pl-3" style={{ borderColor: 'var(--theme-border)' }}>
          <div><b>{h.actor?.displayName ?? 'System'}</b> <span className="opacity-70">{h.action.toLowerCase().replace('_', ' ')}</span> <span className="opacity-50">· {new Date(h.createdAt).toLocaleString()}</span></div>
          {h.changes && Object.entries(h.changes).map(([field, c]) => (
            <div key={field} className="opacity-80">{field}: <span className="line-through opacity-60">{show(c.from)}</span> → {show(c.to)}</div>
          ))}
        </li>
      ))}
    </ul>
  );
};
