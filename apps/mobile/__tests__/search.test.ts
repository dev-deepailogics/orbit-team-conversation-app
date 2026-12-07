import {
  DEFAULT_FILTERS,
  MAX_RECENT,
  canSearch,
  dateBounds,
  matchParts,
  plainText,
  pushRecent,
  resultDate,
  searchParams,
  snippet,
} from '../src/features/search/utils';

describe('search utils', () => {
  it('splits text around case-insensitive matches', () => {
    expect(matchParts('Hi, that is hi', 'HI')).toEqual([
      { text: 'Hi', match: true },
      { text: ', that is ', match: false },
      { text: 'hi', match: true },
    ]);
    expect(matchParts('abc', '')).toEqual([{ text: 'abc', match: false }]);
    expect(matchParts('abc', 'zz')).toEqual([{ text: 'abc', match: false }]);
  });

  it('only searches with a long enough query or a standalone filter', () => {
    expect(canSearch('hi', DEFAULT_FILTERS)).toBe(false);
    expect(canSearch('   ', DEFAULT_FILTERS)).toBe(false);
    expect(canSearch('hey', DEFAULT_FILTERS)).toBe(true);
    expect(canSearch('', { ...DEFAULT_FILTERS, userId: 'u1' })).toBe(true);
    expect(canSearch('', { ...DEFAULT_FILTERS, type: 'files' })).toBe(true);
    expect(canSearch('', { ...DEFAULT_FILTERS, fileKind: 'pdfs' })).toBe(true);
    // A too-short text isn't rescued by a filter: the server would return nothing.
    expect(canSearch('hi', { ...DEFAULT_FILTERS, userId: 'u1' })).toBe(false);
  });

  it('builds only the params that are set', () => {
    expect(searchParams('w1', ' hello ', DEFAULT_FILTERS, 1)).toEqual({ workspaceId: 'w1', page: '1', limit: '20', sort: 'newest', q: 'hello' });
    const p = searchParams('w1', '', { ...DEFAULT_FILTERS, type: 'files', fileKind: 'images', onlyMine: true, userId: 'u', channelId: 'c', sort: 'oldest' }, 2);
    expect(p).toMatchObject({ page: '2', hasAttachment: 'true', fileType: 'images', onlyMine: 'true', userId: 'u', channelId: 'c', sort: 'oldest' });
    expect(p).not.toHaveProperty('q');
  });

  it('turns date ranges into [after, before) bounds', () => {
    const now = new Date(2026, 11, 7, 15, 30);
    expect(dateBounds({ date: 'any', from: '', to: '' }, now)).toEqual({});
    expect(new Date(dateBounds({ date: '7d', from: '', to: '' }, now).after!)).toEqual(new Date(2026, 10, 30, 15, 30));
    expect(new Date(dateBounds({ date: '3m', from: '', to: '' }, now).after!)).toEqual(new Date(2026, 8, 7, 15, 30));
    const custom = dateBounds({ date: 'custom', from: '2026-01-05', to: '2026-01-05' }, now);
    expect(new Date(custom.after!)).toEqual(new Date(2026, 0, 5));
    expect(new Date(custom.before!)).toEqual(new Date(2026, 0, 6)); // `to` day included
    expect(dateBounds({ date: 'custom', from: '', to: '' }, now)).toEqual({});
  });

  it('strips common markdown for snippets', () => {
    expect(plainText('**Hi** _there_, see [the doc](https://x.y) and `code`\n> quoted\n- item')).toBe('Hi there, see the doc and code quoted item');
    expect(plainText('')).toBe('');
  });

  it('starts long snippets near the match', () => {
    const long = `${'word '.repeat(40)}needle here`;
    expect(snippet(long, 'needle').startsWith('…')).toBe(true);
    expect(snippet(long, 'needle')).toContain('needle here');
    expect(snippet('short needle', 'needle')).toBe('short needle');
  });

  it('formats result dates like Slack', () => {
    const now = new Date(2026, 11, 7);
    expect(resultDate(new Date(2026, 10, 26).toISOString(), now)).toBe('Nov 26th');
    expect(resultDate(new Date(2026, 10, 1).toISOString(), now)).toBe('Nov 1st');
    expect(resultDate(new Date(2026, 10, 12).toISOString(), now)).toBe('Nov 12th');
    expect(resultDate(new Date(2025, 9, 23).toISOString(), now)).toBe('Oct 23rd, 2025');
  });

  it('keeps recent searches unique, newest first and capped', () => {
    expect(pushRecent(['a', 'Hello'], 'hello')).toEqual(['hello', 'a']);
    expect(pushRecent(['a'], '  ')).toEqual(['a']);
    const many = Array.from({ length: MAX_RECENT }, (_, i) => `q${i}`);
    expect(pushRecent(many, 'new')).toHaveLength(MAX_RECENT);
  });
});
