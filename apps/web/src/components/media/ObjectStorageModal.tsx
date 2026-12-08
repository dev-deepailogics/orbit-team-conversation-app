'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Workspace } from '@orbit/types';
import { Cloud, X } from '@/components/ui/icons';
import { api } from '../../lib/api';
import { DANGER, DialogButton, DialogFrame, SUCCESS, WARNING, tint } from '../settings/ui';

/** GET /api/storage/status: where this workspace's uploads are stored. Never includes keys. */
export type StorageStatus = { canManage: boolean } & (
  | { provider: 'LOCAL' }
  | { provider: 'SHARED'; bucket: string; endpoint: string; reachable: boolean }
  | {
      provider: 'OWN';
      region: string;
      regionLabel: string;
      bucket: string;
      keyHint: string;
      reachable: boolean;
      requiresReconnect: boolean;
      shared: { bucket: string; endpoint: string } | null;
    }
);

export const fetchStorageStatus = (workspaceId: string) =>
  api.get<StorageStatus>(`/api/storage/status?workspaceId=${workspaceId}`).then((res) => res.data);

const MUTED = 'var(--theme-text-muted)';

/** One line describing where uploads go, for the Media Management picker and this modal. */
export function describeStorage(status: StorageStatus): { label: string; detail: string; color: string } {
  if (status.provider === 'OWN') {
    if (status.requiresReconnect) return { label: 'Connect again', detail: `Bucket "${status.bucket}": its keys must be entered again`, color: WARNING };
    return status.reachable
      ? { label: 'Own account', detail: `Bucket "${status.bucket}" · MEGA S4 ${status.regionLabel}`, color: SUCCESS }
      : { label: 'Not reachable', detail: `Bucket "${status.bucket}": uploads are refused until it can be reached`, color: WARNING };
  }
  if (status.provider === 'SHARED') {
    return status.reachable
      ? { label: 'Shared storage', detail: `Orbit's shared bucket on ${status.endpoint}`, color: SUCCESS }
      : { label: 'Not reachable', detail: "Orbit's shared bucket can't be reached right now", color: WARNING };
  }
  return { label: 'Orbit server', detail: 'Files are stored on the Orbit server', color: MUTED };
}

const REGIONS: [string, string][] = [
  ['eu-central-1', 'Amsterdam (eu-central-1)'],
  ['eu-central-2', 'Luxembourg (eu-central-2)'],
  ['ca-central-1', 'Montreal (ca-central-1)'],
  ['ca-west-1', 'Vancouver (ca-west-1)'],
];

const inputClass = 'h-10 px-3 rounded-[10px] border text-sm outline-none w-full';
const inputStyle: React.CSSProperties = { backgroundColor: 'var(--theme-bg-app)', borderColor: 'var(--theme-border)', color: 'var(--theme-text)' };

const Field: React.FC<{ label: string; hint?: string; children: React.ReactNode }> = ({ label, hint, children }) => (
  <label className="flex flex-col gap-1.5">
    <span className="text-[13px] font-semibold" style={{ color: 'var(--theme-text)' }}>
      {label}
    </span>
    {children}
    {hint && (
      <span className="text-[11px]" style={{ color: MUTED }}>
        {hint}
      </span>
    )}
  </label>
);

/**
 * Where the workspace's uploads are stored: its own MEGA S4 account (connected here by an owner/admin), Orbit's shared
 * bucket, or the Orbit server. The server checks the keys can write to the bucket before saving them, keeps them
 * encrypted and never sends them back.
 */
export const ObjectStorageModal: React.FC<{ workspace: Workspace; onClose: () => void }> = ({ workspace, onClose }) => {
  const [status, setStatus] = useState<StorageStatus | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [region, setRegion] = useState('eu-central-1');
  const [bucket, setBucket] = useState('');
  const [accessKeyId, setAccessKeyId] = useState('');
  const [secretAccessKey, setSecretAccessKey] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    setLoadError(null);
    fetchStorageStatus(workspace.id)
      .then((data) => {
        setStatus(data);
        if (data.provider === 'OWN') {
          setRegion(data.region);
          setBucket((b) => b || data.bucket);
        }
        setFormOpen(data.canManage && data.provider === 'OWN' && data.requiresReconnect);
      })
      .catch((err) => setLoadError(err.response?.data?.error || 'Could not check file storage'));
  }, [workspace.id]);

  useEffect(load, [load]);

  const changed = () => {
    setAccessKeyId('');
    setSecretAccessKey('');
    setError(null);
    setFormOpen(false);
    load();
  };

  const connect = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.post('/api/storage/connect', { workspaceId: workspace.id, region, bucket, accessKeyId, secretAccessKey });
      changed();
    } catch (err: any) {
      setError(err.response?.data?.error || 'Could not connect MEGA S4');
    } finally {
      setBusy(false);
    }
  };

  const disconnect = async () => {
    const fallback = status?.provider === 'OWN' && status.shared ? "Orbit's shared storage" : 'the Orbit server';
    if (
      !confirm(
        `Disconnect MEGA S4 from ${workspace.name}?\n\n` +
          `New uploads will be stored in ${fallback}. Files already in your bucket stay there, but will not open in Orbit until the same bucket is connected again.`,
      )
    )
      return;
    setBusy(true);
    try {
      await api.delete(`/api/storage/disconnect?workspaceId=${workspace.id}`);
      changed();
    } catch (err: any) {
      setError(err.response?.data?.error || 'Could not disconnect');
    } finally {
      setBusy(false);
    }
  };

  const state = status && describeStorage(status);
  const own = status?.provider === 'OWN';
  const canSubmit = !busy && !!bucket && accessKeyId.length >= 16 && secretAccessKey.length >= 16;

  return (
    <DialogFrame
      width={560}
      onClose={onClose}
      icon={<Cloud size={20} />}
      title="MEGA S4 object storage"
      subtitle={`Where ${workspace.name}'s uploaded files are stored`}
      closeIcon={<X size={18} />}
      footer={
        formOpen ? (
          <>
            <DialogButton type="button" onClick={() => setFormOpen(false)} disabled={busy}>
              Cancel
            </DialogButton>
            <DialogButton primary type="submit" form="s4-connect-form" disabled={!canSubmit}>
              {busy ? 'Checking the bucket…' : own ? 'Save and connect' : 'Connect MEGA S4'}
            </DialogButton>
          </>
        ) : (
          <>
            {status?.canManage && own && (
              <DialogButton type="button" onClick={disconnect} disabled={busy} style={{ color: DANGER }}>
                Disconnect
              </DialogButton>
            )}
            {status?.canManage && (
              <DialogButton type="button" onClick={() => setFormOpen(true)} disabled={busy}>
                {own ? 'Change account' : 'Connect your own MEGA S4'}
              </DialogButton>
            )}
            <DialogButton primary type="button" onClick={onClose}>
              Done
            </DialogButton>
          </>
        )
      }
    >
      {loadError ? (
        <p className="text-sm" style={{ color: DANGER }}>
          {loadError}
        </p>
      ) : !status || !state ? (
        <p className="text-sm" style={{ color: MUTED }}>
          Checking file storage…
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
            <div className="min-w-0">
              <p className="text-[13px] leading-[18px]" style={{ color: 'var(--theme-text)' }}>
                {state.detail}
              </p>
              {own && (
                <p className="text-[11px] mt-0.5" style={{ color: MUTED }}>
                  Access key {status.keyHint}
                </p>
              )}
            </div>
          </div>

          {formOpen ? (
            <form id="s4-connect-form" onSubmit={connect} className="flex flex-col gap-3">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <Field label="Region">
                  <select value={region} onChange={(e) => setRegion(e.target.value)} className={inputClass} style={inputStyle}>
                    {REGIONS.map(([id, label]) => (
                      <option key={id} value={id}>
                        {label}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Bucket" hint="It must already exist in MEGA S4">
                  <input
                    required
                    value={bucket}
                    onChange={(e) => setBucket(e.target.value.trim().toLowerCase())}
                    placeholder="orbit-files"
                    className={inputClass}
                    style={inputStyle}
                  />
                </Field>
              </div>
              <Field label="Access key">
                <input
                  required
                  autoComplete="off"
                  spellCheck={false}
                  value={accessKeyId}
                  onChange={(e) => setAccessKeyId(e.target.value.trim())}
                  className={`${inputClass} font-mono`}
                  style={inputStyle}
                />
              </Field>
              <Field label="Secret key">
                <input
                  required
                  type="password"
                  autoComplete="new-password"
                  value={secretAccessKey}
                  onChange={(e) => setSecretAccessKey(e.target.value.trim())}
                  className={`${inputClass} font-mono`}
                  style={inputStyle}
                />
              </Field>
              <p className="text-xs leading-[17px]" style={{ color: MUTED }}>
                Create keys in MEGA S4 → Access keys. Orbit first checks it can store and delete a test file in the bucket,
                then keeps the keys encrypted and never shows them again.
                {own && ' Files stored in the current bucket open only while it is connected.'}
              </p>
            </form>
          ) : (
            <>
              <p className="text-[13px] leading-[19px]" style={{ color: 'var(--theme-text)' }}>
                {status.provider === 'LOCAL'
                  ? 'No MEGA S4 account is connected. Connect one, then drag channels into the MEGA S4 column to store their files in your bucket.'
                  : 'Channels in the MEGA S4 column of Media Management store their files (chat and thread files, images, recordings) in this bucket. Orbit checks who may open each file; nobody gets a direct link to the bucket.'}
              </p>
              {!status.canManage && (
                <p className="text-[13px]" style={{ color: MUTED }}>
                  Only workspace owners and admins can change where files are stored.
                </p>
              )}
            </>
          )}

          {error && (
            <p role="alert" className="text-[13px] font-medium" style={{ color: DANGER }}>
              {error}
            </p>
          )}
        </>
      )}
    </DialogFrame>
  );
};
