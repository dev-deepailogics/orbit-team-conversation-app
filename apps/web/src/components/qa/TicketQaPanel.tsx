'use client';

import React, { useState } from 'react';
import type { DefectSeverity, TestRunStatus, TicketType } from '@orbit/types';
import { Bug, FlaskConical, Link2, X } from 'lucide-react';
import { api } from '../../lib/api';
import { errorMessage, qaPath, useQa } from '../../lib/qaApi';
import { ErrorText, Input, Pill, RunBadge, SeverityBadge, TypeBadge } from './ui';

interface QaPanelData {
  tests: { id: string; key: string; title: string; lastRunStatus: TestRunStatus | null }[];
  links: { id: string; type: string; direction: 'in' | 'out'; ticket: { id: string; title: string; type: TicketType; issueNumber: number | null; severity: DefectSeverity | null; column: { name: string; category: string } } }[];
  raisedFrom: { id: string; attempt: number; testCase: { key: string; title: string }; cycle: { name: string } }[];
}

const LINK_LABEL: Record<string, [string, string]> = {
  DEFECT_OF: ['Bug in', 'Bugs found'],
  BLOCKS: ['Blocks', 'Blocked by'],
  RELATES: ['Relates to', 'Relates to'],
  DUPLICATES: ['Duplicates', 'Duplicated by'],
};

// "Tests & links" section inside the ticket modal: covering tests with their
// latest result, bugs traced to this requirement, and where a bug came from.
export const TicketQaPanel: React.FC<{ projectId: string; ticketId: string; canWrite: boolean }> = ({ projectId, ticketId, canWrite }) => {
  const qa = useQa<QaPanelData>(projectId, `/tickets/${ticketId}/qa`);
  const [search, setSearch] = useState('');
  const results = useQa<{ id: string; key: string; title: string }[]>(projectId, search.trim() ? `/test-cases?search=${encodeURIComponent(search.trim())}` : null);
  const [error, setError] = useState<string | null>(null);

  const act = async (fn: () => Promise<any>) => {
    setError(null);
    try {
      await fn();
      qa.reload();
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  const d = qa.data;
  if (!d) return null;
  const passed = d.tests.filter((t) => t.lastRunStatus === 'PASSED').length;

  return (
    <div className="rounded-xl border p-3 space-y-2" style={{ borderColor: 'var(--theme-border)', backgroundColor: 'var(--theme-bg-surface-hover)' }}>
      <div className="flex items-center gap-2 text-xs font-semibold uppercase tracking-wider" style={{ color: 'var(--theme-text-muted)' }}>
        <FlaskConical size={13} /> Tests & links
        {d.tests.length > 0 && <span className="normal-case font-normal">· {passed}/{d.tests.length} passing</span>}
      </div>
      <ErrorText error={error} />

      {d.raisedFrom.map((r) => (
        <p key={r.id} className="text-xs"><Bug size={11} className="inline text-red-500" /> Raised from <b>{r.testCase.key}</b> {r.testCase.title} ({r.cycle.name}{r.attempt > 1 ? `, attempt ${r.attempt}` : ''})</p>
      ))}

      <div className="space-y-1">
        {d.tests.map((t) => (
          <div key={t.id} className="flex items-center gap-2 text-xs">
            <span className="font-mono font-semibold">{t.key}</span>
            <span className="truncate flex-1">{t.title}</span>
            <RunBadge status={t.lastRunStatus} />
            {canWrite && <button type="button" onClick={() => act(() => api.delete(qaPath(projectId, `/requirement-links?ticketId=${ticketId}&testCaseId=${t.id}`)))} className="opacity-50 hover:opacity-100" aria-label="Unlink test"><X size={11} /></button>}
          </div>
        ))}
        {!d.tests.length && !d.raisedFrom.length && <p className="text-xs opacity-60">No test cases cover this ticket yet.</p>}
      </div>

      {canWrite && (
        <div className="relative">
          <Input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Link a test case (search TC key or title)…" className="text-xs" />
          {search.trim() && (results.data?.length ?? 0) > 0 && (
            <div className="absolute z-10 left-0 right-0 mt-1 rounded-lg border shadow-lg max-h-40 overflow-y-auto" style={{ backgroundColor: 'var(--theme-bg-surface)', borderColor: 'var(--theme-border)' }}>
              {results.data!.filter((r) => !d.tests.some((t) => t.id === r.id)).slice(0, 20).map((r) => (
                <button type="button" key={r.id} onClick={() => { setSearch(''); act(() => api.post(qaPath(projectId, '/requirement-links'), { ticketId, testCaseId: r.id })); }} className="w-full text-left text-xs px-2.5 py-1.5 hover:bg-black/5 dark:hover:bg-white/10">
                  <span className="font-mono font-semibold">{r.key}</span> {r.title}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {d.links.length > 0 && (
        <div className="space-y-1 pt-1">
          {d.links.map((l) => (
            <div key={l.id} className="flex items-center gap-2 text-xs">
              <Link2 size={11} className="opacity-60" />
              <span className="opacity-70 w-20 shrink-0">{(LINK_LABEL[l.type] ?? [l.type, l.type])[l.direction === 'out' ? 0 : 1]}</span>
              <TypeBadge type={l.ticket.type} compact />
              <span className={`truncate flex-1 ${l.ticket.column.category === 'DONE' ? 'line-through opacity-60' : ''}`}>#{l.ticket.issueNumber ?? '—'} {l.ticket.title}</span>
              <SeverityBadge severity={l.ticket.severity} />
              <Pill color="#64748B">{l.ticket.column.name}</Pill>
              {canWrite && <button type="button" onClick={() => act(() => api.delete(qaPath(projectId, `/ticket-links/${l.id}`)))} className="opacity-50 hover:opacity-100" aria-label="Remove link"><X size={11} /></button>}
            </div>
          ))}
        </div>
      )}
    </div>
  );
};
