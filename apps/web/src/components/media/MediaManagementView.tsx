'use client';

import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { Workspace } from '@orbit/types';
import { api } from '../../lib/api';
import { AlertTriangle, ArrowLeft, Cloud, HardDrive, Hash, Lock, RefreshCw, Search, Server, Users, X } from '@/components/ui/icons';
import { DANGER, SUCCESS, WARNING, tint } from '../settings/ui';
import { ObjectStorageModal } from './ObjectStorageModal';

/** GET /api/storage/board: the workspace's channels and where each one stores its uploaded files. Never includes keys. */
type Target = 'server' | 'drive' | 'mega';
type ChannelCard = { id: string; name: string; kind: 'public' | 'private' | 'direct'; target: Target };
type Board = {
  channels: ChannelCard[];
  mega: { connected: boolean; label?: string; connectedAt?: string | null };
  drive: { available: boolean; connected: boolean; email?: string; requiresReconnect?: boolean; connectedAt?: string };
};

const MUTED = 'var(--theme-text-muted)';

/** What Google's redirect back to this page (?drive=...) means. */
const DRIVE_RESULTS: Record<string, { text: string; ok: boolean }> = {
  connected: { text: 'Google Drive is connected.', ok: true },
  cancelled: { text: 'Google Drive was not connected: the Google sign-in was cancelled.', ok: false },
  expired: { text: 'That Google sign-in link expired. Press Connect Drive again.', ok: false },
  denied: { text: 'Only workspace owners and admins can connect Google Drive.', ok: false },
  failed: { text: 'Google Drive could not be connected. Please try again.', ok: false },
};

const kindIcon = (kind: ChannelCard['kind']) => (kind === 'private' ? Lock : kind === 'direct' ? Users : Hash);

/**
 * Media Management: three columns (this server, Google Drive, MEGA S4). Dragging a channel into a column sends that
 * channel's new uploads there; files it already has stay where they are and keep opening. A channel in a column whose
 * account isn't connected keeps storing on the server until it is.
 */
export const MediaManagementView: React.FC<{ workspace: Workspace; onBackToOrganizationControl?: () => void }> = ({
  workspace,
  onBackToOrganizationControl,
}) => {
  const [board, setBoard] = useState<Board | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; ok: boolean } | null>(null);
  const [query, setQuery] = useState('');
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<Target | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [megaOpen, setMegaOpen] = useState(false);

  const load = useCallback(() => {
    setLoadError(null);
    api
      .get<Board>(`/api/storage/board?workspaceId=${workspace.id}`)
      .then((res) => setBoard(res.data))
      .catch((err) =>
        setLoadError(
          err.response
            ? err.response.data?.error || `Could not load Media Management (error ${err.response.status})`
            : "Can't reach the Orbit server. It may be restarting: try again in a moment.",
        ),
      );
  }, [workspace.id]);

  useEffect(load, [load]);

  // Back from Google's consent screen: say how it went, then drop the parameter from the address.
  useEffect(() => {
    const url = new URL(window.location.href);
    const result = url.searchParams.get('drive');
    if (!result) return;
    setNotice(DRIVE_RESULTS[result] ?? DRIVE_RESULTS.failed);
    url.searchParams.delete('drive');
    window.history.replaceState(null, '', url.toString());
  }, []);

  const isConnected = (target: Target) =>
    target === 'server' || (target === 'drive' ? !!board?.drive.connected : !!board?.mega.connected);
  const NAMES: Record<Target, string> = { server: 'Orbit server', drive: 'Google Drive', mega: 'MEGA S4' };

  const move = async (channelId: string, target: Target) => {
    const card = board?.channels.find((c) => c.id === channelId);
    if (!board || !card || card.target === target) return;
    if (!isConnected(target)) {
      setNotice({ text: `Connect ${NAMES[target]} first, then move channels into it.`, ok: false });
      return;
    }
    const previous = card.target;
    const setTarget = (t: Target) =>
      setBoard((b) => (b ? { ...b, channels: b.channels.map((c) => (c.id === channelId ? { ...c, target: t } : c)) } : b));
    setTarget(target);
    setSaving(channelId);
    try {
      await api.put('/api/storage/channels', { workspaceId: workspace.id, channel: channelId, target });
    } catch (err: any) {
      setTarget(previous);
      setNotice({ text: err.response?.data?.error || `Could not move ${card.name}`, ok: false });
    } finally {
      setSaving(null);
    }
  };

  const connectDrive = async () => {
    setBusy(true);
    try {
      const { data } = await api.post<{ url: string }>('/api/storage/drive/connect', { workspaceId: workspace.id });
      window.location.href = data.url;
    } catch (err: any) {
      setNotice({ text: err.response?.data?.error || 'Could not start the Google sign-in', ok: false });
      setBusy(false);
    }
  };

  const disconnectDrive = async () => {
    if (
      !confirm(
        `Disconnect Google Drive (${board?.drive.email}) from ${workspace.name}?\n\n` +
          'Channels in the Google Drive column will store new files on the server. Files already in Drive stay there, but will not open in Orbit until the same account is connected again.',
      )
    )
      return;
    setBusy(true);
    try {
      await api.delete(`/api/storage/drive/disconnect?workspaceId=${workspace.id}`);
      load();
    } catch (err: any) {
      setNotice({ text: err.response?.data?.error || 'Could not disconnect Google Drive', ok: false });
    } finally {
      setBusy(false);
    }
  };

  const columns = useMemo(() => {
    const match = (c: ChannelCard) => c.name.toLowerCase().includes(query.trim().toLowerCase());
    const of = (t: Target) => (board?.channels ?? []).filter((c) => c.target === t && match(c));
    const drive = board?.drive;
    const list = [
      {
        id: 'server' as const,
        title: 'Orbit server',
        icon: Server,
        connected: true,
        status: 'Always available',
        channels: of('server'),
      },
      {
        id: 'drive' as const,
        title: 'Google Drive',
        icon: HardDrive,
        connected: !!drive?.connected,
        status: drive?.connected ? drive.email! : drive?.requiresReconnect ? 'Needs to be connected again' : 'Not connected',
        channels: of('drive'),
      },
      {
        id: 'mega' as const,
        title: 'MEGA S4',
        icon: Cloud,
        connected: !!board?.mega.connected,
        status: board?.mega.connected ? board.mega.label! : 'Not connected',
        channels: of('mega'),
      },
    ];
    // The server first, then connected storage in the order it was connected (Orbit's shared bucket counts as
    // connected from the start), then storage that isn't connected yet.
    const since = (t: Target) =>
      t === 'server' ? -Infinity : t === 'drive' ? Date.parse(drive?.connectedAt ?? '') || 0 : Date.parse(board?.mega.connectedAt ?? '') || 0;
    const rank = (c: (typeof list)[number]) => (c.id === 'server' ? 0 : c.connected ? 1 : 2);
    return list.sort((a, b) => rank(a) - rank(b) || since(a.id) - since(b.id));
  }, [board, query]);
  const order = columns.map((c) => c.id);

  const headerButton = 'h-9 px-3.5 rounded-xl text-xs font-bold flex items-center gap-1.5 transition hover:opacity-90 disabled:opacity-50';

  return (
    <div className="flex-1 flex flex-col h-full w-full overflow-y-auto" style={{ backgroundColor: 'var(--theme-bg-app)', color: 'var(--theme-text)' }}>
      {/* Header */}
      <div
        className="px-6 py-5 border-b flex flex-col sm:flex-row sm:items-center justify-between gap-4 shrink-0"
        style={{ backgroundColor: 'var(--theme-bg-surface)', borderColor: 'var(--theme-border)' }}
      >
        <div>
          {onBackToOrganizationControl && (
            <button
              onClick={onBackToOrganizationControl}
              className="text-xs font-semibold hover:underline flex items-center gap-1.5 mb-2 transition"
              style={{ color: MUTED }}
            >
              <ArrowLeft size={14} />
              <span>Back to Organization Control</span>
            </button>
          )}
          <h1 className="text-2xl font-bold tracking-tight">Media Management</h1>
          <p className="text-xs mt-1" style={{ color: MUTED }}>
            Drag a channel to choose where its files are stored. Files it already has stay where they are.
          </p>
        </div>

        {board && (
          <div className="flex flex-wrap items-center gap-2 shrink-0 self-start sm:self-center">
            {board.drive.connected ? (
              <span
                className="h-9 pl-3 pr-1.5 rounded-xl border text-xs font-semibold flex items-center gap-2"
                style={{ backgroundColor: tint(SUCCESS, 10), borderColor: tint(SUCCESS, 30), color: SUCCESS }}
              >
                <HardDrive size={14} />
                <span className="max-w-[180px] truncate" style={{ color: 'var(--theme-text)' }} title={board.drive.email}>
                  {board.drive.email}
                </span>
                <button
                  onClick={disconnectDrive}
                  disabled={busy}
                  title="Disconnect Google Drive"
                  aria-label="Disconnect Google Drive"
                  className="w-6 h-6 rounded-lg flex items-center justify-center hover:bg-[var(--theme-bg-surface-hover)]"
                  style={{ color: MUTED }}
                >
                  <X size={13} />
                </button>
              </span>
            ) : (
              <button
                onClick={connectDrive}
                disabled={busy || !board.drive.available}
                title={board.drive.available ? 'Connect Google Drive' : "Google sign-in isn't set up on this server"}
                className={`${headerButton} text-white shadow-sm`}
                style={{ backgroundColor: 'var(--theme-primary)' }}
              >
                <HardDrive size={14} />
                <span>{board.drive.requiresReconnect ? 'Reconnect Drive' : 'Connect Drive'}</span>
              </button>
            )}

            <button
              onClick={() => setMegaOpen(true)}
              className={`${headerButton} ${board.mega.connected ? 'border' : 'text-white shadow-sm'}`}
              style={
                board.mega.connected
                  ? { backgroundColor: tint(SUCCESS, 10), borderColor: tint(SUCCESS, 30), color: 'var(--theme-text)' }
                  : { backgroundColor: 'var(--theme-primary)' }
              }
              title={board.mega.connected ? 'Manage MEGA S4' : 'Connect MEGA S4'}
            >
              <Cloud size={14} style={board.mega.connected ? { color: SUCCESS } : undefined} />
              <span>{board.mega.connected ? 'MEGA S4' : 'Connect MEGA'}</span>
            </button>
          </div>
        )}
      </div>

      <div className="w-full max-w-7xl mx-auto p-6 flex flex-col gap-4">
        {notice && (
          <div
            role="status"
            className="rounded-xl border px-4 py-2.5 text-[13px] font-medium flex items-center justify-between gap-3"
            style={{
              backgroundColor: tint(notice.ok ? SUCCESS : DANGER, 10),
              borderColor: tint(notice.ok ? SUCCESS : DANGER, 30),
              color: notice.ok ? SUCCESS : DANGER,
            }}
          >
            <span>{notice.text}</span>
            <button onClick={() => setNotice(null)} aria-label="Dismiss" style={{ color: MUTED }}>
              <X size={14} />
            </button>
          </div>
        )}

        {loadError ? (
          <div className="rounded-2xl border p-6 text-sm flex items-center justify-between gap-3" style={{ backgroundColor: 'var(--theme-bg-surface)', borderColor: 'var(--theme-border)' }}>
            <span style={{ color: DANGER }}>{loadError}</span>
            <button onClick={load} className="text-xs font-semibold flex items-center gap-1.5" style={{ color: MUTED }}>
              <RefreshCw size={13} /> Try again
            </button>
          </div>
        ) : !board ? (
          <p className="text-sm" style={{ color: MUTED }}>
            Loading channels…
          </p>
        ) : (
          <>
            <div
              className="h-10 max-w-sm w-full px-3 rounded-xl border flex items-center gap-2"
              style={{ backgroundColor: 'var(--theme-bg-surface)', borderColor: 'var(--theme-border)' }}
            >
              <Search size={15} style={{ color: MUTED }} />
              <input
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Find a channel"
                className="flex-1 bg-transparent text-sm outline-none"
                style={{ color: 'var(--theme-text)' }}
              />
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-start">
              {columns.map((col) => {
                const Icon = col.icon;
                const isOver = over === col.id && dragging !== null;
                const blocked = isOver && !col.connected;
                const connect = col.id === 'drive' ? connectDrive : col.id === 'mega' ? () => setMegaOpen(true) : undefined;
                return (
                  <section
                    key={col.id}
                    aria-label={col.title}
                    onDragOver={(e) => {
                      if (!dragging) return;
                      if (over !== col.id) setOver(col.id);
                      if (!col.connected) return; // not a drop target until it is connected
                      e.preventDefault();
                      e.dataTransfer.dropEffect = 'move';
                    }}
                    onDragLeave={(e) => {
                      if (!e.currentTarget.contains(e.relatedTarget as Node)) setOver(null);
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      const id = e.dataTransfer.getData('text/plain') || dragging;
                      setOver(null);
                      setDragging(null);
                      if (id && col.connected) move(id, col.id);
                    }}
                    className="rounded-2xl border flex flex-col min-h-[320px] transition"
                    style={{
                      backgroundColor: blocked ? tint(WARNING, 6) : isOver ? tint('var(--theme-primary)', 8) : 'var(--theme-bg-surface)',
                      borderColor: blocked ? WARNING : isOver ? 'var(--theme-primary)' : 'var(--theme-border)',
                      cursor: blocked ? 'not-allowed' : undefined,
                    }}
                  >
                    <header className="px-4 pt-4 pb-3 border-b" style={{ borderColor: 'var(--theme-border)' }}>
                      <div className="flex items-center gap-2.5">
                        <span
                          className="w-8 h-8 rounded-lg flex items-center justify-center shrink-0"
                          style={{ backgroundColor: tint('var(--theme-primary)'), color: 'var(--theme-primary)' }}
                        >
                          <Icon size={16} />
                        </span>
                        <h2 className="text-sm font-bold flex-1">{col.title}</h2>
                        <span
                          className="min-w-6 h-6 px-2 rounded-full text-[11px] font-bold flex items-center justify-center"
                          style={{ backgroundColor: 'var(--theme-bg-app)', color: MUTED }}
                        >
                          {col.channels.length}
                        </span>
                      </div>
                      <p className="mt-2 text-[11px] flex items-center gap-1.5 min-w-0">
                        <span className="w-1.5 h-1.5 rounded-full shrink-0" style={{ backgroundColor: col.connected ? SUCCESS : WARNING }} />
                        <span className="truncate" style={{ color: MUTED }} title={col.status}>
                          {col.status}
                        </span>
                      </p>
                    </header>

                    <div className="p-3 flex flex-col gap-2 flex-1">
                      {blocked && (
                        <p
                          className="text-[12px] font-semibold rounded-lg px-2.5 py-2 flex gap-1.5"
                          style={{ backgroundColor: tint(WARNING, 12), color: WARNING }}
                        >
                          <Lock size={13} className="shrink-0 mt-px" />
                          Connect {col.title} first to move channels here.
                        </p>
                      )}
                      {!col.connected && col.channels.length > 0 && (
                        <p
                          className="text-[11px] leading-4 rounded-lg px-2.5 py-2 flex gap-1.5"
                          style={{ backgroundColor: tint(WARNING, 10), color: WARNING }}
                        >
                          <AlertTriangle size={13} className="shrink-0 mt-px" />
                          Until {col.title} is connected, these channels store their files on the server.
                        </p>
                      )}

                      {col.channels.map((card) => {
                        const KindIcon = kindIcon(card.kind);
                        const index = order.indexOf(card.target);
                        return (
                          <div
                            key={card.id}
                            draggable={saving !== card.id}
                            tabIndex={0}
                            role="button"
                            aria-label={`${card.name}, stored in ${col.title}. Use the left and right arrow keys to move it.`}
                            onDragStart={(e) => {
                              e.dataTransfer.setData('text/plain', card.id);
                              e.dataTransfer.effectAllowed = 'move';
                              setDragging(card.id);
                            }}
                            onDragEnd={() => {
                              setDragging(null);
                              setOver(null);
                            }}
                            onKeyDown={(e) => {
                              const next = e.key === 'ArrowRight' ? order[index + 1] : e.key === 'ArrowLeft' ? order[index - 1] : undefined;
                              if (next) {
                                e.preventDefault();
                                move(card.id, next);
                              }
                            }}
                            className="group rounded-xl border px-3 py-2.5 flex items-center gap-2.5 cursor-grab active:cursor-grabbing select-none transition hover:shadow-sm hover:border-[var(--theme-primary)] focus:outline-none focus-visible:border-[var(--theme-primary)]"
                            style={{
                              backgroundColor: 'var(--theme-bg-app)',
                              borderColor: 'var(--theme-border)',
                              opacity: dragging === card.id || saving === card.id ? 0.5 : 1,
                            }}
                          >
                            <KindIcon size={14} style={{ color: MUTED }} className="shrink-0" />
                            <span className="text-[13px] font-medium truncate flex-1" title={card.name}>
                              {card.name}
                            </span>
                            {saving === card.id && <RefreshCw size={12} className="animate-spin shrink-0" style={{ color: MUTED }} />}
                          </div>
                        );
                      })}

                      {col.channels.length === 0 && (
                        <div
                          className="flex-1 min-h-[120px] rounded-xl border border-dashed flex items-center justify-center text-xs text-center px-4"
                          style={{ borderColor: isOver ? 'var(--theme-primary)' : 'var(--theme-border)', color: MUTED }}
                        >
                          {col.connected ? (
                            query ? 'No matching channels' : 'Drop channels here'
                          ) : (
                            <span className="flex flex-col items-center gap-2">
                              <Lock size={16} />
                              <span>Connect {col.title} to move channels here</span>
                              {connect && (board?.drive.available || col.id === 'mega') && (
                                <button
                                  onClick={connect}
                                  disabled={busy}
                                  className="h-8 px-3 rounded-lg text-xs font-bold text-white disabled:opacity-50"
                                  style={{ backgroundColor: 'var(--theme-primary)' }}
                                >
                                  {col.id === 'drive' ? 'Connect Drive' : 'Connect MEGA'}
                                </button>
                              )}
                            </span>
                          )}
                        </div>
                      )}
                    </div>
                  </section>
                );
              })}
            </div>
          </>
        )}
      </div>

      {megaOpen && (
        <ObjectStorageModal
          workspace={workspace}
          onClose={() => {
            setMegaOpen(false);
            load();
          }}
        />
      )}
    </div>
  );
};
