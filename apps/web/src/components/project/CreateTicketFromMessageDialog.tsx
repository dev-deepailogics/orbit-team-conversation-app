'use client';

import React, { useState, useEffect, useMemo, useRef } from 'react';
import { Message, Project, ProjectColumn, Ticket, WorkspaceMember } from '@orbit/types';
import { api } from '../../lib/api';
import { RichTextEditorRef } from '../chat/RichTextEditor';
import { Plus, Board } from '@/components/ui/icons';
import { TicketFields, TicketDraft, ProjectTile, saveTicketLabels } from './TicketModal';
import { ModalShell, SelectField, SecondaryButton, PrimaryButton, ErrorNote } from '../channel/modalKit';
import { useTicketAttachmentUpload, TicketAttachmentsField } from './TicketAttachments';
import { getProjectMembers } from './projectViewUtils';
import { useAuthStore } from '../../stores/authStore';

interface CreateTicketFromMessageDialogProps {
  isOpen: boolean;
  onClose: () => void;
  message: Message | null;
  projects: Project[];
  workspaceId: string;
  members: WorkspaceMember[];
  onTicketCreated?: (ticket: Ticket) => void;
  onOpenCreateProject?: () => void;
}

/**
 * The board a message's ticket goes to unless the user picks another: only when there is no real choice to make, i.e.
 * the workspace has one board, or exactly one board reports to the message's channel. Otherwise nothing is preselected
 * and the user picks, since a guess (say, the first board in the list) is how tickets ended up on the wrong board.
 */
const defaultProjectId = (projects: Project[], channelId: string | undefined): string => {
  if (projects.length === 1) return projects[0].id;
  const linked = channelId ? projects.filter((p) => p.notificationChannelId === channelId) : [];
  return linked.length === 1 ? linked[0].id : '';
};

const EMPTY_DRAFT: TicketDraft = {
  title: '',
  columnId: '',
  priority: 'MEDIUM',
  type: 'TASK',
  assigneeId: null,
  dueDate: '',
  labels: [],
};

export const CreateTicketFromMessageDialog: React.FC<CreateTicketFromMessageDialogProps> = ({
  isOpen,
  onClose,
  message,
  projects,
  workspaceId,
  members,
  onTicketCreated,
  onOpenCreateProject,
}) => {
  const editorRef = useRef<RichTextEditorRef>(null);

  const [selectedProjectId, setSelectedProjectId] = useState<string>('');
  const [columns, setColumns] = useState<ProjectColumn[]>([]);
  const [draft, setDraft] = useState<TicketDraft>(EMPTY_DRAFT);
  const [isSubmitting, setIsSubmitting] = useState(false);
  const [error, setError] = useState('');
  const upload = useTicketAttachmentUpload(workspaceId);
  const currentUserId = useAuthStore((s) => s.user?.id);

  // Assignees are limited to the selected project's people and follow the project picker.
  const assignableMembers = useMemo(
    () =>
      getProjectMembers(
        projects.find((p) => p.id === selectedProjectId),
        members,
        { currentUserId },
      ),
    [projects, selectedProjectId, members, currentUserId],
  );

  // Switching project drops an assignee who isn't on the new one.
  useEffect(() => {
    if (draft.assigneeId && !assignableMembers.some((m) => m.user?.id === draft.assigneeId)) {
      setDraft((d) => ({ ...d, assigneeId: null }));
    }
  }, [assignableMembers, draft.assigneeId]);

  const patch = (p: Partial<TicketDraft>) => setDraft((d) => ({ ...d, ...p }));

  // The project whose columns were asked for last: a slower answer for a project picked before must not overwrite it
  // (its columns would put the ticket in a column of another board).
  const columnsForRef = useRef('');
  const selectProject = async (projId: string) => {
    columnsForRef.current = projId;
    setSelectedProjectId(projId);
    setColumns([]);
    patch({ columnId: '' });
    if (!projId) return;
    try {
      // Only columns are needed; keep the ticket payload minimal.
      const res = await api.get(`/api/projects/${projId}`, { params: { ticketLimit: 1 } });
      if (columnsForRef.current !== projId) return;
      const cols: ProjectColumn[] = res.data.columns || [];
      setColumns(cols);
      patch({ columnId: cols[0]?.id || '' });
    } catch (err) {
      console.error('Failed to load project columns', err);
    }
  };

  useEffect(() => {
    if (!isOpen || !message) return;

    // Carry over the message's own attachments by default
    upload.setAttachments(
      (message.attachments || []).map((a) => ({
        id: a.id,
        fileUrl: a.fileUrl,
        fileName: a.fileName,
        fileType: a.fileType,
        fileSize: a.fileSize,
      }))
    );

    const cleanContent = (message.content || '').trim();
    const firstLine =
      cleanContent.split('\n')[0]?.replace(/^[#*`\-~>\s]+/, '').trim() || 'New Ticket from Message';
    setDraft({ ...EMPTY_DRAFT, title: firstLine.slice(0, 100) });
    setError('');
    selectProject(defaultProjectId(projects, message.channelId));
    // Only when opened for a message: live project updates (any board edited by anyone) must not reset what the user
    // already picked or typed. `projects` is read here once, for the default.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, message]);

  // The picked board was deleted meanwhile: make the user pick again rather than create on a board that is gone
  useEffect(() => {
    if (selectedProjectId && !projects.some((p) => p.id === selectedProjectId)) selectProject('');
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [projects, selectedProjectId]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedProjectId) return setError('Please select a project board first');
    if (!draft.title.trim()) return setError('Title cannot be empty');
    if (!draft.columnId) return setError('Please select a column');

    setIsSubmitting(true);
    setError('');
    const desc = editorRef.current?.getMarkdown()?.trim() || '';

    try {
      const res = await api.post(`/api/projects/${selectedProjectId}/tickets`, {
        title: draft.title.trim(),
        description: desc || null,
        columnId: draft.columnId,
        priority: draft.priority,
        type: draft.type,
        assigneeId: draft.assigneeId || null,
        dueDate: draft.dueDate ? new Date(draft.dueDate).toISOString() : null,
        images: upload.attachments,
      });
      const created = await saveTicketLabels(selectedProjectId, res.data, draft.labels);
      onTicketCreated?.(created);
      onClose();
    } catch (err: any) {
      setError(err.response?.data?.error || 'Failed to create ticket');
    } finally {
      setIsSubmitting(false);
    }
  };

  if (!isOpen || !message) return null;

  const selectedProject = projects.find((p) => p.id === selectedProjectId);

  if (projects.length === 0) {
    return (
      <ModalShell
        width={520}
        title="Create ticket"
        subtitle="Turn this message into a ticket on a project board."
        onClose={onClose}
        footer={
          <>
            <SecondaryButton onClick={onClose}>Cancel</SecondaryButton>
            <PrimaryButton
              type="button"
              onClick={() => {
                onClose();
                onOpenCreateProject?.();
              }}
            >
              <Plus size={16} />
              Create project board
            </PrimaryButton>
          </>
        }
      >
        <div className="flex flex-col items-center text-center gap-2 py-4">
          <span
            className="w-12 h-12 rounded-xl flex items-center justify-center"
            style={{ backgroundColor: 'var(--theme-bg-surface-hover)', color: 'var(--theme-text-muted)' }}
          >
            <Board size={24} />
          </span>
          <p className="text-sm font-semibold" style={{ color: 'var(--theme-text)' }}>
            No project boards yet
          </p>
          <p className="text-[13px] max-w-sm" style={{ color: 'var(--theme-text-muted)' }}>
            You need at least one project board to turn messages into tickets.
          </p>
        </div>
      </ModalShell>
    );
  }

  return (
    <ModalShell
      width={640}
      title="Create ticket"
      subtitle={selectedProject ? `Add a ticket to the ${selectedProject.name} board.` : 'Choose the board this ticket goes to.'}
      onClose={onClose}
      onSubmit={handleSubmit}
      footer={
        <>
          <SecondaryButton onClick={onClose} disabled={isSubmitting}>
            Cancel
          </SecondaryButton>
          <PrimaryButton disabled={isSubmitting || !selectedProjectId || !draft.title.trim() || !draft.columnId}>
            <Plus size={16} />
            {isSubmitting ? 'Creating…' : 'Create ticket'}
          </PrimaryButton>
        </>
      }
    >
      {error && <ErrorNote>{error}</ErrorNote>}
      <TicketFields
        draft={draft}
        onChange={patch}
        columns={columns}
        members={assignableMembers}
        editorRef={editorRef}
        initialDescription={message.content || ''}
        attachmentsField={<TicketAttachmentsField upload={upload} />}
        projectField={
          <SelectField
            searchable
            searchPlaceholder="Search projects…"
            value={selectedProjectId}
            placeholder="Choose a project board"
            options={projects.map((p) => ({ value: p.id, label: p.name, leading: <ProjectTile /> }))}
            onChange={(id) => {
              if (id !== selectedProjectId) selectProject(id);
            }}
          />
        }
      />
    </ModalShell>
  );
};
