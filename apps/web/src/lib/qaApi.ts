'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import { SOCKET_EVENTS, type QaChangedEvent } from '@orbit/types';
import { api } from './api';
import { getSocket } from './socket';

export const qaPath = (projectId: string, path: string) => `/api/projects/${projectId}${path}`;

export const errorMessage = (err: any, fallback = 'Something went wrong') =>
  err?.response?.data?.error || err?.message || fallback;

// Fetches `path` and refetches whenever the server reports a QA or ticket
// change in this project, so every open QA view stays live without its own
// socket wiring. Pass null to skip fetching.
export function useQa<T>(projectId: string, path: string | null) {
  const [data, setData] = useState<T | null>(null);
  const [loading, setLoading] = useState(!!path);
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);

  const reload = useCallback(async () => {
    if (!path) return;
    const mine = ++seq.current;
    try {
      const res = await api.get(qaPath(projectId, path));
      if (mine === seq.current) {
        setData(res.data);
        setError(null);
      }
    } catch (err) {
      if (mine === seq.current) setError(errorMessage(err, 'Failed to load'));
    } finally {
      if (mine === seq.current) setLoading(false);
    }
  }, [projectId, path]);

  useEffect(() => {
    setLoading(!!path);
    setData(null);
    reload();
  }, [reload, path]);

  useEffect(() => {
    if (!path) return;
    let socket: ReturnType<typeof getSocket> | null = null;
    try {
      socket = getSocket();
    } catch {
      return;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      clearTimeout(timer);
      timer = setTimeout(reload, 250); // coalesce bursts (bulk assign, many steps)
    };
    const onQa = (e: QaChangedEvent) => e.projectId === projectId && schedule();
    const onTicket = (e: any) => (e?.projectId ?? e?.ticket?.projectId) === projectId && schedule();
    socket.on(SOCKET_EVENTS.QA_CHANGED, onQa);
    const ticketEvents = [SOCKET_EVENTS.TICKET_NEW, SOCKET_EVENTS.TICKET_UPDATE, SOCKET_EVENTS.TICKET_MOVE, SOCKET_EVENTS.TICKET_DELETE];
    ticketEvents.forEach((ev) => socket!.on(ev, onTicket));
    return () => {
      clearTimeout(timer);
      socket!.off(SOCKET_EVENTS.QA_CHANGED, onQa);
      ticketEvents.forEach((ev) => socket!.off(ev, onTicket));
    };
  }, [projectId, path, reload]);

  return { data, setData, loading, error, reload };
}

export interface ProjectAccessInfo {
  role: string | null;
  can: { view: boolean; write: boolean; qa: boolean; manage: boolean };
}

export function useProjectAccess(projectId: string) {
  const { data } = useQa<ProjectAccessInfo>(projectId, '/my-access');
  return data?.can ?? { view: true, write: false, qa: false, manage: false };
}

// Authenticated file download (CSV/PDF exports need the bearer token).
export async function downloadFile(projectId: string, path: string, fallbackName: string) {
  const res = await api.get(qaPath(projectId, path), { responseType: 'blob' });
  const disposition = String(res.headers['content-disposition'] || '');
  const name = /filename="([^"]+)"/.exec(disposition)?.[1] || fallbackName;
  const url = URL.createObjectURL(res.data);
  const a = document.createElement('a');
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Evidence upload onto a ticket / test case / run / failed step.
export async function uploadEvidence(
  projectId: string,
  file: File,
  target: { ticketId?: string; testCaseId?: string; testRunId?: string; testStepResultId?: string },
) {
  const params = new URLSearchParams({ projectId });
  Object.entries(target).forEach(([k, v]) => v && params.set(k, v));
  const form = new FormData();
  form.append('file', file);
  const res = await api.post(`/api/files/upload?${params}`, form, { headers: { 'Content-Type': 'multipart/form-data' } });
  return res.data;
}
