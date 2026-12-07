'use client';

import React, { useEffect, useState } from 'react';
import { Workspace } from '@orbit/types';
import { Check, Cloud, FolderOpen, HardDrive, X } from '@/components/ui/icons';
import { api } from '../../lib/api';
import { describeStorage, fetchStorageStatus } from './ObjectStorageModal';
import { DialogButton, DialogFrame, SUCCESS, WARNING, tint } from '../settings/ui';

export type MediaChoice = 'google' | 'mega';

type Status = { label: string; detail?: string; color: string } | null;

const MUTED = 'var(--theme-text-muted)';

const OPTIONS: {
  id: MediaChoice;
  name: string;
  tagline: string;
  icon: React.ReactNode;
  points: string[];
  action: string;
}[] = [
  {
    id: 'google',
    name: 'Google Drive',
    tagline: 'Project media library',
    icon: <HardDrive size={22} />,
    points: [
      'Organise media in folders for each project',
      'Upload large assets with resumable uploads',
      'Share view-only links with clients',
    ],
    action: 'Open media library',
  },
  {
    id: 'mega',
    name: 'MEGA S4',
    tagline: 'Object storage for uploads',
    icon: <Cloud size={22} />,
    points: [
      'Stores every file uploaded in this workspace',
      'Chat files, recordings, ticket files and images',
      "Use your own MEGA S4 bucket, or Orbit's shared one",
    ],
    action: 'Manage file storage',
  },
];

/** Live connection status shown on each option, so the choice is informed. */
function useStatuses(workspaceId: string, googleEnabled: boolean): Record<MediaChoice, Status> {
  const [google, setGoogle] = useState<Status>(null);
  const [mega, setMega] = useState<Status>(null);

  useEffect(() => {
    let alive = true;
    if (googleEnabled) {
      api
        .get('/api/google/status')
        .then(({ data }) => {
          if (!alive) return;
          setGoogle(
            data.connected
              ? { label: 'Connected', detail: data.email || undefined, color: SUCCESS }
              : data.requiresReconnect
                ? { label: 'Reconnect needed', color: WARNING }
                : { label: 'Not connected', color: MUTED },
          );
        })
        .catch(() => alive && setGoogle({ label: 'Status unavailable', color: MUTED }));
    } else {
      setGoogle({ label: 'Not available', color: MUTED });
    }
    fetchStorageStatus(workspaceId)
      .then((data) => {
        if (!alive) return;
        const state = describeStorage(data);
        setMega({ label: state.label, detail: state.detail, color: state.color });
      })
      .catch(() => alive && setMega({ label: 'Status unavailable', color: MUTED }));
    return () => {
      alive = false;
    };
  }, [workspaceId, googleEnabled]);

  return { google, mega };
}

const StatusPill: React.FC<{ status: Status }> = ({ status }) =>
  status ? (
    <span
      className="inline-flex items-center gap-1.5 h-6 px-2.5 rounded-full text-[11px] font-semibold"
      style={{ backgroundColor: tint(status.color), color: status.color }}
    >
      <span className="w-1.5 h-1.5 rounded-full" style={{ backgroundColor: status.color }} />
      {status.label}
    </span>
  ) : (
    <span className="h-6 w-24 rounded-full animate-pulse" style={{ backgroundColor: 'var(--theme-fill)' }} />
  );

/**
 * Media Management: pick where to go, Google Drive (the project media library) or MEGA (where the workspace's uploads
 * are stored). Each option says what it is for and shows its live status; Continue opens the chosen one.
 */
export const MediaStoragePicker: React.FC<{
  workspace: Workspace;
  googleEnabled: boolean;
  onClose: () => void;
  onChoose: (choice: MediaChoice) => void;
}> = ({ workspace, googleEnabled, onClose, onChoose }) => {
  const [selected, setSelected] = useState<MediaChoice | null>(null);
  const statuses = useStatuses(workspace.id, googleEnabled);
  const available = (id: MediaChoice) => id !== 'google' || googleEnabled;
  const chosen = OPTIONS.find((o) => o.id === selected);

  const onKeyDown = (e: React.KeyboardEvent) => {
    if (!['ArrowDown', 'ArrowUp', 'ArrowLeft', 'ArrowRight'].includes(e.key)) return;
    e.preventDefault();
    const ids = OPTIONS.map((o) => o.id).filter(available);
    const at = selected ? ids.indexOf(selected) : -1;
    const step = e.key === 'ArrowDown' || e.key === 'ArrowRight' ? 1 : -1;
    setSelected(ids[(at + step + ids.length) % ids.length]);
  };

  return (
    <DialogFrame
      width={720}
      onClose={onClose}
      icon={<FolderOpen size={20} />}
      title="Media Management"
      subtitle={`Choose what to manage for ${workspace.name}`}
      closeIcon={<X size={18} />}
      footer={
        <>
          <DialogButton type="button" onClick={onClose}>
            Cancel
          </DialogButton>
          <DialogButton primary type="button" disabled={!chosen} onClick={() => chosen && onChoose(chosen.id)}>
            {chosen ? chosen.action : 'Select an option'}
          </DialogButton>
        </>
      }
    >
      <div role="radiogroup" aria-label="Media option" className="grid grid-cols-1 sm:grid-cols-2 gap-3" onKeyDown={onKeyDown}>
        {OPTIONS.map((option) => {
          const isSelected = selected === option.id;
          const enabled = available(option.id);
          return (
            <button
              key={option.id}
              type="button"
              role="radio"
              aria-checked={isSelected}
              disabled={!enabled}
              tabIndex={isSelected || (!selected && option.id === OPTIONS.find((o) => available(o.id))?.id) ? 0 : -1}
              onClick={() => setSelected(option.id)}
              onDoubleClick={() => enabled && onChoose(option.id)}
              className={`relative text-left rounded-2xl border-2 p-4 flex flex-col gap-3 transition outline-none focus-visible:ring-2 focus-visible:ring-[var(--theme-primary)] disabled:opacity-55 disabled:cursor-not-allowed ${
                isSelected ? '' : 'enabled:hover:bg-[var(--theme-fill-hover)]'
              }`}
              style={{
                borderColor: isSelected ? 'var(--theme-primary)' : 'var(--theme-border)',
                backgroundColor: isSelected ? 'var(--theme-selected)' : 'var(--theme-bg-surface)',
              }}
            >
              <span
                className="absolute top-4 right-4 w-5 h-5 rounded-full border-2 flex items-center justify-center transition"
                style={{
                  borderColor: isSelected ? 'var(--theme-primary)' : 'var(--theme-border)',
                  backgroundColor: isSelected ? 'var(--theme-primary)' : 'transparent',
                  color: 'var(--theme-primary-text)',
                }}
              >
                {isSelected && <Check size={12} strokeWidth={3} />}
              </span>

              <div className="flex items-center gap-3 pr-7">
                <span
                  className="w-11 h-11 rounded-xl flex items-center justify-center shrink-0"
                  style={{
                    backgroundColor: isSelected ? 'var(--theme-bg-app)' : tint('var(--theme-primary)'),
                    color: 'var(--theme-primary)',
                  }}
                >
                  {option.icon}
                </span>
                <div className="min-w-0">
                  <p className="text-[15px] font-bold leading-5" style={{ color: 'var(--theme-text)' }}>
                    {option.name}
                  </p>
                  <p className="text-xs font-medium" style={{ color: MUTED }}>
                    {option.tagline}
                  </p>
                </div>
              </div>

              <ul className="flex flex-col gap-1.5">
                {option.points.map((point) => (
                  <li key={point} className="flex items-start gap-2 text-[13px] leading-[18px]" style={{ color: 'var(--theme-text)' }}>
                    <Check size={14} className="mt-0.5 shrink-0" style={{ color: 'var(--theme-primary)' }} />
                    {point}
                  </li>
                ))}
              </ul>

              <div className="mt-auto pt-3 border-t flex flex-col gap-1" style={{ borderColor: 'var(--theme-border)' }}>
                <StatusPill status={statuses[option.id]} />
                {statuses[option.id]?.detail && (
                  <p className="text-[11px] truncate" style={{ color: MUTED }} title={statuses[option.id]!.detail}>
                    {statuses[option.id]!.detail}
                  </p>
                )}
              </div>
            </button>
          );
        })}
      </div>
    </DialogFrame>
  );
};
