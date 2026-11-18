'use client';

import React, { useState } from 'react';
import type { ProjectMemberRole, ProjectRole, WorkspaceMember } from '@orbit/types';
import { Trash2, UserPlus } from 'lucide-react';
import { api } from '../../lib/api';
import { errorMessage, qaPath, useProjectAccess, useQa } from '../../lib/qaApi';
import { Btn, ErrorText, Loading, Modal, ROLE_LABEL, Select, memberOptions } from './ui';

const ROLES: ProjectRole[] = ['MANAGER', 'QA_LEAD', 'TESTER', 'DEVELOPER', 'VIEWER'];
const ROLE_HINT: Record<ProjectRole, string> = {
  MANAGER: 'Everything, incl. members and release approval',
  QA_LEAD: 'Plans, cycles, suites, gates, assigning testers, approval',
  TESTER: 'Write test cases, run tests, raise bugs',
  DEVELOPER: 'Work on tickets and bugs',
  VIEWER: 'Read only',
};

export const ProjectMembersModal: React.FC<{ projectId: string; members: WorkspaceMember[]; onClose: () => void }> = ({ projectId, members, onClose }) => {
  const can = useProjectAccess(projectId);
  const team = useQa<ProjectMemberRole[]>(projectId, '/members');
  const [newUser, setNewUser] = useState('');
  const [newRole, setNewRole] = useState<ProjectRole>('TESTER');
  const [error, setError] = useState<string | null>(null);

  const act = async (fn: () => Promise<any>) => {
    setError(null);
    try {
      await fn();
      team.reload();
    } catch (err) {
      setError(errorMessage(err));
    }
  };
  const onTeam = new Set((team.data ?? []).map((m) => m.userId));
  const candidates = memberOptions(members).filter((m) => !onTeam.has(m.id));

  return (
    <Modal title="Team & roles" onClose={onClose}>
      <ErrorText error={error || team.error} />
      <p className="text-xs opacity-70">Workspace owners/admins and the project creator always act as Manager.</p>
      {team.loading ? <Loading /> : (
        <ul className="divide-y rounded-lg border" style={{ borderColor: 'var(--theme-border)' }}>
          {(team.data ?? []).map((m) => (
            <li key={m.id} className="flex items-center gap-2 px-3 py-2 text-xs" style={{ borderColor: 'var(--theme-border)' }}>
              <span className="flex-1 truncate font-medium">{m.user?.displayName ?? m.userId}</span>
              {can.manage ? (
                <>
                  <Select className="!w-32 text-xs" value={m.role} title={ROLE_HINT[m.role]} onChange={(e) => act(() => api.put(qaPath(projectId, `/members/${m.userId}`), { role: e.target.value }))}>
                    {ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
                  </Select>
                  <button onClick={() => act(() => api.delete(qaPath(projectId, `/members/${m.userId}`)))} className="opacity-50 hover:opacity-100 text-red-500" aria-label="Remove from project"><Trash2 size={12} /></button>
                </>
              ) : <span className="opacity-70">{ROLE_LABEL[m.role]}</span>}
            </li>
          ))}
        </ul>
      )}
      {can.manage && (
        <div className="flex flex-wrap gap-2 items-center">
          <Select className="flex-1 min-w-[10rem] text-xs" value={newUser} onChange={(e) => setNewUser(e.target.value)}>
            <option value="">Add workspace member…</option>
            {candidates.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
          </Select>
          <Select className="!w-32 text-xs" value={newRole} onChange={(e) => setNewRole(e.target.value as ProjectRole)}>
            {ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
          </Select>
          <Btn variant="primary" small disabled={!newUser} onClick={() => act(() => api.put(qaPath(projectId, `/members/${newUser}`), { role: newRole })).then(() => setNewUser(''))}><UserPlus size={12} /> Add</Btn>
        </div>
      )}
      <ul className="text-[11px] opacity-70 space-y-0.5">
        {ROLES.map((r) => <li key={r}><b>{ROLE_LABEL[r]}</b>: {ROLE_HINT[r]}</li>)}
      </ul>
    </Modal>
  );
};
