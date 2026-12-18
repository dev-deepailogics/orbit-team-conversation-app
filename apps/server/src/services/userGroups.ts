import { prisma } from '@orbit/db';
import { extractGroupHandles } from './mentionParser.js';

export interface MentionedGroup {
  handle: string;
  name: string;
  userIds: string[];
}

/**
 * The user groups of `workspaceId` that `content` @mentions by handle, with their members. One query, and none at all
 * when the text names nothing that could be a group. Members who have since left the workspace are never listed
 * (removing someone from the workspace removes them from its groups; the filter is only a second line of defence).
 */
export async function findMentionedGroups(workspaceId: string, content: string): Promise<MentionedGroup[]> {
  const handles = extractGroupHandles(content);
  if (handles.length === 0) return [];
  const groups = await prisma.userGroup.findMany({
    where: { workspaceId, handle: { in: handles } },
    select: {
      handle: true,
      name: true,
      members: { where: { user: { memberships: { some: { workspaceId } } } }, select: { userId: true } },
    },
  });
  return groups.map((g) => ({ handle: g.handle, name: g.name, userIds: g.members.map((m) => m.userId) }));
}

/** Ids of everyone in any of `groups` (a person in several is listed once). */
export const groupMemberIds = (groups: MentionedGroup[]): Set<string> =>
  new Set(groups.flatMap((g) => g.userIds));
