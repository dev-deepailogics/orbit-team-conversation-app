// ==========================================
// 1. User & Auth Types
// ==========================================
export type UserStatus = "ONLINE" | "OFFLINE" | "AWAY" | "BUSY" | "IN_HUDDLE";
export type SystemRole = "SUPER_ADMIN" | "WORKSPACE_ADMIN" | "USER";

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
export type WorkspaceRole = "OWNER" | "ADMIN" | "MEMBER" | "GUEST";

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
  createdAt: string;
  updatedAt?: string;
  uploader?: UserProfile;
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

