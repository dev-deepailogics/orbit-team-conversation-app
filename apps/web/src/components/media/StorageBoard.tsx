'use client';

import React, { useMemo, useState } from 'react';
import { AlertTriangle, Cloud, HardDrive, Lock, RefreshCw, Server } from '@/components/ui/icons';
import { SUCCESS, WARNING, tint } from '../settings/ui';

/** Where files are stored: this server, the workspace's Google Drive, or MEGA S4. */
export type StorageTarget = 'server' | 'drive' | 'mega';

/** GET /api/storage/connections (also part of /api/storage/board). Never includes keys. */
export type StorageConnections = {
  mega: { connected: boolean; label?: string; connectedAt?: string | null };
  drive: { available: boolean; connected: boolean; email?: string; requiresReconnect?: boolean; connectedAt?: string };
};

export const STORAGE_NAMES: Record<StorageTarget, string> = { server: 'Orbit server', drive: 'Google Drive', mega: 'MEGA S4' };

/** Where a stored file is, from its key: "s3/" or "s3w/" is MEGA S4, "gd/" is Google Drive (server: services/storage.ts). */
export const storageTargetOfKey = (fileKey?: string | null): StorageTarget =>
  fileKey?.startsWith('s3/') || fileKey?.startsWith('s3w/') ? 'mega' : fileKey?.startsWith('gd/') ? 'drive' : 'server';

export const isStorageConnected = (connections: StorageConnections, target: StorageTarget) =>
  target === 'server' || (target === 'drive' ? connections.drive.connected : connections.mega.connected);

const MUTED = 'var(--theme-text-muted)';

type Column = { id: StorageTarget; title: string; icon: React.ElementType; connected: boolean; status: string };

/**
 * The server first, then connected storage in the order it was connected (Orbit's shared bucket counts as connected
 * from the start), then storage that isn't connected yet.
 */
function storageColumns({ mega, drive }: StorageConnections): Column[] {
  const list: Column[] = [
    { id: 'server', title: STORAGE_NAMES.server, icon: Server, connected: true, status: 'Always available' },
    {
      id: 'drive',
      title: STORAGE_NAMES.drive,
      icon: HardDrive,
      connected: drive.connected,
      status: drive.connected ? drive.email! : drive.requiresReconnect ? 'Needs to be connected again' : 'Not connected',
    },
    { id: 'mega', title: STORAGE_NAMES.mega, icon: Cloud, connected: mega.connected, status: mega.connected ? mega.label! : 'Not connected' },
  ];
  const since = (t: StorageTarget) =>
    t === 'server' ? -Infinity : t === 'drive' ? Date.parse(drive.connectedAt ?? '') || 0 : Date.parse(mega.connectedAt ?? '') || 0;
  const rank = (c: Column) => (c.id === 'server' ? 0 : c.connected ? 1 : 2);
  return list.sort((a, b) => rank(a) - rank(b) || since(a.id) - since(b.id));
}

interface StorageBoardProps<T extends { id: string; target: StorageTarget }> {
  connections: StorageConnections;
  /** What the board holds, already filtered: "channels" or "videos". */
  items: T[];
  noun: string;
  itemName: (item: T) => string;
  renderItem: (item: T) => React.ReactNode;
  /** Called for a drop on a connected column, or an arrow key towards any column (the caller refuses unconnected ones). */
  onMove: (id: string, target: StorageTarget) => void;
  /** The item being saved: not draggable meanwhile. */
  busyId?: string | null;
  emptyText: string;
  /** Shown above items that sit in a column whose storage isn't connected. */
  disconnectedNote: (title: string) => string;
  /** A Connect button for an empty, unconnected column. */
  onConnect?: (target: StorageTarget) => void;
  connectDisabled?: boolean;
}

/** Three columns (this server, Google Drive, MEGA S4); dragging an item into a column stores it there. */
export function StorageBoard<T extends { id: string; target: StorageTarget }>({
  connections,
  items,
  noun,
  itemName,
  renderItem,
  onMove,
  busyId,
  emptyText,
  disconnectedNote,
  onConnect,
  connectDisabled,
}: StorageBoardProps<T>) {
  const [dragging, setDragging] = useState<string | null>(null);
  const [over, setOver] = useState<StorageTarget | null>(null);
  const columns = useMemo(() => storageColumns(connections), [connections]);
  const order = columns.map((c) => c.id);

  return (
    <div className="grid grid-cols-1 md:grid-cols-3 gap-4 items-start">
      {columns.map((col) => {
        const Icon = col.icon;
        const here = items.filter((item) => item.target === col.id);
        const isOver = over === col.id && dragging !== null;
        const blocked = isOver && !col.connected;
        const canConnect = !!onConnect && (col.id === 'mega' || (col.id === 'drive' && connections.drive.available));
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
              if (id && col.connected && items.some((item) => item.id === id && item.target !== col.id)) onMove(id, col.id);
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
                  {here.length}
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
                <p className="text-[12px] font-semibold rounded-lg px-2.5 py-2 flex gap-1.5" style={{ backgroundColor: tint(WARNING, 12), color: WARNING }}>
                  <Lock size={13} className="shrink-0 mt-px" />
                  Connect {col.title} first to move {noun} here.
                </p>
              )}
              {!col.connected && here.length > 0 && (
                <p className="text-[11px] leading-4 rounded-lg px-2.5 py-2 flex gap-1.5" style={{ backgroundColor: tint(WARNING, 10), color: WARNING }}>
                  <AlertTriangle size={13} className="shrink-0 mt-px" />
                  {disconnectedNote(col.title)}
                </p>
              )}

              {here.map((item) => {
                const index = order.indexOf(item.target);
                const saving = busyId === item.id;
                return (
                  <div
                    key={item.id}
                    draggable={!saving}
                    tabIndex={0}
                    role="button"
                    aria-label={`${itemName(item)}, stored in ${col.title}. Use the left and right arrow keys to move it.`}
                    aria-busy={saving}
                    onDragStart={(e) => {
                      e.dataTransfer.setData('text/plain', item.id);
                      e.dataTransfer.effectAllowed = 'move';
                      setDragging(item.id);
                    }}
                    onDragEnd={() => {
                      setDragging(null);
                      setOver(null);
                    }}
                    onKeyDown={(e) => {
                      const next = e.key === 'ArrowRight' ? order[index + 1] : e.key === 'ArrowLeft' ? order[index - 1] : undefined;
                      if (next && !saving) {
                        e.preventDefault();
                        onMove(item.id, next);
                      }
                    }}
                    className="group rounded-xl border px-3 py-2.5 flex items-center gap-2.5 cursor-grab active:cursor-grabbing select-none transition hover:shadow-sm hover:border-[var(--theme-primary)] focus:outline-none focus-visible:border-[var(--theme-primary)]"
                    style={{
                      backgroundColor: 'var(--theme-bg-app)',
                      borderColor: 'var(--theme-border)',
                      opacity: dragging === item.id || saving ? 0.5 : 1,
                    }}
                  >
                    {renderItem(item)}
                    {saving && <RefreshCw size={12} className="animate-spin shrink-0" style={{ color: MUTED }} />}
                  </div>
                );
              })}

              {here.length === 0 && (
                <div
                  className="flex-1 min-h-[120px] rounded-xl border border-dashed flex items-center justify-center text-xs text-center px-4"
                  style={{ borderColor: isOver ? 'var(--theme-primary)' : 'var(--theme-border)', color: MUTED }}
                >
                  {col.connected ? (
                    emptyText
                  ) : (
                    <span className="flex flex-col items-center gap-2">
                      <Lock size={16} />
                      <span>
                        Connect {col.title} to move {noun} here
                      </span>
                      {canConnect && (
                        <button
                          onClick={() => onConnect!(col.id)}
                          disabled={connectDisabled}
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
  );
}
