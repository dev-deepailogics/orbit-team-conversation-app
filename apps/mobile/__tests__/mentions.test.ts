import { htmlToMarkdown } from '../src/features/chat/htmlToMarkdown';
import { CHANNEL_MENTION, formatMentions, mentionLabel, mentionSuggestions, mentionTarget } from '../src/features/chat/mentions';

const olivia = { id: '1', username: 'olivia_b', displayName: 'Olivia Bennett' };
const alex = { id: '2', username: 'alex', displayName: 'Alex' };
const alexMorgan = { id: '3', username: 'amorgan', displayName: 'Alex Morgan' };
const odd = { id: '4', username: 'odd', displayName: 'Sam "the man"' };
const members = [olivia, alex, alexMorgan, odd];

describe('mentionLabel', () => {
  test('uses the display name, else the username when the name would break the message', () => {
    expect(mentionLabel(olivia)).toBe('Olivia Bennett');
    expect(mentionLabel(odd)).toBe('odd');
    expect(mentionLabel(CHANNEL_MENTION)).toBe('channel');
  });
});

describe('mentionSuggestions', () => {
  test('offers @channel first, then names starting with the query', () => {
    expect(mentionSuggestions(members, '', true)[0]).toBe(CHANNEL_MENTION);
    expect(mentionSuggestions(members, 'al', false).map(m => m.username)).toEqual(['alex', 'amorgan']);
    expect(mentionSuggestions(members, 'benn', false)).toEqual([olivia]);
    expect(mentionSuggestions(members, 'zzz', true)).toEqual([]);
  });
});

describe('htmlToMarkdown with mentions', () => {
  test('writes a picked mention as plain @Name, never escaped', () => {
    const html = '<html><p>hi <mention text="olivia_b" indicator="@" username="olivia_b">@olivia_b</mention> and <mention text="Olivia Bennett" indicator="@" username="olivia_b">@Olivia Bennett</mention>!</p></html>';
    expect(htmlToMarkdown(html)).toBe('hi @olivia_b and @Olivia Bennett!');
  });
});

describe('formatMentions', () => {
  test('links full names (longest first), usernames and @channel, but not code or emails', () => {
    // "Alex" is a one-word name equal to a username, so the @username rule links it, keeping the case as typed (as web).
    expect(formatMentions('hey @Alex Morgan and @Alex', members)).toBe(
      'hey [@Alex Morgan](mention://amorgan) and [@Alex](mention://Alex)',
    );
    expect(formatMentions('@channel look')).toBe('[@channel](mention://channel) look');
    expect(formatMentions('mail a@b.com `@olivia_b`', members)).toBe('mail a@b.com `@olivia_b`');
    expect(mentionTarget('mention://olivia_b')).toBe('olivia_b');
    expect(mentionTarget('https://x.com')).toBeNull();
  });

  test('shows a @username mention as the person\'s name, unless the name would break the link', () => {
    const bracket = { id: '5', username: 'br', displayName: 'Bo [dev]' };
    expect(formatMentions('ping @olivia_b @br @nobody', [...members, bracket])).toBe(
      'ping [@Olivia Bennett](mention://olivia_b) [@br](mention://br) [@nobody](mention://nobody)',
    );
  });
});
