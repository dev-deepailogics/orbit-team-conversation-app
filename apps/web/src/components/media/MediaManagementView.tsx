'use client';

import React, { useCallback, useEffect, useState } from 'react';
import { Workspace } from '@orbit/types';
import { api } from '../../lib/api';
import { ArrowLeft, Cloud, HardDrive, Hash, Lock, RefreshCw, Search, Users, X } from '@/components/ui/icons';
import { Video } from 'lucide-react';
import { DANGER, SUCCESS, WARNING, tint } from '../settings/ui';
import { ObjectStorageModal } from './ObjectStorageModal';
import { STORAGE_NAMES, StorageBoard, StorageConnections, StorageTarget as Target, isStorageConnected } from './StorageBoard';

/**
 * GET /api/storage/board: the workspace's channels and where each one stores its uploaded files, plus one card for all
 * Video Library recordings (with how many there are, how many aren't in its column yet, and a move under way). Never
 * includes keys.
 */
type VideoStatus = { count: number; elsewhere: number; moving: { done: number; total: number } | null };
type ChannelCard = { id: string; name: string; kind: 'public' | 'private' | 'direct' | 'videos'; target: Target; videos?: VideoStatus };
type Board = StorageConnections & { channels: ChannelCard[] };

const MUTED = 'var(--theme-text-muted)';

/** What Google's redirect back to this page (?drive=...) means. */
const DRIVE_RESULTS: Record<string, { text: string; ok: boolean }> = {
  connected: { text: 'Google Drive is connected.', ok: true },
  cancelled: { text: 'Google Drive was not connected: the Google sign-in was cancelled.', ok: false },
  expired: { text: 'That Google sign-in link expired. Press Connect Drive again.', ok: false },
  denied: { text: 'Only workspace owners and admins can connect Google Drive.', ok: false },
  failed: { text: 'Google Drive could not be connected. Please try again.', ok: false },
};

const kindIcon = (kind: ChannelCard['kind']) =>
  kind === 'private' ? Lock : kind === 'direct' ? Users : kind === 'videos' ? Video : Hash;
const VIDEO_LIBRARY = 'video-library';
const plural = (n: number, word: string) => `${n} ${word}${n === 1 ? '' : 's'}`;

/**
 * Media Management: three columns (this server, Google Drive, MEGA S4). Dragging a channel into a column sends that
 * channel's new uploads there; files it already has stay where they are and keep opening. A channel in a column whose
 * account isn't connected keeps storing on the server until it is. The Video Library card is different: dragging it
 * moves every recording there (and new ones go there too), in the background, with its progress on the card.
 */
export const MediaManagementView: React.FC<{ workspace: Workspace; onBackToOrganizationControl?: () => void }> = ({
  workspace,
  onBackToOrganizationControl,
}) => {
  const [board, setBoard] = useState<Board | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; ok: boolean } | null>(null);
  const [query, setQuery] = useState('');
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

  // While the videos are being moved, follow the progress.
  const videoCard = board?.channels.find((c) => c.id === VIDEO_LIBRARY);
  const videosMoving = !!videoCard?.videos?.moving;
  useEffect(() => {
    if (!videosMoving) return;
    const timer = setInterval(load, 2000);
    return () => clearInterval(timer);
  }, [videosMoving, load]);

  // Back from Google's consent screen: say how it went, then drop the parameter from the address.
  useEffect(() => {
    const url = new URL(window.location.href);
    const result = url.searchParams.get('drive');
    if (!result) return;
    setNotice(DRIVE_RESULTS[result] ?? DRIVE_RESULTS.failed);
    url.searchParams.delete('drive');
    window.history.replaceState(null, '', url.toString());
  }, []);

  const move = async (channelId: string, target: Target, retry = false) => {
    const card = board?.channels.find((c) => c.id === channelId);
    if (!board || !card || (card.target === target && !retry)) return;
    if (!isStorageConnected(board, target)) {
      setNotice({ text: `Connect ${STORAGE_NAMES[target]} first, then move ${card.videos ? 'videos' : 'channels'} into it.`, ok: false });
      return;
    }
    if (card.videos && !retry) {
      const count = card.videos.count;
      if (
        !confirm(
          `Move all ${plural(count, 'video')} to ${STORAGE_NAMES[target]}?\n\n` +
            `Each video and its thumbnail is copied there and then deleted from ${STORAGE_NAMES[card.target]}, so it is stored in one place only. New recordings will be saved to ${STORAGE_NAMES[target]} too. Videos keep playing while they move.`,
        )
      )
        return;
    }
    const previous = card.target;
    const setTarget = (t: Target) =>
      setBoard((b) => (b ? { ...b, channels: b.channels.map((c) => (c.id === channelId ? { ...c, target: t } : c)) } : b));
    setTarget(target);
    setSaving(channelId);
    try {
      const { data } = await api.put<{ videos?: VideoStatus }>('/api/storage/channels', { workspaceId: workspace.id, channel: channelId, target });
      if (data.videos) {
        const videos = data.videos;
        setBoard((b) => (b ? { ...b, channels: b.channels.map((c) => (c.id === channelId ? { ...c, videos } : c)) } : b));
      }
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
            Drag a channel to choose where its new files are stored; files it already has stay where they are. Drag the Video
            Library to move all its videos at once.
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

            <StorageBoard
              connections={board}
              items={board.channels.filter((c) => c.name.toLowerCase().includes(query.trim().toLowerCase()))}
              noun="channels"
              itemName={(card) => card.name}
              renderItem={(card) => {
                const KindIcon = kindIcon(card.kind);
                const videos = card.videos;
                return (
                  <>
                    <KindIcon size={14} style={{ color: MUTED }} className="shrink-0" />
                    <span className="flex flex-col min-w-0 flex-1">
                      <span className="text-[13px] font-medium truncate" title={card.name}>
                        {card.name}
                      </span>
                      {videos && (
                        <span className="text-[11px] truncate" style={{ color: MUTED }}>
                          {videos.moving
                            ? `Moving ${Math.min(videos.moving.done + 1, videos.moving.total)} of ${videos.moving.total}…`
                            : plural(videos.count, 'video')}
                        </span>
                      )}
                      {videos && !videos.moving && videos.elsewhere > 0 && (
                        <span className="text-[11px] mt-0.5 flex items-center gap-1.5" style={{ color: WARNING }}>
                          {plural(videos.elsewhere, 'video')} not moved yet
                          <button
                            onClick={(e) => {
                              e.stopPropagation();
                              move(card.id, card.target, true);
                            }}
                            className="font-bold underline"
                          >
                            Retry
                          </button>
                        </span>
                      )}
                    </span>
                  </>
                );
              }}
              onMove={move}
              busyId={saving ?? (videosMoving ? VIDEO_LIBRARY : null)}
              emptyText={query ? 'No matching channels' : 'Drop channels here'}
              disconnectedNote={(title) => `Until ${title} is connected, these channels store their files on the server.`}
              onConnect={(target) => (target === 'drive' ? connectDrive() : setMegaOpen(true))}
              connectDisabled={busy}
            />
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
