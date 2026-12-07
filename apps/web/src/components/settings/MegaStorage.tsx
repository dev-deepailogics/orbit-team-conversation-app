'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Workspace } from '@orbit/types';
import { Cloud, X } from '@/components/ui/icons';
import { api } from '../../lib/api';
import { formatFileSize } from '../chat/FileAttachmentList';
import { DANGER, DialogButton, DialogFrame, SUCCESS, WARNING, tint } from './ui';

/** GET /api/mega/status */
export type MegaStatus = {
  connected: boolean;
  attached?: boolean;
  email?: string;
  canManage: boolean;
  requiresReconnect?: boolean;
  error?: string;
  spaceUsed?: number | null;
  spaceTotal?: number | null;
};

export const fetchMegaStatus = (workspaceId: string) =>
  api.get<MegaStatus>(`/api/mega/status?workspaceId=${workspaceId}`).then((res) => res.data);

/** One line describing where the workspace's MEGA account stands. */
export function describeMega(status: MegaStatus): { title: string; detail: string; color: string } {
  if (status.connected) {
    const space =
      status.spaceUsed != null && status.spaceTotal
        ? ` · ${formatFileSize(status.spaceUsed)} of ${formatFileSize(status.spaceTotal)} used`
        : '';
    return { title: 'Attached', detail: `New uploads are stored in ${status.email}${space}`, color: SUCCESS };
  }
  if (status.attached) {
    return {
      title: status.requiresReconnect ? 'Sign-in has ended' : 'Not reachable',
      detail: status.requiresReconnect
        ? `${status.email}: uploads are refused until a workspace admin attaches MEGA again`
        : `${status.email}: uploads are refused until MEGA can be reached again`,
      color: WARNING,
    };
  }
  return { title: 'Not attached', detail: 'Files are stored on the Orbit server', color: 'var(--theme-text-muted)' };
}

const inputClass = 'h-10 px-3 rounded-[10px] border text-sm outline-none w-full';
const inputStyle: React.CSSProperties = {
  backgroundColor: 'var(--theme-bg-app)',
  borderColor: 'var(--theme-border)',
  color: 'var(--theme-text)',
};

const Field: React.FC<{ label: string; children: React.ReactNode }> = ({ label, children }) => (
  <label className="flex flex-col gap-1.5">
    <span className="text-[13px] font-semibold" style={{ color: 'var(--theme-text)' }}>
      {label}
    </span>
    {children}
  </label>
);

/**
 * The workspace's MEGA account, in its own modal (like Google Drive's): see where it stands, attach it with email and
 * password (+ two-factor code), or detach it. Only workspace owners/admins may change it; the server decides.
 */
export const MegaStorageModal: React.FC<{ workspace: Workspace; onClose: () => void; onChanged?: () => void }> = ({
  workspace,
  onClose,
  onChanged,
}) => {
  const [status, setStatus] = useState<MegaStatus | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');
  const [needsCode, setNeedsCode] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(() => {
    setLoadError(null);
    fetchMegaStatus(workspace.id)
      .then((data) => {
        setStatus(data);
        setEmail((current) => current || data.email || '');
        setFormOpen(data.canManage && (!data.attached || !!data.requiresReconnect));
      })
      .catch((err) => setLoadError(err.response?.data?.error || 'Could not check MEGA'));
  }, [workspace.id]);

  useEffect(load, [load]);

  const changed = () => {
    setPassword('');
    setCode('');
    setNeedsCode(false);
    setError(null);
    load();
    onChanged?.();
  };

  const attach = async (e: React.FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(null);
    try {
      await api.post('/api/mega/connect', { workspaceId: workspace.id, email, password, code: needsCode ? code : undefined });
      changed();
    } catch (err: any) {
      const data = err.response?.data;
      if (data?.code === 'MEGA_2FA_REQUIRED' || data?.code === 'MEGA_2FA_INVALID') setNeedsCode(true);
      setCode('');
      setError(data?.error || 'Could not attach MEGA');
    } finally {
      setBusy(false);
    }
  };

  const detach = async () => {
    if (
      !confirm(
        `Detach MEGA from ${workspace.name}?\n\n` +
          'New uploads will be stored on the Orbit server. Files already in MEGA stay there, but will not open in Orbit until the same account is attached again.'
      )
    )
      return;
    setBusy(true);
    try {
      await api.delete(`/api/mega/disconnect?workspaceId=${workspace.id}`);
      changed();
    } catch (err: any) {
      setError(err.response?.data?.error || 'Could not detach MEGA');
    } finally {
      setBusy(false);
    }
  };

  const state = status && describeMega(status);
  const canSubmit = !busy && !!email && !!password && (!needsCode || code.length === 6);

  return (
    <DialogFrame
      width={520}
      onClose={onClose}
      icon={<Cloud size={20} />}
      title="MEGA storage"
      subtitle={`Store ${workspace.name}'s files in a MEGA account`}
      closeIcon={<X size={18} />}
      footer={
        formOpen ? (
          <>
            <DialogButton type="button" onClick={status?.attached ? () => setFormOpen(false) : onClose} disabled={busy}>
              Cancel
            </DialogButton>
            <DialogButton primary type="submit" form="mega-attach-form" disabled={!canSubmit}>
              {busy ? 'Signing in…' : status?.attached ? 'Attach again' : 'Attach MEGA'}
            </DialogButton>
          </>
        ) : (
          <>
            {status?.canManage && status.attached && (
              <DialogButton type="button" onClick={detach} disabled={busy} style={{ color: DANGER }}>
                Detach
              </DialogButton>
            )}
            {status?.canManage && status.attached && (
              <DialogButton type="button" onClick={() => setFormOpen(true)} disabled={busy}>
                Use another account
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
        <p className="text-sm" style={{ color: 'var(--theme-text-muted)' }}>
          Checking MEGA…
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
              {state.title}
            </span>
            <p className="text-[13px] leading-[18px]" style={{ color: 'var(--theme-text-muted)' }}>
              {state.detail}
            </p>
          </div>

          {!status.canManage && !status.connected && (
            <p className="text-[13px]" style={{ color: 'var(--theme-text-muted)' }}>
              Ask a workspace owner or admin to attach MEGA.
            </p>
          )}

          {formOpen && (
            <form id="mega-attach-form" onSubmit={attach} className="flex flex-col gap-3">
              <Field label="MEGA email">
                <input
                  type="email"
                  required
                  autoComplete="off"
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  className={inputClass}
                  style={inputStyle}
                />
              </Field>
              <Field label="MEGA password">
                <input
                  type="password"
                  required
                  autoComplete="off"
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  className={inputClass}
                  style={inputStyle}
                />
              </Field>
              {needsCode && (
                <Field label="Two-factor code">
                  <input
                    inputMode="numeric"
                    pattern="\d{6}"
                    maxLength={6}
                    required
                    autoFocus
                    autoComplete="one-time-code"
                    placeholder="6-digit code from your authenticator app"
                    value={code}
                    onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))}
                    className={inputClass}
                    style={inputStyle}
                  />
                </Field>
              )}
              <p className="text-xs" style={{ color: 'var(--theme-text-muted)' }}>
                Orbit signs in once and keeps only a MEGA session, never the password. While MEGA is attached, everything
                uploaded in this workspace is stored in its &quot;Orbit&quot; folder. Detaching ends the session.
                {status.attached &&
                  ' Files stored in the current account open only while it is attached, so switch accounts only if you no longer need them in Orbit.'}
              </p>
            </form>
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
