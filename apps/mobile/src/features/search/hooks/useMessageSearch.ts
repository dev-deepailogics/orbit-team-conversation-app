import { useCallback, useEffect, useRef, useState } from 'react';
import { getErrorMessage } from '@/lib/api';
import { searchMessages } from '../services/searchApi';
import type { SearchFilters, SearchMessage } from '../types';
import { canSearch } from '../utils';

interface State {
  messages: SearchMessage[];
  total: number | null;
  hasMore: boolean;
  isLoading: boolean;
  isLoadingMore: boolean;
  error: string;
}

const idle: State = { messages: [], total: null, hasMore: false, isLoading: false, isLoadingMore: false, error: '' };

// Paged message search. `enabled` off (people/channels tabs) skips the request.
export function useMessageSearch(workspaceId: string | undefined, query: string, filters: SearchFilters, enabled: boolean) {
  const [state, setState] = useState<State>(idle);
  // Bumped per new search: late responses from an older one (or after unmount) are dropped.
  const seq = useRef(0);
  const page = useRef(1);
  const active = enabled && !!workspaceId && canSearch(query, filters);

  const run = useCallback(async () => {
    const id = ++seq.current;
    if (!active || !workspaceId) return setState(idle);
    page.current = 1;
    setState({ ...idle, isLoading: true });
    try {
      const res = await searchMessages(workspaceId, query, filters, 1);
      if (id !== seq.current) return;
      setState({ ...idle, messages: res.messages, total: res.total, hasMore: res.hasMore });
    } catch (err) {
      if (id !== seq.current) return;
      setState({ ...idle, error: getErrorMessage(err, 'Search failed. Please try again.') });
    }
  }, [active, workspaceId, query, filters]);

  useEffect(() => {
    run();
  }, [run]);

  useEffect(
    () => () => {
      seq.current++;
    },
    [],
  );

  const loadMore = async () => {
    if (!workspaceId || !state.hasMore || state.isLoading || state.isLoadingMore) return;
    const id = seq.current;
    setState(s => ({ ...s, isLoadingMore: true }));
    try {
      const res = await searchMessages(workspaceId, query, filters, page.current + 1);
      if (id !== seq.current) return;
      page.current++;
      setState(s => {
        const seen = new Set(s.messages.map(m => m.id));
        return { ...s, messages: [...s.messages, ...res.messages.filter(m => !seen.has(m.id))], hasMore: res.hasMore, isLoadingMore: false };
      });
    } catch {
      // Keep what's shown; reaching the end again retries.
      if (id === seq.current) setState(s => ({ ...s, isLoadingMore: false }));
    }
  };

  return { ...state, active, retry: run, loadMore };
}
