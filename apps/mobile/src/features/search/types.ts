import type { Message } from '@orbit/types';

export type SearchType = 'messages' | 'files' | 'people' | 'channels';
export type SortOrder = 'newest' | 'oldest';
export type DateRange = 'any' | '7d' | '30d' | '3m' | '12m' | 'custom';
// Must match FILE_TYPE_WHERE in apps/server/src/routes/messages.ts.
export type FileKind = 'documents' | 'images' | 'pdfs' | 'presentations' | 'spreadsheets' | 'audio' | 'video';

export interface SearchFilters {
  type: SearchType;
  userId: string | null; // From
  channelId: string | null; // In
  onlyMine: boolean;
  date: DateRange;
  // 'YYYY-MM-DD' bounds for date === 'custom' ('' = open-ended).
  from: string;
  to: string;
  fileKind: FileKind | null;
  sort: SortOrder;
}

// GET /api/messages/search adds the channel (with isAnonymous) to each message.
export type SearchMessage = Message & {
  channel?: Message['channel'] & { isAnonymous?: boolean };
};

export interface SearchPage {
  messages: SearchMessage[];
  total: number | null; // only counted on page 1
  hasMore: boolean;
}
