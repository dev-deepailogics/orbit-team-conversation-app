'use client';

import React, { useMemo, useState } from 'react';
import type { DefectSeverity, Release, Sprint, TicketType } from '@orbit/types';
import { CalendarDays, ChevronDown, ChevronRight, Inbox, Pencil, Play, Plus, Rocket, Square, Target, Trash2, X } from 'lucide-react';
import { api } from '../../lib/api';
import { errorMessage, qaPath, useProjectAccess, useQa } from '../../lib/qaApi';
import {
  Btn, Card, ErrorText, Field, Input, Loading, Modal, Pill, Select, SeverityBadge,
  TextArea, TICKET_TYPES, TYPE_META, TypeBadge, fmtDate, toDateInput, useConfirm,
} from './ui';

interface BacklogTicket {
  id: string;
  title: string;
  type: TicketType;
  severity: DefectSeverity | null;
  issueNumber: number | null;
  sprintId: string | null;
  releaseId: string | null;
  storyPoints: number | null;
  column: { name: string; category: string; color: string | null } | null;
  assignee: { displayName: string; avatarUrl?: string | null } | null;
}

const SPRINT_META = {
  ACTIVE: { label: 'Active', color: '#16A34A' },
  PLANNED: { label: 'Planned', color: '#3B82F6' },
  CLOSED: { label: 'Closed', color: '#94A3B8' },
} as const;

const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;
const ROW_GRID = 'grid grid-cols-[20px_minmax(0,1fr)_auto] md:grid-cols-[20px_120px_minmax(0,1fr)_auto_140px_160px] items-center gap-3';

function daysLeft(end: string | null) {
  if (!end) return null;
  const d = Math.ceil((new Date(end).getTime() - Date.now()) / 86_400_000);
  return d < 0 ? `${plural(-d, 'day')} overdue` : d === 0 ? 'ends today' : `${plural(d, 'day')} left`;
}

const Avatar: React.FC<{ user: BacklogTicket['assignee'] }> = ({ user }) => {
  if (!user) {
    return <span className="w-6 h-6 rounded-full border border-dashed shrink-0" style={{ borderColor: 'var(--theme-border)' }} title="Unassigned" />;
  }
  const initials = user.displayName.split(/\s+/).map((p) => p[0]).slice(0, 2).join('').toUpperCase();
  return user.avatarUrl ? (
    <img src={user.avatarUrl} alt="" className="w-6 h-6 rounded-full shrink-0 object-cover" />
  ) : (
    <span className="w-6 h-6 rounded-full shrink-0 inline-flex items-center justify-center text-[10px] font-bold text-white" style={{ backgroundColor: 'var(--theme-primary, #007A5A)' }}>
      {initials}
    </span>
  );
};

export const BacklogView: React.FC<{ projectId: string }> = ({ projectId }) => {
  const can = useProjectAccess(projectId);
  const sprints = useQa<Sprint[]>(projectId, '/sprints');
  const releases = useQa<Release[]>(projectId, '/releases');
  const tickets = useQa<BacklogTicket[]>(projectId, '/qa/tickets');
  const [typeFilter, setTypeFilter] = useState<TicketType | 'ALL'>('ALL');
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [editing, setEditing] = useState<Partial<Sprint> | null>(null);
  const [collapsed, setCollapsed] = useState<Record<string, boolean>>({});
  const [error, setError] = useState<string | null>(null);
  const [ask, confirmEl] = useConfirm();

  const all = tickets.data ?? [];
  const visible = useMemo(() => all.filter((t) => typeFilter === 'ALL' || t.type === typeFilter), [all, typeFilter]);
  const typeCounts = useMemo(() => {
    const c: Record<string, number> = {};
    all.forEach((t) => (c[t.type] = (c[t.type] ?? 0) + 1));
    return c;
  }, [all]);
  const releaseName = (id: string | null) => releases.data?.find((r) => r.id === id)?.name;

  const sortedSprints = useMemo(() => {
    const rank = { ACTIVE: 0, PLANNED: 1, CLOSED: 2 } as const;
    return [...(sprints.data ?? [])].sort((a, b) => rank[a.status] - rank[b.status]);
  }, [sprints.data]);

  const toggle = (id: string) =>
    setSelected((prev) => {
      const next = new Set(prev);
      next.has(id) ? next.delete(id) : next.add(id);
      return next;
    });
  const toggleAll = (rows: BacklogTicket[]) =>
    setSelected((prev) => {
      const next = new Set(prev);
      const allOn = rows.every((r) => next.has(r.id));
      rows.forEach((r) => (allOn ? next.delete(r.id) : next.add(r.id)));
      return next;
    });

  const run = async (fn: () => Promise<any>) => {
    setError(null);
    try {
      await fn();
      tickets.reload();
      sprints.reload();
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  const bulk = (patch: { sprintId?: string | null; releaseId?: string | null }) =>
    run(async () => {
      await api.patch(qaPath(projectId, '/qa/tickets/bulk'), { ticketIds: Array.from(selected), ...patch });
      setSelected(new Set());
    });
  const setSprintStatus = (s: Sprint, status: Sprint['status']) => run(() => api.patch(qaPath(projectId, `/sprints/${s.id}`), { status }));
  const removeSprint = async (s: Sprint) => {
    if (!(await ask(<>Delete <b>{s.name}</b>? Its tickets go back to the backlog.</>, { title: 'Delete sprint' }))) return;
    run(() => api.delete(qaPath(projectId, `/sprints/${s.id}`)));
  };

  const ticketTable = (rows: BacklogTicket[], empty: React.ReactNode) =>
    rows.length === 0 ? (
      <div className="px-4 py-6 text-center text-xs" style={{ color: 'var(--theme-text-muted)' }}>{empty}</div>
    ) : (
      <div>
        <div className={`${ROW_GRID} px-4 py-2 text-[10px] font-semibold uppercase tracking-wider border-b`} style={{ color: 'var(--theme-text-muted)', borderColor: 'var(--theme-border)' }}>
          {can.write ? (
            <input type="checkbox" aria-label="Select all" checked={rows.every((r) => selected.has(r.id))} onChange={() => toggleAll(rows)} className="accent-[var(--theme-primary,#007A5A)]" />
          ) : <span />}
          <span className="hidden md:block">Type</span>
          <span>Title</span>
          <span className="text-right md:text-left">Details</span>
          <span className="hidden md:block">Status</span>
          <span className="hidden md:block">Assignee</span>
        </div>
        {rows.map((t) => {
          const isSel = selected.has(t.id);
          return (
            <label
              key={t.id}
              className={`${ROW_GRID} px-4 py-2.5 text-[13px] border-b last:border-b-0 cursor-pointer transition-colors hover:bg-black/[0.025] dark:hover:bg-white/[0.04]`}
              style={{ borderColor: 'var(--theme-border)', backgroundColor: isSel ? 'color-mix(in srgb, var(--theme-primary, #007A5A) 8%, transparent)' : undefined }}
            >
              {can.write ? (
                <input type="checkbox" checked={isSel} onChange={() => toggle(t.id)} className="accent-[var(--theme-primary,#007A5A)]" />
              ) : <span />}
              <span className="hidden md:block"><TypeBadge type={t.type} /></span>
              <span className="min-w-0 flex items-center gap-2">
                <span className="md:hidden"><TypeBadge type={t.type} compact /></span>
                {t.issueNumber != null && <span className="font-mono text-[11px] shrink-0" style={{ color: 'var(--theme-text-muted)' }}>#{t.issueNumber}</span>}
                <span className="truncate font-medium" style={{ color: 'var(--theme-text-primary)' }}>{t.title}</span>
                <SeverityBadge severity={t.severity} />
              </span>
              <span className="flex items-center justify-end md:justify-start gap-1.5">
                {t.releaseId && <Pill color="#7C3AED"><Rocket size={9} />{releaseName(t.releaseId) ?? 'Release'}</Pill>}
                {t.storyPoints != null && <Pill color="#64748B">{t.storyPoints} pts</Pill>}
              </span>
              <span className="hidden md:flex items-center gap-1.5 text-xs min-w-0" style={{ color: 'var(--theme-text-muted)' }}>
                <span className="w-2 h-2 rounded-full shrink-0" style={{ backgroundColor: t.column?.color || (t.column?.category === 'DONE' ? '#16A34A' : '#94A3B8') }} />
                <span className="truncate">{t.column?.name ?? '—'}</span>
              </span>
              <span className="hidden md:flex items-center gap-2 text-xs min-w-0" style={{ color: 'var(--theme-text-muted)' }}>
                <Avatar user={t.assignee} />
                <span className="truncate">{t.assignee?.displayName ?? 'Unassigned'}</span>
              </span>
            </label>
          );
        })}
      </div>
    );

  if (sprints.loading || tickets.loading) return <Loading />;
  const backlogRows = visible.filter((t) => !t.sprintId);

  return (
    <div className="p-3 sm:p-6 w-full space-y-5 pb-24">
      {/* Header */}
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h2 className="text-base font-bold" style={{ color: 'var(--theme-text-primary)' }}>Backlog & Sprints</h2>
          <p className="text-xs mt-0.5" style={{ color: 'var(--theme-text-muted)' }}>
            New tickets land in the backlog. Pick the ones for the next 1–2 weeks and move them into a sprint.
          </p>
        </div>
        {can.qa && <Btn variant="primary" onClick={() => setEditing({ status: 'PLANNED' })}><Plus size={14} /> New sprint</Btn>}
      </div>

      {/* Type filter chips */}
      <div className="flex flex-wrap items-center gap-1.5">
        {(['ALL', ...TICKET_TYPES] as const).map((t) => {
          const active = typeFilter === t;
          const count = t === 'ALL' ? all.length : typeCounts[t] ?? 0;
          const Icon = t === 'ALL' ? null : TYPE_META[t].icon;
          return (
            <button
              key={t}
              onClick={() => setTypeFilter(t)}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-full text-xs font-semibold border transition"
              style={
                active
                  ? { backgroundColor: 'var(--theme-text-primary)', color: 'var(--theme-bg-surface)', borderColor: 'var(--theme-text-primary)' }
                  : { backgroundColor: 'var(--theme-bg-surface)', color: 'var(--theme-text-muted)', borderColor: 'var(--theme-border)' }
              }
            >
              {Icon && <Icon size={12} style={{ color: active ? undefined : TYPE_META[t as TicketType].color }} />}
              {t === 'ALL' ? 'All' : TYPE_META[t].label}
              <span className="tabular-nums opacity-70">{count}</span>
            </button>
          );
        })}
      </div>

      <ErrorText error={error || sprints.error || tickets.error} />

      {/* Sprints */}
      {sortedSprints.map((s) => {
        const rows = visible.filter((t) => t.sprintId === s.id);
        const total = all.filter((t) => t.sprintId === s.id);
        const open = !(collapsed[s.id] ?? s.status === 'CLOSED');
        const points = total.reduce((n, t) => n + (t.storyPoints ?? 0), 0);
        const done = total.filter((t) => t.column?.category === 'DONE').length;
        const pct = total.length ? Math.round((done / total.length) * 100) : 0;
        const meta = SPRINT_META[s.status];
        const left = s.status === 'ACTIVE' ? daysLeft(s.endDate) : null;
        return (
          <Card key={s.id} className="overflow-hidden">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 py-3" style={{ borderLeft: `3px solid ${meta.color}` }}>
              <button onClick={() => setCollapsed((c) => ({ ...c, [s.id]: open }))} className="flex items-center gap-2 min-w-0 text-left" aria-expanded={open}>
                {open ? <ChevronDown size={16} className="opacity-60" /> : <ChevronRight size={16} className="opacity-60" />}
                <span className="text-sm font-bold truncate">{s.name}</span>
                <Pill color={meta.color}>{meta.label}</Pill>
              </button>
              <span className="inline-flex items-center gap-1.5 text-xs" style={{ color: 'var(--theme-text-muted)' }}>
                <CalendarDays size={12} /> {fmtDate(s.startDate)} – {fmtDate(s.endDate)}
                {left && <span className="font-semibold" style={{ color: left.includes('overdue') ? '#DC2626' : 'var(--theme-text-primary)' }}>· {left}</span>}
              </span>
              <span className="flex-1" />
              <span className="flex items-center gap-2 text-xs" style={{ color: 'var(--theme-text-muted)' }}>
                <span className="w-24 h-1.5 rounded-full overflow-hidden" style={{ backgroundColor: 'var(--theme-bg-surface-hover)' }}>
                  <span className="block h-full rounded-full" style={{ width: `${pct}%`, backgroundColor: '#16A34A' }} />
                </span>
                <span className="tabular-nums"><b style={{ color: 'var(--theme-text-primary)' }}>{done}</b>/{total.length} done</span>
                {points > 0 && <span className="tabular-nums">· {points} pts</span>}
              </span>
              {can.qa && (
                <div className="flex items-center gap-1">
                  {s.status === 'PLANNED' && <Btn small onClick={() => setSprintStatus(s, 'ACTIVE')}><Play size={11} /> Start</Btn>}
                  {s.status === 'ACTIVE' && <Btn small onClick={() => setSprintStatus(s, 'CLOSED')}><Square size={11} /> Complete</Btn>}
                  <Btn variant="ghost" small onClick={() => setEditing(s)} aria-label="Edit sprint" title="Edit sprint"><Pencil size={13} /></Btn>
                  <Btn variant="ghost" small onClick={() => removeSprint(s)} aria-label="Delete sprint" title="Delete sprint"><Trash2 size={13} /></Btn>
                </div>
              )}
            </div>
            {open && (
              <>
                {s.goal && (
                  <div className="flex items-center gap-1.5 px-4 pb-3 text-xs" style={{ color: 'var(--theme-text-muted)' }}>
                    <Target size={12} /> {s.goal}
                  </div>
                )}
                <div className="border-t" style={{ borderColor: 'var(--theme-border)' }}>
                  {ticketTable(rows, <>No tickets in this sprint yet. Select tickets in the <b>Backlog</b> below and choose <b>Move to sprint</b>.</>)}
                </div>
              </>
            )}
          </Card>
        );
      })}

      {/* Backlog */}
      <Card className="overflow-hidden">
        <div className="flex items-center gap-3 px-4 py-3" style={{ borderLeft: '3px solid var(--theme-border)' }}>
          <Inbox size={15} className="opacity-60" />
          <span className="text-sm font-bold">Backlog</span>
          <Pill color="#64748B">{plural(backlogRows.length, 'ticket')}</Pill>
          <span className="flex-1" />
          <span className="hidden sm:inline text-xs" style={{ color: 'var(--theme-text-muted)' }}>Not planned into a sprint yet</span>
        </div>
        <div className="border-t" style={{ borderColor: 'var(--theme-border)' }}>
          {ticketTable(
            backlogRows,
            all.length ? 'Everything is planned. New tickets from the Board appear here.' : 'No tickets yet. Create them on the Board — they show up here until you add them to a sprint.',
          )}
        </div>
      </Card>

      {!sortedSprints.length && all.length > 0 && can.qa && (
        <div className="text-xs text-center" style={{ color: 'var(--theme-text-muted)' }}>
          Tip: create a sprint with <b>New sprint</b>, then select tickets above and move them into it.
        </div>
      )}

      {/* Floating selection bar */}
      {selected.size > 0 && (
        <div className="fixed bottom-6 left-1/2 -translate-x-1/2 z-40 w-[calc(100%-2rem)] max-w-2xl">
          <div
            className="flex flex-wrap items-center gap-2 rounded-2xl px-3 py-2 shadow-2xl border"
            style={{ backgroundColor: 'var(--theme-text-primary)', color: 'var(--theme-bg-surface)', borderColor: 'transparent' }}
          >
            <span className="text-xs font-bold px-2 tabular-nums">{selected.size} selected</span>
            <span className="w-px h-5 opacity-20" style={{ backgroundColor: 'currentColor' }} />
            <Select
              className="!w-auto flex-1 min-w-[9rem] text-xs !border-transparent"
              value=""
              onChange={(e) => e.target.value && bulk({ sprintId: e.target.value === 'none' ? null : e.target.value })}
              aria-label="Move to sprint"
            >
              <option value="">Move to sprint…</option>
              <option value="none">Backlog (no sprint)</option>
              {sortedSprints.filter((s) => s.status !== 'CLOSED').map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </Select>
            <Select
              className="!w-auto flex-1 min-w-[9rem] text-xs !border-transparent"
              value=""
              onChange={(e) => e.target.value && bulk({ releaseId: e.target.value === 'none' ? null : e.target.value })}
              aria-label="Set release"
            >
              <option value="">Set release…</option>
              <option value="none">No release</option>
              {(releases.data ?? []).filter((r) => r.status !== 'RELEASED').map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
            </Select>
            <button onClick={() => setSelected(new Set())} className="p-1.5 rounded-lg opacity-70 hover:opacity-100" aria-label="Clear selection" title="Clear selection">
              <X size={14} />
            </button>
          </div>
        </div>
      )}

      {confirmEl}
      {editing && <SprintModal projectId={projectId} sprint={editing} onClose={() => setEditing(null)} onSaved={() => { setEditing(null); sprints.reload(); }} />}
    </div>
  );
};

const SprintModal: React.FC<{ projectId: string; sprint: Partial<Sprint>; onClose: () => void; onSaved: () => void }> = ({ projectId, sprint, onClose, onSaved }) => {
  const [form, setForm] = useState({
    name: sprint.name ?? '',
    goal: sprint.goal ?? '',
    startDate: toDateInput(sprint.startDate),
    endDate: toDateInput(sprint.endDate),
  });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const save = async () => {
    setBusy(true);
    setError(null);
    try {
      const body = { ...form, goal: form.goal || null, startDate: form.startDate || null, endDate: form.endDate || null };
      if (sprint.id) await api.patch(qaPath(projectId, `/sprints/${sprint.id}`), body);
      else await api.post(qaPath(projectId, '/sprints'), body);
      onSaved();
    } catch (err) {
      setError(errorMessage(err));
    } finally {
      setBusy(false);
    }
  };
  return (
    <Modal
      title={sprint.id ? 'Edit sprint' : 'New sprint'}
      onClose={onClose}
      footer={<><Btn variant="ghost" onClick={onClose}>Cancel</Btn><Btn variant="primary" busy={busy} disabled={!form.name.trim()} onClick={save}>{sprint.id ? 'Save' : 'Create sprint'}</Btn></>}
    >
      <ErrorText error={error} />
      <p className="text-xs" style={{ color: 'var(--theme-text-muted)' }}>A sprint is a fixed 1–2 week period. The team commits to finishing the tickets placed in it.</p>
      <Field label="Name"><Input autoFocus value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="Sprint 1" /></Field>
      <Field label="Goal" hint="One sentence the team is aiming for."><TextArea rows={2} value={form.goal} onChange={(e) => setForm({ ...form, goal: e.target.value })} placeholder="e.g. Users can log in and reset their password" /></Field>
      <div className="grid grid-cols-2 gap-3">
        <Field label="Start"><Input type="date" value={form.startDate} onChange={(e) => setForm({ ...form, startDate: e.target.value })} /></Field>
        <Field label="End"><Input type="date" value={form.endDate} onChange={(e) => setForm({ ...form, endDate: e.target.value })} /></Field>
      </div>
    </Modal>
  );
};
