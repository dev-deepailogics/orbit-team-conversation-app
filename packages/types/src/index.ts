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
  category?: ColumnCategory;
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
  // QA module
  severity?: DefectSeverity | null;
  parentId?: string | null;
  sprintId?: string | null;
  releaseId?: string | null;
  resolvedAt?: string | null;
  qaSummary?: TicketQaSummary;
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

  // QA module: one generic event; clients refetch the affected entity
  QA_CHANGED: "qa:changed",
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
// 11. QA / Testing module
// ==========================================
// TicketType ("TASK" | "BUG" | "STORY" | "EPIC") is declared with Ticket above.
export type DefectSeverity = "CRITICAL" | "MAJOR" | "MINOR" | "TRIVIAL";
export type ColumnCategory = "TODO" | "IN_PROGRESS" | "DONE";
export type ProjectRole = "MANAGER" | "QA_LEAD" | "TESTER" | "DEVELOPER" | "VIEWER";
export type SprintStatus = "PLANNED" | "ACTIVE" | "CLOSED";
export type ReleaseStatus = "PLANNED" | "IN_QA" | "READY" | "APPROVED" | "RELEASED";
export type TestCaseStatus = "DRAFT" | "READY" | "DEPRECATED";
export type TestPlanStatus = "DRAFT" | "ACTIVE" | "COMPLETED" | "ARCHIVED";
export type TestCycleStatus = "PLANNED" | "IN_PROGRESS" | "COMPLETED";
export type TestRunStatus = "NOT_RUN" | "IN_PROGRESS" | "PASSED" | "FAILED" | "BLOCKED" | "SKIPPED";
export type StepResultStatus = "NOT_RUN" | "PASS" | "FAIL" | "BLOCKED";
export type TicketLinkType = "DEFECT_OF" | "BLOCKS" | "RELATES" | "DUPLICATES";
export type EvidenceKind = "BUILD" | "DEPLOYMENT" | "LOG" | "OTHER";
export type GateMetric = "MIN_PASS_RATE" | "MAX_OPEN_DEFECTS" | "MIN_COVERAGE";
export type ApprovalDecision = "APPROVED" | "REJECTED";

export type QaEntity =
  | "member" | "sprint" | "release" | "folder" | "testCase" | "suite"
  | "plan" | "cycle" | "run" | "gate" | "approval" | "ticketLink";

export interface QaChangedEvent {
  projectId: string;
  entity: QaEntity;
  id?: string;
}

export interface TicketQaSummary {
  testsTotal: number;
  testsPassed: number;
  openDefects: number;
}

type UserLite = Pick<UserProfile, "id" | "username" | "displayName" | "avatarUrl">;

export interface ProjectMemberRole {
  id: string;
  projectId: string;
  userId: string;
  role: ProjectRole;
  user?: UserLite;
}

export interface Sprint {
  id: string;
  projectId: string;
  name: string;
  goal: string | null;
  startDate: string | null;
  endDate: string | null;
  status: SprintStatus;
  _count?: { tickets?: number };
}

export interface Release {
  id: string;
  projectId: string;
  name: string;
  version: string | null;
  description: string | null;
  targetDate: string | null;
  releasedAt: string | null;
  status: ReleaseStatus;
  gates?: QualityGate[];
  approvals?: ReleaseApproval[];
  _count?: { tickets?: number; testPlans?: number };
}

export interface TestFolder {
  id: string;
  projectId: string;
  parentId: string | null;
  name: string;
  orderIndex: number;
}

export interface TestStep {
  id: string;
  action: string;
  expectedResult: string;
  testData?: string | null;
}

export interface TestCaseVersion {
  id: string;
  testCaseId: string;
  version: number;
  title: string;
  preconditions: string | null;
  steps: TestStep[];
  changeNote: string | null;
  createdAt: string;
  creator?: UserLite | null;
}

export interface TestCase {
  id: string;
  projectId: string;
  folderId: string | null;
  key: string;
  title: string;
  description: string | null;
  priority: TicketPriority;
  status: TestCaseStatus;
  currentVersion: number;
  createdAt: string;
  updatedAt: string;
  creator?: UserLite | null;
  latest?: TestCaseVersion;
  requirementLinks?: { ticket: Pick<Ticket, "id" | "title" | "issueNumber" | "type"> }[];
  lastRunStatus?: TestRunStatus | null;
}

export interface TestSuite {
  id: string;
  projectId: string;
  name: string;
  description: string | null;
  cases?: { testCaseId: string; orderIndex: number; testCase?: TestCase }[];
  _count?: { cases?: number };
}

export interface TestPlan {
  id: string;
  projectId: string;
  name: string;
  description: string | null;
  releaseId: string | null;
  sprintId: string | null;
  ownerId: string | null;
  status: TestPlanStatus;
  startDate: string | null;
  endDate: string | null;
  owner?: UserLite | null;
  release?: Pick<Release, "id" | "name" | "version"> | null;
  sprint?: Pick<Sprint, "id" | "name"> | null;
  items?: { id: string; testCaseId: string | null; suiteId: string | null; testCase?: TestCase | null; suite?: TestSuite | null }[];
  cycles?: TestCycle[];
}

export interface RunCounts {
  total: number;
  NOT_RUN: number;
  IN_PROGRESS: number;
  PASSED: number;
  FAILED: number;
  BLOCKED: number;
  SKIPPED: number;
}

export interface TestCycle {
  id: string;
  planId: string;
  name: string;
  buildRef: string | null;
  environment: string | null;
  startDate: string | null;
  endDate: string | null;
  status: TestCycleStatus;
  counts?: RunCounts;
}

export interface TestStepResult {
  id: string;
  runId: string;
  stepId: string;
  stepIndex: number;
  status: StepResultStatus;
  actualResult: string | null;
  notes: string | null;
  attachments?: QaAttachment[];
}

export interface QaAttachment {
  id: string;
  fileName: string;
  fileUrl: string;
  fileType: string;
  fileSize: number;
  createdAt: string;
}

export interface EvidenceLink {
  id: string;
  url: string;
  label: string | null;
  kind: EvidenceKind;
  testRunId: string | null;
  ticketId: string | null;
  createdAt: string;
}

export interface TestRun {
  id: string;
  cycleId: string;
  testCaseId: string;
  testCaseVersionId: string;
  attempt: number;
  assigneeId: string | null;
  scheduledFor: string | null;
  status: TestRunStatus;
  executedById: string | null;
  startedAt: string | null;
  executedAt: string | null;
  notes: string | null;
  testCase?: Pick<TestCase, "id" | "key" | "title" | "priority">;
  testCaseVersion?: TestCaseVersion;
  assignee?: UserLite | null;
  executedBy?: UserLite | null;
  cycle?: Pick<TestCycle, "id" | "name" | "planId"> & { plan?: Pick<TestPlan, "id" | "name"> };
  stepResults?: TestStepResult[];
  defects?: { id: string; stepResultId: string | null; ticket: Pick<Ticket, "id" | "title" | "issueNumber" | "severity" | "columnId"> }[];
  attachments?: QaAttachment[];
  evidenceLinks?: EvidenceLink[];
}

export interface QualityGate {
  id: string;
  releaseId: string;
  metric: GateMetric;
  threshold: number;
  severity: DefectSeverity | null;
  isBlocking: boolean;
  description: string | null;
}

export interface GateEvaluation {
  gate: QualityGate;
  actual: number;
  passed: boolean;
}

export interface ReleaseApproval {
  id: string;
  releaseId: string;
  approverId: string | null;
  decision: ApprovalDecision;
  comment: string | null;
  metricsSnapshot: QaMetrics & { gates: GateEvaluation[] };
  gatesPassed: boolean;
  createdAt: string;
  approver?: UserLite | null;
}

export interface QaMetrics {
  runs: RunCounts;
  executed: number;
  passRate: number;          // % of executed runs that passed
  progress: number;          // % of runs executed
  requirements: number;
  coveredRequirements: number;
  coverage: number;          // % of requirements with >= 1 test
  openDefects: Record<DefectSeverity | "NONE", number>;
  openDefectsTotal: number;
}

export interface AuditLogEntry {
  id: string;
  entityType: string;
  entityId: string;
  action: string;
  changes: Record<string, { from: unknown; to: unknown }> | null;
  createdAt: string;
  actor?: UserLite | null;
}
