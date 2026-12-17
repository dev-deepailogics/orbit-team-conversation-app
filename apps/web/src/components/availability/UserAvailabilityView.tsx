"use client";

import React, { useState, useEffect } from "react";
import { api } from "../../lib/api";
import { Workspace, UserProfile, UserAvailabilityRecord } from "@orbit/types";
import {
  ArrowLeft,
  Search,
  Download,
  Calendar,
  Clock,
  Coffee,
  CheckCircle2,
  ChevronLeft,
  ChevronRight,
  X,
  Users,
  UserMinus,
  Loader2,
} from "@/components/ui/icons";
import { downloadCsvBlobAsXlsx } from "../../lib/spreadsheetDownload";
import { useTimeFormat, formatMessageTime } from "../../lib/timeFormat";

interface UserAvailabilityViewProps {
  workspace: Workspace;
  currentUser: UserProfile | null;
  initialUserId?: string;
  onBackToOrganizationControl: () => void;
}

interface TeamMemberItem {
  user: {
    id: string;
    displayName: string;
    username: string;
    email: string;
    avatarUrl?: string;
    status?: string;
    jobTitle?: string | null;
    role?: string;
  };
  role: string;
  availability: UserAvailabilityRecord | null;
  latestSession?: UserAvailabilityRecord | null;
}

const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

/** Today's date in Pakistan time (YYYY-MM-DD), the same day key the server stores records under. */
const pktDateKey = (): string =>
  new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Karachi" }).format(new Date());

/** "2026-12-17" -> "December 17, 2026" (or "Dec 17" when short), with no timezone shifting. */
const prettyDate = (key: string, short = false): string => {
  const [y, m, d] = key.split("-").map(Number);
  if (!y || !m || !d) return key;
  const name = MONTH_NAMES[m - 1];
  return short ? `${name.slice(0, 3)} ${d}` : `${name} ${d}, ${y}`;
};

const formatMins = (minutes: number): string => {
  const safe = Math.max(0, Math.round(minutes));
  return `${Math.floor(safe / 60)}h ${safe % 60}m`;
};

interface DayTotals {
  grossMins: number;
  breakMins: number;
  netMins: number;
}

/**
 * One place for a day's numbers, so the calendar, the Today card and the detail popup always agree.
 * A break that is still open counts up to now (or to check-out), so time on break is never counted as work.
 */
const computeDay = (rec: UserAvailabilityRecord | null | undefined, nowMs: number): DayTotals => {
  if (!rec?.availableTime) return { grossMins: 0, breakMins: 0, netMins: 0 };
  const startMs = new Date(rec.availableTime).getTime();
  const endMs = rec.offTime ? new Date(rec.offTime).getTime() : nowMs;
  const minsBetween = (a: number, b: number) => Math.max(0, Math.round((b - a) / 60000));

  const breakMins = (rec.breaks || []).reduce((sum, b) => {
    if (b.availableAfterBreak) return sum + (b.breakDurationMinutes || 0);
    return sum + minsBetween(new Date(b.breakStartTime).getTime(), endMs);
  }, 0);

  // A finished day keeps the server's stored net figure; the gross time is rebuilt from it so the sums add up.
  if (rec.offTime && rec.totalWorkingMinutes > 0) {
    return { grossMins: rec.totalWorkingMinutes + breakMins, breakMins, netMins: rec.totalWorkingMinutes };
  }
  const grossMins = minsBetween(startMs, endMs);
  return { grossMins, breakMins, netMins: Math.max(0, grossMins - breakMins) };
};

type MemberStatus = "working" | "break" | "done" | "none";
const memberStatus = (rec: UserAvailabilityRecord | null | undefined): MemberStatus => {
  if (!rec) return "none";
  if (rec.isOnBreak) return "break";
  if (rec.isAvailable && !rec.offTime) return "working";
  return rec.offTime ? "done" : "none";
};
/** Minutes of one break; a break still open counts up to now (or to check-out). */
const breakMinutes = (b: { breakStartTime: string; availableAfterBreak?: string | null; breakDurationMinutes: number }, rec: UserAvailabilityRecord | null | undefined, nowMs: number): number => {
  if (b.availableAfterBreak) return b.breakDurationMinutes || 0;
  const end = rec?.offTime ? new Date(rec.offTime).getTime() : nowMs;
  return Math.max(0, Math.round((end - new Date(b.breakStartTime).getTime()) / 60000));
};

const STATUS_LABEL: Record<MemberStatus, string> = {
  working: "Working",
  break: "On break",
  done: "Checked out",
  none: "Not checked in",
};
const STATUS_DOT: Record<MemberStatus, string> = {
  working: "bg-emerald-500",
  break: "bg-amber-500",
  done: "bg-blue-400",
  none: "bg-slate-400",
};

export const UserAvailabilityView: React.FC<UserAvailabilityViewProps> = ({
  workspace,
  currentUser,
  initialUserId,
  onBackToOrganizationControl,
}) => {
  const timeFormat = useTimeFormat();
  const fmtTime = (d: string | number | Date) => formatMessageTime(d, timeFormat);
  const [activeTab, setActiveTab] = useState<"today" | "history">("today");
  const [teamMembers, setTeamMembers] = useState<TeamMemberItem[]>([]);
  const [selectedUserId, setSelectedUserId] = useState<string>(
    initialUserId || "",
  );
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [isLoading, setIsLoading] = useState<boolean>(true);
  const [loadError, setLoadError] = useState<string>("");
  const [canViewTeam, setCanViewTeam] = useState<boolean>(false);
  // "Today" as the server sees it (PKT), and a clock that ticks so running sessions stay live.
  const [todayKey, setTodayKey] = useState<string>(pktDateKey);
  const [nowMs, setNowMs] = useState<number>(() => Date.now());

  // Calendar State (opens on the current PKT month)
  const [currentYear, setCurrentYear] = useState<number>(() => Number(pktDateKey().slice(0, 4)));
  const [currentMonth, setCurrentMonth] = useState<number>(() => Number(pktDateKey().slice(5, 7))); // 1-12
  const [monthRecords, setMonthRecords] = useState<UserAvailabilityRecord[]>(
    [],
  );
  const [isLoadingMonth, setIsLoadingMonth] = useState<boolean>(false);
  const [historyError, setHistoryError] = useState<string>("");
  const [historyReload, setHistoryReload] = useState<number>(0);

  // Selected date modal
  const [selectedRecordForModal, setSelectedRecordForModal] =
    useState<UserAvailabilityRecord | null>(null);
  const [modalDateLabel, setModalDateLabel] = useState<string>("");
  const [showDetailModal, setShowDetailModal] = useState<boolean>(false);
  const [isKicking, setIsKicking] = useState<boolean>(false);
  const [isExporting, setIsExporting] = useState<boolean>(false);

  // Check if current logged-in user can kick members (Super Admin or Workspace Owner/Admin)
  const myMemberItem = teamMembers.find((m) => m.user.id === currentUser?.id);
  const canKick =
    currentUser?.systemRole === "SUPER_ADMIN" ||
    workspace.ownerId === currentUser?.id ||
    myMemberItem?.role === "OWNER" ||
    myMemberItem?.role === "ADMIN";

  // `silent` refreshes (the 60s poll) keep the current selection and never flash the loading screen.
  const fetchTeam = async (silent = false) => {
    try {
      if (!silent) setIsLoading(true);
      const res = await api.get(`/api/availability/team/${workspace.id}`);
      const all: TeamMemberItem[] = res.data.team || [];
      const viewTeam = Boolean(res.data.permissions?.viewTeamAvailability);
      // Employees only get their own availability; Owner/Admin/Manager/HR see everyone.
      const list = viewTeam ? all : all.filter((m) => m.user.id === currentUser?.id);
      setTeamMembers(list);
      setCanViewTeam(viewTeam);
      setLoadError("");
      if (typeof res.data.date === "string") setTodayKey(res.data.date);

      setSelectedUserId((prev) => {
        if (list.some((m) => m.user.id === prev)) return prev;
        if (initialUserId && list.some((m) => m.user.id === initialUserId)) return initialUserId;
        const selfMatch = list.find((m) => m.user.id === currentUser?.id);
        return selfMatch ? selfMatch.user.id : list[0]?.user.id || "";
      });
    } catch (err: any) {
      console.error("Failed to load team availability:", err);
      if (!silent) setLoadError(err?.response?.data?.error || "Could not load availability. Please try again.");
    } finally {
      if (!silent) setIsLoading(false);
    }
  };

  const handleKickMember = async (memberToKick: TeamMemberItem) => {
    if (
      !confirm(
        `Are you sure you want to kick ${memberToKick.user.displayName} from ${workspace.name}?`,
      )
    ) {
      return;
    }
    try {
      setIsKicking(true);
      await api.delete(
        `/api/workspaces/${workspace.id}/members/${memberToKick.user.id}`,
      );
      alert(
        `Successfully removed ${memberToKick.user.displayName} from ${workspace.name}.`,
      );
      await fetchTeam(true);
    } catch (err: any) {
      alert(
        err.response?.data?.error || "Failed to remove member from workspace",
      );
    } finally {
      setIsKicking(false);
    }
  };

  // 1. Fetch Workspace Team List, then keep it fresh (a minute tick for running sessions, a refetch each minute).
  useEffect(() => {
    fetchTeam();
    const id = setInterval(() => {
      if (document.visibilityState === "hidden") return;
      setNowMs(Date.now());
      fetchTeam(true);
    }, 60_000);
    return () => clearInterval(id);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [workspace.id, currentUser?.id]);

  // Selected Member Object
  const selectedMember =
    teamMembers.find((m) => m.user.id === selectedUserId) || teamMembers[0];
  const activeUserId = selectedMember?.user.id || "";

  // 2. Fetch History Calendar records when selected user or month changes.
  // Old data is cleared first and a late reply for a previous user/month is ignored, so one person's days never show under another's name.
  useEffect(() => {
    if (!activeUserId || activeTab !== "history") return;
    let cancelled = false;
    setMonthRecords([]);
    setHistoryError("");
    setIsLoadingMonth(true);
    api
      .get(`/api/availability/history/${activeUserId}?year=${currentYear}&month=${currentMonth}`)
      .then((res) => {
        if (!cancelled) setMonthRecords(res.data.records || []);
      })
      .catch((err) => {
        console.error("Failed to load history calendar:", err);
        if (!cancelled) setHistoryError(err?.response?.data?.error || "Could not load this month.");
      })
      .finally(() => {
        if (!cancelled) setIsLoadingMonth(false);
      });
    return () => {
      cancelled = true;
    };
  }, [activeUserId, currentYear, currentMonth, activeTab, historyReload]);

  // Calendar Math
  const monthNames = MONTH_NAMES;
  const todayYear = Number(todayKey.slice(0, 4));
  const todayMonth = Number(todayKey.slice(5, 7));
  const todayDay = Number(todayKey.slice(8, 10));
  const isCurrentMonthView = currentYear === todayYear && currentMonth === todayMonth;
  const isFutureMonthBlocked = currentYear > todayYear || (currentYear === todayYear && currentMonth >= todayMonth);

  const handlePrevMonth = () => {
    if (currentMonth === 1) {
      setCurrentMonth(12);
      setCurrentYear((prev) => prev - 1);
    } else {
      setCurrentMonth((prev) => prev - 1);
    }
  };

  const handleNextMonth = () => {
    if (isFutureMonthBlocked) return;
    if (currentMonth === 12) {
      setCurrentMonth(1);
      setCurrentYear((prev) => prev + 1);
    } else {
      setCurrentMonth((prev) => prev + 1);
    }
  };

  // Build calendar matrix (Monday to Sunday)
  const getDaysInMonth = (year: number, month: number) => {
    return new Date(year, month, 0).getDate();
  };

  const getFirstDayOffset = (year: number, month: number) => {
    // 0 = Sunday, 1 = Monday, ..., 6 = Saturday
    const day = new Date(year, month - 1, 1).getDay();
    // Convert to Monday = 0, Sunday = 6
    return day === 0 ? 6 : day - 1;
  };

  const daysInMonth = getDaysInMonth(currentYear, currentMonth);
  const firstDayOffset = getFirstDayOffset(currentYear, currentMonth);

  // Map records by day string "YYYY-MM-DD"
  const recordsByDate = new Map<string, UserAvailabilityRecord>();
  monthRecords.forEach((r) => {
    recordsByDate.set(r.date, r);
  });

  // Today's record for the selected person
  const todayRecord = selectedMember?.availability;
  const todayStatus = memberStatus(todayRecord);
  const todayTotals = computeDay(todayRecord, nowMs);

  // Team headline numbers (only meaningful when you can see the whole team)
  const workingCount = teamMembers.filter((m) => memberStatus(m.availability) === "working").length;
  const onBreakCount = teamMembers.filter((m) => memberStatus(m.availability) === "break").length;
  const notInCount = teamMembers.filter((m) => memberStatus(m.availability) === "none").length;

  // Filtered members by search query
  const filteredMembers = teamMembers.filter((m) => {
    const q = searchQuery.toLowerCase().trim();
    if (!q) return true;
    return (
      m.user.displayName.toLowerCase().includes(q) ||
      m.user.email.toLowerCase().includes(q) ||
      m.user.username.toLowerCase().includes(q)
    );
  });

  // Click on a calendar day
  const handleDayClick = (dayNumber: number) => {
    const dayStr = dayNumber.toString().padStart(2, "0");
    const monthStr = currentMonth.toString().padStart(2, "0");
    const dateKey = `${currentYear}-${monthStr}-${dayStr}`;

    setModalDateLabel(prettyDate(dateKey));
    setSelectedRecordForModal(recordsByDate.get(dateKey) ?? null);
    setShowDetailModal(true);
  };

  const modalTotals = computeDay(selectedRecordForModal, nowMs);

  // Close the detail popup with Escape
  useEffect(() => {
    if (!showDetailModal) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setShowDetailModal(false);
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [showDetailModal]);

  // Export the attendance sheet (Excel) for the month on screen. People who can see the team export the
  // selected person; everyone else gets their own sheet (the server enforces this either way).
  const handleExport = async () => {
    if (isExporting || !activeUserId) return;
    const mm = String(currentMonth).padStart(2, "0");
    const from = `${currentYear}-${mm}-01`;
    const lastDay = `${currentYear}-${mm}-${String(daysInMonth).padStart(2, "0")}`;
    const to = lastDay > todayKey ? todayKey : lastDay;
    if (from > todayKey) {
      alert("There is nothing to export for a future month.");
      return;
    }
    try {
      setIsExporting(true);
      const res = await api.get(`/api/reports/${workspace.id}/attendance`, {
        params: { from, to, ...(canViewTeam ? { userIds: activeUserId } : {}) },
        responseType: "blob",
      });
      const who = (selectedMember?.user.username || "user").replace(/[^a-z0-9._-]/gi, "_");
      await downloadCsvBlobAsXlsx(res.data, `attendance-${workspace.slug}-${who}-${from}_to_${to}.xlsx`, "Attendance");
    } catch (err) {
      console.error("Attendance export failed:", err);
      alert("Could not export the attendance sheet. Please try again.");
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <div
      className="flex-1 flex flex-col h-full w-full overflow-hidden"
      style={{
        backgroundColor: "var(--theme-bg-app)",
        color: "var(--theme-text-primary)",
      }}
    >
      {/* 1. Top Navbar Header */}
      <div
        className="h-16 px-6 sm:px-8 border-b flex items-center justify-between gap-4 shrink-0"
        style={{
          backgroundColor: "var(--theme-bg-surface)",
          borderColor: "var(--theme-border)",
        }}
      >
        <div className="flex items-center gap-3">
          <button
            onClick={onBackToOrganizationControl}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-xl border text-xs font-semibold hover:opacity-85 transition"
            style={{
              backgroundColor: "var(--theme-bg-app)",
              borderColor: "var(--theme-border)",
              color: "var(--theme-text-muted)",
            }}
          >
            <ArrowLeft size={14} />
            <span>Organization control</span>
          </button>
          <div className="h-4 w-px bg-gray-600/40" />
          <h1 className="text-lg sm:text-xl font-bold tracking-tight text-[var(--theme-text)]">
            User Availability
          </h1>
        </div>

        <div className="flex items-center gap-4">
          <span
            className="hidden sm:inline text-xs"
            style={{ color: "var(--theme-text-muted)" }}
          >
            Timezone: <strong className="text-[var(--theme-text)]">PKT (UTC+5)</strong>
          </span>

          <button
            onClick={handleExport}
            disabled={isExporting || !activeUserId}
            title={`Download ${selectedMember?.user.displayName ?? "the"} attendance for ${monthNames[currentMonth - 1]} ${currentYear} (Excel)`}
            className="flex items-center gap-2 px-3.5 py-1.5 rounded-xl text-xs font-semibold shadow-sm transition hover:opacity-90 disabled:opacity-50"
            style={{ backgroundColor: "var(--theme-primary)", color: "var(--theme-primary-text)" }}
          >
            {isExporting ? <Loader2 size={14} className="animate-spin" /> : <Download size={14} />}
            <span>{isExporting ? "Exporting…" : "Export Sheet"}</span>
          </button>
        </div>
      </div>

      {/* 2. Main Content Split View (Sidebar list on left, Details on right) */}
      <div className="flex-1 flex flex-col md:flex-row overflow-hidden">
        {/* Left Side: Active Users List */}
        <div
          className="w-full md:w-80 lg:w-96 border-r flex flex-col shrink-0"
          style={{
            backgroundColor: "var(--theme-bg-surface)",
            borderColor: "var(--theme-border)",
          }}
        >
          {/* List Header */}
          <div
            className="p-4 border-b space-y-3"
            style={{ borderColor: "var(--theme-border)" }}
          >
            <div className="flex items-center justify-between">
              <div className="flex items-center gap-2 text-sm font-bold text-[var(--theme-text)]">
                <Users size={16} className="text-blue-600 dark:text-blue-400" />
                <span>Active Users ({teamMembers.length})</span>
              </div>
              {canViewTeam && teamMembers.length > 0 && (
                <span
                  className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-600 dark:text-emerald-400 border border-emerald-500/30"
                  title={`${workingCount} working, ${onBreakCount} on break, ${notInCount} not checked in today`}
                >
                  {workingCount} working{onBreakCount > 0 ? ` · ${onBreakCount} on break` : ""}
                </span>
              )}
            </div>

            {/* Filter Search Box */}
            <div
              className="flex items-center gap-2 px-3 py-1.5 rounded-xl border text-xs"
              style={{
                backgroundColor: "var(--theme-bg-app)",
                borderColor: "var(--theme-border)",
              }}
            >
              <Search size={14} className="text-[var(--theme-text-muted)]" />
              <input
                type="text"
                placeholder="Filter active users..."
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
                className="bg-transparent border-none outline-none text-xs w-full text-[var(--theme-text)] placeholder:text-[var(--theme-text-muted)]"
              />
            </div>
          </div>

          {/* User Cards Scroll Area */}
          <div className="flex-1 overflow-y-auto p-3 space-y-2">
            {filteredMembers.map((item) => {
              const isSelected = item.user.id === selectedMember?.user.id;
              const status = memberStatus(item.availability);
              const isOnline = status === "working";
              const isOnBreak = status === "break";

              return (
                <div
                  key={item.user.id}
                  role="button"
                  tabIndex={0}
                  aria-pressed={isSelected}
                  onClick={() => setSelectedUserId(item.user.id)}
                  onKeyDown={(e) => {
                    if (e.key === "Enter" || e.key === " ") {
                      e.preventDefault();
                      setSelectedUserId(item.user.id);
                    }
                  }}
                  className={`p-3 rounded-2xl border cursor-pointer transition flex items-center gap-3 ${
                    isSelected
                      ? "border-blue-500 shadow-md ring-1 ring-blue-500/50"
                      : "hover:border-[var(--theme-border)]"
                  }`}
                  style={{
                    backgroundColor: isSelected
                      ? "rgba(0, 145, 255, 0.08)"
                      : "var(--theme-bg-app)",
                    borderColor: isSelected ? "#0091FF" : "var(--theme-border)",
                  }}
                >
                  <div className="relative">
                    <div className="w-10 h-10 rounded-xl bg-blue-600/30 border border-blue-400/30 flex items-center justify-center font-bold text-blue-700 dark:text-blue-300 text-sm">
                      {item.user.displayName[0]?.toUpperCase() ||
                        item.user.username[0]?.toUpperCase()}
                    </div>
                    {isOnline && (
                      <span className="absolute -bottom-0.5 -right-0.5 w-3 h-3 bg-emerald-500 rounded-full border-2 border-[var(--theme-border)]" />
                    )}
                    {isOnBreak && (
                      <span className="absolute -bottom-0.5 -right-0.5 w-3 h-3 bg-amber-500 rounded-full border-2 border-[var(--theme-border)]" />
                    )}
                  </div>

                  <div className="flex-1 min-w-0">
                    <p className="text-xs font-bold text-[var(--theme-text)] truncate">
                      {item.user.displayName}
                    </p>
                    <p className="text-[11px] truncate text-[var(--theme-text-muted)] mt-0.5">
                      {item.user.email}
                    </p>
                  </div>
                  <span
                    className="flex items-center gap-1 text-[10px] font-semibold shrink-0 text-[var(--theme-text-muted)]"
                    title={STATUS_LABEL[status]}
                  >
                    <span className={`w-1.5 h-1.5 rounded-full ${STATUS_DOT[status]}`} />
                    {STATUS_LABEL[status]}
                  </span>
                </div>
              );
            })}
            {filteredMembers.length === 0 && (
              <p className="text-center text-xs py-6 text-[var(--theme-text-muted)]">
                {searchQuery.trim() ? "No one matches that search." : "No members to show."}
              </p>
            )}
          </div>
        </div>

        {/* Right Side: User Details & Attendance (Image 1 & Image 2) */}
        <div className="flex-1 overflow-y-auto p-6 sm:p-8 space-y-6">
          {isLoading ? (
            <div className="h-full flex items-center justify-center gap-2 text-xs text-[var(--theme-text-muted)]">
              <Loader2 size={16} className="animate-spin" />
              <span>Loading availability…</span>
            </div>
          ) : loadError ? (
            <div className="h-full flex flex-col items-center justify-center gap-3 text-xs text-[var(--theme-text-muted)]">
              <span>{loadError}</span>
              <button
                onClick={() => fetchTeam()}
                className="px-3 py-1.5 rounded-xl border font-semibold hover:opacity-85"
                style={{ borderColor: "var(--theme-border)", color: "var(--theme-text)" }}
              >
                Try again
              </button>
            </div>
          ) : selectedMember ? (
            <>
              {/* Profile Header Banner */}
              <div
                className="p-5 sm:p-6 rounded-2xl border flex flex-col sm:flex-row sm:items-center justify-between gap-4 shadow-sm"
                style={{
                  backgroundColor: "var(--theme-bg-surface)",
                  borderColor: "var(--theme-border)",
                }}
              >
                <div className="flex items-center gap-4">
                  <div className="w-14 h-14 rounded-2xl bg-blue-600/40 border border-blue-400/40 flex items-center justify-center text-xl font-bold text-blue-700 dark:text-blue-200 shadow-inner">
                    {selectedMember.user.displayName[0]?.toUpperCase() ||
                      selectedMember.user.username[0]?.toUpperCase()}
                  </div>
                  <div>
                    <h2 className="text-lg sm:text-xl font-bold text-[var(--theme-text)]">
                      {selectedMember.user.displayName}
                    </h2>
                    <div className="flex items-center gap-2 mt-1">
                      <span
                        className={`w-2 h-2 rounded-full ${
                          todayStatus === "working"
                            ? "bg-emerald-400 animate-pulse"
                            : todayStatus === "break"
                              ? "bg-amber-400"
                              : todayStatus === "done"
                                ? "bg-blue-400"
                                : "bg-slate-500"
                        }`}
                      />
                      <span className="text-xs text-[var(--theme-text)]">
                        {STATUS_LABEL[todayStatus]}
                        {selectedMember.user.jobTitle?.trim() ? ` • ${selectedMember.user.jobTitle.trim()}` : ""}
                      </span>
                    </div>
                  </div>
                </div>

                <div className="flex flex-col sm:items-end gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-[var(--theme-text)] flex items-center gap-1.5">
                      <span>✉</span> {selectedMember.user.email}
                    </span>
                    <span className="px-2.5 py-0.5 rounded-full text-[10px] font-bold bg-[var(--theme-bg-surface-hover)] text-[var(--theme-text)] border border-[var(--theme-border)]">
                      {selectedMember.role}
                    </span>
                  </div>

                  {/* Kick from Workspace Button for SuperAdmin / Workspace Admin */}
                  {canKick &&
                    selectedMember.user.id !== currentUser?.id &&
                    selectedMember.role !== "OWNER" && (
                      <button
                        onClick={() => handleKickMember(selectedMember)}
                        disabled={isKicking}
                        title={`Kick ${selectedMember.user.displayName} from this workspace`}
                        className="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl text-xs font-semibold bg-rose-950/40 hover:bg-rose-900/60 text-rose-700 dark:text-rose-300 hover:text-[var(--theme-text)] border border-rose-800/60 shadow-sm transition disabled:opacity-50"
                      >
                        {isKicking ? (
                          <Loader2 size={13} className="animate-spin" />
                        ) : (
                          <UserMinus size={13} className="text-rose-600 dark:text-rose-400" />
                        )}
                        <span>Kick from Workspace</span>
                      </button>
                    )}
                </div>
              </div>

              {/* Sub-tabs: Today / History Calendar */}
              <div
                className="flex items-center gap-6 border-b"
                style={{ borderColor: "var(--theme-border)" }}
              >
                <button
                  onClick={() => setActiveTab("today")}
                  className={`pb-3 text-sm font-semibold transition border-b-2 ${
                    activeTab === "today"
                      ? "border-blue-500 text-blue-600 dark:text-blue-400"
                      : "border-transparent text-[var(--theme-text-muted)] hover:text-[var(--theme-text)]"
                  }`}
                >
                  Today
                </button>
                <button
                  onClick={() => setActiveTab("history")}
                  className={`pb-3 text-sm font-semibold transition border-b-2 ${
                    activeTab === "history"
                      ? "border-blue-500 text-blue-600 dark:text-blue-400"
                      : "border-transparent text-[var(--theme-text-muted)] hover:text-[var(--theme-text)]"
                  }`}
                >
                  History Calendar
                </button>
              </div>

              {/* TAB 1: TODAY'S ACTIVE SESSION (Image 1) */}
              {activeTab === "today" && (
                <div className="space-y-6 animate-in fade-in duration-150">
                  {/* Working Hours Card */}
                  <div
                    className="rounded-2xl border p-6 space-y-6 shadow-sm"
                    style={{
                      backgroundColor: "var(--theme-bg-surface)",
                      borderColor: "var(--theme-border)",
                    }}
                  >
                    <div className="flex items-center justify-between pb-3 border-b border-[var(--theme-border)]">
                      <div className="flex items-center gap-2 font-bold text-sm text-[var(--theme-text)]">
                        <Clock size={16} className="text-blue-600 dark:text-blue-400" />
                        <span>Working Hours</span>
                      </div>
                      {todayStatus === "break" ? (
                        <span className="text-xs text-amber-600 dark:text-amber-400 flex items-center gap-1.5 font-medium">
                          <span className="w-1.5 h-1.5 rounded-full bg-amber-400" />
                          On break
                        </span>
                      ) : todayStatus === "working" ? (
                        <span className="text-xs text-emerald-600 dark:text-emerald-400 flex items-center gap-1.5 font-medium">
                          <span className="w-1.5 h-1.5 rounded-full bg-emerald-400 animate-ping" />
                          Session in progress
                        </span>
                      ) : todayRecord?.offTime ? (
                        <span className="text-xs text-[var(--theme-text)] flex items-center gap-1.5 font-medium">
                          <CheckCircle2 size={13} className="text-blue-600 dark:text-blue-400" />
                          Shift Completed
                        </span>
                      ) : (
                        <span className="text-xs text-[var(--theme-text-muted)] flex items-center gap-1.5">
                          <span className="w-2 h-2 rounded-full bg-slate-500" />
                          Not Checked In Today
                        </span>
                      )}
                    </div>

                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-6">
                      <div>
                        <span className="text-[11px] font-bold text-[var(--theme-text-muted)] uppercase tracking-wider block">
                          Date
                        </span>
                        <p className="text-sm sm:text-base font-bold text-[var(--theme-text)] mt-1">
                          {prettyDate(todayRecord?.date ?? todayKey)}
                        </p>
                      </div>

                      <div>
                        <span className="text-[11px] font-bold text-[var(--theme-text-muted)] uppercase tracking-wider block">
                          Available From
                        </span>
                        <p className="text-sm sm:text-base font-bold text-[var(--theme-text)] mt-1">
                          {todayRecord?.availableTime
                            ? fmtTime(todayRecord.availableTime)
                            : "—"}
                        </p>
                      </div>

                      <div>
                        <span className="text-[11px] font-bold text-[var(--theme-text-muted)] uppercase tracking-wider block">
                          Off Time
                        </span>
                        <p
                          className={`text-sm sm:text-base font-semibold mt-1 ${
                            todayRecord?.offTime
                              ? "text-[var(--theme-text)]"
                              : todayStatus === "working" || todayStatus === "break"
                                ? "text-emerald-600 dark:text-emerald-400"
                                : "text-[var(--theme-text-muted)]"
                          }`}
                        >
                          {todayRecord?.offTime
                            ? fmtTime(todayRecord.offTime)
                            : todayStatus === "working" || todayStatus === "break"
                              ? "Still Active"
                              : "—"}
                        </p>
                      </div>

                      <div>
                        <span className="text-[11px] font-bold text-[var(--theme-text-muted)] uppercase tracking-wider block">
                          Total Hours
                        </span>
                        <p className="text-sm sm:text-base font-bold text-blue-600 dark:text-blue-400 mt-1">
                          {todayRecord ? (
                            <>
                              {formatMins(todayTotals.netMins)}{" "}
                              <span className="text-xs font-normal text-[var(--theme-text-muted)]">
                                {!todayRecord.offTime
                                  ? "(Net Working Time - ongoing)"
                                  : "(Net Working Time)"}
                              </span>
                            </>
                          ) : (
                            <span className="text-[var(--theme-text-muted)] font-normal">
                              0h 0m
                            </span>
                          )}
                        </p>
                      </div>
                    </div>

                    {/* Calculation Summary Box */}
                    {todayRecord ? (
                      <div className="pt-4 border-t border-[var(--theme-border)] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
                        <>
                              <div className="space-y-1 text-xs text-[var(--theme-text)]">
                                <div className="flex items-center gap-4">
                                  <span className="text-[var(--theme-text-muted)]">
                                    Total Time:
                                  </span>
                                  <strong className="text-[var(--theme-text)]">
                                    {formatMins(todayTotals.grossMins)}
                                  </strong>
                                </div>
                                <div className="flex items-center gap-4">
                                  <span className="text-[var(--theme-text-muted)]">
                                    Break Time:
                                  </span>
                                  <strong className="text-[var(--theme-text)]">
                                    {formatMins(todayTotals.breakMins)}
                                  </strong>
                                </div>
                              </div>

                              <div className="px-4 py-2.5 rounded-xl bg-blue-500/10 border border-blue-500/30 text-xs">
                                <span className="text-[10px] uppercase font-bold text-blue-600 dark:text-blue-400 block tracking-wider">
                                  Calculation:
                                </span>
                                <span className="font-mono font-bold text-blue-700 dark:text-blue-200">
                                  {formatMins(todayTotals.grossMins)} –{" "}
                                  {formatMins(todayTotals.breakMins)} ={" "}
                                  {formatMins(todayTotals.netMins)}
                                </span>
                              </div>
                            </>
                      </div>
                    ) : (
                      <div className="pt-3 border-t border-[var(--theme-border)] flex items-center justify-between text-xs text-[var(--theme-text-muted)]">
                        <span>No working session initiated for today.</span>
                        {selectedMember.latestSession && (
                          <span className="text-[11px] text-[var(--theme-text-muted)]">
                            Last active on{" "}
                            <strong className="text-[var(--theme-text)]">
                              {prettyDate(selectedMember.latestSession.date, true)}
                            </strong>
                          </span>
                        )}
                      </div>
                    )}
                  </div>

                  {/* Attendance Timeline & Checkpoints */}
                  <div
                    className="rounded-2xl border p-6 space-y-4"
                    style={{
                      backgroundColor: "var(--theme-bg-surface)",
                      borderColor: "var(--theme-border)",
                    }}
                  >
                    <span className="text-xs font-bold uppercase tracking-wider text-[var(--theme-text-muted)] block mb-2">
                      Attendance Timeline & Checkpoints
                    </span>

                    {todayRecord?.availableTime ? (
                      <div className="space-y-3">
                        {/* Check-in Checkpoint */}
                        <div className="flex items-center justify-between p-3 rounded-xl bg-[var(--theme-bg-app)] border border-[var(--theme-border)] text-xs">
                          <div className="flex items-center gap-3">
                            <span className="w-2.5 h-2.5 rounded-full bg-emerald-400" />
                            <strong className="text-[var(--theme-text)]">
                              {fmtTime(todayRecord.availableTime)}
                            </strong>
                            <span className="text-[var(--theme-text)]">
                              Checked in
                            </span>
                          </div>
                          <span className="text-[var(--theme-text-muted)] text-[11px]">
                            Check-in
                          </span>
                        </div>

                        {/* Break Checkpoints */}
                        {todayRecord.breaks?.map((b, idx) => (
                          <div
                            key={b.id || idx}
                            className="flex items-center justify-between p-3 rounded-xl bg-[var(--theme-bg-app)] border border-[var(--theme-border)] text-xs"
                          >
                            <div className="flex items-center gap-3">
                              <span className="w-2.5 h-2.5 rounded-full bg-amber-400" />
                              <strong className="text-[var(--theme-text)]">
                                {fmtTime(b.breakStartTime)}
                              </strong>
                              <span className="text-[var(--theme-text)]">
                                Took Break:{" "}
                                <span className="capitalize text-amber-700 dark:text-amber-300 font-medium">
                                  {b.breakReason}
                                </span>{" "}
                                ({breakMinutes(b, todayRecord, nowMs)} mins)
                              </span>
                            </div>
                            <span className="text-[var(--theme-text-muted)] text-[11px]">
                              {b.availableAfterBreak
                                ? `Resumed: ${fmtTime(b.availableAfterBreak)}`
                                : "On Break"}
                            </span>
                          </div>
                        ))}

                        {/* Check-out / Current Status Checkpoint */}
                        <div className="flex items-center justify-between p-3 rounded-xl bg-[var(--theme-bg-app)] border border-[var(--theme-border)] text-xs">
                          <div className="flex items-center gap-3">
                            <span
                              className={`w-2.5 h-2.5 rounded-full ${todayRecord.offTime ? "bg-blue-400" : "bg-emerald-400 animate-pulse"}`}
                            />
                            <strong className="text-[var(--theme-text)]">
                              {todayRecord.offTime
                                ? fmtTime(todayRecord.offTime)
                                : "Ongoing"}
                            </strong>
                            <span className="text-[var(--theme-text)]">
                              {todayRecord.offTime
                                ? `Checked out (Total Net: ${formatMins(todayTotals.netMins)})`
                                : "Currently working"}
                            </span>
                          </div>
                          <span className="text-emerald-600 dark:text-emerald-400 font-semibold text-[11px]">
                            {todayRecord.offTime
                              ? "Shift Concluded"
                              : "Active Window"}
                          </span>
                        </div>
                      </div>
                    ) : selectedMember.latestSession ? (
                      <div className="space-y-3">
                        <div className="p-4 rounded-xl bg-[var(--theme-bg-app)] border border-[var(--theme-border)] text-xs text-[var(--theme-text-muted)] flex items-center justify-between">
                          <span>
                            No attendance recorded for today (
                            {prettyDate(todayRecord?.date ?? todayKey)}
                            ).
                          </span>
                          <button
                            onClick={() => setActiveTab("history")}
                            className="text-blue-600 dark:text-blue-400 hover:text-blue-300 font-semibold underline"
                          >
                            View in History Calendar →
                          </button>
                        </div>
                      </div>
                    ) : (
                      <div className="py-6 text-center text-xs text-[var(--theme-text-muted)]">
                        No check-in activity recorded yet.
                      </div>
                    )}
                  </div>
                </div>
              )}

              {/* TAB 2: HISTORY CALENDAR (Image 2) */}
              {activeTab === "history" && (
                <div className="space-y-6 animate-in fade-in duration-150">
                  <div
                    className="p-6 rounded-2xl border shadow-sm"
                    style={{
                      backgroundColor: "var(--theme-bg-surface)",
                      borderColor: "var(--theme-border)",
                    }}
                  >
                    {/* Calendar Month Selector Header */}
                    <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 mb-6 pb-4 border-b border-[var(--theme-border)]">
                      <div>
                        <h3 className="text-base font-bold text-[var(--theme-text)]">
                          Attendance Log — {monthNames[currentMonth - 1]}{" "}
                          {currentYear}
                        </h3>
                        <p className="text-xs text-[var(--theme-text-muted)] mt-0.5">
                          Overview of worked days, leaves, and calculated net
                          duration. Click any date to view detailed breakdown.
                        </p>
                      </div>

                      <div className="flex items-center gap-2 self-start sm:self-auto">
                        <button
                          onClick={handlePrevMonth}
                          aria-label="Previous month"
                          className="p-1.5 rounded-lg border hover:bg-[var(--theme-bg-surface-hover)] transition"
                          style={{ borderColor: "var(--theme-border)" }}
                        >
                          <ChevronLeft size={16} />
                        </button>
                        <span className="text-xs font-semibold px-3 py-1.5 rounded-lg bg-[var(--theme-bg-app)] border border-[var(--theme-border)] min-w-[120px] text-center">
                          {monthNames[currentMonth - 1]} {currentYear}
                        </span>
                        <button
                          onClick={handleNextMonth}
                          disabled={isFutureMonthBlocked}
                          aria-label="Next month"
                          className="p-1.5 rounded-lg border hover:bg-[var(--theme-bg-surface-hover)] transition disabled:opacity-30 disabled:cursor-not-allowed"
                          style={{ borderColor: "var(--theme-border)" }}
                        >
                          <ChevronRight size={16} />
                        </button>
                      </div>
                    </div>

                    {historyError && (
                      <div className="mb-4 flex items-center justify-between gap-3 px-3 py-2 rounded-xl border border-rose-500/40 bg-rose-500/10 text-xs text-rose-600 dark:text-rose-300">
                        <span>{historyError}</span>
                        <button
                          onClick={() => setHistoryReload((n) => n + 1)}
                          className="font-semibold underline"
                        >
                          Retry
                        </button>
                      </div>
                    )}
                    {isLoadingMonth && (
                      <div className="mb-3 flex items-center gap-2 text-xs text-[var(--theme-text-muted)]">
                        <Loader2 size={13} className="animate-spin" />
                        <span>Loading {monthNames[currentMonth - 1]}…</span>
                      </div>
                    )}

                    {/* Day-of-week Headers (M, T, W, T, F, S, S) */}
                    <div className="grid grid-cols-7 gap-2.5 mb-2 text-center text-xs font-semibold text-[var(--theme-text-muted)]">
                      <span>M</span>
                      <span>T</span>
                      <span>W</span>
                      <span>T</span>
                      <span>F</span>
                      <span>S</span>
                      <span>S</span>
                    </div>

                    {/* Calendar Grid of Day Cards */}
                    <div className="grid grid-cols-7 gap-2.5">
                      {/* Empty padding boxes before first day */}
                      {Array.from({ length: firstDayOffset }).map((_, i) => (
                        <div
                          key={`empty-${i}`}
                          className="h-16 sm:h-20 rounded-xl opacity-20 border border-transparent"
                        />
                      ))}

                      {/* Actual Days 1..N */}
                      {Array.from({ length: daysInMonth }).map((_, i) => {
                        const dayNum = i + 1;
                        const dayStr = dayNum.toString().padStart(2, "0");
                        const monthStr = currentMonth
                          .toString()
                          .padStart(2, "0");
                        const dateKey = `${currentYear}-${monthStr}-${dayStr}`;
                        const record = recordsByDate.get(dateKey);

                        // Check if today
                        const isCurrentDay = dateKey === todayKey;
                        const isFutureDay = dateKey > todayKey;

                        const hasShift = Boolean(record);
                        const durationMins = computeDay(record, nowMs).netMins;

                        return (
                          <div
                            key={dateKey}
                            role="button"
                            tabIndex={0}
                            aria-label={`${prettyDate(dateKey)}${hasShift ? ", " + formatMins(durationMins) + " worked" : ", no attendance"}`}
                            onClick={() => handleDayClick(dayNum)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" || e.key === " ") {
                                e.preventDefault();
                                handleDayClick(dayNum);
                              }
                            }}
                            className={`h-16 sm:h-20 p-2 rounded-xl border flex flex-col justify-between cursor-pointer transition transform hover:scale-[1.02] shadow-xs ${isFutureDay ? "opacity-50 " : ""}${
                              isCurrentDay
                                ? "bg-blue-600 text-white border-blue-400 shadow-md ring-2 ring-blue-400/50"
                                : hasShift
                                  ? "bg-emerald-500/15 border-emerald-500/40 text-[var(--theme-text)] hover:bg-emerald-500/25"
                                  : "bg-[var(--theme-bg-app)] border-[var(--theme-border)] text-[var(--theme-text-muted)] hover:bg-[var(--theme-bg-surface-hover)]"
                            }`}
                          >
                            <div className="flex items-center justify-between">
                              <span className="font-bold text-xs sm:text-sm">
                                {dayNum}
                              </span>
                              {isCurrentDay && (
                                <span className="text-[9px] font-bold px-1.5 py-0.5 rounded bg-white/25 text-white">
                                  Today
                                </span>
                              )}
                            </div>

                            <div className="text-right">
                              {hasShift ? (
                                <span className="text-[10px] sm:text-xs font-mono font-medium block">
                                  {formatMins(durationMins)}
                                </span>
                              ) : (
                                <span className="text-[10px] opacity-40">
                                  —
                                </span>
                              )}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                </div>
              )}
            </>
          ) : (
            <div className="h-full flex flex-col items-center justify-center text-[var(--theme-text-muted)] text-xs">
              Select an active user from the left list to inspect availability.
            </div>
          )}
        </div>
      </div>

      {/* 3. Modern Availability Details Modal (IMAGE 3 & Detailed Break History) */}
      {showDetailModal && (
        <div
          className="fixed inset-0 bg-black/35 backdrop-blur-xs flex items-center justify-center z-50 p-4 animate-in fade-in duration-150"
          onMouseDown={(e) => e.target === e.currentTarget && setShowDetailModal(false)}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-label={`Availability details for ${modalDateLabel}`}
            className="w-full max-w-xl rounded-3xl border shadow-2xl overflow-hidden animate-in zoom-in-95 duration-200 flex flex-col max-h-[90vh]"
            style={{
              backgroundColor: "var(--theme-bg-surface)",
              borderColor: "var(--theme-border)",
              color: "var(--theme-text)",
            }}
          >
            {/* Header: Coral / Crimson Red Pill Header */}
            <div className="px-6 py-4 flex items-center justify-between shadow-sm shrink-0" style={{ backgroundColor: "var(--theme-primary)", color: "var(--theme-primary-text)" }}>
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-xl bg-white/20 backdrop-blur-xs flex items-center justify-center text-white">
                  <Calendar size={16} />
                </div>
                <div>
                  <h3 className="text-sm sm:text-base font-bold tracking-wide">
                    Availability Details - {modalDateLabel}
                  </h3>
                  <p className="text-[11px] opacity-80">
                    {selectedMember?.user.displayName} •{" "}
                    {selectedMember?.user.email}
                  </p>
                </div>
              </div>
              <button
                onClick={() => setShowDetailModal(false)}
                aria-label="Close"
                className="w-8 h-8 rounded-full bg-white/20 hover:bg-white/30 flex items-center justify-center transition"
              >
                <X size={16} />
              </button>
            </div>

            {/* Modal Scrollable Body */}
            <div className="p-6 space-y-6 overflow-y-auto">
              {/* Top 3 KPI Summary Cards */}
              <div className="grid grid-cols-3 gap-3 p-4 rounded-2xl bg-[var(--theme-bg-app)] border border-[var(--theme-border)] shadow-xs">
                {/* 1. Net Working Hours */}
                <div className="flex items-center gap-3">
                  <div className="w-11 h-11 rounded-2xl bg-[var(--theme-primary)] flex items-center justify-center text-white shrink-0 shadow-sm">
                    <Clock size={19} />
                  </div>
                  <div>
                    <strong className="text-sm sm:text-base text-[var(--theme-text)] block font-bold leading-tight">
                      {formatMins(modalTotals.netMins)}
                    </strong>
                    <span className="text-[10px] font-bold text-[var(--theme-primary)] tracking-wider uppercase mt-0.5 block">
                      Net Working Hours
                    </span>
                  </div>
                </div>

                {/* 2. Breaks Taken */}
                <div className="flex items-center gap-3">
                  <div className="w-11 h-11 rounded-2xl bg-[var(--theme-primary)] flex items-center justify-center text-white shrink-0 shadow-sm">
                    <Coffee size={19} />
                  </div>
                  <div>
                    <strong className="text-sm sm:text-base text-[var(--theme-text)] block font-bold leading-tight">
                      {selectedRecordForModal?.breaks?.length || 0}
                    </strong>
                    <span className="text-[10px] font-bold text-[var(--theme-primary)] tracking-wider uppercase mt-0.5 block">
                      Breaks Taken
                    </span>
                  </div>
                </div>

                {/* 3. Status */}
                <div className="flex items-center gap-3">
                  <div className="w-11 h-11 rounded-2xl bg-[var(--theme-primary)] flex items-center justify-center text-white shrink-0 shadow-sm">
                    <CheckCircle2 size={19} />
                  </div>
                  <div>
                    <strong className="text-sm sm:text-base text-[var(--theme-text)] block font-bold leading-tight">
                      {!selectedRecordForModal ? "No record" : selectedRecordForModal.offTime ? "Completed" : "Active"}
                    </strong>
                    <span className="text-[10px] font-bold text-[var(--theme-primary)] tracking-wider uppercase mt-0.5 block">
                      Status
                    </span>
                  </div>
                </div>
              </div>

              {/* Time Details Section */}
              <div className="space-y-3">
                <h4 className="text-xs font-bold uppercase tracking-wider text-[var(--theme-text-muted)]">
                  Time Details
                </h4>

                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4 p-4 rounded-2xl bg-[var(--theme-bg-app)] border border-[var(--theme-border)]">
                  <div className="space-y-3 flex-1">
                    <div className="grid grid-cols-2 gap-4">
                      <div>
                        <span className="text-[10px] uppercase font-bold text-[var(--theme-text-muted)] block tracking-wide">
                          Start Time:
                        </span>
                        <strong className="text-sm font-bold text-[var(--theme-text)] mt-0.5 block">
                          {selectedRecordForModal?.availableTime
                            ? fmtTime(selectedRecordForModal.availableTime)
                            : "—"}
                        </strong>
                      </div>

                      <div>
                        <span className="text-[10px] uppercase font-bold text-[var(--theme-text-muted)] block tracking-wide">
                          End Time:
                        </span>
                        <strong className="text-sm font-bold text-[var(--theme-text)] mt-0.5 block">
                          {selectedRecordForModal?.offTime
                            ? fmtTime(selectedRecordForModal.offTime)
                            : "—"}
                        </strong>
                      </div>
                    </div>
                  </div>

                  {/* Sky Blue Summary Calculation Box */}
                  <div className="p-4 rounded-2xl bg-[var(--theme-bg-app)] border border-[var(--theme-border)] min-w-[210px] space-y-2 text-xs shadow-xs">
                    <>
                          <div className="flex items-center justify-between gap-3">
                            <span className="text-[10px] font-bold uppercase text-[var(--theme-text-muted)]">
                              Total Time:
                            </span>
                            <strong className="text-xs font-bold text-[var(--theme-text)]">
                              {formatMins(modalTotals.grossMins)}
                            </strong>
                          </div>

                          <div className="flex items-center justify-between gap-3">
                            <span className="text-[10px] font-bold uppercase text-[var(--theme-text-muted)]">
                              Break Time:
                            </span>
                            <strong className="text-xs font-bold text-[var(--theme-text)]">
                              {formatMins(modalTotals.breakMins)}
                            </strong>
                          </div>

                          <div className="pt-1.5 border-t border-[var(--theme-border)] flex items-center justify-between gap-3">
                            <span className="text-[10px] font-bold uppercase text-[var(--theme-primary)]">
                              Net Working Time:
                            </span>
                            <strong className="text-xs font-bold text-[var(--theme-primary)]">
                              {formatMins(modalTotals.netMins)}
                            </strong>
                          </div>
                        </>
                  </div>
                </div>
              </div>

              {/* Enhanced Break History Section with Detailed Cards */}
              <div className="pt-2 border-t border-[var(--theme-border)] space-y-3">
                <div className="flex items-center justify-between">
                  <h4 className="text-xs font-bold uppercase tracking-wider text-[var(--theme-text)] flex items-center gap-1.5">
                    <Coffee size={14} className="text-[var(--theme-primary)]" />
                    <span>Break History</span>
                  </h4>
                  {selectedRecordForModal?.breaks &&
                    selectedRecordForModal.breaks.length > 0 && (
                      <span className="text-[11px] font-semibold text-[var(--theme-text-muted)]">
                        {selectedRecordForModal.breaks.length} break
                        {selectedRecordForModal.breaks.length > 1
                          ? "s"
                          : ""}{" "}
                        logged
                      </span>
                    )}
                </div>

                {selectedRecordForModal?.breaks &&
                selectedRecordForModal.breaks.length > 0 ? (
                  <div className="space-y-3 max-h-56 overflow-y-auto pr-1">
                    {selectedRecordForModal.breaks.map((b, idx) => {
                      const startTime = b.breakStartTime
                        ? fmtTime(b.breakStartTime)
                        : "—";
                      const endTime = b.availableAfterBreak
                        ? fmtTime(b.availableAfterBreak)
                        : "In progress";
                      const duration = breakMinutes(b, selectedRecordForModal, nowMs);
                      const reasonName = b.breakReason || "Break";

                      return (
                        <div
                          key={b.id || idx}
                          className="p-4 rounded-2xl bg-[var(--theme-bg-surface)] border border-[var(--theme-border)] hover:border-[var(--theme-primary)] shadow-xs hover:shadow-sm transition space-y-2.5"
                        >
                          {/* Break Title Header & Duration Pill */}
                          <div className="flex items-center justify-between">
                            <div className="flex items-center gap-2">
                              <div className="w-7 h-7 rounded-lg bg-[var(--theme-bg-surface-hover)] flex items-center justify-center text-[var(--theme-primary)]">
                                <Coffee size={14} />
                              </div>
                              <span className="font-bold text-xs text-[var(--theme-text)]">
                                Break {idx + 1}
                              </span>
                            </div>

                            <span className="px-3 py-1 rounded-full text-xs font-bold text-[var(--theme-primary)] bg-[var(--theme-bg-app)] border border-[var(--theme-border)]">
                              {duration} min
                            </span>
                          </div>

                          {/* Detailed Start, End, and Reason Rows (Matching user design) */}
                          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2 pt-1 text-xs text-[var(--theme-text-muted)]">
                            <div>
                              <span className="text-[10px] uppercase font-bold text-[var(--theme-text-muted)] block">
                                Start:
                              </span>
                              <strong className="text-xs text-[var(--theme-text)]">
                                {startTime}
                              </strong>
                            </div>

                            <div>
                              <span className="text-[10px] uppercase font-bold text-[var(--theme-text-muted)] block">
                                End:
                              </span>
                              <strong className="text-xs text-[var(--theme-text)]">
                                {endTime}
                              </strong>
                            </div>

                            <div>
                              <span className="text-[10px] uppercase font-bold text-[var(--theme-text-muted)] block">
                                Reason:
                              </span>
                              <span className="font-semibold capitalize text-[var(--theme-primary)]">
                                {reasonName}
                              </span>
                            </div>
                          </div>
                        </div>
                      );
                    })}
                  </div>
                ) : (
                  <div className="py-8 rounded-2xl border border-dashed border-[var(--theme-border)] bg-[var(--theme-bg-app)] flex flex-col items-center justify-center text-center text-[var(--theme-text-muted)] text-xs">
                    <Coffee
                      size={32}
                      className="opacity-35 mb-2 text-[var(--theme-text-muted)]"
                    />
                    <span className="font-medium text-[var(--theme-text-muted)]">
                      No breaks taken on this day
                    </span>
                  </div>
                )}
              </div>
            </div>

            {/* Modal Bottom Footer */}
            <div className="px-6 py-3.5 border-t border-[var(--theme-border)] bg-[var(--theme-bg-app)] flex items-center justify-end shrink-0">
              <button
                onClick={() => setShowDetailModal(false)}
                className="px-4 py-2 rounded-xl text-xs font-semibold bg-[var(--theme-bg-surface-hover)] hover:opacity-80 text-[var(--theme-text)] transition"
              >
                Close
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};
