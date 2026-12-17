// ==========================================
// 1. User & Auth Types
// ==========================================
export type UserStatus = "ONLINE" | "OFFLINE" | "AWAY" | "BUSY" | "IN_HUDDLE";
export type SystemRole = "SUPER_ADMIN" | "USER";

export interface UserProfile {
  id: string;
  email: string;
  username: string;
  displayName: string;
  avatarUrl: string | null;
  systemRole: SystemRole;
  status: UserStatus;
  customStatusText: string | null;
  customStatusEmoji: string | null;
  /** Self-set job title; null when the member has not added one. */
  jobTitle?: string | null;
  /** False for provider (e.g. Microsoft) sessions and accounts without a password. */
  canChangePassword?: boolean;
  anonEmoji?: string | null;
  isAnonymous?: boolean;
  role?: string;
  leaves?: {
    countLeaves?: Record<string, number>;
    offCountLeaves?: Record<string, number>;
  };
  disabled?: boolean;
  isActive?: boolean;
  usersCollectionFlags?: {
    disabled?: boolean;
    isActive?: boolean;
  };
  slackThreadId?: string | null;
  slackThreadExpiry?: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AuthTokens {
  accessToken: string;
  refreshToken?: string;
  user: UserProfile;
}

// ==========================================
// 2. Workspace / Organization & Roles
// ==========================================
export type WorkspaceRole = "OWNER" | "ADMIN" | "MANAGER" | "HR" | "MEMBER" | "GUEST";

/** Roles an admin can give to a member (OWNER is fixed to the workspace creator). */
export const ASSIGNABLE_WORKSPACE_ROLES = ["ADMIN", "MANAGER", "HR", "MEMBER", "GUEST"] as const;
export type AssignableWorkspaceRole = (typeof ASSIGNABLE_WORKSPACE_ROLES)[number];

export const WORKSPACE_ROLE_LABELS: Record<WorkspaceRole, string> = {
  OWNER: "Owner",
  ADMIN: "Admin",
  MANAGER: "Manager",
  HR: "HR",
  MEMBER: "Employee",
  GUEST: "Guest",
};

export const WORKSPACE_ROLE_DESCRIPTIONS: Record<WorkspaceRole, string> = {
  OWNER: "Full control of the workspace. Can't be removed or re-assigned.",
  ADMIN: "Manages members, roles, channels, bots and settings. Sees everyone's availability.",
  MANAGER: "Sees everyone's availability and manages all projects.",
  HR: "Sees everyone's availability and attendance history (read-only).",
  MEMBER: "Chats, joins calls, creates projects and manages their own availability.",
  GUEST: "Limited member. Sees only their own availability.",
};

/**
 * Single source of truth for role-based access, shared by server and web.
 * - viewTeamAvailability: see other members' check-in times, breaks and history
 * - manageAllProjects:    see and manage every project, not only assigned ones
 * - manageMembers:        add/remove members and change their roles
 */
export type WorkspacePermission = "viewTeamAvailability" | "manageAllProjects" | "manageMembers";

export const WORKSPACE_ROLE_PERMISSIONS: Record<WorkspaceRole, readonly WorkspacePermission[]> = {
  OWNER: ["viewTeamAvailability", "manageAllProjects", "manageMembers"],
  ADMIN: ["viewTeamAvailability", "manageAllProjects", "manageMembers"],
  MANAGER: ["viewTeamAvailability", "manageAllProjects"],
  HR: ["viewTeamAvailability"],
  MEMBER: [],
  GUEST: [],
};

/** SUPER_ADMIN has every permission in every workspace. */
export function hasWorkspacePermission(
  role: WorkspaceRole | string | null | undefined,
  permission: WorkspacePermission,
  systemRole?: SystemRole | string | null,
): boolean {
  if (systemRole === "SUPER_ADMIN") return true;
  if (!role) return false;
  return WORKSPACE_ROLE_PERMISSIONS[role as WorkspaceRole]?.includes(permission) ?? false;
}

export interface ThemeConfig {
  id?: string;
  name: string;
  sidebarColor: string;
  workspaceColor: string;
  backgroundColor: string;
  surfaceColor: string;
  surfaceHoverColor?: string;
  textColor: string;
  textMutedColor: string;
  primaryColor: string;
  primaryHoverColor?: string;
  primaryTextColor?: string;
  secondaryColor: string;
  borderColor: string;
  fontFamily?: string; // CSS font-family stack; falls back to Inter
  // Optional fine-tuning; when absent each is derived from the colors above in globals.css
  selectedColor?: string; // selected nav tile / sidebar row
  accentColor?: string; // active indicator bars, unread badges
  sectionColor?: string; // sidebar section headers
}

export interface WorkspaceSettings {
  defaultTheme?: ThemeConfig;
  allowMemberThemeCustomization?: boolean;
  [key: string]: any;
}

export interface WorkspaceMemberSettings {
  theme?: ThemeConfig;
  [key: string]: any;
}

export interface Workspace {
  id: string;
  name: string;
  slug: string;
  iconUrl: string | null;
  ownerId: string;
  settings?: WorkspaceSettings | null;
  createdAt: string;
  updatedAt: string;
  _count?: {
    members: number;
    channels: number;
  };
}

export interface WorkspaceMember {
  id: string;
  workspaceId: string;
  userId: string;
  role: WorkspaceRole;
  nickname: string | null;
  settings?: WorkspaceMemberSettings | null;
  joinedAt: string;
  user?: UserProfile;
  // Only present when this object is actually a ChannelMember (Channel.members
  // reuses this type) — this user's notification preference for that channel.
  notificationPreference?: "ALL" | "MENTIONS" | "MUTED";
}

// ==========================================
// 3. Channels & Direct Messages
// ==========================================
export type ChannelType = "PUBLIC" | "PRIVATE" | "DIRECT" | "GROUP_DIRECT";

export interface Channel {
  id: string;
  workspaceId: string;
  name: string;
  topic: string | null;
  description: string | null;
  type: ChannelType;
  isArchived: boolean;
  isAnonymous?: boolean;
  createdById: string;
  createdAt: string;
  updatedAt: string;
  members?: WorkspaceMember[];
  unreadCount?: number;
  whiteboardData?: any;
  myAnonProfile?: {
    anonName: string;
    anonEmoji: string;
  };
}

// ==========================================
// 4. Messages, Threads, Reactions & Files
// ==========================================
export interface Attachment {
  id: string;
  workspaceId: string;
  channelId?: string | null;
  messageId?: string | null;
  uploaderId?: string | null;
  fileName: string;
  fileKey?: string;
  fileUrl: string;
  fileType: string;
  fileSize: number;
  storageProvider?: string;
  isDeleted?: boolean;
  /** True for a recorded voice message: an audio file with the fields below. */
  isVoiceMessage?: boolean;
  /** Length of a voice message in milliseconds (the audio file itself has no reliable duration). */
  durationMs?: number | null;
  /** Loudness of a voice message, `VOICE_MESSAGE_LIMITS.waveformBars` values 0-100, for drawing its waveform. */
  waveform?: number[];
  createdAt: string;
  updatedAt?: string;
  uploader?: UserProfile;
}

/** What the browser sends along with a recorded clip so the server can mark its attachment as a voice message. */
export interface VoiceMessageMeta {
  durationMs: number;
  waveform: number[];
}

/**
 * Voice-message limits, shared by the recorder (browser) and the message routes (server) so the two can never
 * disagree. Opus at the recorder's bitrate is ~0.25 MB a minute, so the byte cap leaves ample headroom.
 */
export const VOICE_MESSAGE_LIMITS = {
  /** Recording stops by itself at this length. */
  maxDurationMs: 10 * 60 * 1000,
  /** Anything shorter is treated as an accidental tap and dropped. */
  minDurationMs: 800,
  maxBytes: 25 * 1024 * 1024,
  /** Number of loudness values stored per message. */
  waveformBars: 48,
  /** Target bitrate for the recorder: plenty for speech, keeps files small. */
  bitsPerSecond: 32_000,
} as const;

/**
 * Screen-recording limits, shared by the recorder (browser) and the upload route (server) so the
 * two can never disagree. A 5-minute clip at the recorder's target bitrate is ~100 MB; the byte cap
 * leaves headroom for bitrate overshoot while still bounding storage per clip.
 */
export const RECORDING_LIMITS = {
  maxDurationSec: 5 * 60,
  maxBytes: 150 * 1024 * 1024,
  /** Containers the recorder produces and the server accepts (browsers add ;codecs=... parameters). */
  allowedMimeTypes: ['video/webm', 'video/mp4'],
} as const;

/**
 * File-upload limits shared by the browser (checks before uploading) and the server (enforces them).
 * Files larger than `chunkBytes` are sent in chunks through /api/files/uploads; smaller ones in one request.
 */
export const UPLOAD_LIMITS = {
  maxBytes: 500 * 1024 * 1024,
  chunkBytes: 8 * 1024 * 1024,
  /** Chunks of one file sent at the same time by the browser. */
  parallelChunks: 3,
  /** Unfinished chunked uploads are deleted after this long. */
  sessionTtlMs: 24 * 60 * 60 * 1000,
  /**
   * Programs and scripts that run on double-click. Rejected so Orbit can't be used to spread malware.
   * Source-code files (.js, .ts, .py, .sh, ...) are allowed: developers share them as text.
   */
  blockedExtensions: [
    '.exe', '.com', '.msi', '.msp', '.bat', '.cmd', '.scr', '.pif', '.cpl', '.dll', '.sys',
    '.ps1', '.psm1', '.vbs', '.vbe', '.jse', '.wsf', '.wsh', '.hta', '.lnk', '.reg', '.gadget',
    '.jar', '.apk', '.dmg', '.pkg', '.app', '.deb', '.rpm',
  ],
} as const;

/** Lower-cased extension including the dot ("report.PDF" -> ".pdf"), or "" when there is none. */
export function fileExtension(fileName: string): string {
  const base = fileName.split(/[\\/]/).pop() || '';
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot).toLowerCase() : '';
}

/** Why a file can't be uploaded, or null when it can. Same rules on the browser and the server. */
export function uploadRejectionReason(fileName: string, fileSize: number): string | null {
  const ext = fileExtension(fileName.trim().replace(/[.\s]+$/, ''));
  if ((UPLOAD_LIMITS.blockedExtensions as readonly string[]).includes(ext)) {
    return `"${ext}" files can't be uploaded because they can run programs on a computer`;
  }
  if (fileSize > UPLOAD_LIMITS.maxBytes) {
    return `File is too large (max ${UPLOAD_LIMITS.maxBytes / (1024 * 1024)} MB)`;
  }
  return null;
}

export interface Recording {
  id: string;
  workspaceId: string;
  channelId?: string | null;
  messageId?: string | null;
  creatorId?: string | null;
  title: string;
  attachmentId: string;
  thumbnailUrl?: string | null;
  durationSec?: number | null;
  shareSlug: string;
  viewCount: number;
  isDeleted?: boolean;
  createdAt: string;
  updatedAt?: string;
  creator?: UserProfile | null;
  attachment: Attachment;
}

export type RecordingViewerUser = Pick<UserProfile, 'id' | 'username' | 'displayName' | 'avatarUrl'>;

/** "Seen by" for a recording, visible to its creator only. */
export interface RecordingViewers {
  viewCount: number;
  /** Conversations the clip was posted in. A DM's name is the other people's names. */
  sharedIn: { id: string; type: ChannelType; name: string }[];
  /** Workspace members who played it, most recent first. */
  seen: { user: RecordingViewerUser; firstViewedAt: string; lastViewedAt: string; plays: number }[];
  /** Members of those conversations who haven't played it yet. */
  notSeen: RecordingViewerUser[];
}

/** Sent to the creator's own socket room when someone plays their clip. */
export interface RecordingViewedEvent {
  recordingId: string;
  viewCount: number;
}

export interface StorageCategoryStat {
  category:
    | "images"
    | "videos"
    | "audio"
    | "documents"
    | "archives"
    | "code"
    | "other";
  label: string;
  bytes: number;
  count: number;
  color: string;
}

export interface StorageStats {
  totalBytes: number;
  formattedTotal: string;
  fileCount: number;
  categories: StorageCategoryStat[];
  recentFiles?: Attachment[];
}

export interface Reaction {
  id: string;
  messageId: string;
  userId: string;
  emoji: string;
  user?: UserProfile;
}

/**
 * Which messages a conversation's tab lists: people's (Messages tab), bots' (Bots tab), or both (the Messages tab
 * for someone who chose to see bot messages there too).
 */
export type MessageSource = 'people' | 'bots' | 'all';

export interface Message {
  id: string;
  channelId: string;
  userId: string;
  parentMessageId: string | null; // For threads
  quotedMessageId?: string | null; // For quote replies
  quotedMessage?: Message | null;
  channel?: Pick<Channel, 'id' | 'name' | 'type'>; // Present on a quoted message; differs from the quoting one's when forwarded
  anonName?: string | null;
  anonEmoji?: string | null;
  isAnonymous?: boolean;
  isSelf?: boolean;
  content: string; // Markdown or rich text
  isEdited: boolean;
  isDeleted: boolean;
  // When an admin (not the author) deleted the message: who. Absent when the author deleted it.
  deletedById?: string | null;
  deletedByName?: string | null;
  isPinned: boolean;
  createdAt: string;
  updatedAt: string;
  user?: UserProfile;
  bot?: BotApp;
  attachments?: Attachment[];
  reactions?: Reaction[];
  replyCount?: number;
  latestReplyAt?: string | null;
  poll?: MessagePoll | null;
  /** On the delivery of a just-sent message only (never stored): the sender's id for the "sending" placeholder it replaces. */
  clientId?: string;
}

/** Shared by the server's validation and the web's poll form. */
export const POLL_LIMITS = { questionLength: 300, optionLength: 100, minOptions: 2, maxOptions: 10 } as const;

export interface PollVoter {
  id: string;
  displayName: string;
  avatarUrl?: string | null;
}

export interface PollOptionView {
  id: string;
  text: string;
  voteCount: number;
  /** Who picked this option. Never present in anonymous channels, where only counts are shared. */
  voters?: PollVoter[];
}

/** A poll as one viewer sees it. */
export interface MessagePoll {
  id: string;
  question: string;
  allowMultiple: boolean;
  options: PollOptionView[];
  /** Distinct people who voted. */
  voterCount: number;
  /** Option ids the viewer picked. Absent on broadcasts, which go to everyone (clients keep their own). */
  myVotes?: string[];
}

export interface PollUpdatedPayload {
  messageId: string;
  channelId: string;
  poll: MessagePoll;
}

// ==========================================
// 5. Notifications
// ==========================================
export type NotificationType =
  | "MENTION"
  | "DIRECT_MESSAGE"
  | "REACTION"
  | "THREAD_REPLY"
  | "HUDDLE_INVITE"
  | "SYSTEM";

export interface AppNotification {
  id: string;
  userId: string;
  workspaceId: string;
  type: NotificationType;
  title: string;
  body: string;
  read: boolean;
  linkUrl: string | null;
  channelId?: string | null;
  messageId?: string | null;
  createdAt: string;
}

// ==========================================
// 6. Huddle (LiveKit Audio/Video/Screen Share)
// ==========================================
export interface HuddleSession {
  id: string;
  channelId: string;
  workspaceId: string;
  roomName: string; // LiveKit room
  hostUserId: string;
  isActive: boolean;
  startedAt: string;
  endedAt?: string | null;
  participants: HuddleParticipant[];
}

export interface HuddleParticipant {
  userId: string;
  joinedAt: string;
  isMuted: boolean;
  isVideoOn: boolean;
  isScreenSharing: boolean;
  user?: UserProfile;
}

export interface LiveKitTokenResponse {
  token: string;
  roomName: string;
  serverUrl: string;
}

// ==========================================
// 7. Bot, Webhooks & Developer Platform
// ==========================================
export type BotScope =
  | "channels:read"
  | "channels:write"
  | "chat:write"
  | "chat:read"
  | "users:read"
  | "files:write"
  | "commands";

export interface BotApp {
  id: string;
  workspaceId: string;
  name: string;
  description: string | null;
  avatarUrl: string | null;
  botToken: string; // xoxb-...
  scopes: BotScope[];
  isActive: boolean;
  createdAt: string;
}

export interface WebhookPayload {
  channelId?: string;
  text?: string;
  attachments?: {
    title?: string;
    text?: string;
    color?: string;
    imageUrl?: string;
  }[];
}

export interface SlashCommandPayload {
  command: string;
  text: string;
  channelId: string;
  workspaceId: string;
  userId: string;
  responseUrl: string;
}

// ==========================================
// 8. Projects & Kanban Boards (Trello-like)
// ==========================================
export type TicketPriority = "LOW" | "MEDIUM" | "HIGH" | "URGENT";
export type TicketType = "TASK" | "BUG" | "STORY" | "EPIC";

export interface Project {
  id: string;
  workspaceId: string;
  name: string;
  description: string | null;
  icon: string | null;
  color: string | null;
  notificationChannelId?: string | null;
  createdById: string;
  createdAt: string;
  updatedAt: string;
  creator?: UserProfile;
  notificationChannel?: Channel | null;
  columns?: ProjectColumn[];
  tickets?: Ticket[];
  documents?: ProjectDocument[];
  status?: string | null;
  projectId?: string | null;
  assignedEmployees?: any;
  selectedManagers?: any;
  slackMentions?: any;
  clientUid?: string | null;
  clientUsername?: string | null;
  clientEmail?: string | null;
  _count?: {
    columns?: number;
    tickets?: number;
    documents?: number;
  };
}

export interface ProjectColumn {
  id: string;
  projectId: string;
  name: string;
  color: string | null;
  orderIndex: number;
  createdAt: string;
  updatedAt: string;
  tickets?: Ticket[];
}

export interface Ticket {
  id: string;
  projectId: string;
  columnId: string;
  title: string;
  description: string | null;
  priority: TicketPriority;
  type: TicketType;
  orderIndex: number;
  dueDate: string | null;
  createdById: string;
  assigneeId: string | null;
  createdAt: string;
  updatedAt: string;
  creator?: UserProfile;
  assignee?: UserProfile | null;
  column?: ProjectColumn;
  issueNumber?: number | null;
  customId?: string | null;
  dueTime?: string | null;
  range?: number | null;
  gitbranch?: string | null;
  labels?: any;
  assignees?: any;
  images?: any;
  events?: any;
  checklist?: any;
  storyPoints?: number | null;
  timeSpent?: number | null;
  watchers?: any;
  notes?: string | null;
  testPlan?: string | null;
  loom?: string | null;
  status?: string | null;
  _count?: {
    comments?: number;
  };
}

export interface ProjectDocumentShare {
  id: string;
  documentId: string;
  userId: string;
  permission: "VIEW" | "EDIT";
  createdAt: string;
  updatedAt: string;
  user?: UserProfile;
}

export interface Canvas {
  id: string;
  workspaceId: string;
  title: string;
  data?: { elements: any[] } | null;
  channelId: string | null;
  projectId: string | null;
  createdById: string;
  createdAt: string;
  updatedAt: string;
}

export interface ProjectDocument {
  id: string;
  projectId: string | null;
  workspaceId: string;
  title: string;
  content: string;
  icon?: string | null;
  coverImage?: string | null;
  isPublicInProject: boolean;
  createdById: string;
  shareToken?: string | null;
  isPublicLinkEnabled: boolean;
  createdAt: string;
  updatedAt: string;
  creator?: UserProfile;
  shares?: ProjectDocumentShare[];
  project?: Project;
  /** Set when the doc is an uploaded PDF / Word file instead of typed text. */
  attachmentId?: string | null;
  attachment?: ProjectDocumentFile | null;
}

export interface ProjectDocumentFile {
  id: string;
  fileName: string;
  fileUrl: string;
  fileType: string;
  fileSize: number;
}

// ==========================================
// 9. Real-time Socket Event Names & Payloads
// ==========================================
export const SOCKET_EVENTS = {
  // Connection / Rooms
  JOIN_WORKSPACE: "workspace:join",
  LEAVE_WORKSPACE: "workspace:leave",
  JOIN_CHANNEL: "channel:join",
  LEAVE_CHANNEL: "channel:leave",

  // Messages & Threads
  MESSAGE_NEW: "message:new",
  MESSAGE_UPDATE: "message:update",
  MESSAGE_DELETE: "message:delete",
  MESSAGE_REACTION: "message:reaction",
  FILE_DELETE: "file:delete",
  TYPING_START: "typing:start",
  TYPING_STOP: "typing:stop",

  // Huddles
  HUDDLE_STARTED: "huddle:started",
  HUDDLE_ENDED: "huddle:ended",
  HUDDLE_JOINED: "huddle:joined",
  HUDDLE_LEFT: "huddle:left",

  // Channels & Workspaces
  CHANNEL_NEW: "channel:new",
  CHANNEL_UPDATE: "channel:updated",

  // Whiteboard / Collaborative Canvas
  WHITEBOARD_UPDATE: "whiteboard:update",
  WHITEBOARD_CURSOR: "whiteboard:cursor",
  WHITEBOARD_CLEAR: "whiteboard:clear",
  CANVAS_JOIN: "canvas:join",
  CANVAS_LEAVE: "canvas:leave",

  // Recordings (Loom-style clips)
  RECORDING_NEW: "recording:new",
  RECORDING_UPDATE: "recording:update",
  RECORDING_DELETE: "recording:delete",
  RECORDING_VIEWED: "recording:viewed",

  // Projects & Kanban Boards (Trello-like)
  PROJECT_NEW: "project:new",
  PROJECT_UPDATE: "project:update",
  PROJECT_DELETE: "project:delete",
  TICKET_NEW: "ticket:new",
  TICKET_UPDATE: "ticket:update",
  TICKET_DELETE: "ticket:delete",
  TICKET_MOVE: "ticket:move",
  COLUMN_NEW: "column:new",
  COLUMN_UPDATE: "column:update",
  COLUMN_DELETE: "column:delete",
  COLUMN_REORDER: "column:reorder",

  // Documents (Docs)
  DOCUMENT_NEW: "document:new",
  DOCUMENT_UPDATE: "document:update",
  DOCUMENT_DELETE: "document:delete",

  // Presence & Notifications
  USER_STATUS_CHANGE: "user:status_change",
  // Sent only to the people in a thread (not the whole channel) when someone replies in it
  THREAD_REPLY_NOTIFY: "thread:reply_notify",
  // Sent only to the people a new top-level message should alert (their notification settings allow it): the same
  // list as its push. Every member still gets message:new; this one only rings.
  MESSAGE_NOTIFY: "message:notify",
  POLL_UPDATED: "poll:updated",
  NOTIFICATION_NEW: "notification:new",

  // Employee Availability & Time Tracking
  AVAILABILITY_UPDATE: "availability:update",

  // Webmail
  MAIL_NEW: "mail:new",
  MAIL_SYNC_STATUS: "mail:sync_status",
  MAIL_SEND_STATUS: "mail:send_status",
  MAIL_MESSAGE_UPDATE: "mail:message_update",
  MAIL_MESSAGE_DELETE: "mail:message_delete",
} as const;

// ==========================================
// 10. Availability & Time Tracking Types
// ==========================================
export interface AvailabilityBreakItem {
  id: string;
  availabilityId: string;
  breakReason: string;
  breakStartTime: string;
  availableAfterBreak?: string | null;
  breakDurationMinutes: number;
}

export interface UserAvailabilityRecord {
  id: string;
  userId: string;
  date: string;
  availableTime: string;
  offTime?: string | null;
  totalWorkingMinutes: number;
  isAvailable: boolean;
  isOnBreak: boolean;
  isAutoCheckedOut: boolean;
  breaks: AvailabilityBreakItem[];
}

// ==========================================
// 11. Webmail Types
// ==========================================
export type MailProvider = "GMAIL" | "OUTLOOK" | "YAHOO" | "CUSTOM";
export type MailAuthType = "PASSWORD" | "OAUTH2";
export type MailAccountStatus = "ACTIVE" | "SYNCING" | "ERROR" | "DISABLED";
export type MailFolderSpecialUse =
  | "INBOX"
  | "SENT"
  | "DRAFTS"
  | "TRASH"
  | "SPAM"
  | "ARCHIVE"
  | "STARRED"
  | "CUSTOM";

export interface EmailAddress {
  name?: string;
  address: string;
}

export interface MailAccount {
  id: string;
  userId: string;
  email: string;
  displayName: string | null;
  provider: MailProvider;
  authType: MailAuthType;
  imapHost: string | null;
  imapPort: number | null;
  imapSecurity: string | null;
  smtpHost: string | null;
  smtpPort: number | null;
  smtpSecurity: string | null;
  status: MailAccountStatus;
  lastSyncedAt: string | null;
  lastError: string | null;
  createdAt: string;
  updatedAt: string;
  unreadCount?: number;
}

export interface MailFolder {
  id: string;
  accountId: string;
  name: string;
  path: string;
  specialUse: MailFolderSpecialUse;
  uidValidity?: string | null;
  lastUid?: number | null;
  unreadCount?: number;
  totalCount?: number;
}

export interface MailAttachment {
  id: string;
  messageId: string;
  filename: string;
  mimeType: string;
  size: number;
  storagePath?: string;
  contentId?: string | null;
  createdAt: string;
}

export interface MailMessage {
  id: string;
  accountId: string;
  folderId: string;
  uid?: number | null;
  messageId: string;
  threadId?: string | null;
  inReplyTo?: string | null;
  references?: string | null;
  from: string;
  to: EmailAddress[];
  cc?: EmailAddress[] | null;
  bcc?: EmailAddress[] | null;
  subject: string;
  snippet?: string | null;
  bodyText?: string | null;
  bodyHtml?: string | null;
  date: string;
  isRead: boolean;
  isStarred: boolean;
  isDraft: boolean;
  hasAttachments: boolean;
  rawHeaders?: Record<string, any> | null;
  createdAt: string;
  updatedAt: string;
  attachments?: MailAttachment[];
  accountEmail?: string;
}

export interface CreateMailAccountInput {
  email: string;
  displayName?: string;
  provider: MailProvider;
  authType: MailAuthType;
  password?: string;
  oauthTokens?: {
    accessToken: string;
    refreshToken?: string;
    expiresAt?: number;
  };
  imapHost?: string;
  imapPort?: number;
  imapSecurity?: "SSL" | "STARTTLS" | "NONE";
  smtpHost?: string;
  smtpPort?: number;
  smtpSecurity?: "SSL" | "STARTTLS" | "NONE";
}

export interface UpdateMailAccountInput {
  displayName?: string;
  status?: MailAccountStatus;
  imapHost?: string;
  imapPort?: number;
  imapSecurity?: "SSL" | "STARTTLS" | "NONE";
  smtpHost?: string;
  smtpPort?: number;
  smtpSecurity?: "SSL" | "STARTTLS" | "NONE";
  password?: string;
}

export interface TestMailConnectionInput {
  email: string;
  provider: MailProvider;
  authType: MailAuthType;
  password?: string;
  oauthTokens?: {
    accessToken: string;
    refreshToken?: string;
  };
  imapHost?: string;
  imapPort?: number;
  imapSecurity?: "SSL" | "STARTTLS" | "NONE";
  smtpHost?: string;
  smtpPort?: number;
  smtpSecurity?: "SSL" | "STARTTLS" | "NONE";
}

export interface SendMailAttachment {
  filename: string;
  mimeType: string;
  contentBase64?: string;
  stagedPath?: string;
  size: number;
  isInline?: boolean;
  cid?: string;
}

export interface SendMailInput {
  accountId: string;
  to: EmailAddress[] | string[];
  cc?: EmailAddress[] | string[];
  bcc?: EmailAddress[] | string[];
  subject: string;
  bodyText?: string;
  bodyHtml?: string;
  inReplyTo?: string;
  references?: string;
  replyToMessageId?: string;
  draftId?: string;
  attachments?: SendMailAttachment[];
  forwardedAttachmentIds?: string[];
  forwardedAttachments?: Array<{
    id: string;
    filename: string;
    mimeType: string;
    size: number;
  }>;
}

