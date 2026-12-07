'use client';

import React, { useEffect, useState } from 'react';
import { Cloud, X } from '@/components/ui/icons';
import { api } from '../../lib/api';
import { DialogButton, DialogFrame, SUCCESS, WARNING, tint } from '../settings/ui';

/** GET /api/files/storage/status: where new uploads are stored. Never includes credentials. */
export type StorageStatus = { provider: 'LOCAL' } | { provider: 'S3'; bucket: string; endpoint: string; reachable: boolean };

export const fetchStorageStatus = () => api.get<StorageStatus>('/api/files/storage/status').then((res) => res.data);

const MUTED = 'var(--theme-text-muted)';

/** One line describing the object storage, for the Media Management picker and the details modal. */
export function describeStorage(status: StorageStatus): { label: string; detail: string; color: string } {
  if (status.provider === 'LOCAL') {
    return { label: 'Not set up', detail: 'Files are stored on the Orbit server', color: MUTED };
  }
  return status.reachable
    ? { label: 'Active', detail: `Bucket "${status.bucket}" on ${status.endpoint}`, color: SUCCESS }
    : { label: 'Not reachable', detail: `Bucket "${status.bucket}": uploads are refused until it can be reached`, color: WARNING };
}

const FOLDERS: [string, string][] = [
  ['<channel name>/', 'Files shared in that channel and its threads'],
  ['direct-messages/', 'Files shared in direct and group messages'],
  ['other-files/', 'Profile and bot pictures, document and ticket images'],
];

/**
 * MEGA S4 object storage, read-only: whether it is active and how files are kept. It is configured on the server
 * (S3_* settings), so there is nothing to attach here.
 */
export const ObjectStorageModal: React.FC<{ workspaceName: string; onClose: () => void }> = ({ workspaceName, onClose }) => {
  const [status, setStatus] = useState<StorageStatus | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetchStorageStatus()
      .then(setStatus)
      .catch((err) => setError(err.response?.data?.error || 'Could not check object storage'));
  }, []);

  const state = status && describeStorage(status);

  return (
    <DialogFrame
      width={540}
      onClose={onClose}
      icon={<Cloud size={20} />}
      title="MEGA S4 object storage"
      subtitle={`Where ${workspaceName}'s uploaded files are stored`}
      closeIcon={<X size={18} />}
      footer={
        <DialogButton primary type="button" onClick={onClose}>
          Done
        </DialogButton>
      }
    >
      {error ? (
        <p className="text-sm" style={{ color: 'var(--theme-text-muted)' }}>
          {error}
        </p>
      ) : !state ? (
        <p className="text-sm" style={{ color: MUTED }}>
          Checking object storage…
        </p>
      ) : (
        <>
          <div
            className="rounded-xl border p-3 flex items-start gap-3"
            style={{ backgroundColor: 'var(--theme-bg-surface)', borderColor: 'var(--theme-border)' }}
          >
            <span
              className="mt-0.5 h-6 px-2 rounded-full text-xs font-semibold flex items-center shrink-0"
              style={{ backgroundColor: tint(state.color), color: state.color }}
            >
              {state.label}
            </span>
            <p className="text-[13px] leading-[18px]" style={{ color: MUTED }}>
              {state.detail}
            </p>
          </div>

          {status?.provider === 'S3' ? (
            <>
              <p className="text-[13px] leading-[19px]" style={{ color: 'var(--theme-text)' }}>
                Every file uploaded in Orbit (chat and thread files, recordings, ticket files and images) is stored in
                this bucket. Orbit checks who may open each file; nobody gets a direct link to the bucket. Deleting a
                message, recording or channel deletes its files here too.
              </p>
              <div className="flex flex-col gap-1.5">
                <p className="text-xs font-semibold" style={{ color: MUTED }}>
                  In the bucket, each workspace has its own folder:
                </p>
                {FOLDERS.map(([folder, what]) => (
                  <div key={folder} className="flex items-baseline gap-2 text-[13px]">
                    <code
                      className="px-1.5 py-0.5 rounded-md text-xs shrink-0"
                      style={{ backgroundColor: 'var(--theme-fill)', color: 'var(--theme-text)' }}
                    >
                      {folder}
                    </code>
                    <span style={{ color: MUTED }}>{what}</span>
                  </div>
                ))}
              </div>
            </>
          ) : (
            <p className="text-[13px] leading-[19px]" style={{ color: MUTED }}>
              To store files in MEGA S4, a server administrator sets the S3 endpoint, bucket and access keys in the
              server&apos;s environment and restarts Orbit. Files stored before that keep working.
            </p>
          )}
        </>
      )}
    </DialogFrame>
  );
};
