import { api } from '@/lib/api';
import type { SearchFilters, SearchPage } from '../types';
import { searchParams } from '../utils';

export async function searchMessages(workspaceId: string, query: string, filters: SearchFilters, page: number): Promise<SearchPage> {
  const res = await api.get<Partial<SearchPage>>('/api/messages/search', {
    params: searchParams(workspaceId, query, filters, page),
  });
  return { messages: res.data.messages ?? [], total: res.data.total ?? null, hasMore: !!res.data.hasMore };
}
