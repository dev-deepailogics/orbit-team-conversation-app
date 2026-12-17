import { create } from 'zustand';
import { getErrorMessage } from '@/lib/api';
import { getColumnTickets, getProject, getProjects, moveTicket as moveTicketApi } from './services/projectApi';
import type { Project, ProjectColumn, StatusFilter, Ticket } from './types';
import { insertByRecency, moveTicketInColumns, TICKET_PAGE, topOrderIndex } from './utils';

interface ProjectState {
  projects: Project[];
  current: Project | null;
  isLoading: boolean;
  error: string;
  // Per column of the open project: more pages on the server / a page request in flight.
  hasMore: Record<string, boolean>;
  loadingMore: Record<string, boolean>;
  loadProjects: (workspaceId: string, status?: StatusFilter) => Promise<void>;
  openProject: (projectId: string) => Promise<void>;
  closeProject: () => void;
  loadMoreTickets: (columnId: string) => Promise<void>;
  // Optimistically puts the ticket on top of the column, then persists; resyncs and rethrows on failure.
  moveTicketTo: (t: Ticket, toColumnId: string) => Promise<void>;

  // Realtime + optimistic mutators (all no-ops when the data isn't loaded).
  upsertProject: (p: Project) => void;
  removeProject: (projectId: string) => void;
  addColumn: (c: ProjectColumn) => void;
  updateColumn: (c: ProjectColumn) => void;
  removeColumn: (columnId: string) => void;
  setColumnOrder: (projectId: string, ids: string[]) => void;
  addTicket: (t: Ticket) => void;
  updateTicket: (t: Ticket) => void;
  removeTicket: (ticketId: string) => void;
  appendTickets: (columnId: string, tickets: Ticket[]) => void;
  moveTicket: (t: Ticket, toColumnId: string, orderIndex: number) => void;
  reset: () => void;
}

const initial = { projects: [], current: null, isLoading: false, error: '', hasMore: {}, loadingMore: {} };

// Guards against out-of-order responses when the user switches project/filter quickly.
let listSeq = 0;
let openSeq = 0;

const withColumns = (s: ProjectState, fn: (cols: ProjectColumn[]) => ProjectColumn[]) =>
  s.current?.columns ? { current: { ...s.current, columns: fn(s.current.columns) } } : s;

export const useProjectStore = create<ProjectState>((set, get) => ({
  ...initial,

  loadProjects: async (workspaceId, status = 'all') => {
    const req = ++listSeq;
    set({ isLoading: true, error: '' });
    try {
      const projects = await getProjects(workspaceId, status);
      if (req === listSeq) set({ projects, isLoading: false });
    } catch (err) {
      if (req === listSeq) set({ isLoading: false, error: getErrorMessage(err, 'Failed to load projects') });
    }
  },

  openProject: async projectId => {
    const req = ++openSeq;
    if (get().current?.id !== projectId) set({ current: null });
    set({ isLoading: true, error: '' });
    try {
      const current = await getProject(projectId);
      if (req === openSeq) {
        const hasMore = Object.fromEntries((current.columns ?? []).map(c => [c.id, (c.tickets?.length ?? 0) >= TICKET_PAGE]));
        set({ current, hasMore, loadingMore: {}, isLoading: false });
      }
    } catch (err) {
      if (req === openSeq) set({ isLoading: false, error: getErrorMessage(err, 'Failed to load project') });
    }
  },

  closeProject: () => {
    openSeq++;
    set({ current: null, error: '', hasMore: {}, loadingMore: {} });
  },

  loadMoreTickets: async columnId => {
    const { current, hasMore, loadingMore } = get();
    const col = current?.columns?.find(c => c.id === columnId);
    if (!current || !col || !hasMore[columnId] || loadingMore[columnId]) return;
    const req = openSeq;
    const flag = (on: boolean) => set(s => ({ loadingMore: { ...s.loadingMore, [columnId]: on } }));
    flag(true);
    try {
      // ponytail: offset paging; a live insert/delete can shift a page by one (appendTickets dedupes). Keyset cursor if it bites.
      const page = await getColumnTickets(current.id, columnId, col.tickets?.length ?? 0);
      if (req !== openSeq) return; // project closed or refreshed meanwhile
      get().appendTickets(columnId, page);
      if (page.length < TICKET_PAGE) set(s => ({ hasMore: { ...s.hasMore, [columnId]: false } }));
    } catch {
      // Silent: the next scroll to the end (or pull-to-refresh) retries.
    } finally {
      if (req === openSeq) flag(false);
    }
  },

  moveTicketTo: async (t, toColumnId) => {
    const projectId = t.projectId;
    const target = get().current?.columns?.find(c => c.id === toColumnId);
    const orderIndex = topOrderIndex(target?.tickets ?? [], t.id);
    get().moveTicket(t, toColumnId, orderIndex);
    try {
      await moveTicketApi(projectId, t.id, toColumnId, orderIndex);
    } catch (err) {
      get().openProject(projectId);
      throw err;
    }
  },

  upsertProject: p =>
    set(s => ({
      projects: s.projects.some(x => x.id === p.id)
        ? s.projects.map(x => (x.id === p.id ? { ...x, ...p } : x))
        : [p, ...s.projects],
      current: s.current?.id === p.id ? { ...s.current, ...p, columns: s.current.columns } : s.current,
    })),

  removeProject: projectId =>
    set(s => ({
      projects: s.projects.filter(p => p.id !== projectId),
      current: s.current?.id === projectId ? null : s.current,
    })),

  addColumn: c =>
    set(s =>
      s.current?.id !== c.projectId || s.current.columns?.some(x => x.id === c.id)
        ? s
        : withColumns(s, cols => [...cols, { ...c, tickets: [] }]),
    ),

  updateColumn: c => set(s => withColumns(s, cols => cols.map(x => (x.id === c.id ? { ...x, ...c, tickets: x.tickets } : x)))),

  removeColumn: columnId => set(s => withColumns(s, cols => cols.filter(x => x.id !== columnId))),

  setColumnOrder: (projectId, ids) =>
    set(s => {
      if (s.current?.id !== projectId) return s;
      return withColumns(s, cols => {
        const byId = new Map(cols.map(c => [c.id, c]));
        const ordered = ids.map(id => byId.get(id)).filter((c): c is ProjectColumn => !!c);
        // Keep any column the event didn't mention rather than silently dropping it.
        return [...ordered, ...cols.filter(c => !ids.includes(c.id))].map((c, orderIndex) => ({ ...c, orderIndex }));
      });
    }),

  addTicket: t =>
    set(s =>
      s.current?.id !== t.projectId
        ? s
        : withColumns(s, cols =>
            cols.map(c =>
              c.id !== t.columnId || c.tickets?.some(x => x.id === t.id) ? c : { ...c, tickets: insertByRecency(c.tickets ?? [], t) },
            ),
          ),
    ),

  // A column change inside an update (e.g. edit sheet) relocates the ticket.
  updateTicket: t =>
    set(s => {
      if (s.current?.id !== t.projectId) return s;
      return withColumns(s, cols => {
        const old = cols.find(c => c.tickets?.some(x => x.id === t.id));
        if (old && old.id !== t.columnId) return moveTicketInColumns(cols, t, t.columnId);
        return cols.map(c => ({ ...c, tickets: c.tickets?.map(x => (x.id === t.id ? { ...x, ...t } : x)) }));
      });
    }),

  removeTicket: ticketId =>
    set(s => withColumns(s, cols => cols.map(c => ({ ...c, tickets: c.tickets?.filter(x => x.id !== ticketId) })))),

  appendTickets: (columnId, tickets) =>
    set(s =>
      withColumns(s, cols =>
        cols.map(c => {
          if (c.id !== columnId) return c;
          const seen = new Set((c.tickets ?? []).map(t => t.id));
          return { ...c, tickets: [...(c.tickets ?? []), ...tickets.filter(t => !seen.has(t.id))] };
        }),
      ),
    ),

  moveTicket: (t, toColumnId, orderIndex) =>
    set(s => withColumns(s, cols => moveTicketInColumns(cols, { ...t, orderIndex }, toColumnId))),

  reset: () => {
    listSeq++;
    openSeq++;
    set(initial);
  },
}));
