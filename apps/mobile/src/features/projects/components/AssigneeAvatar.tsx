import { Avatar } from '@/components/Avatar';
import { useWorkspaceStore } from '@/features/workspaces/store';
import type { PersonRef } from '../types';

// Ticket assignees only store { uid, name }; the photo comes from the workspace member list.
// Falls back to `url` (e.g. ticket.assignee.avatarUrl) and then to initials.
export function AssigneeAvatar({ person, url, className }: { person: PersonRef; url?: string | null; className?: string }) {
  const memberUrl = useWorkspaceStore(s => s.current?.members?.find(m => m.userId === person.uid)?.user?.avatarUrl);
  return <Avatar name={person.name} url={memberUrl || url} className={className} />;
}
