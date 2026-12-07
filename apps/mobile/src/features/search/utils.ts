import { parseYmd } from '@/lib/date';
import type { DateRange, FileKind, SearchFilters, SearchType, SortOrder } from './types';

// The server ignores shorter text queries ("a" matches nearly every message).
export const MIN_QUERY_LENGTH = 3;

export const DEFAULT_FILTERS: SearchFilters = {
  type: 'messages',
  userId: null,
  channelId: null,
  onlyMine: false,
  date: 'any',
  from: '',
  to: '',
  fileKind: null,
  sort: 'newest',
};

export const TYPE_OPTIONS: { value: SearchType; label: string }[] = [
  { value: 'messages', label: 'Messages' },
  { value: 'files', label: 'Files' },
  { value: 'people', label: 'People' },
  { value: 'channels', label: 'Channels' },
];

export const SORT_OPTIONS: { value: SortOrder; label: string }[] = [
  { value: 'newest', label: 'Newest' },
  { value: 'oldest', label: 'Oldest' },
];

export const DATE_OPTIONS: { value: DateRange; label: string }[] = [
  { value: 'any', label: 'Any time' },
  { value: '7d', label: 'Last 7 days' },
  { value: '30d', label: 'Last 30 days' },
  { value: '3m', label: 'Last 3 months' },
  { value: '12m', label: 'Last 12 months' },
  { value: 'custom', label: 'Custom' },
];

export const FILE_KIND_OPTIONS: { value: FileKind; label: string }[] = [
  { value: 'documents', label: 'Documents' },
  { value: 'images', label: 'Images' },
  { value: 'pdfs', label: 'PDFs' },
  { value: 'presentations', label: 'Presentations' },
  { value: 'spreadsheets', label: 'Spreadsheets' },
  { value: 'audio', label: 'Audio' },
  { value: 'video', label: 'Videos' },
];

const localMidnight = (ymd: string, addDays = 0) => {
  const p = parseYmd(ymd);
  return p ? new Date(p.year, p.month, p.day + addDays) : null;
};

// The date filter as an [after, before) pair of ISO instants; custom days are whole local days.
export function dateBounds(f: Pick<SearchFilters, 'date' | 'from' | 'to'>, now = new Date()): { after?: string; before?: string } {
  const back = (days: number, months = 0) =>
    new Date(now.getFullYear(), now.getMonth() - months, now.getDate() - days, now.getHours(), now.getMinutes()).toISOString();
  switch (f.date) {
    case '7d':
      return { after: back(7) };
    case '30d':
      return { after: back(30) };
    case '3m':
      return { after: back(0, 3) };
    case '12m':
      return { after: back(0, 12) };
    case 'custom': {
      const after = localMidnight(f.from);
      const before = localMidnight(f.to, 1); // `to` is inclusive
      return { ...(after ? { after: after.toISOString() } : {}), ...(before ? { before: before.toISOString() } : {}) };
    }
    default:
      return {};
  }
}

// True when the server would actually search: a long enough text, or a filter it accepts on its own.
export function canSearch(query: string, f: SearchFilters): boolean {
  const q = query.trim();
  if (q.length > 0 && q.length < MIN_QUERY_LENGTH) return false;
  return !!q || !!f.userId || f.type === 'files' || !!f.fileKind;
}

export function searchParams(workspaceId: string, query: string, f: SearchFilters, page: number, limit = 20) {
  const q = query.trim();
  return {
    workspaceId,
    page: String(page),
    limit: String(limit),
    sort: f.sort,
    ...(q ? { q } : {}),
    ...(f.userId ? { userId: f.userId } : {}),
    ...(f.channelId ? { channelId: f.channelId } : {}),
    ...(f.onlyMine ? { onlyMine: 'true' } : {}),
    ...(f.type === 'files' ? { hasAttachment: 'true' } : {}),
    ...(f.fileKind ? { fileType: f.fileKind } : {}),
    ...dateBounds(f),
  };
}

// How many filter-sheet filters are on (date + file type), for the Filters chip badge.
export const sheetFilterCount = (f: SearchFilters) => (f.date !== 'any' ? 1 : 0) + (f.fileKind ? 1 : 0);

// Splits text around case-insensitive matches of `term`, for bold/highlighted matches.
export function matchParts(text: string, term: string): { text: string; match: boolean }[] {
  const t = term.trim().toLowerCase();
  if (!t) return [{ text, match: false }];
  const parts: { text: string; match: boolean }[] = [];
  const lower = text.toLowerCase();
  let i = 0;
  for (let at = lower.indexOf(t); at !== -1; at = lower.indexOf(t, i)) {
    if (at > i) parts.push({ text: text.slice(i, at), match: false });
    parts.push({ text: text.slice(at, at + t.length), match: true });
    i = at + t.length;
  }
  if (i < text.length) parts.push({ text: text.slice(i), match: false });
  return parts;
}

// Markdown → one-line plain text, so matches can be highlighted in a result snippet.
// ponytail: regex strip of common markdown, not a parser; odd syntax may leave a stray symbol.
export function plainText(md: string): string {
  return md
    .replace(/```[\s\S]*?```/g, m => m.replace(/```\w*/g, ''))
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1') // links/images → their text
    .replace(/<@?([^>|]+)(\|[^>]*)?>/g, '$1') // <url> autolinks
    .replace(/^\s{0,3}(#{1,6}|>|[-*+]|\d+\.)\s+/gm, '') // headings, quotes, list markers
    .replace(/(\*\*|__|~~|`|\*|_)(?=\S)([\s\S]*?\S)\1/g, '$2') // bold/italic/strike/code
    .replace(/\s+/g, ' ')
    .trim();
}

// Starts a long snippet shortly before the first match, so it's visible within the line clamp.
export function snippet(text: string, term: string, lead = 40): string {
  const at = term.trim() ? text.toLowerCase().indexOf(term.trim().toLowerCase()) : -1;
  if (at <= lead + 20) return text;
  const start = text.lastIndexOf(' ', at - lead);
  return '…' + text.slice(start === -1 ? at - lead : start + 1);
}

const ordinal = (n: number) => {
  const s = n % 100 >= 11 && n % 100 <= 13 ? 'th' : ['th', 'st', 'nd', 'rd'][n % 10] ?? 'th';
  return `${n}${s}`;
};

// Slack's result date: "Nov 26th", with the year when it isn't this year.
export function resultDate(iso: string, now = new Date()): string {
  const d = new Date(iso);
  const month = d.toLocaleDateString('en-US', { month: 'short' });
  return `${month} ${ordinal(d.getDate())}${d.getFullYear() !== now.getFullYear() ? `, ${d.getFullYear()}` : ''}`;
}

// Recent searches: newest first, case-insensitive de-dupe, capped.
export const MAX_RECENT = 10;
export function pushRecent(list: string[], query: string): string[] {
  const q = query.trim();
  if (!q) return list;
  return [q, ...list.filter(r => r.toLowerCase() !== q.toLowerCase())].slice(0, MAX_RECENT);
}
