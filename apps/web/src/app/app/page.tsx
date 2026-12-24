"use client";

import React, { useEffect, useState, useRef } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useShallow } from "zustand/react/shallow";
import {
  Workspace,
  Channel,
  Message,
  MessageSource,
  Project,
  SOCKET_EVENTS,
  type PollUpdatedPayload,
} from "@orbit/types";
import { useAuthStore } from "@/stores/authStore";
import { messagesTabSource, useChatStore } from "@/stores/chatStore";
import { usePrefsStore } from "@/stores/prefsStore";
import { useHuddleStore } from "@/stores/huddleStore";
import { useProjectStore } from "@/stores/projectStore";
import { api } from "@/lib/api";
import { botsSeenSettled } from "@/lib/botsSeen";
import { getSocket } from "@/lib/socket";

import { sounds } from "@/lib/sound";
import { DesktopNotifier } from "@/lib/notifications";
import { registerPush } from "@/lib/push";
import { restoreOutbox } from "@/lib/outbox";
import { useThemeStore } from "@/stores/themeStore";

// Components
import { WorkspaceSidebar } from "@/components/workspace/WorkspaceSidebar";
import { ChannelSidebar } from "@/components/channel/ChannelSidebar";
import { ChatArea } from "@/components/chat/ChatArea";
import { ThreadSidebar, ThreadSidebarSkeleton } from "@/components/chat/ThreadSidebar";
import { OPEN_MESSAGE_EVENT, parseMessageLink, type MessageTarget } from "@/lib/messageLinks";
import { QuickTodos } from "@/components/layout/QuickTodos";
import { HuddleModal } from "@/components/huddle/HuddleModal";
import { IncomingCallDialog } from "@/components/huddle/IncomingCallDialog";
import { AddMembersDialog } from "@/components/channel/AddMembersDialog";
import { SearchMessagesDialog } from "@/components/chat/SearchMessagesDialog";
import { ProjectBoardView } from "@/components/project/ProjectBoardView";
import { CreateProjectModal } from "@/components/project/CreateProjectModal";
import { CreateTicketFromMessageDialog } from "@/components/project/CreateTicketFromMessageDialog";
import { OrganizationControlView } from "@/components/availability/OrganizationControlView";
import { CanvasView } from "@/components/whiteboard/CanvasView";
import { VideoLibraryView } from "@/components/video/VideoLibraryView";
import { RecorderOverlay } from "@/components/recording/RecorderOverlay";
import { useRecorderStore } from "@/stores/recorderStore";
import { ProjectDocsView } from "@/components/project/ProjectDocsView";
import { WebmailView } from "@/components/mail/WebmailView";
import { ShareDocumentModal } from "@/components/project/ShareDocumentModal";
import { useTeamPresence } from "@/components/availability/useTeamPresence";
import { useLiveUserStatus } from "@/components/channel/useLiveUserStatus";
import { WorkspaceSkeleton } from "@/components/brand/LoadingScreens";
import { EmptyState } from "@/components/brand/EmptyState";
import { OfflineOverlay } from "@/components/brand/OfflineScreen";
import { usePinStore } from "@/stores/pinnedStore";
import { useSidebarSortStore } from "@/stores/sidebarSortStore";
import { useArchivedStore } from "@/stores/archivedStore";
import { useNavHistoryStore } from "@/stores/navHistoryStore";
import { usePresenceStore } from "@/stores/presenceStore";
import {
  ShieldCheck,
  Building2,
  LogOut,
  RefreshCw,
  Copy,
  Check,
  Plus,
} from "@/components/ui/icons";

// How many thread replies are fetched at a time
const THREAD_PAGE_SIZE = 30;

// Longest a typing indicator stays up without a new typing:start (senders refresh it on every keystroke)
const TYPING_TTL_MS = 6000;

// How many channel messages are fetched at a time
const MESSAGE_PAGE_SIZE = 30;

// A page of channel messages, in either response shape (older servers sent a bare array)
const toMessagesPage = (data: any): { messages: Message[]; hasMore: boolean; nextCursor: string | null } =>
  Array.isArray(data)
    ? { messages: data, hasMore: data.length >= MESSAGE_PAGE_SIZE, nextCursor: data[0]?.id ?? null }
    : { messages: data.messages || [], hasMore: !!data.hasMore, nextCursor: data.nextCursor || null };

// The latest page of the open channel's current tab (Messages / Bots). `until` reaches back to that message: asked of
// the Messages tab, the server answers with the tab it is in, which is switched to if the user hasn't picked another tab
// meanwhile.
const loadLatestMessages = async (channelId: string, until?: string) => {
  const shown = useChatStore.getState().messagesFrom;
  const from = until && shown ? messagesTabSource() : shown;
  try {
    // The Messages tab's page also brings the Bots tab's badge: count it after leaving that tab has been recorded
    if (from === "people") await botsSeenSettled(channelId);
    const res = await api.get(`/api/channels/${channelId}/messages`, {
      params: {
        limit: MESSAGE_PAGE_SIZE,
        ...(from ? { from } : {}),
        ...(until ? { until } : {}),
      },
    });
    const page = toMessagesPage(res.data);
    const served: MessageSource | null = from && res.data?.from ? res.data.from : from;
    const store = useChatStore.getState();
    if (served !== shown && store.currentChannel?.id === channelId && store.messagesFrom === shown && served) {
      store.setMessagesFrom(served);
    }
    useChatStore.getState().setMessagesPage(channelId, served, page.messages, page);
    if (typeof res.data?.botsUnread === "number") useChatStore.getState().setBotsUnread(channelId, res.data.botsUnread);
  } catch (err) {
    console.error("Failed to load channel messages", err);
    useChatStore.getState().endMessagesLoading(channelId, shown);
  }
};

export default function AppDashboard() {
  const router = useRouter();
  const { user, token, isLoading, fetchMe, logout } = useAuthStore();
  // Only what this page shows: subscribing to the whole store re-rendered the page (and the open conversation) on every
  // unread count, activity bump or typing event anywhere in the workspace.
  const {
    currentWorkspace,
    channels,
    currentChannel,
    messages,
    messagesFrom,
    messagesHasMore,
    messagesLoading,
    activeThread,
    threadReplies,
    threadHasMore,
    threadLoading,
  } = useChatStore(
    useShallow((s) => ({
      currentWorkspace: s.currentWorkspace,
      channels: s.channels,
      currentChannel: s.currentChannel,
      messages: s.messages,
      messagesFrom: s.messagesFrom,
      messagesHasMore: s.messagesHasMore,
      messagesLoading: s.messagesLoading,
      activeThread: s.activeThread,
      threadReplies: s.threadReplies,
      threadHasMore: s.threadHasMore,
      threadLoading: s.threadLoading,
    })),
  );
  // Who is typing in the open conversation only
  const currentTypingUsers = useChatStore((s) =>
    s.currentChannel ? s.typingUsers[s.currentChannel.id] : undefined,
  );
  // Actions never change, so reading them once doesn't subscribe to anything
  const {
    setCurrentWorkspace,
    setChannels,
    setCurrentChannel,
    setMessages,
    addMessage,
    setActiveThread,
    setThreadReplies,
    prependThreadReplies,
    addThreadReply,
    setTypingUser,
    incrementUnread,
  } = useChatStore.getState();
  // Check-in driven presence (working / break / offline) for everyone in the workspace
  const { presence, breakReasons } = useTeamPresence(currentWorkspace?.id);
  // Shared with components opened from anywhere (the profile inside Settings) without a second subscription
  useEffect(() => usePresenceStore.setState({ presence }), [presence]);

  const {
    startHuddle,
    setIncomingCall,
    channelId: activeHuddleChannelId,
  } = useHuddleStore();
  const [activeHuddleChannel, setActiveHuddleChannel] = useState<string | null>(
    null,
  );
  const { projects, currentProject, activeSection, documents, currentDocument } = useProjectStore(
    useShallow((s) => ({
      projects: s.projects,
      currentProject: s.currentProject,
      activeSection: s.activeSection,
      documents: s.documents,
      currentDocument: s.currentDocument,
    })),
  );
  const {
    setProjects,
    setCurrentProject,
    addProject,
    updateProject,
    removeProject,
    addTicket,
    setActiveSection,
    setCurrentDocument,
  } = useProjectStore.getState();
  const [chatView, setChatView] = useState<"messages" | "whiteboard">("messages");

  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [members, setMembers] = useState<any[]>([]);
  // Whether each member is actually connected to Orbit right now (a live socket).
  const liveStatus = useLiveUserStatus(members);
  const [showAddMembers, setShowAddMembers] = useState(false);
  const [showCreateProjectModal, setShowCreateProjectModal] = useState(false);
  const [showOrgControl, setShowOrgControl] = useState(false);
  const [showCanvasHub, setShowCanvasHub] = useState(false);
  const [showDocsHub, setShowDocsHub] = useState(false);
  const [showMailHub, setShowMailHub] = useState(false);
  const [showProjectsPanel, setShowProjectsPanel] = useState(false);
  const [showVideoLibrary, setShowVideoLibrary] = useState(false);
  const recorderState = useRecorderStore((s) => s);
  const closeRecorder = useRecorderStore((s) => s.close);
  const [canvases, setCanvases] = useState<any[]>([]);
  const [newCanvasSignal, setNewCanvasSignal] = useState(0);
  // The canvas hub is toggled from several places; any of them leaves the video library.
  useEffect(() => {
    if (showCanvasHub) setShowVideoLibrary(false);
  }, [showCanvasHub]);
  const [newDocSignal, setNewDocSignal] = useState(0);
  const [selectedCanvasId, setSelectedCanvasId] = useState<string | null>(null);
  const [shareDocTarget, setShareDocTarget] = useState<any | null>(null);
  const [docsInitialId, setDocsInitialId] = useState<string | null>(null);
  const [orgControlResetKey, setOrgControlResetKey] = useState(0);
  const [messageForTicket, setMessageForTicket] = useState<Message | null>(
    null,
  );
  const [isDataLoading, setIsDataLoading] = useState(true);
  const [isMobileSidebarOpen, setIsMobileSidebarOpen] = useState(false);

  // Empty workspace state management
  const [copiedEmail, setCopiedEmail] = useState(false);
  const [isRefreshing, setIsRefreshing] = useState(false);
  const [showCreateWsModal, setShowCreateWsModal] = useState(false);
  const [newWsName, setNewWsName] = useState("");
  const [newWsSlug, setNewWsSlug] = useState("");
  const [isCreatingWs, setIsCreatingWs] = useState(false);

  // Paging (the open channel's cursor lives in the chat store, with its messages)
  const [isLoadingOlderReplies, setIsLoadingOlderReplies] = useState(false);
  const [isLoadingOlder, setIsLoadingOlder] = useState(false);

  // Message search modal state
  const [showSearchModal, setShowSearchModal] = useState(false);

  // Global search shortcut (Cmd+K / Ctrl+K)
  useEffect(() => {
    const handleKeyDown = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key === "k") {
        e.preventDefault();
        setShowSearchModal((prev) => !prev);
      }
    };
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, []);

  // Keep a ref to the current channel to avoid stale closures in socket events
  const currentChannelRef = useRef<Channel | null>(null);
  useEffect(() => {
    currentChannelRef.current = currentChannel;
  }, [currentChannel]);

  // A newly opened conversation starts on Messages
  useEffect(() => {
    setChatView("messages");
  }, [currentChannel?.id]);

  // Every way of opening a conversation (sidebar, search, notification, link, back/forward) ends here, so record it once
  useEffect(() => {
    if (currentChannel?.id) useNavHistoryStore.getState().visit(currentChannel.id);
  }, [currentChannel?.id]);

  // 1. Check Auth
  useEffect(() => {
    fetchMe();
  }, [fetchMe]);

  // Messages this user sent that were never confirmed before the page was last closed come back as "not sent"
  useEffect(() => {
    if (user?.id) restoreOutbox(user.id);
  }, [user?.id]);

  useEffect(() => {
    if (!isLoading && !token) {
      router.push("/login");
    }
  }, [isLoading, token, router]);

  // 2. Fetch User's Workspaces
  const loadWorkspaces = async () => {
    try {
      const res = await api.get("/api/workspaces");
      setWorkspaces(res.data);
      if (res.data.length > 0) {
        const savedWsId =
          typeof window !== "undefined"
            ? localStorage.getItem("orbit_active_workspace_id")
            : null;
        const matchedSaved = savedWsId
          ? res.data.find((w: Workspace) => w.id === savedWsId)
          : null;
        const targetWs =
          matchedSaved ||
          (currentWorkspace &&
            res.data.find((w: Workspace) => w.id === currentWorkspace.id)) ||
          res.data[0];
        // Await so the loading screen stays up until the previous channel/view is restored;
        // otherwise "Nothing open yet" flashes for a frame on every refresh.
        await handleSelectWorkspace(targetWs);
      } else {
        // Clear active workspace and channels when user has 0 workspaces
        setCurrentWorkspace(null);
        setChannels([]);
        setCurrentChannel(null);
        setMessages([]);
      }
    } catch (err) {
      console.error("Failed to load workspaces", err);
    } finally {
      setIsDataLoading(false);
      setIsRefreshing(false);
    }
  };

  // Keyed on the user id: saving the profile replaces the user object and token but must not reload the workspace
  const hasToken = !!token;
  useEffect(() => {
    if (!user || !hasToken) return;
    loadWorkspaces();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user?.id, hasToken]);

  // Synchronize workspace theme (cached in localStorage, synced with DB)
  useEffect(() => {
    useThemeStore.getState().initTheme(currentWorkspace?.id);
  }, [currentWorkspace?.id]);

  // 3. Handle Workspace Selection
  const handleSelectWorkspace = async (workspace: Workspace) => {
    setShowCanvasHub(false);
    setShowDocsHub(false);
    setCurrentWorkspace(workspace);
    useNavHistoryStore.getState().reset(); // history is per workspace: other workspaces' conversations aren't here
    if (typeof window !== "undefined") {
      localStorage.setItem("orbit_active_workspace_id", workspace.id);
    }
    setCurrentProject(null);
    try {
      // All independent: fetch in parallel. Only the workspace itself is required; the rest degrade gracefully.
      const [res, unread, activity, projRes, sidebarRes] = await Promise.all([
        api.get(`/api/workspaces/${workspace.id}`),
        // Server-side counts (since each member's lastReadAt); a failure just means no badges.
        api
          .get(`/api/channels/workspaces/${workspace.id}/unread`)
          .catch(() => null),
        // Last message time per conversation, for "recent" sidebar sorting; a failure falls back to creation order.
        api
          .get(`/api/channels/workspaces/${workspace.id}/activity`)
          .catch(() => null),
        api
          .get(`/api/projects/workspaces/${workspace.id}/projects`)
          .catch((pErr) => {
            console.error("Failed to load projects", pErr);
            return null;
          }),
        Promise.all([
          api.get("/api/canvases", { params: { workspaceId: workspace.id } }),
          api.get("/api/documents", { params: { workspaceId: workspace.id } }),
        ]).catch((cdErr) => {
          console.error("Failed to load canvases or documents", cdErr);
          return null;
        }),
      ]);
      useChatStore.getState().setUnreadCounts(unread?.data ?? {});
      useChatStore.getState().setLastActivity(activity?.data ?? {});
      setChannels(res.data.channels || []);
      setMembers(res.data.members || []);

      if (user?.id) {
        const myMember = (res.data.members || []).find(
          (m: any) => m.userId === user.id || m.user?.id === user.id
        );
        usePinStore.getState().initPins(workspace.id, user.id, myMember?.settings);
        useSidebarSortStore.getState().init(workspace.id, user.id, myMember?.settings);
        useArchivedStore.getState().init(workspace.id, user.id, myMember?.settings);
      }

      const projectsData: Project[] = projRes?.data || [];
      setProjects(projectsData);

      if (sidebarRes) {
        const [canvasRes, docRes] = sidebarRes;
        setCanvases(canvasRes.data || []);
        useProjectStore.getState().setDocuments(docRes.data || []);
      }

      let targetChannel: Channel | null = null;
      let targetProject: Project | null = null;
      let targetSection: string | null = null;
      let targetIsOrgControl = false;
      let targetDocs: { docId: string | null } | null = null;
      let targetMail = false;
      let targetCanvas: { canvasId: string | null } | null = null;
      let targetVideos = false;
      let targetThreadId: string | null = null;
      if (typeof window !== "undefined") {
        const urlParams = new URLSearchParams(window.location.search);
        if (urlParams.get("search") === "1") setShowSearchModal(true);
        const urlView = urlParams.get("view");
        const urlChId = urlParams.get("channelId");
        const urlProjId = urlParams.get("projectId");

        if (urlView === "org-control" || urlView === "organization-control") {
          targetIsOrgControl = true;
        }
        if (urlView === "mail" || urlView === "webmail") {
          targetMail = true;
        }
        if (urlView === "docs") targetDocs = { docId: urlParams.get("docId") };
        if (urlView === "canvas") targetCanvas = { canvasId: urlParams.get("canvasId") };
        if (urlView === "videos") targetVideos = true;
        targetSection = urlParams.get("section");
        if (urlChId && res.data.channels) {
          targetChannel =
            res.data.channels.find((c: Channel) => c.id === urlChId) || null;
          // Web push for a thread reply links here with ?threadId=; open it once its channel is selected
          if (targetChannel) targetThreadId = urlParams.get("threadId");
        }
        if (urlProjId && projectsData.length > 0) {
          targetProject =
            projectsData.find((p: Project) => p.id === urlProjId) || null;
        }
      }

      if (targetIsOrgControl) {
        handleOpenOrgControl();
      } else if (targetProject) {
        handleSelectProject(targetProject);
        if (targetSection) setActiveSection(targetSection);
      } else {
        // Awaited so the boot screen covers the first page of messages too (no empty-channel flash).
        const channel = targetChannel ?? res.data.channels?.[0];
        if (channel) await handleSelectChannel(channel);
        if (targetChannel && targetThreadId) openThreadById(targetThreadId);
      }
      // Docs, Canvas, Mail and Videos open on top of the default channel so Home has somewhere to go back to
      if (!targetIsOrgControl) {
        if (targetMail) handleOpenMail();
        else if (targetDocs) handleOpenDocs(targetDocs.docId);
        else if (targetCanvas) openCanvasHub(targetCanvas.canvasId);
        else if (targetVideos) openVideoLibrary();
      }
    } catch (err) {
      console.error("Failed to load workspace details", err);
    }
  };

  const handleCreateWorkspace = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newWsName.trim() || !newWsSlug.trim()) return;
    setIsCreatingWs(true);
    try {
      const res = await api.post("/api/workspaces", {
        name: newWsName.trim(),
        slug: newWsSlug.trim(),
      });
      const createdWs = res.data;
      setWorkspaces((prev) => [...prev, createdWs]);
      handleSelectWorkspace(createdWs);
      setShowCreateWsModal(false);
      setNewWsName("");
      setNewWsSlug("");
    } catch (err: any) {
      alert(err.response?.data?.error || "Failed to create workspace");
    } finally {
      setIsCreatingWs(false);
    }
  };

  // Server-side read state, so unread counts survive a reload and sync across devices
  const markChannelRead = (channelId: string) => {
    api.post(`/api/channels/${channelId}/read`).catch(() => {});
  };
  // Messages arriving in the open channel are read; batch those into one call per couple of seconds
  const readTimers = useRef<Record<string, ReturnType<typeof setTimeout>>>({});
  const markChannelReadSoon = (channelId: string) => {
    if (readTimers.current[channelId]) return;
    readTimers.current[channelId] = setTimeout(() => {
      delete readTimers.current[channelId];
      markChannelRead(channelId);
    }, 2000);
  };

  // A thread being opened by id (see openThreadById): its id while the panel shows as a skeleton, and the latest
  // requested thread, so a slower earlier request never opens over a newer one or over a closed panel
  const [openingThreadId, setOpeningThreadId] = useState<string | null>(null);
  const threadRequestRef = useRef<string | null>(null);
  const cancelThreadOpening = () => {
    threadRequestRef.current = null;
    setOpeningThreadId(null);
  };

  // 4. Handle Channel Selection. The channel opens at once: its last loaded messages if it was open earlier (a skeleton
  // otherwise), refreshed with the latest page when that arrives. A response for a channel that is no longer open is
  // dropped by the store, so a slow one can never show under another channel.
  const handleSelectChannel = (channel: Channel) => openChannel(channel);
  // `until`: a message to jump to (see loadLatestMessages).
  const openChannel = async (channel: Channel, until?: string) => {
    cancelThreadOpening();
    setShowOrgControl(false);
    setShowCanvasHub(false);
    setShowDocsHub(false);
    setShowMailHub(false);
    setShowProjectsPanel(false);
    setShowVideoLibrary(false);
    setCurrentProject(null);
    setCurrentChannel(channel);
    markChannelRead(channel.id);
    // Join the live room before fetching, so nothing posted while the page loads is missed
    getSocket(user?.id, currentWorkspace?.id).emit("channel:join", channel.id);
    await loadLatestMessages(channel.id, until);
  };

  // A conversation's Messages / Bots tab
  // `people` means the Messages tab, which also lists bot messages for someone who chose that
  const handleChangeMessagesFrom = (tab: MessageSource) => {
    const { currentChannel: channel, messagesFrom } = useChatStore.getState();
    const from = tab === "bots" ? "bots" : messagesTabSource();
    setChatView("messages");
    if (!channel || from === messagesFrom) return;
    useChatStore.getState().setMessagesFrom(from);
    loadLatestMessages(channel.id);
  };

  // Bot messages switched into or out of the Messages tab: reload it if it's the tab showing
  const botsInMessages = usePrefsStore((s) => s.botsInMessages);
  useEffect(() => {
    const { currentChannel: channel, messagesFrom } = useChatStore.getState();
    if (!channel || messagesFrom === "bots" || messagesFrom === messagesTabSource()) return;
    useChatStore.getState().setMessagesFrom(messagesTabSource());
    loadLatestMessages(channel.id);
  }, [botsInMessages]);

  // Back / forward through recent conversations: Alt+Left / Alt+Right (Cmd+[ / Cmd+] on Mac), like Slack. Taken over
  // from the browser on purpose, whose own back would leave the app. The ref keeps the listener registered once.
  const selectChannelRef = useRef(handleSelectChannel);
  selectChannelRef.current = handleSelectChannel;
  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      const direction =
        (e.altKey && !e.ctrlKey && !e.metaKey && e.key === "ArrowLeft") || (e.metaKey && e.key === "[")
          ? -1
          : (e.altKey && !e.ctrlKey && !e.metaKey && e.key === "ArrowRight") || (e.metaKey && e.key === "]")
            ? 1
            : 0;
      if (!direction) return;
      e.preventDefault();
      const channel = useNavHistoryStore.getState().go(direction);
      if (channel) selectChannelRef.current(channel);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  // 4b. Handle Project Selection
  // Last board the user opened, so the Projects rail icon can reopen it.
  const lastProjectIdRef = useRef<string | null>(null);

  const handleSelectProject = (project: Project) => {
    setShowOrgControl(false);
    setShowCanvasHub(false);
    setShowDocsHub(false);
    setShowMailHub(false);
    setShowVideoLibrary(false);
    // A board is always shown with the Projects list beside it, however it was opened
    // (sidebar, search, URL, Organization Control).
    setShowProjectsPanel(true);
    lastProjectIdRef.current = project.id;
    setCurrentProject(project);
  };

  // 4c. Organization Control (its own subview lives in the URL too: see OrganizationControlView)
  const handleOpenOrgControl = () => {
    setShowOrgControl(true);
    setShowCanvasHub(false);
    setShowDocsHub(false);
    setShowMailHub(false);
    setShowProjectsPanel(false);
    setShowVideoLibrary(false);
    setCurrentProject(null);
    setOrgControlResetKey((prev) => prev + 1);
  };

  // Bots & integrations live in Organization Control (Owner/Admin).
  const handleOpenBots = () => {
    if (typeof window !== "undefined") {
      const url = new URL(window.location.href);
      url.searchParams.set("view", "org-control");
      url.searchParams.set("subview", "bots");
      window.history.pushState(null, "", url.toString());
    }
    handleOpenOrgControl();
  };

  // 4d. Canvas creation and deletion handlers
  const handleOpenOrCreateScopedCanvas = async (targetChannel?: Channel | null, targetProject?: any | null) => {
    if (!currentWorkspace) return;
    const ch = targetChannel !== undefined ? targetChannel : currentChannel;
    const pr = targetProject !== undefined ? targetProject : currentProject;

    try {
      // 1. Fetch canvases linked to this channel or project
      const params: any = { workspaceId: currentWorkspace.id };
      if (ch) params.channelId = ch.id;
      if (pr) params.projectId = pr.id;

      const res = await api.get('/api/canvases', { params });
      const linkedCanvases: any[] = res.data || [];

      if (linkedCanvases.length > 0) {
        // Open the existing linked canvas
        setSelectedCanvasId(linkedCanvases[0].id);
        setShowCanvasHub(true);
        setShowDocsHub(false);
        setShowOrgControl(false);
        setShowProjectsPanel(false);
      } else {
        // Create canvas titled after channel or user DM or project
        let canvasTitle = 'Untitled canvas';
        if (ch) {
          if (ch.type === 'DIRECT' || ch.type === 'GROUP_DIRECT') {
            const others = (ch.members || [])
              .filter((m: any) => m.userId !== user?.id)
              .map((m: any) => m.user?.displayName || m.user?.username);
            const otherName = others.filter(Boolean).join(', ') || ch.name;
            canvasTitle = `${otherName} Canvas`;
          } else {
            canvasTitle = `${ch.name} Canvas`;
          }
        } else if (pr) {
          canvasTitle = `${pr.name} Canvas`;
        }

        const createRes = await api.post('/api/canvases', {
          workspaceId: currentWorkspace.id,
          title: canvasTitle,
          channelId: ch ? ch.id : undefined,
          projectId: !ch && pr ? pr.id : undefined,
        });

        setCanvases((prev) => [createRes.data, ...prev]);
        setSelectedCanvasId(createRes.data.id);
        setShowCanvasHub(true);
        setShowDocsHub(false);
        setShowOrgControl(false);
        setShowProjectsPanel(false);
      }
    } catch (err: any) {
      console.error('Failed to open or create canvas', err);
      // Fallback: open canvas hub
      setShowCanvasHub(true);
    }
  };

  // Opens the canvas hub with its "New canvas" dialog (name, link, template)
  const handleCreateCanvas = () => {
    if (!currentWorkspace) return;
    setShowDocsHub(false);
    setShowOrgControl(false);
    setSelectedCanvasId(null);
    setShowCanvasHub(true);
    setNewCanvasSignal((n) => n + 1);
  };

  const handleDeleteCanvas = async (canvasId: string) => {
    const target = canvases.find((c) => c.id === canvasId);
    if (
      !window.confirm(
        `Delete "${target?.title || "canvas"}"? This cannot be undone.`,
      )
    )
      return;
    try {
      await api.delete(`/api/canvases/${canvasId}`);
      setCanvases((prev) => prev.filter((c) => c.id !== canvasId));
      if (selectedCanvasId === canvasId) {
        setSelectedCanvasId(null);
      }
    } catch (err: any) {
      alert(err.response?.data?.error || "Failed to delete canvas");
    }
  };

  // 4e. Document creation and deletion handlers
  // Opens Docs with its "New document" dialog (title, visibility, project)
  const handleCreateNewDoc = () => {
    if (!currentWorkspace || !user) return;
    handleOpenDocs(null);
    setNewDocSignal((n) => n + 1);
  };

  const handleDeleteDoc = async (docId: string) => {
    const target = useProjectStore
      .getState()
      .documents.find((d) => d.id === docId);
    if (
      !window.confirm(
        `Delete "${target?.title || "document"}"? This cannot be undone.`,
      )
    )
      return;
    try {
      await api.delete(`/api/documents/${docId}`);
      useProjectStore.getState().removeDocument(docId);
      if (useProjectStore.getState().currentDocument?.id === docId) {
        useProjectStore.getState().setCurrentDocument(null);
      }
    } catch (err: any) {
      alert(err.response?.data?.error || "Failed to delete document");
    }
  };

  // 4d. Docs: workspace-level, own URL (?view=docs&docId=...)
  const handleOpenDocs = (docId: string | null = null) => {
    setShowCanvasHub(false);
    setShowMailHub(false);
    setShowOrgControl(false);
    setShowProjectsPanel(false);
    setShowVideoLibrary(false);
    setCurrentProject(null);
    setDocsInitialId(docId);
    // Known already (the sidebar's list): open it now, so the URL names it from the start
    if (docId) {
      const doc = useProjectStore.getState().documents.find((d) => d.id === docId);
      if (doc) setCurrentDocument(doc);
    }
    setShowDocsHub(true);
  };

  const handleOpenMail = () => {
    setShowCanvasHub(false);
    setShowDocsHub(false);
    setShowOrgControl(false);
    setShowProjectsPanel(false);
    setShowVideoLibrary(false);
    setCurrentProject(null);
    setShowMailHub(true);
  };

  // Home: close every feature view (incl. an open board) and show the channel. Every "close" or
  // "back" path uses this, so the rail, the sidebar and the main area always agree.
  const goHome = () => {
    setShowCanvasHub(false);
    setShowDocsHub(false);
    setShowMailHub(false);
    setShowOrgControl(false);
    setShowProjectsPanel(false);
    setShowVideoLibrary(false);
    setCurrentProject(null);
    // The channel stays loaded underneath other views; only fetch one if none was ever opened
    // (e.g. the app was loaded straight onto a project or docs URL).
    const channel = currentChannel ?? channels[0];
    if (channel && channel.id !== currentChannel?.id) handleSelectChannel(channel);
  };

  // Projects: show the list and reopen the last board (or the first one) in the main area.
  const openProjects = () => {
    const target =
      projects.find((p) => p.id === lastProjectIdRef.current) ?? projects[0];
    if (target) {
      handleSelectProject(target);
      return;
    }
    // No boards yet: show the (empty) list with its "create" action over the current channel.
    setShowCanvasHub(false);
    setShowDocsHub(false);
    setShowMailHub(false);
    setShowOrgControl(false);
    setShowVideoLibrary(false);
    setShowProjectsPanel(true);
  };

  // Video Library: every recording in this workspace (Loom-style grid). Like Canvas, it owns the
  // main area with no secondary sidebar; clicking it again goes Home.
  const openVideoLibrary = () => {
    setShowCanvasHub(false);
    setShowDocsHub(false);
    setShowMailHub(false);
    setShowOrgControl(false);
    setShowProjectsPanel(false);
    setCurrentProject(null);
    setShowVideoLibrary(true);
  };

  const openCanvasHub = (canvasId: string | null = selectedCanvasId) => {
    setShowDocsHub(false);
    setShowMailHub(false);
    setShowOrgControl(false);
    setShowProjectsPanel(false);
    setShowVideoLibrary(false);
    setCurrentProject(null);
    setSelectedCanvasId(canvasId);
    setShowCanvasHub(true);
  };

  // 4a. Load Older Messages (Cursor-based Pagination)
  const handleLoadOlderMessages = async () => {
    const { currentChannel: channel, messagesCursor, messagesFrom } = useChatStore.getState();
    if (!channel || !messagesCursor || isLoadingOlder) return;
    setIsLoadingOlder(true);
    try {
      const res = await api.get(`/api/channels/${channel.id}/messages`, {
        params: { cursor: messagesCursor, limit: MESSAGE_PAGE_SIZE, ...(messagesFrom ? { from: messagesFrom } : {}) },
      });
      const page = toMessagesPage(res.data);
      useChatStore.getState().prependMessages(channel.id, messagesFrom, page.messages, page);
    } catch (err) {
      console.error("Failed to load older messages", err);
    } finally {
      setIsLoadingOlder(false);
    }
  };

  // 4b. Handle DM Selection
  const handleSelectUserDM = async (targetUser: any) => {
    if (!currentWorkspace || !user) return;
    try {
      const res = await api.post(
        `/api/channels/workspaces/${currentWorkspace.id}/dm`,
        {
          targetUserId: targetUser.id,
        },
      );
      const dmChannel: Channel = res.data;

      const existingIdx = channels.findIndex((c) => c.id === dmChannel.id);
      if (existingIdx >= 0) {
        const updated = [...channels];
        updated[existingIdx] = dmChannel;
        setChannels(updated);
      } else {
        setChannels([...channels, dmChannel]);
      }

      handleSelectChannel(dmChannel);
      return dmChannel;
    } catch (err) {
      console.error("Failed to open direct message", err);
    }
  };

  // 4c. Handle selection of searched message
  const handleSelectSearchedMessage = async (searchedMsg: any) => {
    try {
      // 1. If message belongs to a channel that is not currently selected, switch to that channel
      if (!currentChannel || currentChannel.id !== searchedMsg.channelId) {
        let targetChannel = channels.find(
          (c) => c.id === searchedMsg.channelId,
        );
        if (!targetChannel && currentWorkspace) {
          const res = await api.get(
            `/api/channels/workspaces/${currentWorkspace.id}`,
          );
          const fetchedChannels: Channel[] = res.data;
          setChannels(fetchedChannels);
          targetChannel = fetchedChannels.find(
            (c) => c.id === searchedMsg.channelId,
          );
        }
        if (targetChannel) {
          // A top-level message opens on the tab (Messages / Bots) it is in
          await openChannel(targetChannel, searchedMsg.parentMessageId ? undefined : searchedMsg.id);
        }
      } else if (
        !searchedMsg.parentMessageId &&
        !useChatStore.getState().messages.some((m) => m.id === searchedMsg.id)
      ) {
        // Same channel, but on the other tab or further back than what is loaded
        await loadLatestMessages(currentChannel.id, searchedMsg.id);
      }

      // 2. If it's a thread reply, open the thread sidepanel
      if (searchedMsg.parentMessageId) {
        await openThreadById(searchedMsg.parentMessageId);
      } else {
        // 3. Highlight message in ChatArea
        setTimeout(() => {
          const el = document.getElementById(`msg-${searchedMsg.id}`);
          if (el) {
            el.scrollIntoView({ behavior: "smooth", block: "center" });
            el.classList.add(
              "bg-slack-activeChannel/25",
              "ring-2",
              "ring-slack-activeChannel",
            );
            setTimeout(() => {
              el.classList.remove(
                "bg-slack-activeChannel/25",
                "ring-2",
                "ring-slack-activeChannel",
              );
            }, 3000);
          }
        }, 350);
      }
    } catch (err) {
      console.error("Failed to jump to searched message", err);
    }
  };

  // A message link (e.g. "Jump to message" in a mention note, or clicking that note's notification) opens the message
  // exactly as picking it in search does: its channel, then its thread or a highlight. Through a ref so the window
  // listener and the socket handlers always call the current version.
  const openMessageRef = useRef<(target: MessageTarget) => void>(() => {});
  openMessageRef.current = (target: MessageTarget) =>
    handleSelectSearchedMessage({
      id: target.messageId,
      channelId: target.channelId,
      parentMessageId: target.parentMessageId,
    });
  useEffect(() => {
    const onOpenMessage = (e: Event) => openMessageRef.current((e as CustomEvent<MessageTarget>).detail);
    window.addEventListener(OPEN_MESSAGE_EVENT, onOpenMessage);
    return () => window.removeEventListener(OPEN_MESSAGE_EVENT, onOpenMessage);
  }, []);

  // 5. Socket.IO Realtime listeners
  useEffect(() => {
    if (!user || !currentWorkspace) return;

    const socket = getSocket(user.id, currentWorkspace.id);
    socket.emit("workspace:join", currentWorkspace.id);
    socket.emit("user:join", user.id);

    // Request desktop notification permission
    DesktopNotifier.requestPermission().then((granted) => {
      if (granted) registerPush();
    });

    // Chime + desktop notification for a message addressed to this user. A thread reply says so, and clicking it
    // opens that thread rather than just its channel.
    const alertForMessage = (msg: any) => {
      sounds.playMessageSound();
      const sender = msg.user?.displayName || msg.bot?.name || "New Message";
      // Mute / Unmute button on the notification, by this person's own setting for the conversation
      const alertChannel = useChatStore.getState().channels.find((c) => c.id === msg.channelId);
      const mine = alertChannel?.members?.find((m) => m.userId === user.id);
      const botSetting = !!msg.bot; // bots have their own setting, in DMs too
      DesktopNotifier.send(
        msg.parentMessageId ? `${sender} replied in a thread` : sender,
        msg.notifyBody ?? msg.content,
        msg.user?.avatarUrl || msg.bot?.avatarUrl,
        async () => {
          window.focus();
          // Orbit Bot's mention note: go straight to the message it is about
          const mentioned = msg.bot ? parseMessageLink(msg.content) : null;
          if (mentioned) return openMessageRef.current(mentioned);
          const allChannels = useChatStore.getState().channels;
          const targetChannel = allChannels.find((c) => c.id === msg.channelId);
          if (!targetChannel) return;
          // A top-level message opens on its tab (a bot's on Bots)
          await openChannel(targetChannel, msg.parentMessageId ? undefined : msg.id);
          if (msg.parentMessageId) openThreadById(msg.parentMessageId);
        },
        {
          id: msg.channelId,
          bots: botSetting,
          muted: (botSetting ? mine?.botNotificationPreference : mine?.notificationPreference) === "MUTED",
        },
      );
    };

    const onNewMessage = (msg: any) => {
      const activeChannel = currentChannelRef.current;
      const isFromOther = !msg.userId || msg.userId !== user.id;

      // Their message arrived, so they are no longer typing it
      if (msg.userId && !msg.parentMessageId) clearTyping(msg.channelId, msg.userId);

      // Any new top-level message (including our own) makes the conversation the most recent one
      if (!msg.parentMessageId) {
        useChatStore.getState().bumpActivity(msg.channelId, Date.parse(msg.createdAt) || Date.now());
      }

      if (msg.parentMessageId) {
        addThreadReply(msg);
      } else if (activeChannel && msg.channelId === activeChannel.id) {
        addMessage(msg);
        // Seen live in the open channel: keep lastReadAt current so a reload doesn't resurrect it as unread.
        if (isFromOther) markChannelReadSoon(msg.channelId);
      } else if (isFromOther) {
        // Different channel or DM -> increment unread badge!
        incrementUnread(msg.id, msg.channelId);
      }
    };

    // A new message this user's notification settings say to alert about. The server decides, with the same list as
    // push, so a muted conversation stays silent and "Mentions only" rings only for mentions, in every open tab.
    const onMessageNotify = (msg: any) => alertForMessage(msg);

    // A reply in a thread this user is part of: alert, and count it as unread on its conversation like a normal
    // message so the sidebar shows where it came from (the open channel shows the new reply count instead).
    const onThreadReplyNotify = (msg: any) => {
      alertForMessage(msg);
      if (msg.channelId === currentChannelRef.current?.id) markChannelReadSoon(msg.channelId);
      else incrementUnread(msg.id, msg.channelId);
    };

    // Reactions on a channel message, a thread reply or the thread's parent all update wherever that message is shown
    const onReaction = (data: { messageId: string; reactions: Message["reactions"] }) => {
      useChatStore.getState().applyReactions(data.messageId, data.reactions);
    };

    // Someone voted: new totals for everyone viewing the channel (each client keeps its own choice)
    const onPollUpdated = ({ messageId, poll }: PollUpdatedPayload) => {
      useChatStore.getState().applyPollUpdate(messageId, poll);
    };

    // Typing indicators are tracked per user id. They clear on typing:stop, when that person's message arrives, and
    // after TYPING_TTL_MS without a refresh, so a lost stop event (closed tab, dropped connection) can't leave one stuck.
    const typingTimers = new Map<string, ReturnType<typeof setTimeout>>();
    const clearTyping = (channelId: string, userId: string) => {
      const key = `${channelId}:${userId}`;
      clearTimeout(typingTimers.get(key));
      typingTimers.delete(key);
      setTypingUser(channelId, { userId, username: "" }, false);
    };

    const onTypingStart = ({ channelId, username, userId }: any) => {
      if (!channelId || !userId || userId === user.id) return;
      setTypingUser(channelId, { userId, username }, true);
      const key = `${channelId}:${userId}`;
      clearTimeout(typingTimers.get(key));
      typingTimers.set(
        key,
        setTimeout(() => clearTyping(channelId, userId), TYPING_TTL_MS),
      );
    };

    const onTypingStop = ({ channelId, userId }: any) => {
      if (channelId && userId) clearTyping(channelId, userId);
    };

    const onCallStarted = (callData: any) => {
      // If someone else started a call, notify user, unless we're already in that call
      const huddle = useHuddleStore.getState();
      const alreadyInCall = huddle.isActive && huddle.channelId === callData.channelId;
      if (callData.hostUserId !== user.id && !alreadyInCall) {
        setIncomingCall(callData);
      }
      if (callData.channelId) {
        setActiveHuddleChannel(callData.channelId);
      }
    };

    const onCallEnded = (payload: { channelId: string }) => {
      if (payload?.channelId) {
        const huddle = useHuddleStore.getState();
        huddle.clearChannelParticipants(payload.channelId);
        // The call is over, so stop ringing for it
        if (huddle.incomingCall?.channelId === payload.channelId) huddle.dismissIncomingCall();
        setActiveHuddleChannel(null);
      }
    };

    const onHuddleJoined = (payload: {
      channelId: string;
      userId: string;
      user?: any;
    }) => {
      if (payload?.channelId) {
        setActiveHuddleChannel(payload.channelId);
        useHuddleStore.getState().addChannelParticipant(payload.channelId, {
          identity: payload.userId,
          name:
            payload.user?.displayName ||
            payload.user?.username ||
            "Participant",
          user: payload.user,
        });
      }
    };

    const onHuddleLeft = (payload: { channelId: string; userId: string }) => {
      if (payload?.channelId) {
        useHuddleStore
          .getState()
          .removeChannelParticipant(payload.channelId, payload.userId);
      }
    };

    const onChannelNew = (newChan: Channel) => {
      setChannels(
        useChatStore.getState().channels.some((c) => c.id === newChan.id)
          ? useChatStore
              .getState()
              .channels.map((c) => (c.id === newChan.id ? newChan : c))
          : [...useChatStore.getState().channels, newChan],
      );
    };

    const onChannelUpdated = (updatedChan: Channel) => {
      // Defensive: if some endpoint ever broadcasts a channel without its
      // member list, don't let that wipe out per-member state (notification
      // preference, read receipts) that was already known locally.
      const merge = (prev: Channel) => ({
        ...prev,
        ...updatedChan,
        members: updatedChan.members ?? prev.members,
      });
      setChannels(
        useChatStore
          .getState()
          .channels.map((c) => (c.id === updatedChan.id ? merge(c) : c)),
      );
      if (currentChannelRef.current?.id === updatedChan.id) {
        setCurrentChannel(merge(currentChannelRef.current));
      }
    };

    // Fires for everyone in the workspace, including whoever deleted it.
    const onChannelDeleted = ({ channelId }: { channelId: string }) => {
      const remaining = useChatStore
        .getState()
        .channels.filter((c) => c.id !== channelId);
      setChannels(remaining);
      if (currentChannelRef.current?.id === channelId) {
        const fallback =
          remaining.find((c) => c.name === "general") || remaining[0];
        if (fallback) {
          handleSelectChannel(fallback);
        } else {
          setCurrentChannel(null);
        }
      }
    };

    const onMessageUpdated = (updatedMsg: Message) => {
      useChatStore.getState().updateMessage(updatedMsg);
    };

    const onMessagePinned = (payload: {
      messageId: string;
      channelId: string;
      isPinned: boolean;
      message: Message;
    }) => {
      if (payload?.message) {
        useChatStore.getState().updateMessage(payload.message);
      }
    };

    const onMessageDeleted = (payload: {
      messageId: string;
      channelId: string;
      message?: Message;
    }) => {
      if (payload?.message) {
        useChatStore.getState().updateMessage(payload.message);
      } else if (payload?.messageId) {
        const state = useChatStore.getState();
        const existing =
          state.messages.find((m) => m.id === payload.messageId) ||
          state.threadReplies.find((m) => m.id === payload.messageId) ||
          (state.activeThread?.id === payload.messageId
            ? state.activeThread
            : null);
        if (existing) {
          useChatStore.getState().updateMessage({
            ...existing,
            isDeleted: true,
            content: "",
            isPinned: false,
            attachments: [],
          });
        }
      }
    };

    const onAccountDeactivated = (payload?: { message?: string }) => {
      logout();
      alert(
        payload?.message ||
          "Your account has been deactivated. Please contact your administrator.",
      );
      router.push("/login");
    };

    // Someone was removed from the workspace: drop them from the roster and channel lists right away.
    const onMemberRemoved = (payload: { workspaceId: string; userId: string }) => {
      if (!currentWorkspace || payload?.workspaceId !== currentWorkspace.id) return;
      api
        .get(`/api/workspaces/${currentWorkspace.id}`)
        .then((res) => {
          setMembers(res.data.members || []);
          setChannels(res.data.channels || []);
        })
        .catch(() => {});
    };
    // We were removed from a workspace: leave it (loadWorkspaces opens another one, or the empty state).
    const onWorkspaceKicked = (payload: { workspaceId: string; message?: string }) => {
      if (currentWorkspace && payload?.workspaceId === currentWorkspace.id) {
        alert(payload.message || "You have been removed from this workspace.");
      }
      loadWorkspaces();
    };

    socket.on("account:deactivated", onAccountDeactivated);
    socket.on("workspace:member_removed", onMemberRemoved);
    socket.on("workspace:kicked", onWorkspaceKicked);
    socket.on("message:new", onNewMessage);
    socket.on("thread:reply_notify", onThreadReplyNotify);
    socket.on("message:notify", onMessageNotify);
    socket.on("message:reaction", onReaction);
    socket.on(SOCKET_EVENTS.POLL_UPDATED, onPollUpdated);
    socket.on("message:updated", onMessageUpdated);
    socket.on("message:pinned", onMessagePinned);
    socket.on("message:deleted", onMessageDeleted);
    socket.on("typing:start", onTypingStart);
    socket.on("typing:stop", onTypingStop);
    const onProjectNew = (proj: Project) => {
      addProject(proj);
    };

    const onProjectUpdate = (proj: Project) => {
      updateProject(proj);
    };

    const onProjectDelete = (payload: { projectId: string }) => {
      removeProject(payload.projectId);
    };

    socket.on("huddle:started", onCallStarted);
    socket.on("huddle:ended", onCallEnded);
    socket.on("huddle:joined", onHuddleJoined);
    socket.on("huddle:left", onHuddleLeft);
    socket.on("channel:new", onChannelNew);

    socket.on("channel:updated", onChannelUpdated);
    socket.on("channel:deleted", onChannelDeleted);
    socket.on(SOCKET_EVENTS.PROJECT_NEW, onProjectNew);
    socket.on(SOCKET_EVENTS.PROJECT_UPDATE, onProjectUpdate);
    socket.on(SOCKET_EVENTS.PROJECT_DELETE, onProjectDelete);

    return () => {
      socket.off("account:deactivated", onAccountDeactivated);
      socket.off("workspace:member_removed", onMemberRemoved);
      socket.off("workspace:kicked", onWorkspaceKicked);
      socket.off("message:new", onNewMessage);
      socket.off("thread:reply_notify", onThreadReplyNotify);
      socket.off("message:notify", onMessageNotify);
      socket.off("message:reaction", onReaction);
      socket.off(SOCKET_EVENTS.POLL_UPDATED, onPollUpdated);
      socket.off("message:updated", onMessageUpdated);
      socket.off("message:pinned", onMessagePinned);
      socket.off("message:deleted", onMessageDeleted);
      socket.off("typing:start", onTypingStart);
      socket.off("typing:stop", onTypingStop);
      typingTimers.forEach(clearTimeout);
      typingTimers.clear();
      socket.off("huddle:started", onCallStarted);
      socket.off("channel:new", onChannelNew);
      socket.off("channel:updated", onChannelUpdated);
      socket.off("channel:deleted", onChannelDeleted);
      socket.off(SOCKET_EVENTS.PROJECT_NEW, onProjectNew);
      socket.off(SOCKET_EVENTS.PROJECT_UPDATE, onProjectUpdate);
      socket.off(SOCKET_EVENTS.PROJECT_DELETE, onProjectDelete);
    };
  }, [user, currentWorkspace]);

  // 6. Handle Opening Thread
  // Replies load newest-first in pages (like channel messages); earlier ones come in as the user scrolls up
  const handleOpenThread = async (message: Message) => {
    cancelThreadOpening();
    setActiveThread(message); // shows the parent at once, with reply placeholders until they load
    try {
      const res = await api.get(`/api/messages/${message.id}/replies`, { params: { limit: THREAD_PAGE_SIZE } });
      setThreadReplies(res.data.replies || [], message.id, {
        hasMore: !!res.data.hasMore,
        nextCursor: res.data.nextCursor || null,
      });
    } catch (err) {
      console.error("Failed to load thread replies", err);
      setThreadReplies([], message.id); // end the placeholders (ignored if another thread is open by now)
    }
  };

  // Opens a thread known only by its parent's id (notification click, ?threadId= link, search, message link). One
  // request loads the parent and its first page; the whole panel shows as a skeleton meanwhile. Only the latest
  // request may open: one the user closed, or that a newer one / a channel switch replaced, is dropped.
  const openThreadById = async (parentId: string) => {
    threadRequestRef.current = parentId;
    if (useChatStore.getState().activeThread?.id === parentId) return;
    setActiveThread(null);
    setOpeningThreadId(parentId);
    try {
      const res = await api.get(`/api/messages/${parentId}/replies`, { params: { limit: THREAD_PAGE_SIZE } });
      const parent: Message | undefined = res.data.parent;
      if (threadRequestRef.current !== parentId) return;
      if (!parent || useChatStore.getState().currentChannel?.id !== parent.channelId) return;
      setActiveThread(parent);
      setThreadReplies(res.data.replies || [], parent.id, {
        hasMore: !!res.data.hasMore,
        nextCursor: res.data.nextCursor || null,
      });
    } catch (err) {
      console.error("Failed to open thread", err);
    } finally {
      if (threadRequestRef.current === parentId) setOpeningThreadId(null);
    }
  };

  const closeThread = () => {
    cancelThreadOpening();
    setActiveThread(null);
  };

  // A thread belongs to the conversation, so it closes when another view (projects, docs, canvas, mail,
  // video library, organization control) takes the main area. Opening a channel or thread resets these
  // views first, so a thread opened from a notification or search is never closed by this.
  const featureViewOpen =
    showCanvasHub || showDocsHub || showMailHub || showOrgControl || showProjectsPanel || showVideoLibrary || !!currentProject;
  useEffect(() => {
    if (featureViewOpen) closeThread();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [featureViewOpen]);

  const handleLoadOlderReplies = async () => {
    const { activeThread: thread, threadNextCursor } = useChatStore.getState();
    if (!thread || !threadNextCursor || isLoadingOlderReplies) return;
    setIsLoadingOlderReplies(true);
    try {
      const res = await api.get(`/api/messages/${thread.id}/replies`, {
        params: { cursor: threadNextCursor, limit: THREAD_PAGE_SIZE },
      });
      prependThreadReplies(res.data.replies || [], thread.id, {
        hasMore: !!res.data.hasMore,
        nextCursor: res.data.nextCursor || null,
      });
    } catch (err) {
      console.error("Failed to load earlier thread replies", err);
    } finally {
      setIsLoadingOlderReplies(false);
    }
  };

  // 7. Handle Starting / Joining Call
  const handleStartHuddle = async (channel: Channel) => {
    try {
      const res = await api.post(`/api/huddles/${channel.id}/token`);
      const { token: livekitToken, serverUrl } = res.data;
      await api.post(`/api/huddles/${channel.id}/start`);
      startHuddle(
        channel.id,
        channel.name,
        livekitToken,
        serverUrl,
        channel.workspaceId,
      );

      const socket = getSocket(user?.id, currentWorkspace?.id);
      if (socket) {
        socket.emit("huddle:joined", {
          channelId: channel.id,
          workspaceId: channel.workspaceId,
          user: user
            ? {
                id: user.id,
                displayName: user.displayName,
                username: user.username,
                avatarUrl: user.avatarUrl,
              }
            : undefined,
        });
      }
    } catch (err) {
      alert("Could not start call session");
    }
  };

  // 8. Browser history. The address always names what is open (conversation, board and its view, docs, canvas, videos,
  // Organization Control), and each place the user goes is its own history entry, so the browser's Back and Forward
  // (and the mouse's back button) move between places inside Orbit instead of leaving the app.
  const docsActive = showDocsHub && !!currentWorkspace;
  const canvasActive = showCanvasHub && !!currentWorkspace;
  const viewUrl = !currentWorkspace
    ? null
    : showMailHub // same order as the main area picks what to show
      ? "?view=mail"
      : docsActive
        ? currentDocument
          ? `?view=docs&docId=${currentDocument.id}`
          : "?view=docs"
        : canvasActive
          ? selectedCanvasId
            ? `?view=canvas&canvasId=${selectedCanvasId}`
            : "?view=canvas"
          : showVideoLibrary
            ? "?view=videos"
            : showOrgControl
              ? "?view=org-control"
              : currentProject
                ? activeSection && activeSection !== "board"
                  ? `?projectId=${currentProject.id}&section=${encodeURIComponent(activeSection)}`
                  : `?projectId=${currentProject.id}`
                : currentChannel
                  ? `?channelId=${currentChannel.id}`
                  : "";
  // The first sync after loading tidies the address in place (drops one-off parameters such as ?threadId=), and so does
  // the sync after Back / Forward (when the entry named something that can't be opened any more: a deleted channel,
  // another workspace's). Every other change is a new entry.
  const historyReadyRef = useRef(false);
  const [historyPops, setHistoryPops] = useState(0);
  const handledPopsRef = useRef(0);
  useEffect(() => {
    if (isLoading || isDataLoading || viewUrl === null) return;
    const afterPop = handledPopsRef.current !== historyPops;
    handledPopsRef.current = historyPops;
    const current = window.location.search;
    const currentView = new URLSearchParams(current).get("view");
    // Organization Control keeps its own sub-page in the address (see OrganizationControlView)
    const alreadyThere =
      current === viewUrl ||
      (viewUrl === "?view=org-control" && (currentView === "org-control" || currentView === "organization-control"));
    if (!alreadyThere) {
      const url = viewUrl || window.location.pathname;
      if (historyReadyRef.current && !afterPop) window.history.pushState(null, "", url);
      else window.history.replaceState(null, "", url);
    }
    historyReadyRef.current = true;
  }, [viewUrl, isLoading, isDataLoading, historyPops]);

  // Back / Forward: open what the address names, without adding an entry (the sync above finds it already there)
  const restoreFromUrlRef = useRef<() => void>(() => {});
  restoreFromUrlRef.current = () => {
    const params = new URLSearchParams(window.location.search);
    const view = params.get("view");
    if (view === "org-control" || view === "organization-control") return handleOpenOrgControl();
    if (view === "docs") {
      const docId = params.get("docId");
      handleOpenDocs(docId);
      if (!docId) setCurrentDocument(null); // back from a doc to the list
      return;
    }
    if (view === "mail" || view === "webmail") return handleOpenMail();
    if (view === "canvas") return openCanvasHub(params.get("canvasId"));
    if (view === "videos") return openVideoLibrary();
    const projectId = params.get("projectId");
    const project = projectId ? useProjectStore.getState().projects.find((p) => p.id === projectId) : undefined;
    if (project) {
      handleSelectProject(project);
      setActiveSection(params.get("section") || "board");
      return;
    }
    const channelId = params.get("channelId");
    const channel = channelId ? useChatStore.getState().channels.find((c) => c.id === channelId) : undefined;
    // Already open underneath (e.g. Back from a board to the conversation): just show it again, no reload
    if (channel && channel.id !== useChatStore.getState().currentChannel?.id) handleSelectChannel(channel);
    else goHome(); // the conversation itself, or one that no longer exists (deleted, left, other workspace)
  };
  useEffect(() => {
    const onPopState = () => {
      restoreFromUrlRef.current();
      setHistoryPops((n) => n + 1); // the sync after this one replaces instead of pushing
    };
    window.addEventListener("popstate", onPopState);
    return () => window.removeEventListener("popstate", onPopState);
  }, []);

  // One continuous boot screen (session â†’ workspace â†’ restored view + its first messages),
  // so a refresh goes straight from loading to the finished page with no intermediate flashes.
  if (isLoading || isDataLoading) return <WorkspaceSkeleton />;

  // Workspace rail feature shortcuts (Home / Canvas / Docs / Projects)
  const railProps = {
    presence,
    members,
    onOpenBotPortal: () => {
      setIsMobileSidebarOpen(false);
      handleOpenBots();
    },
    onLogout: logout,
    activeFeature: showMailHub
      ? ("mail" as const)
      : canvasActive
        ? ("canvas" as const)
        : docsActive
          ? ("docs" as const)
          : showProjectsPanel
            ? ("projects" as const)
            : showVideoLibrary
              ? ("video" as const)
              : ("home" as const),
    // Every rail item switches sidebar AND main area together; clicking the active one goes Home.
    onGoHome: currentWorkspace ? goHome : undefined,
    onOpenMail: currentWorkspace
      ? () => (showMailHub ? goHome() : handleOpenMail())
      : undefined,
    onOpenCanvas: currentWorkspace
      ? () => (canvasActive ? goHome() : openCanvasHub())
      : undefined,
    onOpenDocs: currentWorkspace
      ? () => (docsActive ? goHome() : handleOpenDocs())
      : undefined,
    onOpenProjects: currentWorkspace
      ? () => (showProjectsPanel ? goHome() : openProjects())
      : undefined,
    onOpenVideoLibrary: currentWorkspace
      ? () => (showVideoLibrary ? goHome() : openVideoLibrary())
      : undefined,
  };

  return (
    <div
      className="flex h-screen w-screen overflow-hidden relative"
      style={{ backgroundColor: "var(--theme-bg-app)" }}
    >
      <OfflineOverlay />

      {/* Mobile Navigation Drawer (Backdrop + Slide-over Sidebars) */}
      {isMobileSidebarOpen && (
        <div className="fixed inset-0 z-50 flex md:hidden animate-in fade-in duration-200">
          <div
            className="fixed inset-0 bg-black/70 backdrop-blur-xs transition-opacity"
            onClick={() => setIsMobileSidebarOpen(false)}
          />
          <div className="relative flex h-full max-w-[92vw] shadow-2xl z-10 animate-in slide-in-from-left duration-200">
            <WorkspaceSidebar
              {...railProps}
              workspaces={workspaces}
              currentWorkspace={currentWorkspace}
              currentUser={user}
              onSelectWorkspace={handleSelectWorkspace}
              onWorkspaceCreated={(ws) => {
                setWorkspaces([...workspaces, ws]);
                handleSelectWorkspace(ws);
              }}
            />
            {/* Show Channels & DMs / Projects / Canvas / Docs sidebar */}
            {currentWorkspace && !showOrgControl && !showMailHub && !showVideoLibrary && (
              <ChannelSidebar
                workspace={currentWorkspace}
                channels={channels}
                currentChannel={currentChannel}
                currentUser={user}
                members={members}
                projects={projects}
                currentProject={currentProject}
                showProjects={showProjectsPanel}
                showCanvas={showCanvasHub}
                showDocs={docsActive}
                onClosePanel={goHome}
                canvases={canvases}
                currentCanvasId={selectedCanvasId}
                onSelectCanvas={(canvasId) => {
                  setSelectedCanvasId(canvasId);
                  setShowCanvasHub(true);
                  setIsMobileSidebarOpen(false);
                }}
                onOpenCreateCanvas={() => {
                  setIsMobileSidebarOpen(false);
                  handleCreateCanvas();
                }}
                onDeleteCanvas={handleDeleteCanvas}
                documents={documents}
                currentDocument={currentDocument}
                onSelectDocument={(doc) => {
                  setCurrentDocument(doc);
                  handleOpenDocs(doc.id);
                  setIsMobileSidebarOpen(false);
                }}
                onOpenCreateDoc={() => {
                  setIsMobileSidebarOpen(false);
                  handleCreateNewDoc();
                }}
                onShareDocument={(doc) => setShareDocTarget(doc)}
                onDeleteDocument={handleDeleteDoc}
                activeHuddleChannelId={
                  activeHuddleChannel || activeHuddleChannelId
                }
                onSelectChannel={(ch) => {
                  handleSelectChannel(ch);
                  setIsMobileSidebarOpen(false);
                }}
                onSelectUserDM={(u) => {
                  handleSelectUserDM(u);
                  setIsMobileSidebarOpen(false);
                }}
                onSelectProject={(proj) => {
                  handleSelectProject(proj);
                  setIsMobileSidebarOpen(false);
                }}
                onOpenCreateProject={() => {
                  setIsMobileSidebarOpen(false);
                  setShowCreateProjectModal(true);
                }}
                onChannelCreated={(ch) => {
                  setChannels([...channels, ch]);
                  handleSelectChannel(ch);
                  setIsMobileSidebarOpen(false);
                }}
                onOpenBotPortal={() => {
                  setIsMobileSidebarOpen(false);
                  handleOpenBots();
                }}
                onStartHuddle={(ch) => {
                  setIsMobileSidebarOpen(false);
                  handleStartHuddle(ch);
                }}
                presence={presence}
                breakReasons={breakReasons}
                liveStatus={liveStatus}
                onOpenSearch={() => {
                  setIsMobileSidebarOpen(false);
                  setShowSearchModal(true);
                }}
                onOpenOrganizationControl={() => {
                  setIsMobileSidebarOpen(false);
                  handleOpenOrgControl();
                  setShowOrgControl(true);
                }}
                onCloseMobile={() => setIsMobileSidebarOpen(false)}
                onMemberAdded={async () => {
                  if (currentWorkspace) {
                    const res = await api.get(
                      `/api/workspaces/${currentWorkspace.id}`,
                    );
                    setMembers(res.data.members || []);
                  }
                }}
              />
            )}
          </div>
        </div>
      )}

      {/* 1. Workspaces Left-most Sidebar (Desktop) */}
      <div className="hidden md:flex shrink-0 h-full">
        <WorkspaceSidebar
          {...railProps}
          workspaces={workspaces}
          currentWorkspace={currentWorkspace}
          currentUser={user}
          onSelectWorkspace={handleSelectWorkspace}
          onWorkspaceCreated={(ws) => {
            setWorkspaces([...workspaces, ws]);
            handleSelectWorkspace(ws);
          }}
        />
      </div>

      {/* 2. Channels & Members / Projects / Canvas / Docs Sidebar (Desktop) */}
      {currentWorkspace && !showOrgControl && !showMailHub && !showVideoLibrary && (
        <div className="hidden md:flex shrink-0 h-full">
          <ChannelSidebar
            workspace={currentWorkspace}
            channels={channels}
            currentChannel={currentChannel}
            currentUser={user}
            members={members}
            projects={projects}
            currentProject={currentProject}
            showProjects={showProjectsPanel}
            showCanvas={showCanvasHub}
            showDocs={docsActive}
            onClosePanel={goHome}
            canvases={canvases}
            currentCanvasId={selectedCanvasId}
            onSelectCanvas={(canvasId) => {
              setSelectedCanvasId(canvasId);
              setShowCanvasHub(true);
            }}
            onOpenCreateCanvas={handleCreateCanvas}
            onDeleteCanvas={handleDeleteCanvas}
            documents={documents}
            currentDocument={currentDocument}
            onSelectDocument={(doc) => {
              setCurrentDocument(doc);
              handleOpenDocs(doc.id);
            }}
            onOpenCreateDoc={handleCreateNewDoc}
            onShareDocument={(doc) => setShareDocTarget(doc)}
            onDeleteDocument={handleDeleteDoc}
            activeHuddleChannelId={activeHuddleChannel || activeHuddleChannelId}
            onSelectChannel={handleSelectChannel}
            onSelectUserDM={handleSelectUserDM}
            onSelectProject={handleSelectProject}
            onOpenCreateProject={() => setShowCreateProjectModal(true)}
            onChannelCreated={(ch) => {
              setChannels([...channels, ch]);
              handleSelectChannel(ch);
            }}
            onOpenBotPortal={handleOpenBots}
            onStartHuddle={handleStartHuddle}
            presence={presence}
            breakReasons={breakReasons}
            liveStatus={liveStatus}
            onOpenSearch={() => setShowSearchModal(true)}
            onOpenOrganizationControl={() => {
              handleOpenOrgControl();
              setShowOrgControl(true);
            }}
            onMemberAdded={async () => {
              if (currentWorkspace) {
                const res = await api.get(
                  `/api/workspaces/${currentWorkspace.id}`,
                );
                setMembers(res.data.members || []);
              }
            }}
          />
        </div>
      )}

      {/* 3. Main Chat View or Empty Workspace State */}
      {workspaces.length === 0 ? (
        <div
          className="flex-1 flex flex-col items-center justify-center p-6 text-center relative overflow-y-auto"
          style={{ backgroundColor: "var(--theme-bg-app)" }}
        >
          <div className="max-w-md w-full flex flex-col items-center animate-in fade-in zoom-in-95 duration-200">
            {user?.systemRole === "SUPER_ADMIN" ? (
              <>
                <div className="w-16 h-16 rounded-2xl bg-purple-900/30 border border-purple-500/40 flex items-center justify-center mb-6 shadow-xl text-purple-600 dark:text-purple-400">
                  <ShieldCheck size={36} />
                </div>
                <h1 className="text-2xl font-bold text-[var(--theme-text)] mb-2">
                  Orbit Super Admin
                </h1>
                <p className="text-sm text-[var(--theme-text-muted)] mb-6 leading-relaxed">
                  You are signed in as Developer & Super Administrator. You can
                  monitor the system, assign roles, reset user passwords, or
                  launch workspaces.
                </p>
                <div className="flex flex-col sm:flex-row items-center gap-3 w-full justify-center mb-6">
                  <Link
                    href="/admin"
                    className="w-full sm:w-auto px-5 py-2.5 bg-purple-600 hover:bg-purple-700 text-white text-sm font-semibold rounded-xl shadow-lg flex items-center justify-center gap-2 transition"
                  >
                    <ShieldCheck size={18} />
                    Super Admin Console
                  </Link>
                  <button
                    onClick={() => setShowCreateWsModal(true)}
                    className="w-full sm:w-auto px-5 py-2.5 bg-[var(--theme-bg-surface-hover)] hover:bg-[var(--theme-bg-surface-hover)] text-[var(--theme-text)] hover:text-[var(--theme-text)] text-sm font-semibold rounded-xl border border-[var(--theme-border)] flex items-center justify-center gap-2 transition"
                  >
                    <Plus size={18} />
                    Create Workspace
                  </button>
                </div>
              </>
            ) : (
              <>
                <div className="w-16 h-16 rounded-2xl bg-[var(--theme-bg-surface)] border border-[var(--theme-border)] flex items-center justify-center mb-6 shadow-xl text-[var(--theme-text-muted)]">
                  <Building2 size={36} />
                </div>
                <h1 className="text-2xl font-bold text-[var(--theme-text)] mb-2">
                  Welcome to Orbit, {user?.displayName}!
                </h1>
                <p className="text-sm text-[var(--theme-text-muted)] mb-6 leading-relaxed">
                  You are not a member of any workspace yet. Orbit workspaces
                  are private organizations. Ask your company CEO or workspace
                  admin to add you using your account email:
                </p>
                <div className="w-full bg-[var(--theme-bg-app)] border border-[var(--theme-border)] rounded-xl p-4 mb-6 text-left">
                  <span className="text-xs uppercase tracking-wider font-semibold text-[var(--theme-text-muted)] block mb-1">
                    Your Account Email
                  </span>
                  <div className="flex items-center justify-between gap-2 bg-[var(--theme-bg-surface)] border border-[var(--theme-border)] rounded-lg px-3 py-2">
                    <span className="text-sm font-mono text-[var(--theme-text)] truncate">
                      {user?.email}
                    </span>
                    <button
                      onClick={() => {
                        if (user?.email) {
                          navigator.clipboard.writeText(user.email);
                          setCopiedEmail(true);
                          setTimeout(() => setCopiedEmail(false), 2000);
                        }
                      }}
                      className="px-2.5 py-1 text-xs font-medium rounded bg-[var(--theme-bg-surface-hover)] hover:bg-gray-600 text-[var(--theme-text)] flex items-center gap-1.5 transition shrink-0"
                    >
                      {copiedEmail ? (
                        <Check
                          size={13}
                          className="text-green-600 dark:text-green-400"
                        />
                      ) : (
                        <Copy size={13} />
                      )}
                      {copiedEmail ? "Copied" : "Copy"}
                    </button>
                  </div>
                </div>
              </>
            )}

            {/* Common bottom action bar */}
            <div className="flex items-center gap-3 w-full justify-center">
              <button
                onClick={() => {
                  setIsRefreshing(true);
                  loadWorkspaces();
                }}
                disabled={isRefreshing}
                className="px-4 py-2 bg-slack-activeChannel hover:bg-[#1164A3] text-white text-xs font-semibold rounded-lg shadow flex items-center gap-2 transition disabled:opacity-50"
              >
                <RefreshCw
                  size={14}
                  className={isRefreshing ? "animate-spin" : ""}
                />
                Check again
              </button>
              <button
                onClick={logout}
                className="px-4 py-2 bg-[var(--theme-bg-surface)] hover:bg-[var(--theme-bg-surface-hover)] text-[var(--theme-text)] hover:text-[var(--theme-text)] text-xs font-semibold rounded-lg transition flex items-center gap-2"
              >
                <LogOut size={14} />
                Log out
              </button>
            </div>
          </div>
        </div>
      ) : showMailHub && currentWorkspace ? (
        <WebmailView />
      ) : docsActive && currentWorkspace ? (
        <ProjectDocsView
          workspaceId={currentWorkspace.id}
          currentUser={user}
          members={members}
          initialDocId={docsInitialId}
          onOpenDocsSidebar={() => setIsMobileSidebarOpen(true)}
          onOpenSearch={() => setShowSearchModal(true)}
          newDocSignal={newDocSignal}
        />
      ) : showCanvasHub && currentWorkspace ? (
        <CanvasView
          workspaceId={currentWorkspace.id}
          currentUser={user}
          members={members}
          selectedCanvasId={selectedCanvasId}
          onSelectCanvas={setSelectedCanvasId}
          onOpenSearch={() => setShowSearchModal(true)}
          newCanvasSignal={newCanvasSignal}
          onCanvasCreated={(c) =>
            setCanvases((prev) => [c, ...prev.filter((x) => x.id !== c.id)])
          }
          onCanvasDeleted={(id) =>
            setCanvases((prev) => prev.filter((x) => x.id !== id))
          }
          onClose={goHome}
          onOpenCanvasSidebar={() => setIsMobileSidebarOpen(true)}
        />
      ) : showVideoLibrary && currentWorkspace ? (
        <VideoLibraryView
          workspaceId={currentWorkspace.id}
          currentUser={user}
          onClose={goHome}
        />
      ) : showOrgControl && currentWorkspace ? (
        <OrganizationControlView
          workspace={currentWorkspace}
          currentUser={user}
          members={members}
          channels={channels}
          resetKey={orgControlResetKey}
          onClose={() => setShowOrgControl(false)}
          onOpenBotPortal={handleOpenBots}
          onOpenProjectBoard={(project) => {
            setShowOrgControl(false);
            handleSelectProject(project);
          }}
        />
      ) : currentProject ? (
        <ProjectBoardView
          project={currentProject}
          currentUser={user}
          members={members}
          channels={channels}
          onBackToChat={goHome}
          onDeleteProject={(id) => {
            removeProject(id);
            goHome();
          }}
          onOpenSearch={() => setShowSearchModal(true)}
          onOpenChannel={handleSelectChannel}
        />
      ) : currentChannel ? (
        <ChatArea
          channel={currentChannel}
          messages={messages}
          currentUser={user}
          typingUsers={(currentTypingUsers || []).map((t) => t.username)}
          hasMoreMessages={messagesHasMore}
          isLoadingMessages={messagesLoading}
          isLoadingOlder={isLoadingOlder}
          onLoadOlderMessages={handleLoadOlderMessages}
          onOpenThread={handleOpenThread}
          onStartHuddle={handleStartHuddle}
          onCreateTicketFromMessage={(msg) => setMessageForTicket(msg)}
          onOpenAddMembers={() => setShowAddMembers(true)}
          onOpenSearch={() => setShowSearchModal(true)}
          onToggleMobileSidebar={() =>
            setIsMobileSidebarOpen(!isMobileSidebarOpen)
          }
          members={members}
          onSelectUserDM={handleSelectUserDM}
          onSelectChannel={handleSelectChannel}
          presence={presence}
          breakReasons={breakReasons}
          liveStatus={liveStatus}
          onHuddleUser={async (u) => {
            const dm = await handleSelectUserDM(u);
            if (dm) handleStartHuddle(dm);
          }}
          activeView={chatView}
          onChangeView={setChatView}
          messagesFrom={messagesFrom}
          onChangeMessagesFrom={handleChangeMessagesFrom}
          onOpenQuickCanvas={() => handleOpenOrCreateScopedCanvas(currentChannel, null)}
        />
      ) : (
        <EmptyState
          title="Nothing open yet"
          body="Pick a channel, direct message, or project board to begin."
          actionLabel="Browse channels"
          onAction={() => setIsMobileSidebarOpen(true)}
        />
      )}

      {/* Workspace Creation Modal for Admins */}
      {showCreateWsModal && (
        <div className="fixed inset-0 bg-black/70 backdrop-blur-xs flex items-center justify-center z-50 p-4 animate-in fade-in">
          <div className="bg-[var(--theme-bg-surface)] border border-[var(--theme-border)] rounded-xl p-6 w-full max-w-md shadow-2xl">
            <h3 className="text-lg font-bold text-[var(--theme-text)] mb-1">
              Create a New Workspace
            </h3>
            <p className="text-xs text-[var(--theme-text-muted)] mb-5">
              Set up a dedicated workspace for your company or team.
            </p>

            <form onSubmit={handleCreateWorkspace} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-[var(--theme-text)] mb-1.5">
                  Workspace Name
                </label>
                <input
                  type="text"
                  required
                  placeholder="e.g. Acme Corp"
                  value={newWsName}
                  onChange={(e) => {
                    setNewWsName(e.target.value);
                    if (
                      !newWsSlug ||
                      newWsSlug ===
                        newWsName.toLowerCase().replace(/[^a-z0-9]/g, "-")
                    ) {
                      setNewWsSlug(
                        e.target.value.toLowerCase().replace(/[^a-z0-9]/g, "-"),
                      );
                    }
                  }}
                  className="w-full bg-[var(--theme-bg-app)] border border-[var(--theme-border)] rounded-lg px-3 py-2 text-sm text-[var(--theme-text)] placeholder:text-[var(--theme-text-muted)] focus:outline-hidden focus:border-slack-activeChannel"
                />
              </div>

              <div>
                <label className="block text-xs font-semibold text-[var(--theme-text)] mb-1.5">
                  Workspace URL Slug
                </label>
                <div className="flex items-center bg-[var(--theme-bg-app)] border border-[var(--theme-border)] rounded-lg px-3 py-2">
                  <span className="text-xs text-[var(--theme-text-muted)] select-none mr-1">
                    orbit.chat/
                  </span>
                  <input
                    type="text"
                    required
                    placeholder="acme-corp"
                    value={newWsSlug}
                    onChange={(e) =>
                      setNewWsSlug(
                        e.target.value.toLowerCase().replace(/[^a-z0-9]/g, "-"),
                      )
                    }
                    className="w-full bg-transparent text-sm text-[var(--theme-text)] placeholder:text-[var(--theme-text-muted)] focus:outline-hidden"
                  />
                </div>
              </div>

              <div className="flex items-center justify-end gap-3 pt-3">
                <button
                  type="button"
                  onClick={() => setShowCreateWsModal(false)}
                  className="px-4 py-2 text-sm text-[var(--theme-text-muted)] hover:text-[var(--theme-text)] transition"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  disabled={isCreatingWs}
                  className="px-5 py-2 text-sm font-semibold rounded-lg bg-slack-green hover:bg-[#008a65] text-white transition disabled:opacity-50"
                >
                  {isCreatingWs ? "Creating..." : "Create Workspace"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 4. Active Thread Panel (Responsive Drawer on Mobile, Column on Desktop) */}
      {(activeThread || openingThreadId) && (
        <div className="fixed inset-0 z-40 md:static md:z-20 md:flex h-full shrink-0">
          <div
            className="fixed inset-0 bg-black/60 md:hidden transition-opacity"
            onClick={closeThread}
          />
          {activeThread ? (
            <ThreadSidebar
              parentMessage={activeThread}
              replies={threadReplies}
              currentUser={user}
              onClose={closeThread}
              hasMoreReplies={threadHasMore}
              isLoadingOlderReplies={isLoadingOlderReplies}
              onLoadOlderReplies={handleLoadOlderReplies}
              isLoadingReplies={threadLoading}
              members={members}
              onSelectUserDM={handleSelectUserDM}
              onSelectChannel={handleSelectChannel}
            />
          ) : (
            <ThreadSidebarSkeleton onClose={closeThread} />
          )}
        </div>
      )}

      {/* 5. LiveKit Audio/Video Call Overlay */}
      <HuddleModal />

      {/* 6. Incoming Call Ringing Banner */}
      <IncomingCallDialog
        onAcceptCall={(channelId, channelName) => {
          const matched = channels.find((c) => c.id === channelId) || {
            id: channelId,
            name: channelName,
            workspaceId: currentWorkspace?.id || "",
            type: "PUBLIC" as any,
            createdById: "",
            isArchived: false,
            createdAt: "",
            updatedAt: "",
            topic: null,
            description: null,
          };
          handleStartHuddle(matched);
        }}
      />

      {/* 7. Add Members to Channel Dialog */}
      {showAddMembers && currentChannel && (
        <AddMembersDialog
          channel={currentChannel}
          workspaceMembers={members}
          onClose={() => setShowAddMembers(false)}
          onMembersAdded={async () => {
            // Refresh members
            if (currentWorkspace) {
              const res = await api.get(
                `/api/workspaces/${currentWorkspace.id}`,
              );
              setMembers(res.data.members || []);
            }
          }}
        />
      )}

      {/* 9. Global Message Search Dialog */}
      <SearchMessagesDialog
        isOpen={showSearchModal}
        onClose={() => setShowSearchModal(false)}
        workspace={currentWorkspace}
        currentChannel={currentChannel}
        channels={channels}
        members={members}
        onSelectMessage={handleSelectSearchedMessage}
        onSelectChannel={(ch) => {
          setShowSearchModal(false);
          handleSelectChannel(ch);
        }}
        onSelectUser={(u) => {
          setShowSearchModal(false);
          handleSelectUserDM(u);
        }}
        onSelectProject={(p) => {
          setShowSearchModal(false);
          handleSelectProject(p);
        }}
        onSelectDocument={(doc) => {
          setShowSearchModal(false);
          setCurrentDocument(doc);
          handleOpenDocs(doc.id);
        }}
        onSelectCanvas={(canvasId) => {
          setShowSearchModal(false);
          setSelectedCanvasId(canvasId);
          setShowCanvasHub(true);
        }}
      />

      {/* 10. Create Project Board Dialog */}
      {showCreateProjectModal && currentWorkspace && (
        <CreateProjectModal
          workspaceId={currentWorkspace.id}
          channels={channels}
          onClose={() => setShowCreateProjectModal(false)}
          onProjectCreated={(newProj) => {
            addProject(newProj);
            handleSelectProject(newProj);
          }}
        />
      )}

      {/* 11. Create Ticket from Message Dialog */}
      {messageForTicket && currentWorkspace && (
        <CreateTicketFromMessageDialog
          isOpen={!!messageForTicket}
          onClose={() => setMessageForTicket(null)}
          message={messageForTicket}
          projects={projects}
          workspaceId={currentWorkspace.id}
          members={members}
          onTicketCreated={(ticket) => {
            addTicket(ticket);
            setMessageForTicket(null);
          }}
          onOpenCreateProject={() => setShowCreateProjectModal(true)}
        />
      )}

      {/* 12. Share Document Dialog */}
      {shareDocTarget && (
        <ShareDocumentModal
          document={shareDocTarget}
          currentUser={user}
          members={members}
          isOpen={!!shareDocTarget}
          onClose={() => setShareDocTarget(null)}
          onDocumentUpdated={(updated) => {
            useProjectStore.getState().updateDocument(updated);
            setShareDocTarget(updated);
          }}
        />
      )}

      {/* 13. Quick to-dos (Alt+T) */}
      <QuickTodos />

      {/* 14. Screen Recorder — rendered once at the dashboard root so an in-progress
          recording survives switching between Chat / Video Library / Canvas / Docs */}
      {recorderState.isOpen && recorderState.workspaceId && (
        <RecorderOverlay
          workspaceId={recorderState.workspaceId}
          suggestedChannelId={recorderState.channelId || undefined}
          channels={channels}
          members={members}
          currentUserId={user?.id}
          onClose={closeRecorder}
        />
      )}
    </div>
  );
}
