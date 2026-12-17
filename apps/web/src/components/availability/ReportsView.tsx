"use client";

import React, { useEffect, useMemo, useState } from "react";
import type { Workspace } from "@orbit/types";
import { api } from "../../lib/api";
import {
  ArrowLeft, CalendarCheck, ChevronLeft, ChevronRight, Download, FolderKanban, Shield, Table,
} from "@/components/ui/icons";
import { DateRangePicker } from "./DateRangePicker";
import { PickerItem, ReportPicker } from "./ReportPicker";

type Cell = string | number;
interface ReportInfo {
  key: string;
  title: string;
  description: string;
  unit: "employees" | "projects" | "events";
  peopleFilter: "employees" | "assignees" | "actors";
  itemFilter: "projects" | null; // a second filter, with choices from /options
  peopleFromReport: boolean; // people to pick come from /people (e.g. assignees of the chosen projects)
  scope: "team" | "self";
}
interface ReportModule {
  key: string;
  title: string;
  reports: ReportInfo[];
}
interface ReportPage {
  header: string[];
  rows: Cell[][];
  page: number;
  pageSize: number;
  total: number;
}

// Match the server's limits (apps/server/src/routes/reports.ts, services/reportSheets.ts).
const MAX_REPORT_DAYS = 366;
const MAX_PICKED = 100;
const pktToday = () => new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Karachi" }).format(new Date());
const MODULE_ICONS: Record<string, React.ElementType> = {
  attendance: CalendarCheck,
  projects: FolderKanban,
  security: Shield,
};
const setReportParam = (key: string | null) => {
  const url = new URL(window.location.href);
  if (key) url.searchParams.set("report", key);
  else url.searchParams.delete("report");
  window.history.replaceState(null, "", url.toString());
};

interface Props {
  workspace: Workspace;
  members: any[];
  onBack: () => void;
}

/**
 * Every report the caller may open, with one date range and people filter. The server filters, pages and builds the
 * rows; the browser shows one page at a time and only searches the member list it already has.
 */
export function ReportsView({ workspace, members, onBack }: Props) {
  const [modules, setModules] = useState<ReportModule[] | null>(null);
  const [listError, setListError] = useState<string | null>(null);
  const [key, setKey] = useState<string | null>(() =>
    typeof window === "undefined" ? null : new URLSearchParams(window.location.search).get("report"),
  );
  const [from, setFrom] = useState(() => `${pktToday().slice(0, 7)}-01`);
  const [to, setTo] = useState(pktToday);
  const [userIds, setUserIds] = useState<string[]>([]);
  const [itemIds, setItemIds] = useState<string[]>([]); // e.g. chosen projects
  const [itemOptions, setItemOptions] = useState<PickerItem[]>([]);
  const [reportPeople, setReportPeople] = useState<PickerItem[] | null>(null);
  const [page, setPage] = useState(1);
  const [data, setData] = useState<ReportPage | null>(null);
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isDownloading, setIsDownloading] = useState(false);

  const reports = useMemo(() => modules?.flatMap((m) => m.reports) ?? null, [modules]);
  const report = reports?.find((r) => r.key === key) ?? null;
  const people = report?.scope === "team" ? userIds : [];
  const idsParam = people.join(",");
  const items = report?.scope === "team" && report.itemFilter ? itemIds : [];
  const itemsParam = items.join(",");
  const filterParams = {
    ...(idsParam && { userIds: idsParam }),
    ...(itemsParam && report?.itemFilter === "projects" && { projectIds: itemsParam }),
  };
  const rangeError =
    (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1 > MAX_REPORT_DAYS ? `Pick at most ${MAX_REPORT_DAYS} days` : null;
  const pickable = useMemo(
    () =>
      (members || [])
        .filter((m) => m.role !== "GUEST")
        .map((m) => ({
          id: m.userId,
          name: m.user?.displayName || m.user?.username || "Unknown",
          detail: m.user?.username ? `@${m.user.username}` : undefined,
        }))
        .sort((a, b) => a.name.localeCompare(b.name)),
    [members],
  );

  // The reports this person can open; fall back to the first when the URL names none (or one they can't open).
  useEffect(() => {
    const ctrl = new AbortController();
    setModules(null);
    setListError(null);
    setUserIds([]);
    api
      .get(`/api/reports/${workspace.id}`, { signal: ctrl.signal })
      .then((res) => {
        setModules(res.data);
        const list = (res.data as ReportModule[]).flatMap((m) => m.reports);
        setKey((k) => (list.some((r) => r.key === k) ? k : list[0]?.key ?? null));
      })
      .catch((err) => !ctrl.signal.aborted && setListError(err?.response?.data?.error || "Could not load reports."));
    return () => ctrl.abort();
  }, [workspace.id]);

  useEffect(() => {
    if (key) setReportParam(key);
  }, [key]);

  // Choices for the report's item filter (e.g. its projects), loaded when such a report is opened.
  const itemFilterKey = report?.scope === "team" && report.itemFilter ? report.key : null;
  useEffect(() => {
    setItemOptions([]);
    if (!itemFilterKey) return;
    const ctrl = new AbortController();
    api
      .get(`/api/reports/${workspace.id}/${itemFilterKey}/options`, { signal: ctrl.signal })
      .then((res) => setItemOptions(res.data))
      .catch((err) => !ctrl.signal.aborted && console.error("Could not load report filter options:", err));
    return () => ctrl.abort();
  }, [workspace.id, itemFilterKey]);

  // Some reports offer only the people in their own data (e.g. assignees of the chosen projects in these dates).
  // When that list changes, people picked before who are no longer in it are dropped.
  const peopleKey = report?.scope === "team" && report.peopleFromReport && !rangeError ? report.key : null;
  useEffect(() => {
    setReportPeople(null);
    if (!peopleKey) return;
    const ctrl = new AbortController();
    api
      .get(`/api/reports/${workspace.id}/${peopleKey}/people`, {
        params: { from, to, ...(itemsParam && { projectIds: itemsParam }) },
        signal: ctrl.signal,
      })
      .then((res) => {
        const list: PickerItem[] = res.data;
        setReportPeople(list);
        const allowed = new Set(list.map((p) => p.id));
        setUserIds((ids) => (ids.every((id) => allowed.has(id)) ? ids : ids.filter((id) => allowed.has(id))));
      })
      .catch((err) => !ctrl.signal.aborted && console.error("Could not load the people for this report:", err));
    return () => ctrl.abort();
  }, [workspace.id, peopleKey, from, to, itemsParam]);

  useEffect(() => {
    if (!report || rangeError) return;
    const ctrl = new AbortController();
    setIsLoading(true);
    setError(null);
    api
      .get(`/api/reports/${workspace.id}/${report.key}`, {
        params: { from, to, format: "json", page, ...filterParams },
        signal: ctrl.signal,
      })
      .then((res) => setData(res.data))
      .catch((err) => {
        if (ctrl.signal.aborted) return;
        setData(null);
        setError(err?.response?.data?.error || "Could not load this report. Please try again.");
      })
      .finally(() => !ctrl.signal.aborted && setIsLoading(false));
    return () => ctrl.abort();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- filterParams is derived from idsParam/itemsParam
  }, [workspace.id, report, from, to, idsParam, itemsParam, page, rangeError]);

  const choose = (k: string) => {
    if (k === key) return;
    setKey(k);
    setData(null);
    setItemIds([]);
    setPage(1);
  };

  const download = async () => {
    if (!report || rangeError || isDownloading) return;
    try {
      setIsDownloading(true);
      const res = await api.get(`/api/reports/${workspace.id}/${report.key}`, {
        params: { from, to, ...filterParams },
        responseType: "blob",
      });
      const url = URL.createObjectURL(res.data);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${report.key}-${workspace.slug}-${from}_to_${to}.csv`;
      a.click();
      URL.revokeObjectURL(url);
    } catch (err) {
      console.error("Report download failed:", err);
      alert("Could not download the report. Please try again.");
    } finally {
      setIsDownloading(false);
    }
  };

  // A column whose values are numbers is right-aligned, header included, so figures line up under their heading.
  const numericCols = useMemo(
    () => new Set(data ? data.header.map((_, j) => j).filter((j) => data.rows.some((r) => typeof r[j] === "number")) : []),
    [data],
  );
  const pages = data ? Math.max(1, Math.ceil(data.total / data.pageSize)) : 1;
  const first = data && data.total ? (data.page - 1) * data.pageSize + 1 : 0;
  const last = data ? Math.min(data.page * data.pageSize, data.total) : 0;
  const control = { backgroundColor: "var(--theme-bg-app)", borderColor: "var(--theme-border)", color: "var(--theme-text-primary)" };
  const pagerBtn = "p-1.5 rounded-lg border transition hover:opacity-85 disabled:opacity-40 disabled:cursor-not-allowed";

  return (
    <div className="flex-1 flex flex-col h-full w-full overflow-hidden" style={{ backgroundColor: "var(--theme-bg-app)", color: "var(--theme-text-primary)" }}>
      <div className="px-6 py-5 border-b shrink-0" style={{ backgroundColor: "var(--theme-bg-surface)", borderColor: "var(--theme-border)" }}>
        <button
          onClick={() => {
            setReportParam(null);
            onBack();
          }}
          className="text-xs font-semibold hover:underline flex items-center gap-1.5 mb-2 transition"
          style={{ color: "var(--theme-text-muted)" }}
        >
          <ArrowLeft size={14} />
          <span>Back to Organization Control</span>
        </button>
        <h1 className="text-2xl font-bold tracking-tight text-[var(--theme-text)]">Reports</h1>
        <p className="text-xs mt-1" style={{ color: "var(--theme-text-muted)" }}>
          Pick a report, a date range and the people to include. View it here or download it as CSV (opens in Excel).
        </p>
      </div>

      <div className="flex-1 min-h-0 flex flex-col lg:flex-row">
        {/* Report list */}
        <nav
          aria-label="Reports"
          className="lg:w-72 shrink-0 border-b lg:border-b-0 lg:border-r p-3 flex lg:flex-col gap-4 overflow-x-auto lg:overflow-y-auto"
          style={{ borderColor: "var(--theme-border)" }}
        >
          {listError ? (
            <p className="p-2 text-xs text-red-600 dark:text-red-400">{listError}</p>
          ) : !reports ? (
            <p className="p-2 text-xs" style={{ color: "var(--theme-text-muted)" }}>Loading…</p>
          ) : !modules || modules.length === 0 ? (
            <p className="p-2 text-xs" style={{ color: "var(--theme-text-muted)" }}>No reports are available for your role.</p>
          ) : (
            modules.map((m) => {
              const Icon = MODULE_ICONS[m.key] ?? Table;
              return (
                <div key={m.key} role="group" aria-labelledby={`report-module-${m.key}`} className="flex lg:flex-col gap-1.5 shrink-0">
                  <h3
                    id={`report-module-${m.key}`}
                    className="flex items-center gap-1.5 px-1 pt-1 text-[11px] font-bold uppercase tracking-wider whitespace-nowrap self-center lg:self-auto"
                    style={{ color: "var(--theme-text-muted)" }}
                  >
                    <Icon size={13} />
                    {m.title}
                  </h3>
                  {m.reports.map((r) => {
                    const active = r.key === key;
                    return (
                      <button
                        key={r.key}
                        onClick={() => choose(r.key)}
                        aria-current={active ? "page" : undefined}
                        className="min-w-[200px] lg:min-w-0 text-left px-3 py-2 rounded-xl border transition hover:opacity-90"
                        style={{
                          backgroundColor: active ? "var(--theme-bg-surface)" : "transparent",
                          borderColor: active ? "var(--theme-primary)" : "transparent",
                        }}
                      >
                        <span className="block text-sm font-semibold text-[var(--theme-text)]">{r.title}</span>
                        <span className="block text-[11px] mt-0.5 leading-snug" style={{ color: "var(--theme-text-muted)" }}>
                          {r.description}
                        </span>
                        {r.scope === "self" && (
                          <span
                            className="inline-block mt-1.5 text-[10px] font-semibold px-1.5 py-0.5 rounded border"
                            style={{ borderColor: "var(--theme-border)", color: "var(--theme-text-muted)" }}
                          >
                            Only your records
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              );
            })
          )}
        </nav>

        {/* Selected report */}
        {report && (
          <section className="flex-1 min-w-0 min-h-0 flex flex-col">
            <div className="px-4 py-3 border-b flex flex-wrap items-center gap-2" style={{ borderColor: "var(--theme-border)" }}>
              <h2 className="text-sm font-bold mr-auto text-[var(--theme-text)]">{report.title}</h2>
              <DateRangePicker
                from={from}
                to={to}
                max={pktToday()}
                onChange={(f, t) => {
                  setFrom(f);
                  setTo(t);
                  setPage(1);
                }}
              />
              {report.scope === "team" && report.itemFilter && (
                <ReportPicker
                  items={itemOptions}
                  selected={itemIds}
                  onChange={(ids) => {
                    setItemIds(ids);
                    setPage(1);
                  }}
                  max={MAX_PICKED}
                  noun={report.itemFilter}
                />
              )}
              {report.scope === "team" && (
                <ReportPicker
                  items={report.peopleFromReport ? reportPeople ?? [] : pickable}
                  selected={userIds}
                  onChange={(ids) => {
                    setUserIds(ids);
                    setPage(1);
                  }}
                  max={MAX_PICKED}
                  noun={report.peopleFilter}
                />
              )}
              <button
                onClick={download}
                disabled={isDownloading || !!rangeError}
                className="px-3 py-1 rounded-xl border text-xs flex items-center gap-1.5 transition hover:opacity-85 disabled:opacity-50"
                style={control}
              >
                <Download size={13} />
                <span>{isDownloading ? "Preparing…" : "Download CSV"}</span>
              </button>
              {rangeError && <span className="w-full text-xs text-red-600 dark:text-red-400">{rangeError}</span>}
            </div>

            <div className={`flex-1 min-h-0 overflow-auto transition-opacity ${isLoading && data ? "opacity-50" : ""}`}>
              {error ? (
                <p className="p-6 text-sm text-red-600 dark:text-red-400">{error}</p>
              ) : !data ? (
                <p className="p-6 text-sm" style={{ color: "var(--theme-text-muted)" }}>Loading…</p>
              ) : data.rows.length === 0 ? (
                <p className="p-6 text-sm" style={{ color: "var(--theme-text-muted)" }}>Nothing to show for these dates and people.</p>
              ) : (
                <table className="w-full text-xs border-collapse">
                  <thead className="sticky top-0" style={{ backgroundColor: "var(--theme-bg-app)" }}>
                    <tr>
                      {data.header.map((h, j) => (
                        <th
                          key={h}
                          className={`${numericCols.has(j) ? "text-right" : "text-left"} font-semibold px-3 py-2 border-b whitespace-nowrap`}
                          style={{ borderColor: "var(--theme-border)", color: "var(--theme-text-muted)" }}
                        >
                          {h}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {data.rows.map((r, i) => {
                      const isTotal = r.includes("TOTAL");
                      return (
                        <tr
                          key={i}
                          className={isTotal ? "font-semibold" : undefined}
                          style={isTotal ? { backgroundColor: "var(--theme-bg-surface-hover)" } : undefined}
                        >
                          {r.map((c, j) => (
                            <td
                              key={j}
                              className={`px-3 py-1.5 border-b whitespace-nowrap ${numericCols.has(j) ? "text-right tabular-nums" : ""} ${
                                c === "Absent" || c === "failure"
                                  ? "text-red-600 dark:text-red-400"
                                  : c === "In progress"
                                    ? "text-amber-700 dark:text-amber-400"
                                    : ""
                              }`}
                              style={{ borderColor: "var(--theme-border)" }}
                            >
                              {c}
                            </td>
                          ))}
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>

            {data && data.total > 0 && (
              <div
                className="flex items-center justify-between gap-3 px-4 py-2.5 border-t text-xs"
                style={{ borderColor: "var(--theme-border)", color: "var(--theme-text-muted)" }}
              >
                <span>
                  {report.unit[0].toUpperCase() + report.unit.slice(1)} {first}–{last} of {data.total}
                </span>
                <div className="flex items-center gap-2">
                  <button onClick={() => setPage((p) => p - 1)} disabled={isLoading || page <= 1} aria-label="Previous page" className={pagerBtn} style={{ borderColor: "var(--theme-border)" }}>
                    <ChevronLeft size={14} />
                  </button>
                  <span>
                    Page {page} of {pages}
                  </span>
                  <button onClick={() => setPage((p) => p + 1)} disabled={isLoading || page >= pages} aria-label="Next page" className={pagerBtn} style={{ borderColor: "var(--theme-border)" }}>
                    <ChevronRight size={14} />
                  </button>
                </div>
              </div>
            )}
          </section>
        )}
      </div>
    </div>
  );
}
