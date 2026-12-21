// Shared @mention matching, used by mentionService (in-app notifications) and
// pushService (filtering push recipients who only want "MENTIONS" notifications).
// Kept in one place so the matching rule never drifts between the two.

const MENTION_REGEX = /(?:^|[\s(])@([a-zA-Z0-9_.-]+)/g;

export function extractMentionTokens(content: string): string[] {
  const tokens: string[] = [];
  let match: RegExpExecArray | null;
  MENTION_REGEX.lastIndex = 0;
  while ((match = MENTION_REGEX.exec(content)) !== null) {
    if (match[1]) tokens.push(match[1].toLowerCase());
  }
  return tokens;
}

/** `@channel` notifies every member of the channel the message was posted in. */
export const CHANNEL_MENTION = 'channel';

export function mentionsChannel(content: string): boolean {
  return extractMentionTokens(content).includes(CHANNEL_MENTION);
}

/** Words that already mean something after "@", so a user group can never take them. */
export const RESERVED_GROUP_HANDLES: readonly string[] = [CHANNEL_MENTION, 'here', 'everyone'];

/** A group's @mention token: lowercase letters, digits, "-" and "_"; starts and ends with a letter or digit. */
export const GROUP_HANDLE_PATTERN = /^[a-z0-9][a-z0-9_-]{0,30}[a-z0-9]$/;

/** "Sales Team!" -> "sales-team". Empty when nothing usable is left (e.g. a name made only of symbols). */
export function slugifyGroupHandle(name: string): string {
  return name
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)
    .replace(/-+$/g, '');
}

/**
 * The distinct, lowercase tokens in `content` that could name a user group. A sentence ending right after the handle
 * ("ping @sales.", "@sales-") still counts, so trailing separators are dropped; reserved words are not groups.
 */
export function extractGroupHandles(content: string): string[] {
  const handles = new Set<string>();
  for (const token of extractMentionTokens(content)) {
    const handle = token.replace(/[._-]+$/, '');
    if (GROUP_HANDLE_PATTERN.test(handle) && !RESERVED_GROUP_HANDLES.includes(handle)) handles.add(handle);
  }
  return [...handles];
}

/** Returns the ids of candidates whose username or display name is @mentioned in content. */
export function matchMentionedUserIds(
  content: string,
  candidates: { id: string; username: string; displayName: string }[],
  excludeUserId?: string | null
): string[] {
  const tokens = extractMentionTokens(content);
  if (tokens.length === 0) return [];
  const lowerContent = content.toLowerCase();

  return candidates
    .filter((u) => {
      if (!u || u.id === excludeUserId) return false;
      const uUsername = u.username.toLowerCase();
      const uDisplayName = u.displayName.toLowerCase();
      return (
        tokens.includes(uUsername) ||
        tokens.includes(uDisplayName) ||
        lowerContent.includes(`@${uDisplayName}`) ||
        lowerContent.includes(`@${uUsername}`)
      );
    })
    .map((u) => u.id);
}
