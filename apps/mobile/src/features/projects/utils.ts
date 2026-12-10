import type { TicketType, WorkspaceMember } from '@orbit/types';
import { priorityColors, swatches } from '@/lib/theme';
import type { ChecklistItem, PersonRef, Project, ProjectColumn, StatusFilter, Ticket, TicketEvent, TicketPriority } from './types';

export const PRIORITIES: { value: TicketPriority; label: string; color: string }[] = [
  { value: 'LOW', label: 'Low', color: priorityColors.LOW },
  { value: 'MEDIUM', label: 'Medium', color: priorityColors.MEDIUM },
  { value: 'HIGH', label: 'High', color: priorityColors.HIGH },
  { value: 'URGENT', label: 'Urgent', color: priorityColors.URGENT },
];

export const STATUS_FILTERS: { value: StatusFilter; label: string }[] = [
  { value: 'all', label: 'All' },
  { value: 'active', label: 'Active' },
  { value: 'inactive', label: 'Inactive' },
  { value: 'delivered', label: 'Delivered' },
];

export const COLUMN_COLORS = swatches;

export const priorityMeta = (p: TicketPriority) => PRIORITIES.find(x => x.value === p) ?? PRIORITIES[1];

// Ticket JSON fields are `any` on the server (imported from Firebase); guard every read.
export function getChecklist(t: Pick<Ticket, 'checklist'>): ChecklistItem[] {
  return Array.isArray(t.checklist) ? t.checklist.filter((i: ChecklistItem) => i && typeof i.text === 'string') : [];
}

export function checklistProgress(items: ChecklistItem[]): { done: number; total: number } {
  return { done: items.filter(i => i.completed).length, total: items.length };
}

// Labels arrive as strings or {name|text|label} objects.
export function getLabels(t: Pick<Ticket, 'labels'>): string[] {
  if (!Array.isArray(t.labels)) return [];
  return t.labels
    .map((l: unknown) => (typeof l === 'string' ? l : ((l as any)?.name ?? (l as any)?.text ?? (l as any)?.label)))
    .filter((l): l is string => typeof l === 'string' && l.trim().length > 0);
}

export function getEvents(t: Pick<Ticket, 'events'>): TicketEvent[] {
  return Array.isArray(t.events) ? [...t.events].reverse() : [];
}

export function getWatchers(t: Pick<Ticket, 'watchers'>): string[] {
  return Array.isArray(t.watchers) ? t.watchers : [];
}

// '2026-03-01' → ISO date the server stores; '' → null (clears). Returns undefined when invalid.
export function parseDueInput(input: string): string | null | undefined {
  const v = input.trim();
  if (!v) return null;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(v)) return undefined;
  const d = new Date(`${v}T00:00:00.000Z`);
  return Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== v ? undefined : d.toISOString();
}

export const dueToInput = (due: string | null | undefined) => (due ? due.slice(0, 10) : '');

export function isOverdue(due: string | null | undefined, now = new Date()): boolean {
  if (!due) return false;
  return due.slice(0, 10) < now.toISOString().slice(0, 10);
}

export function formatDue(due: string): string {
  const d = new Date(due);
  return Number.isNaN(d.getTime()) ? '' : d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
}

export function ticketRef(t: Ticket): string {
  return t.customId || (t.issueNumber ? `#${t.issueNumber}` : '');
}

// Same filters as the web board. 'ALL' = no filter; assignee also takes 'ME' / 'UNASSIGNED' / a user id.
export interface TicketFilters {
  query: string;
  priority: string;
  type: string;
  assignee: string;
  label: string;
}

export const NO_FILTERS: TicketFilters = { query: '', priority: 'ALL', type: 'ALL', assignee: 'ALL', label: 'ALL' };

// Mirrors TicketType from @orbit/types (type-only there, so the values live here).
export const TICKET_TYPES: { value: TicketType; label: string }[] = [
  { value: 'TASK', label: 'Task' },
  { value: 'BUG', label: 'Bug' },
  { value: 'STORY', label: 'Story' },
  { value: 'EPIC', label: 'Epic' },
];

// Dropdown filters set (search query not counted).
export const activeFilterCount = (f: TicketFilters) =>
  [f.priority, f.type, f.assignee, f.label].filter(v => v !== 'ALL').length;

export function filterTickets(tickets: Ticket[], f: TicketFilters, myId?: string): Ticket[] {
  const q = f.query.trim().toLowerCase();
  return tickets.filter(t => {
    const assignees = getAssignees(t);
    if (
      q &&
      !t.title.toLowerCase().includes(q) &&
      !ticketRef(t).toLowerCase().includes(q) &&
      !assignees.some(a => a.name.toLowerCase().includes(q))
    )
      return false;
    if (f.priority !== 'ALL' && t.priority !== f.priority) return false;
    if (f.type !== 'ALL' && (t.type || 'TASK') !== f.type) return false;
    if (f.label !== 'ALL' && !getLabels(t).includes(f.label)) return false;
    if (f.assignee === 'UNASSIGNED') return assignees.length === 0;
    if (f.assignee !== 'ALL') return assignees.some(a => a.uid === (f.assignee === 'ME' ? myId : f.assignee));
    return true;
  });
}

export function findTicket(project: Project | null, ticketId: string): Ticket | undefined {
  for (const c of project?.columns ?? []) {
    const t = c.tickets?.find(x => x.id === ticketId);
    if (t) return t;
  }
}

// Board pages are newest first, i.e. orderIndex descending (server's recentTicketOrder).
export const TICKET_PAGE = 20;

// Same as the web store's insertByRecency: place by orderIndex so live inserts land where the server would list them.
export function insertByRecency(tickets: Ticket[], ticket: Ticket): Ticket[] {
  const rest = tickets.filter(t => t.id !== ticket.id);
  const i = rest.findIndex(t => t.orderIndex < ticket.orderIndex);
  return i === -1 ? [...rest, ticket] : [...rest.slice(0, i), ticket, ...rest.slice(i)];
}

// orderIndex that puts a ticket on top of a column. The max is always in the first (loaded) page.
export const topOrderIndex = (tickets: Ticket[], ticketId?: string) =>
  Math.max(-1, ...tickets.filter(t => t.id !== ticketId).map(t => t.orderIndex ?? -1)) + 1;

// Removes the ticket from its column and inserts it into the target by its orderIndex.
export function moveTicketInColumns(columns: ProjectColumn[], ticket: Ticket, toColumnId: string): ProjectColumn[] {
  const moved = { ...ticket, columnId: toColumnId };
  return columns.map(col => {
    const rest = (col.tickets ?? []).filter(t => t.id !== ticket.id);
    return { ...col, tickets: col.id === toColumnId ? insertByRecency(rest, moved) : rest };
  });
}

// Board swipe: a light swipe steps through columns; a hard flick to the right, or a swipe right on the first column, is "back".
// ponytail: tuning knobs, from feel on device. vx is PanResponder's px/ms.
export const SWIPE = { commitRatio: 0.25, commitVx: 0.3, backVx: 1.5 };
export type SwipeAction = 'next' | 'prev' | 'back' | 'none';

export function swipeAction(dx: number, vx: number, width: number, hasPrev: boolean, hasNext: boolean): SwipeAction {
  if (dx > 0 && vx > SWIPE.backVx) return 'back';
  if (Math.abs(dx) < width * SWIPE.commitRatio && Math.abs(vx) < SWIPE.commitVx) return 'none';
  if (dx < 0) return hasNext ? 'next' : 'none';
  return hasPrev ? 'prev' : 'back';
}

export function moveItem<T>(list: T[], from: number, to: number): T[] {
  if (to < 0 || to >= list.length || from === to) return list;
  const next = [...list];
  next.splice(to, 0, next.splice(from, 1)[0]);
  return next;
}

export const memberName = (m: WorkspaceMember) => m.nickname || m.user?.displayName || m.user?.username || 'Member';

// Project.assignedEmployees comes from the web form ({ name, uid }) or the Firebase import (name only);
// resolve each to a real workspace member so we only ever offer people who can be assigned.
export function projectMembers(project: Pick<Project, 'assignedEmployees'> | null, members: WorkspaceMember[]): PersonRef[] {
  const list: any[] = Array.isArray(project?.assignedEmployees) ? project!.assignedEmployees : [];
  const seen = new Set<string>();
  const out: PersonRef[] = [];
  for (const e of list) {
    const m = members.find(x => x.userId === e?.uid) ?? members.find(x => memberName(x) === e?.name);
    if (m && !seen.has(m.userId)) {
      seen.add(m.userId);
      out.push({ uid: m.userId, name: memberName(m) });
    }
  }
  return out;
}

// Multi-assign lives in Ticket.assignees; older tickets only have the single assignee relation.
export function getAssignees(t: Pick<Ticket, 'assignees' | 'assignee'>): PersonRef[] {
  if (Array.isArray(t.assignees) && t.assignees.length) {
    return t.assignees.filter((a: PersonRef) => a && typeof a.uid === 'string').map((a: PersonRef) => ({ uid: a.uid, name: a.name || 'Member' }));
  }
  return t.assignee ? [{ uid: t.assignee.id, name: t.assignee.displayName }] : [];
}
