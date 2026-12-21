'use client';

import React, { useEffect, useMemo, useState } from 'react';
import { UserGroup, UserProfile, Workspace, WorkspaceMember, hasWorkspacePermission } from '@orbit/types';
import { Check, Pencil, Plus, Search, Trash2, Users, X } from '@/components/ui/icons';
import { Avatar } from '@/components/project/projectViewUtils';
import { api } from '../../lib/api';
import { useUserGroupStore, useUserGroups } from '../../stores/userGroupStore';
import { Card, DANGER, DialogButton, DialogFrame, OutlineButton, PageHeader, PrimaryButton, onTint, tint } from './ui';

const inputClass =
  'w-full h-10 px-3 rounded-[10px] border text-sm bg-[var(--theme-bg-app)] border-[var(--theme-border)] text-[var(--theme-text)] placeholder:text-[var(--theme-text-muted)] outline-none transition-[border-color] focus:border-[var(--theme-primary)]';

const errorText = (err: any, fallback: string): string => err?.response?.data?.error || fallback;

export const UserGroupSettings: React.FC<{ workspace: Workspace; currentUser: UserProfile | null }> = ({
  workspace,
  currentUser,
}) => {
  const groups = useUserGroups(workspace.id);
  const reload = useUserGroupStore((s) => s.load);
  const [members, setMembers] = useState<WorkspaceMember[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  // `null` = closed, `'new'` = creating, otherwise the group being edited
  const [editing, setEditing] = useState<UserGroup | 'new' | null>(null);
  const [actionError, setActionError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    api
      .get<{ members: WorkspaceMember[] }>(`/api/workspaces/${workspace.id}`)
      .then(({ data }) => !cancelled && setMembers(data.members ?? []))
      .catch((err) => !cancelled && setLoadError(errorText(err, 'Could not load workspace members')));
    return () => {
      cancelled = true;
    };
  }, [workspace.id]);

  // Same rule as the server: whoever may manage members may manage groups.
  const myRole = members.find((m) => m.userId === currentUser?.id)?.role;
  const canManage = hasWorkspacePermission(myRole, 'manageMembers', currentUser?.systemRole);
  const peopleById = useMemo(() => new Map(members.map((m) => [m.userId, m.user])), [members]);
  const eligible = useMemo(() => members.filter((m) => m.user && m.role !== 'GUEST'), [members]);

  const remove = async (group: UserGroup) => {
    if (!window.confirm(`Delete the group "${group.name}"? Mentions of @${group.handle} will stop notifying anyone.`)) return;
    setActionError(null);
    try {
      await api.delete(`/api/workspaces/${workspace.id}/user-groups/${group.id}`);
      await reload(workspace.id);
    } catch (err) {
      setActionError(errorText(err, 'Failed to delete the group'));
    }
  };

  return (
    <div className="flex-1 min-h-0 flex flex-col">
      <PageHeader
        title="User groups"
        subtitle="Group people once, then add or @mention the whole group."
        actions={canManage ? <PrimaryButton icon={<Plus size={16} />} onClick={() => setEditing('new')}>New group</PrimaryButton> : undefined}
      />
      <div className="flex-1 min-h-0 overflow-y-auto px-8 py-6 flex flex-col gap-3" style={{ backgroundColor: 'var(--theme-bg-surface)' }}>
        {(loadError || actionError) && (
          <p className="text-[13px] px-3 py-2 rounded-lg" style={{ backgroundColor: tint(DANGER), color: onTint(DANGER) }}>
            {loadError || actionError}
          </p>
        )}

        {groups.length === 0 && (
          <Card className="items-center text-center py-10">
            <Users size={28} style={{ color: 'var(--theme-text-muted)' }} />
            <p className="text-sm font-semibold" style={{ color: 'var(--theme-text)' }}>
              No groups yet
            </p>
            <p className="text-[13px] max-w-sm" style={{ color: 'var(--theme-text-muted)' }}>
              {canManage
                ? 'Create a group such as Sales or Dev. Then add it to a channel, or write @sales to notify everyone in it.'
                : 'Workspace admins can create groups such as Sales or Dev.'}
            </p>
          </Card>
        )}

        {groups.map((group) => {
          const people = group.memberIds.map((id) => peopleById.get(id)).filter((u): u is UserProfile => !!u);
          return (
            <Card key={group.id} className="!p-4">
              <div className="flex items-center gap-3">
                <span
                  className="w-10 h-10 rounded-xl flex items-center justify-center shrink-0"
                  style={{ backgroundColor: 'var(--theme-bg-surface-hover)', color: 'var(--theme-text-muted)' }}
                >
                  <Users size={18} />
                </span>
                <div className="flex-1 min-w-0 flex flex-col">
                  <p className="text-sm font-semibold truncate" style={{ color: 'var(--theme-text)' }}>
                    {group.name} <span className="font-normal" style={{ color: 'var(--theme-text-muted)' }}>@{group.handle}</span>
                  </p>
                  <p className="text-xs truncate" style={{ color: 'var(--theme-text-muted)' }}>
                    {group.description || `${group.memberIds.length} ${group.memberIds.length === 1 ? 'person' : 'people'}`}
                  </p>
                </div>
                <div className="flex -space-x-1.5 shrink-0">
                  {people.slice(0, 5).map((u) => (
                    <span key={u.id} className="rounded-full ring-2 ring-[var(--theme-bg-app)]">
                      <Avatar name={u.displayName} src={u.avatarUrl} size={24} />
                    </span>
                  ))}
                  {people.length > 5 && (
                    <span
                      className="w-6 h-6 rounded-full ring-2 ring-[var(--theme-bg-app)] flex items-center justify-center text-[10px] font-semibold"
                      style={{ backgroundColor: 'var(--theme-bg-surface-hover)', color: 'var(--theme-text-muted)' }}
                    >
                      +{people.length - 5}
                    </span>
                  )}
                </div>
                {canManage && (
                  <div className="flex items-center gap-1.5 shrink-0">
                    <OutlineButton icon={<Pencil size={14} />} onClick={() => setEditing(group)}>
                      Edit
                    </OutlineButton>
                    <button
                      type="button"
                      title="Delete group"
                      aria-label={`Delete ${group.name}`}
                      onClick={() => remove(group)}
                      className="w-9 h-9 rounded-full flex items-center justify-center transition hover:bg-[var(--theme-fill-hover)]"
                      style={{ color: DANGER }}
                    >
                      <Trash2 size={16} />
                    </button>
                  </div>
                )}
              </div>
            </Card>
          );
        })}
      </div>

      {editing && (
        <GroupEditor
          workspaceId={workspace.id}
          group={editing === 'new' ? null : editing}
          eligible={eligible}
          onClose={() => setEditing(null)}
          onSaved={async () => {
            setEditing(null);
            await reload(workspace.id);
          }}
        />
      )}
    </div>
  );
};

const GroupEditor: React.FC<{
  workspaceId: string;
  group: UserGroup | null;
  eligible: WorkspaceMember[];
  onClose: () => void;
  onSaved: () => Promise<void>;
}> = ({ workspaceId, group, eligible, onClose, onSaved }) => {
  const [name, setName] = useState(group?.name ?? '');
  const [handle, setHandle] = useState('');
  const [description, setDescription] = useState(group?.description ?? '');
  const [selected, setSelected] = useState<string[]>(group?.memberIds ?? []);
  const [search, setSearch] = useState('');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // People who left the workspace (or became guests) are dropped by the server, so they never count here either.
  const eligibleIds = useMemo(() => new Set(eligible.map((m) => m.userId)), [eligible]);
  const chosen = selected.filter((id) => eligibleIds.has(id));

  const shown = eligible.filter((m) => {
    const q = search.trim().toLowerCase();
    return !q || `${m.user?.displayName} ${m.user?.username}`.toLowerCase().includes(q);
  });
  const toggle = (id: string) => setSelected((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));

  const save = async () => {
    setSaving(true);
    setError(null);
    try {
      const base = `/api/workspaces/${workspaceId}/user-groups`;
      if (group) {
        await api.patch(`${base}/${group.id}`, { name: name.trim(), description: description.trim() || null, memberIds: chosen });
      } else {
        await api.post(base, { name: name.trim(), ...(handle.trim() ? { handle: handle.trim() } : {}), description: description.trim() || undefined, memberIds: chosen });
      }
      await onSaved();
    } catch (err) {
      setError(errorText(err, 'Failed to save the group'));
      setSaving(false);
    }
  };

  return (
    <DialogFrame
      width={520}
      onClose={onClose}
      icon={<Users size={20} />}
      title={group ? 'Edit group' : 'New group'}
      subtitle="Everyone in a group is added or notified together."
      closeIcon={<X size={18} />}
      footer={
        <>
          <DialogButton type="button" onClick={onClose} disabled={saving}>
            Cancel
          </DialogButton>
          <DialogButton type="button" primary onClick={save} disabled={saving || !name.trim()}>
            {saving ? 'Saving…' : group ? 'Save changes' : 'Create group'}
          </DialogButton>
        </>
      }
    >
      {error && (
        <p className="text-[13px] px-3 py-2 rounded-lg" style={{ backgroundColor: tint(DANGER), color: onTint(DANGER) }}>
          {error}
        </p>
      )}
      <label className="flex flex-col gap-1.5 text-[13px] font-semibold" style={{ color: 'var(--theme-text)' }}>
        Name
        <input autoFocus maxLength={50} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Sales" className={inputClass} />
      </label>
      <label className="flex flex-col gap-1.5 text-[13px] font-semibold" style={{ color: 'var(--theme-text)' }}>
        Mention handle
        {group ? (
          <span className="h-10 px-3 rounded-[10px] flex items-center text-sm font-normal" style={{ backgroundColor: 'var(--theme-bg-surface)', color: 'var(--theme-text-muted)' }}>
            @{group.handle}
          </span>
        ) : (
          <input
            maxLength={32}
            value={handle}
            onChange={(e) => setHandle(e.target.value.toLowerCase().replace(/[^a-z0-9_-]/g, ''))}
            placeholder="Defaults to the name, e.g. sales"
            className={inputClass}
          />
        )}
        <span className="text-xs font-normal" style={{ color: 'var(--theme-text-muted)' }}>
          {group ? 'The handle can’t change, so older mentions keep working.' : 'People write @handle to notify the group. It can’t be changed later.'}
        </span>
      </label>
      <label className="flex flex-col gap-1.5 text-[13px] font-semibold" style={{ color: 'var(--theme-text)' }}>
        Description <span className="font-normal" style={{ color: 'var(--theme-text-muted)' }}>(optional)</span>
        <input maxLength={200} value={description} onChange={(e) => setDescription(e.target.value)} className={inputClass} />
      </label>

      <div className="flex flex-col gap-2">
        <span className="text-[13px] font-semibold" style={{ color: 'var(--theme-text)' }}>
          Members · {chosen.length}
        </span>
        <label className="h-10 px-3 rounded-[10px] border flex items-center gap-2 focus-within:border-[var(--theme-primary)]" style={{ backgroundColor: 'var(--theme-bg-app)', borderColor: 'var(--theme-border)' }}>
          <Search size={15} style={{ color: 'var(--theme-text-muted)' }} />
          <input
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Search people"
            className="flex-1 min-w-0 bg-transparent outline-none text-sm placeholder:text-[var(--theme-text-muted)]"
            style={{ color: 'var(--theme-text)' }}
          />
        </label>
        <div className="max-h-56 overflow-y-auto rounded-[10px] border p-1" style={{ borderColor: 'var(--theme-border)' }}>
          {shown.length === 0 && (
            <p className="px-2.5 py-2 text-[13px]" style={{ color: 'var(--theme-text-muted)' }}>
              No matching people
            </p>
          )}
          {shown.map((m) => {
            const on = selected.includes(m.userId);
            return (
              <button
                key={m.userId}
                type="button"
                onClick={() => toggle(m.userId)}
                className="w-full h-10 px-2.5 rounded-lg flex items-center gap-2.5 text-left transition hover:bg-[var(--theme-fill-hover)]"
              >
                <Avatar name={m.user!.displayName} src={m.user!.avatarUrl} size={24} />
                <span className="text-sm font-medium truncate" style={{ color: 'var(--theme-text)' }}>
                  {m.user!.displayName}
                </span>
                <span className="text-xs truncate flex-1" style={{ color: 'var(--theme-text-muted)' }}>
                  @{m.user!.username}
                </span>
                <span
                  className="w-5 h-5 rounded-md border flex items-center justify-center shrink-0"
                  style={on ? { backgroundColor: 'var(--theme-primary)', borderColor: 'var(--theme-primary)', color: 'var(--theme-primary-text)' } : { borderColor: 'var(--theme-border)' }}
                >
                  {on && <Check size={12} />}
                </span>
              </button>
            );
          })}
        </div>
      </div>
    </DialogFrame>
  );
};
