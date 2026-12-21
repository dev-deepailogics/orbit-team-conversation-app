import type { UserGroup } from '@orbit/types';
import type { MentionUser } from '../components/chat/RichTextEditor';

/** User groups as entries of the composer's @ list (listed before people, so they aren't cut off by its length limit). */
export const groupsToMentions = (groups: UserGroup[]): MentionUser[] =>
  groups.map((g) => ({
    id: `group:${g.id}`,
    username: g.handle,
    displayName: g.name,
    isGroup: true,
    memberCount: g.memberIds.length,
  }));
